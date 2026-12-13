#!/usr/bin/env bash
set -euo pipefail

# setup-backend.sh — one-stop backend setup.
# Installs dependencies, configures the amdl location, and creates the bearer token.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
TOOLS_DIR="$BACKEND_DIR/tools"
ENV_FILE="$BACKEND_DIR/.env"
AMDL_REPO="https://github.com/zhaarey/apple-music-alac-atmos-downloader.git"
WRAPPER_REPO="https://github.com/WorldObservationLog/wrapper.git"
DEFAULT_AMDL_DIR="$TOOLS_DIR/apple-music-downloader"
DEFAULT_WRAPPER_DIR="$TOOLS_DIR/wrapper-lite"

say() { printf '%s\n' "$*"; }

say "=================================================================="
say "DISCLAIMER: Use MusicLab, amdl, and wrapper-lite at your own risk."
say "You must know what you are doing and are responsible for your own"
say "Apple Music account, server security, and compliance with local laws."
say "=================================================================="
say ""

ask_yes() {
  local reply=""
  printf '%s [Y/n] ' "$1"
  read -r reply || true
  [ -z "$reply" ] || [[ "$reply" =~ ^[Yy] ]]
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
  [ -d "$1" ] && { [ -x "$1/amdl" ] || [ -f "$1/amdl" ]; }
}

