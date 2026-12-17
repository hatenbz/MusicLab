#!/usr/bin/env python3
"""
update_metadata.py - Update Info.plist and SideStore source JSON for a release.
"""

import argparse
import datetime
import json
import os
import plistlib
import sys

def parse_args():
    parser = argparse.ArgumentParser(description="Update version metadata and SideStore source manifest.")
    parser.add_argument("version", help="Semantic version string (e.g. 1.0.1)")
    parser.add_argument("--ipa-size", type=int, required=True, help="Byte size of the packaged IPA file")
    parser.add_argument("--notes", default="", help="Release notes or changelog description")
    parser.add_argument("--repo-root", default=".", help="Root directory of the repository")
    parser.add_argument("--build-number", type=int, default=None, help="Explicit build number (CFBundleVersion)")
    parser.add_argument("--date", default=None, help="Release date in YYYY-MM-DD (defaults to today)")
    parser.add_argument("--skip-plist", action="store_true", help="Do not modify Info.plist")
    parser.add_argument("--skip-source", action="store_true", help="Do not modify the SideStore source JSON")
    return parser.parse_args()

def update_info_plist(plist_path, version, explicit_build=None):
    if not os.path.exists(plist_path):
        raise FileNotFoundError(f"Info.plist not found at {plist_path}")
    
    with open(plist_path, "rb") as f:
        plist = plistlib.load(f)
    
    plist["CFBundleShortVersionString"] = version
    
    current_build = 0
    try:
        current_build = int(plist.get("CFBundleVersion", "0"))
    except ValueError:
        pass
    
    new_build = explicit_build if explicit_build is not None else (current_build + 1)
    plist["CFBundleVersion"] = str(new_build)
    
    # Ensure bundle identifier is preserved
    if "CFBundleIdentifier" not in plist:
        plist["CFBundleIdentifier"] = "com.nbz.MusicLab"
        
    with open(plist_path, "wb") as f:
        plistlib.dump(plist, f)
        
    print(f"✓ Updated {plist_path} -> CFBundleShortVersionString: {version}, CFBundleVersion: {new_build}")
    return new_build

def update_source_json(source_path, version, ipa_size, notes, date_str, docs_path=None):
    if not os.path.exists(source_path):
        raise FileNotFoundError(f"Source JSON not found at {source_path}")
        
    with open(source_path, "r", encoding="utf-8") as f:
        data = json.load(f)
        
    apps = data.get("apps", [])
    if not apps:
        raise ValueError(f"No apps found in {source_path}")
        
    app = apps[0]
    expected_bundle_id = "com.nbz.MusicLab"
    if app.get("bundleIdentifier") != expected_bundle_id:
        raise ValueError(f"Unexpected bundle identifier {app.get('bundleIdentifier')}, expected {expected_bundle_id}")
        
    versions = app.get("versions", [])
    
    # Filter out if this exact version already exists (idempotency)
    filtered_versions = [v for v in versions if v.get("version") != version]
    
    download_url = f"https://github.com/ihatenosebleedz/MusicLab/releases/download/v{version}/MusicLab.ipa"
    release_notes = notes.strip() if notes.strip() else f"Release v{version} update."
    
    new_version_entry = {
        "version": version,
        "date": date_str,
        "localizedDescription": release_notes,
        "downloadURL": download_url,
        "size": ipa_size,
        "minOSVersion": "26.0"
    }
    
    # Prepend newer version so latest is always at index 0
    filtered_versions.insert(0, new_version_entry)
    app["versions"] = filtered_versions
    
    # Update top-level convenience properties (for legacy AltStore compatibility)
    app["version"] = version
    app["versionDate"] = date_str
    app["versionDescription"] = release_notes
    app["downloadURL"] = download_url
    app["size"] = ipa_size
    
    # Write back formatted JSON
    with open(source_path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
        
    print(f"✓ Updated {source_path} with version {version} (size: {ipa_size} bytes)")
    
    if docs_path:
        with open(docs_path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
        print(f"✓ Mirrored update to {docs_path}")

def main():
    args = parse_args()
    version = args.version.lstrip("v")
    repo_root = os.path.abspath(args.repo_root)
    plist_path = os.path.join(repo_root, "MusicLab", "Resources", "Info.plist")
    widget_plist_path = os.path.join(repo_root, "MusicLab", "Resources", "MusicLabWidgets-Info.plist")
    source_path = os.path.join(repo_root, "community-source.json")
    docs_path = os.path.join(repo_root, "docs", "community-source.json")
    
    date_str = args.date or datetime.date.today().isoformat()
    
    if not args.skip_plist:
        new_build = update_info_plist(plist_path, version, args.build_number)
        # App extension versions must match the containing app or iOS may
        # refuse to load the extension.
        if os.path.exists(widget_plist_path):
            update_info_plist(widget_plist_path, version, new_build)
    if not args.skip_source:
        update_source_json(source_path, version, args.ipa_size, args.notes, date_str, docs_path)
    
if __name__ == "__main__":
    main()
