#!/usr/bin/env bash
set -euo pipefail

# setup-backend.sh — guided setup for the MusicLab backend.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
TOOLS_DIR="$BACKEND_DIR/tools"
ENV_FILE="$BACKEND_DIR/.env"
AMDL_REPO="https://github.com/zhaarey/apple-music-alac-atmos-downloader.git"
DEFAULT_AMDL_DIR="$TOOLS_DIR/apple-music-downloader"
DEFAULT_WRAPPER_DIR="$TOOLS_DIR/wrapper-lite"

say() { printf '%s\n' "$*"; }
step() {
  say ""
  say "── $1 ──"
}

ask_yes() {
  local reply=""
  printf '%s [Y/n] ' "$1"
  read -r reply || true
  [ -z "$reply" ] || [[ "$reply" =~ ^[Yy] ]]
}

ask_no() {
  local reply=""
  printf '%s [y/N] ' "$1"
  read -r reply || true
  [[ "${reply:-}" =~ ^[Yy] ]]
}

get_env() {
  [ -f "$ENV_FILE" ] || return 0
  grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2- || true
}

set_env() {
  local key="$1" value="$2"
  if grep -q "^$key=" "$ENV_FILE"; then
    sed -i "s|^$key=.*|$key=$value|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}

has_amdl() {
  [ -d "$1" ] && [ -f "$1/amdl" ]
}

as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  elif command -v doas >/dev/null 2>&1; then
    doas "$@"
  else
    say "Error: admin privileges (sudo or doas) are required to install the background service."
    return 1
  fi
}

detect_init() {
  if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
    echo "systemd"
  elif command -v rc-service >/dev/null 2>&1 || [ -d /run/openrc ]; then
    echo "openrc"
  elif command -v sv >/dev/null 2>&1 && { [ -d /etc/sv ] || [ -d /var/service ]; }; then
    echo "runit"
  elif command -v s6-rc >/dev/null 2>&1 || command -v s6-svc >/dev/null 2>&1; then
    echo "s6"
  else
    echo "unknown"
  fi
}

install_service() {
  local init="$1"
  local node_bin run_user run_group
  node_bin="$(command -v node)"
  run_user="${SUDO_USER:-${DOAS_USER:-$(id -un)}}"
  run_group="$(id -gn "$run_user")"

  case "$init" in
    systemd)
      as_root tee /etc/systemd/system/musiclab-backend.service >/dev/null <<EOF
[Unit]
Description=MusicLab Backend
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$run_user
Group=$run_group
WorkingDirectory=$BACKEND_DIR
ExecStart=$node_bin $BACKEND_DIR/src/server.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF
      as_root systemctl daemon-reload
      as_root systemctl enable --now musiclab-backend
      say "Installed and started systemd service: musiclab-backend"
      ;;
    openrc)
      as_root tee /etc/init.d/musiclab-backend >/dev/null <<EOF
#!/sbin/openrc-run
name="musiclab-backend"
description="MusicLab Backend"
command="$node_bin"
command_args="$BACKEND_DIR/src/server.js"
command_user="$run_user:$run_group"
directory="$BACKEND_DIR"
command_background=true
pidfile="/run/\${RC_SVCNAME}.pid"

depend() {
  need net
}
EOF
      as_root chmod +x /etc/init.d/musiclab-backend
      as_root rc-update add musiclab-backend default
      as_root rc-service musiclab-backend restart
      say "Installed and started OpenRC service: musiclab-backend"
      ;;
    runit)
      local sv_dir="/etc/sv/musiclab-backend"
      local service_dir="/var/service"
      [ -d /run/runit/service ] && [ ! -d /var/service ] && service_dir="/run/runit/service"
      as_root mkdir -p "$sv_dir"
      as_root tee "$sv_dir/run" >/dev/null <<EOF
#!/bin/sh
cd "$BACKEND_DIR" || exit 1
exec chpst -u "$run_user:$run_group" "$node_bin" "$BACKEND_DIR/src/server.js" 2>&1
EOF
      as_root chmod +x "$sv_dir/run"
      as_root ln -sf "$sv_dir" "$service_dir/musiclab-backend"
      say "Installed and enabled runit service: musiclab-backend"
      ;;
    *)
      say "Automatic service setup is not supported for '$init'."
      say "You can start MusicLab manually with: cd backend && npm start"
      return 1
      ;;
  esac
}

say "=================================================================="
say "DISCLAIMER: Use MusicLab, amdl, and wrapper-lite at your own risk."
say "You must know what you are doing and are responsible for your own"
say "Apple Music account, server security, and compliance with local laws."
say "=================================================================="

