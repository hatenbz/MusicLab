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
  local svc_name="$2"
  local svc_desc="$3"
  local svc_cwd="$4"
  local svc_exec="$5"
  local run_user run_group
  run_user="${SUDO_USER:-${DOAS_USER:-$(id -un)}}"
  run_group="$(id -gn "$run_user")"

  case "$init" in
    systemd)
      as_root tee "/etc/systemd/system/${svc_name}.service" >/dev/null <<EOF
[Unit]
Description=$svc_desc
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$run_user
Group=$run_group
WorkingDirectory=$svc_cwd
ExecStart=$svc_exec
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF
      as_root systemctl daemon-reload
      as_root systemctl enable --now "$svc_name"
      say "Installed and started systemd service: $svc_name"
      ;;
    openrc)
      local cmd_bin cmd_args
      cmd_bin="${svc_exec%% *}"
      cmd_args="${svc_exec#* }"
      [ "$cmd_args" = "$cmd_bin" ] && cmd_args=""
      as_root tee "/etc/init.d/${svc_name}" >/dev/null <<EOF
#!/sbin/openrc-run
name="$svc_name"
description="$svc_desc"
command="$cmd_bin"
command_args="$cmd_args"
command_user="$run_user:$run_group"
directory="$svc_cwd"
command_background=true
pidfile="/run/\${RC_SVCNAME}.pid"

depend() {
  need net
}
EOF
      as_root chmod +x "/etc/init.d/${svc_name}"
      as_root rc-update add "$svc_name" default
      as_root rc-service "$svc_name" restart
      say "Installed and started OpenRC service: $svc_name"
      ;;
    runit)
      local sv_dir="/etc/sv/${svc_name}"
      local service_dir="/var/service"
      [ -d /run/runit/service ] && [ ! -d /var/service ] && service_dir="/run/runit/service"
      as_root mkdir -p "$sv_dir"
      as_root tee "$sv_dir/run" >/dev/null <<EOF
#!/bin/sh
cd "$svc_cwd" || exit 1
exec chpst -u "$run_user:$run_group" $svc_exec 2>&1
EOF
      as_root chmod +x "$sv_dir/run"
      as_root ln -sf "$sv_dir" "$service_dir/${svc_name}"
      say "Installed and enabled runit service: $svc_name"
      ;;
    *)
      say "Automatic service setup is not supported for '$init'."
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

