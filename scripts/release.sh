#!/usr/bin/env bash
set -euo pipefail

# scripts/release.sh - Build IPA, update version metadata & SideStore source JSON, and publish release.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

usage() {
  cat <<EOF
Usage: $(basename "$0") <version> [options]

Arguments:
  <version>             Target version number (e.g. 1.0.1 or v1.0.1)

Options:
  -m, --notes <text>    Release notes text
  -f, --notes-file <file> Read release notes from file
  --skip-build          Skip rebuilding the IPA (use existing Builds/MusicLab.ipa)
  --dry-run             Run metadata updates and builds without git commit, tag, or push
  -h, --help            Show this help message

Example:
  ./scripts/release.sh 1.0.1 -m "Bug fixes and performance improvements"
EOF
  exit 1
}

VERSION=""
NOTES=""
SKIP_BUILD=false
DRY_RUN=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      ;;
    -m|--notes)
      NOTES="$2"
      shift 2
      ;;
    -f|--notes-file)
      NOTES="$(cat "$2")"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=true
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -*)
      echo "Error: Unknown option $1"
      usage
      ;;
    *)
      if [[ -z "$VERSION" ]]; then
        VERSION="${1#v}" # strip leading 'v' if present
        shift
      else
        echo "Error: Unexpected argument $1"
        usage
      fi
      ;;
  esac
done

if [[ -z "$VERSION" ]]; then
  echo "Error: Version argument is required."
  usage
fi

if [[ -z "$NOTES" ]]; then
  NOTES="MusicLab v${VERSION} release update."
fi

