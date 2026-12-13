#!/usr/bin/env bash
set -euo pipefail

# setup-backend.sh — one-stop backend setup.
# Installs dependencies, configures the amdl location, and creates the bearer token.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
ENV_FILE="$BACKEND_DIR/.env"
AMDL_REPO="https://github.com/zhaarey/apple-music-alac-atmos-downloader.git"
DEFAULT_AMDL_DIR="$HOME/apple-music-downloader"

say() { printf '%s\n' "$*"; }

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

for candidate in "${AMDL_CWD:-}" "$(get_env AMDL_CWD)" "$DEFAULT_AMDL_DIR"; do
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
      say ""
      say "Note: the amdl binary was not found. Download the prebuilt release for your"
      say "architecture from $AMDL_REPO/releases and place it at $AMDL_DIR/amdl."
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

PORT="$(get_env PORT)"
PORT="${PORT:-3000}"

say ""
say "Backend setup complete."
say "  1. Edit backend/.env (Navidrome, wrapper-lite, music folder, destinations)."
say "  2. Start it with: cd backend && npm start"
say "  3. Open the Web UI at: http://localhost:${PORT}/"
