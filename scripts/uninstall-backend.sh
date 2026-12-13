#!/usr/bin/env bash
set -euo pipefail

# uninstall-backend.sh — cleanly removes MusicLab backend services and files.
# Never deletes your downloaded music library.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"

say() { printf '%s\n' "$*"; }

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

as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  elif command -v doas >/dev/null 2>&1; then
    doas "$@"
  else
    say "Error: admin privileges (sudo or doas) are required to remove system services."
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
  else
    echo "unknown"
  fi
}

remove_service() {
  local init="$1"
  local svc="$2"
  case "$init" in
    systemd)
      if [ -f "/etc/systemd/system/${svc}.service" ]; then
        as_root systemctl disable --now "$svc" 2>/dev/null || true
        as_root rm -f "/etc/systemd/system/${svc}.service"
        as_root systemctl daemon-reload
        say "Removed systemd service: $svc"
      fi
      ;;
    openrc)
      if [ -f "/etc/init.d/${svc}" ]; then
        as_root rc-service "$svc" stop 2>/dev/null || true
        as_root rc-update del "$svc" default 2>/dev/null || true
        as_root rm -f "/etc/init.d/${svc}"
        say "Removed OpenRC service: $svc"
      fi
      ;;
    runit)
      local removed=0
      for link in "/var/service/$svc" "/run/runit/service/$svc"; do
        if [ -L "$link" ] || [ -e "$link" ]; then
          as_root rm -f "$link"
          removed=1
        fi
      done
      if [ -d "/etc/sv/$svc" ]; then
        as_root rm -rf "/etc/sv/$svc"
        removed=1
      fi
      [ "$removed" -eq 1 ] && say "Removed runit service: $svc"
      ;;
  esac
}

say "=================================================================="
say "MusicLab Backend Uninstaller"
say "Note: Your downloaded music files will NOT be touched or deleted."
say "=================================================================="
say ""

INIT_SYSTEM="$(detect_init)"
if [ "$INIT_SYSTEM" != "unknown" ]; then
  say "Step 1: Background Services & Running Processes ($INIT_SYSTEM)"
  say "  - 'y': Stops and removes 'musiclab-backend' and 'wrapper-lite' services,"
  say "         and stops any running wrapper-lite / backend processes."
  say "  - 'n': Leaves background services and running processes alone."
  if ask_yes "Stop and remove MusicLab & wrapper-lite services/processes?"; then
    remove_service "$INIT_SYSTEM" "musiclab-backend"
    remove_service "$INIT_SYSTEM" "wrapper-lite"
    if command -v pkill >/dev/null 2>&1; then
      pkill -f "$BACKEND_DIR/src/server.js" 2>/dev/null || true
      pkill -f "wrapper-lite" 2>/dev/null || true
      pkill -f "$BACKEND_DIR/tools/wrapper-lite" 2>/dev/null || true
    fi
    say "Stopped any running MusicLab and wrapper-lite processes."
  fi
else
  say "Step 1: Running Processes"
  say "  - 'y': Stops any running MusicLab backend or wrapper-lite processes."
  say "  - 'n': Leaves running processes alone."
  if ask_yes "Stop any running MusicLab & wrapper-lite processes?"; then
    if command -v pkill >/dev/null 2>&1; then
      pkill -f "$BACKEND_DIR/src/server.js" 2>/dev/null || true
      pkill -f "wrapper-lite" 2>/dev/null || true
      pkill -f "$BACKEND_DIR/tools/wrapper-lite" 2>/dev/null || true
    fi
    say "Stopped any running MusicLab and wrapper-lite processes."
  fi
fi

say ""
say "Step 2: Downloaded Tools (amdl & wrapper-lite)"
say "  - 'y': Deletes backend/tools/ (amdl and wrapper-lite inside this repo)."
say "  - 'n': Keeps backend/tools/."
if [ -d "$BACKEND_DIR/tools" ] && ask_yes "Remove backend/tools/ (amdl and wrapper-lite)?"; then
  rm -rf "$BACKEND_DIR/tools"
  say "Removed $BACKEND_DIR/tools."
fi

say ""
say "Step 3: Database, User Accounts, Logs & Settings"
say "  - 'y': Deletes backend/data/ (jobs, user accounts, secret token), backend/.env, and logs."
say "  - 'n': Keeps your database, accounts, and .env settings in case you reinstall later."
if ask_no "Delete backend database, user accounts, tokens, and .env?"; then
  rm -rf "$BACKEND_DIR/data" "$BACKEND_DIR/logs" "$BACKEND_DIR/.env"
  say "Removed backend/data/, backend/logs/, and backend/.env."
fi

say ""
say "Step 4: Node Dependencies"
say "  - 'y': Deletes backend/node_modules/."
say "  - 'n': Keeps backend/node_modules/."
if [ -d "$BACKEND_DIR/node_modules" ] && ask_yes "Remove backend/node_modules/?"; then
  rm -rf "$BACKEND_DIR/node_modules"
  say "Removed $BACKEND_DIR/node_modules."
fi

say ""
say "Step 5: Repository Folder ($REPO_ROOT)"
say "  - 'y': Deletes the entire $REPO_ROOT folder from your machine."
say "  - 'n': Keeps the repository folder."
if ask_no "Delete the entire MusicLab folder ($REPO_ROOT)?"; then
  cd "$HOME"
  rm -rf "$REPO_ROOT"
  say "Removed $REPO_ROOT."
fi

say ""
say "Uninstall finished. Your music library was not modified."