CURRENT_MUSIC_FOLDER="$(get_env MUSIC_FOLDER)"
CURRENT_MUSIC_FOLDER="${CURRENT_MUSIC_FOLDER:-/mnt/media/Music}"
say ""
say "Choose the folder on this computer where downloaded music will be saved."
printf 'Music download folder [%s]: ' "$CURRENT_MUSIC_FOLDER"
read -r MUSIC_DIR_INPUT || true
MUSIC_DIR="${MUSIC_DIR_INPUT:-$CURRENT_MUSIC_FOLDER}"
MUSIC_DIR="${MUSIC_DIR/#\~/$HOME}"
case "$MUSIC_DIR" in
  /*) ;;
  *) MUSIC_DIR="$BACKEND_DIR/$MUSIC_DIR" ;;
esac
mkdir -p "$MUSIC_DIR" 2>/dev/null || say "Note: could not create $MUSIC_DIR yet (you can create it or check permissions later)."
set_env MUSIC_FOLDER "$MUSIC_DIR"
say "Saved music folder to backend/.env ($MUSIC_DIR)."

if [ -f "$AMDL_DIR/config.yaml" ]; then
  node --input-type=module -e "
    import { readFileSync, writeFileSync } from 'fs';
    import { applyDestination } from './src/amdlConfig.js';
    const [cfgPath, destPath] = process.argv.slice(1);
    const updated = applyDestination(readFileSync(cfgPath, 'utf8'), destPath);
    writeFileSync(cfgPath, updated, 'utf8');
  " "$AMDL_DIR/config.yaml" "$MUSIC_DIR"

  say ""
  say "amdl downloads lossless audio by default. Enabling FLAC conversion converts"
  say "Apple ALAC (.m4a) files into standard lossless .flac files."
  say "  - 'y': Saves lossless music as .flac files."
  say "  - 'n': Keeps Apple's original lossless .m4a (ALAC) files."
  FLAC_VAL="false"
  if ask_yes "Convert lossless downloads to FLAC?"; then
    FLAC_VAL="true"
  fi

  say ""
  say "MusicLab can also download song lyrics alongside your music."
  say "  - 'y': Embeds lyrics into the audio files and saves .lrc lyric files."
  say "  - 'n': Downloads music only without lyrics."
  LRC_VAL="false"
  if ask_yes "Download lyrics alongside your music?"; then
    LRC_VAL="true"
  fi

  node --input-type=module -e "
    import { readFileSync, writeFileSync } from 'fs';
    const [cfgPath, flacVal, lrcVal] = process.argv.slice(1);
    const updates = new Map([
      ['flac-conversion', flacVal],
      ['embed-lrc', lrcVal],
      ['save-lrc-file', lrcVal],
    ]);
    const seen = new Set();
    const lines = readFileSync(cfgPath, 'utf8').split('\n').map((line) => {
      const m = line.match(/^(\s*)([a-z0-9-]+):(.*)$/);
      if (m && updates.has(m[2])) {
        seen.add(m[2]);
        const hash = m[3].indexOf('#');
        const comment = hash >= 0 ? '   ' + m[3].slice(hash) : '';
        return m[1] + m[2] + ': ' + updates.get(m[2]) + comment;
      }
      return line;
    });
    for (const [k, v] of updates) {
      if (!seen.has(k)) lines.push(k + ': ' + v);
    }
    writeFileSync(cfgPath, lines.join('\n'), 'utf8');
  " "$AMDL_DIR/config.yaml" "$FLAC_VAL" "$LRC_VAL"
  say "Updated $AMDL_DIR/config.yaml (folder: $MUSIC_DIR, flac-conversion: $FLAC_VAL, lyrics: $LRC_VAL)."
fi

# ── Step 3: wrapper-lite ──
step "Step 3/6: Apple Music Login Helper (wrapper-lite)"
say "wrapper-lite is a helper service that logs into your Apple Music account"
say "and unlocks songs so amdl can download them (runs locally on port 12340)."

WRAPPER_RUNNING=0
WRAPPER_BIN=""
if command -v curl >/dev/null 2>&1 && curl -fsS http://127.0.0.1:12340/status >/dev/null 2>&1; then
  WRAPPER_RUNNING=1
  say "wrapper-lite is already running on http://127.0.0.1:12340."
fi

if [ "$WRAPPER_RUNNING" -eq 0 ]; then
  for candidate in \
    "$DEFAULT_WRAPPER_DIR/wrapper-lite-rootless" \
    "$DEFAULT_WRAPPER_DIR/wrapper-lite-qemu" \
    "$DEFAULT_WRAPPER_DIR/wrapper-lite" \
    "$HOME/wrapper-lite/wrapper-lite-rootless" \
    "$HOME/wrapper-lite/wrapper-lite" \
    "$AMDL_DIR/wrapper-lite-rootless" \
    "$AMDL_DIR/wrapper-lite"; do
    if [ -f "$candidate" ] && [ -x "$candidate" ]; then
      WRAPPER_BIN="$candidate"
      break
    fi
  done

  say "  - 'y': Downloads the latest wrapper-lite build (via nightly.link) into"
  say "         $DEFAULT_WRAPPER_DIR and signs into your Apple Music account."
  say "  - 'n': Skips this step (you can set up wrapper-lite yourself later)."
  if ask_yes "Set up and sign into wrapper-lite now?"; then
    if [ -z "$WRAPPER_BIN" ] && command -v curl >/dev/null 2>&1; then
      say "Downloading latest wrapper-lite CI build from SyngUp/wrapper (lite branch)..."
      ARCH="$(uname -m)"
      case "$ARCH" in
        x86_64|amd64) ARTIFACT_NAME="wrapper-lite-linux-x86_64" ;;
        aarch64|arm64) ARTIFACT_NAME="wrapper-lite-qemu-linux-aarch64" ;;
        *) ARTIFACT_NAME="" ;;
      esac
      RUN_ID=""
      if [ -n "$ARTIFACT_NAME" ]; then
        RUN_ID="$(curl -fsSL "https://api.github.com/repos/SyngUp/wrapper/actions/runs?branch=lite&status=success&per_page=1" \
          | node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync(0,'utf8'));console.log(d.workflow_runs?.[0]?.id||'');" 2>/dev/null || true)"
      fi
      if [ -n "$RUN_ID" ]; then
        mkdir -p "$DEFAULT_WRAPPER_DIR"
        ZIP_PATH="$DEFAULT_WRAPPER_DIR/${ARTIFACT_NAME}.zip"
        if curl -fsSL "https://nightly.link/SyngUp/wrapper/actions/runs/${RUN_ID}/${ARTIFACT_NAME}.zip" -o "$ZIP_PATH"; then
          if command -v unzip >/dev/null 2>&1; then
            unzip -o -q "$ZIP_PATH" -d "$DEFAULT_WRAPPER_DIR"
          elif command -v python3 >/dev/null 2>&1; then
            python3 -m zipfile -e "$ZIP_PATH" "$DEFAULT_WRAPPER_DIR"
          else
            say "Error: 'unzip' or 'python3' is needed to extract $ZIP_PATH."
          fi
          rm -f "$ZIP_PATH"
          for bin_name in wrapper-lite-rootless wrapper-lite-qemu wrapper-lite; do
            if [ -f "$DEFAULT_WRAPPER_DIR/$bin_name" ]; then
              chmod +x "$DEFAULT_WRAPPER_DIR/$bin_name"
              [ -z "$WRAPPER_BIN" ] && WRAPPER_BIN="$DEFAULT_WRAPPER_DIR/$bin_name"
            fi
          done
          [ -f "$DEFAULT_WRAPPER_DIR/rootfs/system/bin/lite" ] && chmod +x "$DEFAULT_WRAPPER_DIR/rootfs/system/bin/lite"
          [ -f "$DEFAULT_WRAPPER_DIR/rootfs/system/bin/linker64" ] && chmod +x "$DEFAULT_WRAPPER_DIR/rootfs/system/bin/linker64"
          [ -n "$WRAPPER_BIN" ] && say "Downloaded wrapper-lite to $WRAPPER_BIN."
        fi
      fi
    fi

    if [ -z "$WRAPPER_BIN" ]; then
      say "Could not auto-download wrapper-lite."
      printf 'Enter the path to your wrapper-lite file (or press Enter to skip): '
      read -r WRAPPER_INPUT || true
      WRAPPER_INPUT="${WRAPPER_INPUT/#\~/$HOME}"
      if [ -d "$WRAPPER_INPUT" ]; then
        for bin_name in wrapper-lite-rootless wrapper-lite-qemu wrapper-lite; do
          if [ -f "$WRAPPER_INPUT/$bin_name" ]; then
            WRAPPER_INPUT="$WRAPPER_INPUT/$bin_name"
            break
          fi
        done
      fi
      if [ -f "$WRAPPER_INPUT" ]; then
        chmod +x "$WRAPPER_INPUT"
        WRAPPER_BIN="$WRAPPER_INPUT"
      elif [ -n "$WRAPPER_INPUT" ]; then
        say "Could not find a wrapper-lite executable file at: $WRAPPER_INPUT"
      fi
    fi

    if [ -n "$WRAPPER_BIN" ]; then
      WRAPPER_DIR="$(dirname "$WRAPPER_BIN")"
      [ -d "$WRAPPER_DIR/rootfs" ] && mkdir -p "$WRAPPER_DIR/rootfs/data"
      say "Sign in with your Apple ID and password (cached locally by wrapper-lite for decryption)."
      printf 'Apple ID email (or press Enter to skip login for now): '
      read -r APPLE_ID || true
      if [ -n "$APPLE_ID" ]; then
        printf 'Apple ID password (input hidden): '
        read -rs APPLE_PASS || true
        printf '\n'
        if [ -n "$APPLE_PASS" ]; then
          if [[ "$(basename "$WRAPPER_BIN")" == "wrapper-lite-rootless" ]]; then
            (cd "$WRAPPER_DIR" && "$WRAPPER_BIN" --login "${APPLE_ID}:${APPLE_PASS}" --base-dir /data) || true
          else
            (cd "$WRAPPER_DIR" && "$WRAPPER_BIN" --login "${APPLE_ID}:${APPLE_PASS}") || true
          fi
        else
          say "Password was empty; skipped login."
        fi
      fi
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
WRAPPER_SERVICE_INSTALLED=0
NODE_BIN="$(command -v node)"
if [ "$INIT_SYSTEM" != "unknown" ]; then
  say "Detected init system: $INIT_SYSTEM"
  say "A background service keeps MusicLab running automatically after reboots"
  say "or closing this terminal (requires your admin password via sudo/doas)."
  say "  - 'y': Installs, enables, and starts the 'musiclab-backend' service now."
  say "  - 'n': Leaves it manual (you start it yourself with 'npm start')."
  if ask_yes "Install and start MusicLab as a background service?"; then
    if install_service "$INIT_SYSTEM" "musiclab-backend" "MusicLab Backend" "$BACKEND_DIR" "$NODE_BIN $BACKEND_DIR/src/server.js"; then
      SERVICE_INSTALLED=1
    fi
    if [ -n "$WRAPPER_BIN" ] && [ "$WRAPPER_RUNNING" -eq 0 ]; then
      WRAPPER_DIR="$(dirname "$WRAPPER_BIN")"
      WRAPPER_EXEC="$WRAPPER_BIN --host 127.0.0.1 --port 12340"
      if [[ "$(basename "$WRAPPER_BIN")" == "wrapper-lite-rootless" ]]; then
        WRAPPER_EXEC="$WRAPPER_BIN --base-dir /data --host 127.0.0.1 --port 12340"
      fi
      if ask_yes "Also install and start wrapper-lite as a background service?"; then
        if install_service "$INIT_SYSTEM" "wrapper-lite" "wrapper-lite Apple Music Helper" "$WRAPPER_DIR" "$WRAPPER_EXEC"; then
          WRAPPER_SERVICE_INSTALLED=1
        fi
      fi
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
