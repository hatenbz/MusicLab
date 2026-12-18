# MusicLab

Import Apple Music tracks, albums, and playlists into a Navidrome library.

> [!WARNING]
> MusicLab uses third-party tools to download and decrypt Apple Music content. This may violate Apple's Terms of Service and copyright or anti-circumvention laws in your jurisdiction. Apple may restrict or terminate your account. You are responsible for how you use this software.

<p align="center">
  <img src="docs/assets/AppIcon-Rounded.png" width="128" height="128" alt="MusicLab App Icon">
</p>

<p align="center">
  <a href="#2-install-the-ios-app"><img src="https://img.shields.io/badge/iOS-26.0%2B-FA2D4B?logo=apple" alt="iOS 26+"></a>
  <a href="#1-set-up-the-backend"><img src="https://img.shields.io/badge/Backend-Node.js_22%2B-339933?logo=node.js" alt="Node.js 22+"></a>
  <a href="#1-set-up-the-backend"><img src="https://img.shields.io/badge/Server-Navidrome_Ready-00A4DC?logo=airplay" alt="Navidrome"></a>
  <a href="#roadmap"><img src="https://img.shields.io/badge/Roadmap-Todoist-E44332?logo=todoist&logoColor=white" alt="Roadmap"></a>
</p>

<p align="center">
  <img src="docs/assets/demo.gif" width="300" alt="MusicLab Demo">
</p>

## Overview

MusicLab consists of an iOS app and a Node.js backend.

The iOS app handles browsing, imports, and download monitoring. The backend processes imports and writes the resulting files to a configured music library.

Apple Music links can be shared directly with MusicLab through an iOS Shortcut.

## Roadmap

What I'm working on next — synced from Todoist automatically. Edit the Todoist project to change this list.

<!-- roadmap:start -->
<!-- Auto-generated from Todoist by scripts/sync-roadmap.mjs — do not edit manually. -->

_No open items._
<!-- roadmap:end -->

## Requirements