# ── Step 1: Requirements & .env ──
step "Step 1/6: Checking Requirements"
command -v node >/dev/null 2>&1 || { say "Error: Node.js 22 or newer is required."; exit 1; }
command -v npm >/dev/null 2>&1 || { say "Error: npm is required."; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  say "Error: Node.js 22 or newer is required (found $(node -v))."
  exit 1
fi
say "Found Node.js $(node -v) and npm."

cd "$BACKEND_DIR"
if [ ! -f "$ENV_FILE" ]; then
  cp .env.example .env
  say "Created settings file: backend/.env"
else
  say "Using existing settings file: backend/.env"
fi

# ── Step 2: amdl ──
step "Step 2/6: Music Downloader (amdl)"
say "amdl is the downloader tool MusicLab uses to fetch music from Apple Music."

AMDL_DIR=""
AMDL_BIN="./amdl"

for candidate in "${AMDL_CWD:-}" "$(get_env AMDL_CWD)" "$DEFAULT_AMDL_DIR" "$HOME/apple-music-downloader"; do
  if [ -n "$candidate" ] && has_amdl "$candidate"; then
    AMDL_DIR="$candidate"
    break
  fi
done

if [ -z "$AMDL_DIR" ] && command -v amdl >/dev/null 2>&1; then
  AMDL_DIR="$(dirname "$(command -v amdl)")"
  AMDL_BIN="$(command -v amdl)"
fi

if [ -z "$AMDL_DIR" ]; then
  say "amdl was not found on your system."
  say "  - 'y': Downloads amdl into $DEFAULT_AMDL_DIR and fetches the program for your CPU."
  say "  - 'n': Lets you enter the folder path if you already installed amdl somewhere else."
  if command -v git >/dev/null 2>&1 && ask_yes "Download and install amdl now?"; then
    mkdir -p "$TOOLS_DIR"
    git clone "$AMDL_REPO" "$DEFAULT_AMDL_DIR"
    AMDL_DIR="$DEFAULT_AMDL_DIR"
    if ! has_amdl "$AMDL_DIR"; then
      say "Downloading prebuilt amdl binary for $(uname -m)..."
      ARCH="$(uname -m)"
      case "$ARCH" in
        x86_64|amd64) ARCH_PATTERN="amd64|x86_64" ;;
        aarch64|arm64) ARCH_PATTERN="arm64|aarch64" ;;
        *) ARCH_PATTERN="$ARCH" ;;
      esac
      AMDL_URL=""
      if command -v curl >/dev/null 2>&1; then
        AMDL_URL="$(curl -fsSL "https://api.github.com/repos/zhaarey/apple-music-alac-atmos-downloader/releases/latest" \
          | node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync(0,'utf8'));const re=new RegExp('linux.*($ARCH_PATTERN)|($ARCH_PATTERN).*linux','i');const a=(d.assets||[]).find(x=>re.test(x.name));console.log(a?a.browser_download_url:'');" 2>/dev/null || true)"
      fi
      if [ -n "$AMDL_URL" ]; then
        if [[ "$AMDL_URL" == *.tar.gz ]]; then
          curl -fsSL "$AMDL_URL" | tar -xz -C "$AMDL_DIR"
        else
          curl -fsSL "$AMDL_URL" -o "$AMDL_DIR/amdl"
        fi
        [ -f "$AMDL_DIR/amdl" ] && chmod +x "$AMDL_DIR/amdl"
      fi
      if has_amdl "$AMDL_DIR"; then
        say "amdl is ready at: $AMDL_DIR/amdl"
      else
        say ""
        say "Could not auto-download the amdl binary. Please download the Linux release from:"
        say "  https://github.com/zhaarey/apple-music-alac-atmos-downloader/releases"
        say "and save it as: $AMDL_DIR/amdl"
      fi
    fi
  else
    while true; do
      printf 'Enter the path to your existing amdl folder or binary: '
      read -r AMDL_PATH || true
      AMDL_PATH="${AMDL_PATH/#\~/$HOME}"
      if [ -d "$AMDL_PATH" ] && has_amdl "$AMDL_PATH"; then
        AMDL_DIR="$AMDL_PATH"
        break
      elif [ -f "$AMDL_PATH" ]; then
        AMDL_DIR="$(dirname "$AMDL_PATH")"
        AMDL_BIN="$AMDL_PATH"
        break
      fi
      say "No amdl binary found at: ${AMDL_PATH:-<empty>}"
    done
  fi
fi

if [ ! -f "$AMDL_DIR/config.yaml" ] && [ -f "$AMDL_DIR/config.yaml.example" ]; then
  cp "$AMDL_DIR/config.yaml.example" "$AMDL_DIR/config.yaml"
  say "Created $AMDL_DIR/config.yaml from example."