# Login shells like fish do not read ~/.bashrc, so Swift installed under
# ~/.local/share/swift may not be on PATH. Add it if it is missing.
if ! command -v swift &>/dev/null; then
  for swift_bin in "$HOME"/.local/share/swift/*/usr/bin; do
    if [[ -x "$swift_bin/swift" ]]; then
      export PATH="$swift_bin:$PATH"
      break
    fi
  done
fi

# xtool ships the libxml2 that the system Swift toolchain lacks on some distros.
# Drop any inherited LD_LIBRARY_PATH so git/gh keep using system libraries, and
# pass it only to the xtool build (xtool's bundled libcurl breaks git).
unset LD_LIBRARY_PATH
XT_LIB="$HOME/.local/share/xtool/squashfs-root/usr/lib"
xtool_build() {
  if [[ -d "$XT_LIB" ]]; then
    LD_LIBRARY_PATH="$XT_LIB${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" xtool dev build
  else
    xtool dev build
  fi
}

# Verify prerequisites
for cmd in git gh zip stat python3; do
  if ! command -v "$cmd" &>/dev/null; then
    echo "Error: Required command '$cmd' is not installed or not in PATH."
    exit 1
  fi
done

if ! $SKIP_BUILD; then
  if ! command -v xtool &>/dev/null; then
    echo "Error: 'xtool' is required to build the iOS app. Please install xtool or pass --skip-build."
    exit 1
  fi
  if ! command -v swift &>/dev/null; then
    echo "Error: 'swift' is required to build the iOS app. Install the Swift toolchain or pass --skip-build."
    exit 1
  fi
fi

echo "======================================================"
echo " Preparing MusicLab Release v${VERSION}"
echo "======================================================"

# Step 1: Build the App and Package IPA
mkdir -p "$REPO_ROOT/Builds"
IPA_PATH="$REPO_ROOT/Builds/MusicLab.ipa"

if ! $SKIP_BUILD; then
  echo "→ Stamping app version into Info.plist..."
  python3 "$REPO_ROOT/scripts/update_metadata.py" "$VERSION" \
    --ipa-size 0 \
    --skip-source \
    --repo-root "$REPO_ROOT"

  echo "→ Building app bundle using xtool..."
  cd "$REPO_ROOT/MusicLab"
  xtool_build
  
  if [[ ! -d "xtool/MusicLab.app" ]]; then
    echo "Error: Expected xtool/MusicLab.app was not produced by xtool dev build."
    exit 1
  fi

  echo "→ Generating App Intents metadata..."
  python3 "$REPO_ROOT/scripts/generate_app_intents_metadata.py" \
    --build-root "$REPO_ROOT/MusicLab/.build/out/Intermediates.noindex/MusicLab.build" \
    --app-bundle "$REPO_ROOT/MusicLab/xtool/MusicLab.app"
  
  echo "→ Packaging unsigned IPA..."
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  
  mkdir -p "$TMP_DIR/Payload"
  cp -R xtool/MusicLab.app "$TMP_DIR/Payload/"
  (cd "$TMP_DIR" && zip -qr MusicLab.ipa Payload)
  
  cp "$TMP_DIR/MusicLab.ipa" "$IPA_PATH"
  cp "$TMP_DIR/MusicLab.ipa" "$REPO_ROOT/MusicLab/MusicLab.ipa"
  echo "✓ IPA successfully packaged at $IPA_PATH"
else
  echo "→ Skipping build: Using existing $IPA_PATH"
  if [[ ! -f "$IPA_PATH" ]]; then
    echo "Error: $IPA_PATH does not exist. Cannot skip build."
    exit 1
  fi
fi

# Step 2: Compute IPA file size
IPA_SIZE="$(stat -c%s "$IPA_PATH")"
echo "✓ IPA Size: $IPA_SIZE bytes"

# Step 3: Update community-source.json (Info.plist was stamped before the build)
echo "→ Updating community-source.json..."
python3 "$REPO_ROOT/scripts/update_metadata.py" "$VERSION" \
  --ipa-size "$IPA_SIZE" \
  --skip-plist \
  --notes "$NOTES" \
  --repo-root "$REPO_ROOT"

if $DRY_RUN; then
  echo ""
  echo "------------------------------------------------------"
  echo " [DRY RUN] Release v${VERSION} completed locally."
  echo " Files modified:"
  echo "   - MusicLab/Resources/Info.plist"
  echo "   - MusicLab/Resources/MusicLabWidgets-Info.plist"
  echo "   - community-source.json"
  echo "   - docs/community-source.json"
  echo "   - Builds/MusicLab.ipa"
  echo " No git commit, tag, or remote push was performed."
  echo "------------------------------------------------------"
  exit 0
fi

# Step 4: Keep the backend version in sync (it is served by GET /health)
echo "→ Syncing backend package version..."
python3 - "$REPO_ROOT/backend" "$VERSION" <<'PY'
import json
import sys
from pathlib import Path

root, version = Path(sys.argv[1]), sys.argv[2]
for name in ("package.json", "package-lock.json"):
    path = root / name
    data = json.loads(path.read_text())
    data["version"] = version
    if name == "package-lock.json":
        data.setdefault("packages", {}).setdefault("", {})["version"] = version
    path.write_text(json.dumps(data, indent=2) + "\n")
PY

# Step 5: Commit and tag in git
cd "$REPO_ROOT"
echo "→ Committing release changes..."
git add MusicLab/Resources/Info.plist MusicLab/Resources/MusicLabWidgets-Info.plist \
  community-source.json docs/community-source.json \
  backend/package.json backend/package-lock.json
git commit -m "chore(release): v${VERSION}"
git tag -a "v${VERSION}" -m "MusicLab v${VERSION}"

# Step 6: Push git commit and tag
echo "→ Pushing commits and tags to origin..."
git push origin master
git push origin "v${VERSION}"

# Step 7: Create GitHub Release and upload IPA
echo "→ Publishing GitHub Release v${VERSION}..."
gh release create "v${VERSION}" "$IPA_PATH#MusicLab.ipa" \
  --title "MusicLab v${VERSION}" \
  --notes "$NOTES"

echo ""
echo "======================================================"
echo " 🎉 Successfully published MusicLab v${VERSION}!"
echo " SideStore Source URL: https://raw.githubusercontent.com/ihatenosebleedz/MusicLab/master/community-source.json"
echo " Direct 1-Tap SideStore link: sidestore://source?url=https://raw.githubusercontent.com/ihatenosebleedz/MusicLab/master/community-source.json"
echo " SideStore will now detect v${VERSION} as an update for existing users."
echo "======================================================"