- Linux server
- Node.js 22+
- [Navidrome](https://www.navidrome.org/)
- iOS 26+
- SideStore, AltStore, TrollStore, or LiveContainer
- LAN or Tailscale connectivity between the iPhone and server

## Installation

### 1. Set up the backend

Clone the repository and run the setup script on your Navidrome server.

```bash
git clone https://github.com/ihatenosebleedz/MusicLab.git
cd MusicLab
./scripts/setup-backend.sh
```

The [setup script](https://github.com/ihatenosebleedz/MusicLab/blob/master/scripts/setup-backend.sh) can be inspected before execution.

See [SETUP_GUIDE.md](docs/SETUP_GUIDE.md) for service configuration (systemd/OpenRC), `amdl`, DRM helpers, and Navidrome integration.

To uninstall:

```bash
./scripts/uninstall-backend.sh
```

The uninstaller can remove backend services and associated tools/data without deleting your music library.

### 2. Install the iOS app

**SideStore**

<a href="sidestore://source?url=https://raw.githubusercontent.com/ihatenosebleedz/MusicLab/master/community-source.json">
  <img src="https://img.shields.io/badge/SideStore-Add_Source-6B52AE?style=for-the-badge&logo=apple&logoColor=white" alt="Add Source to SideStore">
</a>

Add the source to SideStore and install MusicLab.

<details>
<summary>Manual installation</summary>

In SideStore, open Sources, select Add Source, and enter:

```text
https://raw.githubusercontent.com/ihatenosebleedz/MusicLab/master/community-source.json
```

</details>

**Direct IPA**

Download `MusicLab.ipa` from [GitHub Releases](https://github.com/ihatenosebleedz/MusicLab/releases) and install it using your preferred sideloading method.

After installation, enter your backend URL and authentication token in the app.

Example backend URL:

```text
http://100.x.y.z:3000
```

### 3. Install the Shortcut

<a href="https://www.icloud.com/shortcuts/15de06d0d8034d8c850174ff9e0ebea5">
  <img src="https://img.shields.io/badge/iOS_Shortcut-Add_to_MusicLab-FA2D4B?style=for-the-badge&logo=shortcuts&logoColor=white" alt="Add to MusicLab Shortcut">
</a>

1. Install the shortcut on your iPhone.
2. Open Apple Music and share a track, album, or playlist.
3. Open Edit Actions in the Share Sheet.
4. Add Add to MusicLab to Favorites.

## Usage

Share an Apple Music URL using the Add to MusicLab shortcut.

The app opens the import queue and displays download progress, including track position, decryption progress, transfer speed, and estimated completion time.

Completed downloads are organized into artist and album directories. Playlist imports also generate an order-preserving `.m3u8` file.

## Discovery

Optional, per-user recommendations built from your Navidrome listening history.

1. Open **Settings → Discovery Settings** in the iOS app.
2. Connect Navidrome (optional custom server URL if it runs on another machine, username, and password) and paste a ListenBrainz user token. The MetaBrainz account must have a verified email address before prompts can accept listens.
3. Turn on listening history sync.

The backend validates credentials, encrypts them at rest, and copies new Navidrome plays to ListenBrainz as listens. The first sync backfills up to 90 days (capped at 5,000 plays); later syncs run incrementally every 15 minutes and can also be triggered by pulling to refresh in the **Discover** tab. 30-second previews are never scrobbled.

The Discover tab uses ListenBrainz Labs similar-recordings data to suggest Apple Music tracks, which can be previewed or downloaded like normal search results. Recommendations are cached for 6 hours per user.

Leave the Navidrome URL blank to use the backend's configured `NAVIDROME_URL`/`DISCOVERY_NAVIDROME_URL`; each user can override it for their own Navidrome server.

Credentials and tokens stay on the server and are never returned to the app or written to logs. Set `DISCOVERY_SECRET_KEY` to supply your own 32-byte encryption key, or let the backend generate `backend/data/discovery.key` (mode `0600`) on first start. See [backend/.env.example](backend/.env.example) for discovery tuning options.

## Features

- Track, album, and playlist imports.
- Individual track selection and full release imports.
- Public playlists and personal MusicKit library playlists.
- Tracklists containing more than 100 tracks.
- Multiple destination libraries.
- Multi-user accounts with scrypt-hashed passwords.
- Separate download queues per user.
- Configurable concurrent jobs (`MAX_CONCURRENT_JOBS`, default `5`).
- 30-second audio previews.
- Private Discovery recommendations from Navidrome listening history via ListenBrainz.
- Seven accent themes.
- Foreground notifications and background job polling.
- Queue management.
- Optional execution logs.
- Browser-based interface for searching, importing, and monitoring jobs.

## Web Interface

The backend also serves a web interface.

```text
http://localhost:3000/
```

The port can be changed through the backend configuration.

## Architecture

<details>
<summary>Pipeline diagram</summary>

```mermaid
flowchart TD
    subgraph iOS ["iOS Device"]
        AM["Apple Music"] -->|Share Sheet| SC["Add to MusicLab Shortcut"]
        SC -->|musiclab://import?url=...| APP["MusicLab (SwiftUI)"]
    end

    subgraph Server ["Linux Server"]
        APP -->|"POST /jobs"| API["Node.js Backend"]
        API --> JOB["Job Runner"]
        JOB --> AMDL["amdl"]
        AMDL --> WRP["wrapper-lite"]
        AMDL --> LIB["Music Library"]
        API --> LIB
        LIB --> NAV["Navidrome"]
    end
```

</details>

## Security

- The iOS app communicates directly with the configured backend over LAN or Tailscale.
- Backend requests use Bearer token authentication with constant-time verification.
- Authentication tokens are redacted from job logs.

## Building

MusicLab can be built on Linux using Swift Package Manager and [xtool](https://github.com/xtool-org/xtool).

Dependencies: Swift and xtool.

Run the tests:

```bash
swift build --target MusicLabCoreTests-test-runner -Xlinker --allow-shlib-undefined
.build/debug/MusicLabCoreTests-test-runner
```

Build the app:

```bash
xtool dev build
```

Package an unsigned IPA:

```bash
mkdir -p /tmp/payload/Payload
cp -R xtool/MusicLab.app /tmp/payload/Payload/
(cd /tmp/payload && zip -r MusicLab.ipa Payload)
```

---

## License

Licensed under the [PolyForm Noncommercial License 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0).

Commercial use is not permitted under this license.