fi

set_env AMDL_CWD "$AMDL_DIR"
set_env AMDL_BIN "$AMDL_BIN"
say "Saved amdl location to backend/.env ($AMDL_DIR)."

# ── Step 3: wrapper-lite ──
step "Step 3/6: Apple Music Login Helper (wrapper-lite)"
say "wrapper-lite is a helper service that logs into your Apple Music account"
say "and unlocks songs so amdl can download them (runs locally on port 12340)."

WRAPPER_RUNNING=0
if command -v curl >/dev/null 2>&1 && curl -fsS http://127.0.0.1:12340/status >/dev/null 2>&1; then
  WRAPPER_RUNNING=1
  say "wrapper-lite is already running on http://127.0.0.1:12340."
fi

if [ "$WRAPPER_RUNNING" -eq 0 ]; then
  WRAPPER_BIN=""
  for candidate in "$DEFAULT_WRAPPER_DIR/wrapper-lite" "$HOME/wrapper-lite/wrapper-lite" "$AMDL_DIR/wrapper-lite" "$(command -v wrapper-lite 2>/dev/null || true)"; do
    if [ -n "$candidate" ] && [ -f "$candidate" ] && [ -x "$candidate" ]; then
      WRAPPER_BIN="$candidate"
      break
    fi
  done

  say "  - 'y': Looks for (or lets you point to) your wrapper-lite program and launches it"
  say "         so you can sign in with your Apple ID and password."
  say "  - 'n': Skips this step (you can start wrapper-lite yourself later)."
  if ask_yes "Set up and sign into wrapper-lite now?"; then
    if [ -z "$WRAPPER_BIN" ] && command -v curl >/dev/null 2>&1; then
      say "Checking GitHub for a prebuilt wrapper-lite release..."
      ARCH="$(uname -m)"
      case "$ARCH" in
        x86_64|amd64) ARCH_PATTERN="amd64|x86_64" ;;
        aarch64|arm64) ARCH_PATTERN="arm64|aarch64" ;;
        *) ARCH_PATTERN="$ARCH" ;;
      esac
      WRAPPER_URL="$(curl -fsSL "https://api.github.com/repos/WorldObservationLog/wrapper/releases/latest" \
        | node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync(0,'utf8'));const re=new RegExp('lite.*($ARCH_PATTERN)|($ARCH_PATTERN).*lite','i');const a=(d.assets||[]).find(x=>re.test(x.name));console.log(a?a.browser_download_url:'');" 2>/dev/null || true)"
      if [ -n "$WRAPPER_URL" ]; then
        mkdir -p "$DEFAULT_WRAPPER_DIR"
        if [[ "$WRAPPER_URL" == *.tar.gz ]]; then
          curl -fsSL "$WRAPPER_URL" | tar -xz -C "$DEFAULT_WRAPPER_DIR"
        elif [[ "$WRAPPER_URL" == *.zip ]] && command -v unzip >/dev/null 2>&1; then
          curl -fsSL "$WRAPPER_URL" -o "$DEFAULT_WRAPPER_DIR/wrapper-lite.zip"
          unzip -o -q "$DEFAULT_WRAPPER_DIR/wrapper-lite.zip" -d "$DEFAULT_WRAPPER_DIR"
          rm -f "$DEFAULT_WRAPPER_DIR/wrapper-lite.zip"
        else
          curl -fsSL "$WRAPPER_URL" -o "$DEFAULT_WRAPPER_DIR/wrapper-lite"
        fi
        if [ -f "$DEFAULT_WRAPPER_DIR/wrapper-lite" ]; then
          chmod +x "$DEFAULT_WRAPPER_DIR/wrapper-lite"
          WRAPPER_BIN="$DEFAULT_WRAPPER_DIR/wrapper-lite"
          say "Downloaded wrapper-lite to $WRAPPER_BIN."
        fi
      fi
    fi

    if [ -z "$WRAPPER_BIN" ]; then
      say "No prebuilt wrapper-lite binary was found automatically."
      printf 'Enter the path to your wrapper-lite file (or press Enter to skip): '
      read -r WRAPPER_INPUT || true
      WRAPPER_INPUT="${WRAPPER_INPUT/#\~/$HOME}"
      if [ -d "$WRAPPER_INPUT" ] && [ -f "$WRAPPER_INPUT/wrapper-lite" ]; then
        WRAPPER_INPUT="$WRAPPER_INPUT/wrapper-lite"
      fi
      if [ -f "$WRAPPER_INPUT" ]; then
        chmod +x "$WRAPPER_INPUT"
        WRAPPER_BIN="$WRAPPER_INPUT"
      elif [ -n "$WRAPPER_INPUT" ]; then
        say "Could not find a wrapper-lite executable file at: $WRAPPER_INPUT"
      fi
    fi

    if [ -n "$WRAPPER_BIN" ]; then
      say "Starting wrapper-lite — sign in with your Apple ID & password (press Ctrl+C once done if it stays open)..."
      (cd "$(dirname "$WRAPPER_BIN")" && "$WRAPPER_BIN") || true
    else
      say "Skipped wrapper-lite for now. Make sure it is running on http://127.0.0.1:12340 before downloading."
    fi
  fi