command -v node >/dev/null 2>&1 || { say "Error: Node.js >= 22 is required."; exit 1; }
command -v npm >/dev/null 2>&1 || { say "Error: npm is required."; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  say "Error: Node.js >= 22 is required (found $(node -v))."
  exit 1
fi

cd "$BACKEND_DIR"
if [ ! -f "$ENV_FILE" ]; then
  cp .env.example .env
  say "Created backend/.env from .env.example."
fi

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
  say "amdl was not found in $DEFAULT_AMDL_DIR."
  if command -v git >/dev/null 2>&1 && ask_yes "Clone amdl into $DEFAULT_AMDL_DIR now?"; then
    git clone "$AMDL_REPO" "$DEFAULT_AMDL_DIR"
    AMDL_DIR="$DEFAULT_AMDL_DIR"
    if ! has_amdl "$AMDL_DIR"; then
      say "Attempting to download prebuilt amdl binary..."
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
      if ! has_amdl "$AMDL_DIR"; then
        say ""
        say "Note: the amdl binary was not found. Download the prebuilt release for your"
        say "architecture from https://github.com/zhaarey/apple-music-alac-atmos-downloader/releases and place it at $AMDL_DIR/amdl."
      else
        say "Downloaded prebuilt amdl binary to $AMDL_DIR/amdl."
      fi
    fi
  else
    while true; do
      printf 'Enter the full path to your amdl folder or binary: '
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
      say "No amdl folder/binary found at: ${AMDL_PATH:-<empty>}"
    done
  fi
fi

set_env AMDL_CWD "$AMDL_DIR"
set_env AMDL_BIN "$AMDL_BIN"
say "Using amdl: $AMDL_DIR (bin: $AMDL_BIN)"

if [ ! -f "$AMDL_DIR/config.yaml" ] && [ -f "$AMDL_DIR/config.yaml.example" ]; then
  cp "$AMDL_DIR/config.yaml.example" "$AMDL_DIR/config.yaml"
  say "Created $AMDL_DIR/config.yaml from config.yaml.example."
fi

if ask_yes "Set up/authenticate wrapper-lite (rootless Apple ID/DRM helper on 127.0.0.1:12340)?"; then
  WRAPPER_BIN=""
  for candidate in "$DEFAULT_WRAPPER_DIR/wrapper-lite" "$HOME/wrapper-lite/wrapper-lite" "$AMDL_DIR/wrapper-lite" "$(command -v wrapper-lite 2>/dev/null || true)"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      WRAPPER_BIN="$candidate"
      break
    fi
  done
  if [ -z "$WRAPPER_BIN" ] && [ ! -d "$DEFAULT_WRAPPER_DIR" ] && command -v git >/dev/null 2>&1; then
    if ask_yes "Clone wrapper-lite (WorldObservationLog/wrapper, lite branch) into $DEFAULT_WRAPPER_DIR?"; then
      mkdir -p "$TOOLS_DIR"
      git clone -b lite "$WRAPPER_REPO" "$DEFAULT_WRAPPER_DIR"
      say "Cloned wrapper-lite into $DEFAULT_WRAPPER_DIR."
      [ -x "$DEFAULT_WRAPPER_DIR/wrapper-lite" ] && WRAPPER_BIN="$DEFAULT_WRAPPER_DIR/wrapper-lite"
    fi
  fi
  if [ -z "$WRAPPER_BIN" ]; then
    printf 'Enter the path to your wrapper-lite binary (or leave blank to skip): '
    read -r WRAPPER_INPUT || true
    WRAPPER_INPUT="${WRAPPER_INPUT/#\~/$HOME}"
    [ -x "$WRAPPER_INPUT" ] && WRAPPER_BIN="$WRAPPER_INPUT"
  fi
  if [ -n "$WRAPPER_BIN" ]; then
    say "Launching wrapper-lite (sign in with your Apple ID & password, then Ctrl+C if needed)..."
    (cd "$(dirname "$WRAPPER_BIN")" && "$WRAPPER_BIN") || true
  else
    say "Skipped wrapper-lite (binary not found). You can start it later on 127.0.0.1:12340."
  fi
fi

say "Installing backend dependencies..."
npm install --no-fund --no-audit

TOKEN_FILE="$(get_env TOKEN_FILE)"
TOKEN_FILE="${TOKEN_FILE:-./data/token.secret}"
case "$TOKEN_FILE" in
  /*) ;;
  *) TOKEN_FILE="$BACKEND_DIR/${TOKEN_FILE#./}" ;;
esac

if [ ! -f "$TOKEN_FILE" ]; then
  say "Generating bearer token..."
  npm run generate-token
else
  say "Existing bearer token preserved ($TOKEN_FILE)."
fi

say ""
say "User accounts are stored locally in backend/data/jobs.db with scrypt-hashed (encrypted) passwords."
printf 'Create any MusicLab user accounts now? [y/N] '
read -r CREATE_USERS || true
if [[ "${CREATE_USERS:-}" =~ ^[Yy] ]]; then
  while true; do
    printf 'Username (leave blank when done): '
    read -r NEW_USER || true
    [ -z "$NEW_USER" ] && break
    printf 'Password for %s: ' "$NEW_USER"
    read -rs NEW_PASS || true
    printf '\n'
    if [ -z "$NEW_PASS" ]; then
      say "Password cannot be empty; skipping $NEW_USER."
      continue
    fi
    printf 'Make %s an admin? [y/N] ' "$NEW_USER"
    read -r IS_ADMIN || true
    ROLE="user"
    [[ "${IS_ADMIN:-}" =~ ^[Yy] ]] && ROLE="admin"
    node --input-type=module -e "
      import { randomUUID } from 'crypto';
      import { hashPassword } from './src/passwords.js';
      import { upsertUser } from './src/db.js';
      const username = process.argv[1];
      const password = process.argv[2];
      const role = process.argv[3];
      upsertUser({ id: randomUUID(), username, displayName: username, passwordHash: hashPassword(password), role });
    " "$NEW_USER" "$NEW_PASS" "$ROLE"
    say "Created user '$NEW_USER' ($ROLE)."
  done
fi

PORT="$(get_env PORT)"
PORT="${PORT:-3000}"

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

as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  elif command -v doas >/dev/null 2>&1; then
    doas "$@"
  else
    say "Error: root privileges (sudo or doas) are required to install the service."
    return 1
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
      say "Automatic service setup is not supported for init '$init'. Start manually with: cd backend && npm start"
      return 1
      ;;
  esac
}

INIT_SYSTEM="$(detect_init)"
SERVICE_INSTALLED=0
if [ "$INIT_SYSTEM" != "unknown" ]; then
  if ask_yes "Detected $INIT_SYSTEM. Install and start musiclab-backend as a service?"; then
    if install_service "$INIT_SYSTEM"; then
      SERVICE_INSTALLED=1
    fi
  fi
fi

printf 'Keep only the backend files (remove iOS app source in MusicLab/)? [y/N] '
read -r KEEP_BACKEND_ONLY || true
if [[ "${KEEP_BACKEND_ONLY:-}" =~ ^[Yy] ]]; then
  rm -rf "$REPO_ROOT/MusicLab"
  say "Removed iOS app source ($REPO_ROOT/MusicLab)."
fi

say ""
say "Backend setup complete."
say "  1. Edit backend/.env (Navidrome, wrapper-lite, music folder, destinations)."
if [ "$SERVICE_INSTALLED" -eq 1 ]; then
  say "  2. Service 'musiclab-backend' is running ($INIT_SYSTEM)."
else
  say "  2. Start it with: cd backend && npm start"
fi
say "  3. Open the Web UI at: http://localhost:${PORT}/"