fi

# ── Step 4: Dependencies & Bearer Token ──
step "Step 4/6: Installing Backend & Security Token"
say "Installing required Node.js packages..."
npm install --no-fund --no-audit

TOKEN_FILE="$(get_env TOKEN_FILE)"
TOKEN_FILE="${TOKEN_FILE:-./data/token.secret}"
case "$TOKEN_FILE" in
  /*) ;;
  *) TOKEN_FILE="$BACKEND_DIR/${TOKEN_FILE#./}" ;;
esac

if [ ! -f "$TOKEN_FILE" ]; then
  say "Generating server secret token..."
  npm run generate-token
else
  say "Using existing server secret token ($TOKEN_FILE)."
fi

# ── Step 5: User Accounts ──
step "Step 5/6: MusicLab User Accounts (Optional)"
say "User accounts let you and others sign into the MusicLab app and Web UI."
say "Everything is stored locally on this machine in backend/data/jobs.db"
say "with scrypt-encrypted passwords (never sent anywhere else)."
say "  - 'y': Create one or more username/password accounts right now."
say "  - 'n': Skip for now (you can create accounts later)."
if ask_no "Create MusicLab user accounts now?"; then
  while true; do
    printf 'Username (or press Enter when finished): '
    read -r NEW_USER || true
    [ -z "$NEW_USER" ] && break
    printf 'Password for %s (input hidden): ' "$NEW_USER"
    read -rs NEW_PASS || true
    printf '\n'
    if [ -z "$NEW_PASS" ]; then
      say "Password cannot be empty; skipping $NEW_USER."
      continue
    fi
    ROLE="user"
    say "  (Admins can pick which library folder downloads go into.)"
    if ask_no "Make $NEW_USER an admin?"; then
      ROLE="admin"
    fi
    node --input-type=module -e "
      import { randomUUID } from 'crypto';
      import { hashPassword } from './src/passwords.js';
      import { upsertUser } from './src/db.js';
      const [username, password, role] = process.argv.slice(1);
      upsertUser({ id: randomUUID(), username, displayName: username, passwordHash: hashPassword(password), role });
    " "$NEW_USER" "$NEW_PASS" "$ROLE"
    say "Saved user '$NEW_USER' ($ROLE)."
  done
fi

# ── Step 6: Background Service & Cleanup ──
step "Step 6/6: Background Service & Cleanup"
PORT="$(get_env PORT)"
PORT="${PORT:-3000}"

INIT_SYSTEM="$(detect_init)"
SERVICE_INSTALLED=0
if [ "$INIT_SYSTEM" != "unknown" ]; then
  say "Detected init system: $INIT_SYSTEM"
  say "A background service keeps MusicLab running automatically after reboots"
  say "or closing this terminal (requires your admin password via sudo/doas)."
  say "  - 'y': Installs, enables, and starts the 'musiclab-backend' service now."
  say "  - 'n': Leaves it manual (you start it yourself with 'npm start')."
  if ask_yes "Install and start MusicLab as a background service?"; then
    if install_service "$INIT_SYSTEM"; then
      SERVICE_INSTALLED=1
    fi
  fi
fi

say ""
say "This repository also contains the iOS app source code in MusicLab/."
say "You only need that folder if you plan to build the iPhone app yourself."
say "  - 'y': Deletes MusicLab/ to keep only the backend server files."
say "  - 'n': Keeps everything as-is."
if ask_no "Keep only the backend files (delete MusicLab/)?"; then
  rm -rf "$REPO_ROOT/MusicLab"
  say "Removed iOS app source ($REPO_ROOT/MusicLab)."
fi

# ── Done ──
say ""
say "=================================================================="
say "Setup complete!"
say "  1. Edit backend/.env if you need to set Navidrome or music folder paths."
if [ "$SERVICE_INSTALLED" -eq 1 ]; then
  say "  2. MusicLab is running in the background ($INIT_SYSTEM: musiclab-backend)."
else
  say "  2. Start MusicLab with: cd $BACKEND_DIR && npm start"
fi
say "  3. Open the Web UI in your browser: http://localhost:${PORT}/"
say "=================================================================="
