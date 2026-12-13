# MusicLab

> [!WARNING]
> **Use at your own risk.** By installing or using MusicLab, you confirm that you know what you are doing and understand the trouble you could get into. Downloading and decrypting Apple Music content can break Apple's Terms of Service and copyright or anti-circumvention laws where you live. Possible consequences include suspension or termination of your Apple account and legal action. You alone are responsible for how you use this tool and for following the law.

> **Download songs, albums, and playlists from Apple Music straight into your personal Navidrome library with one tap from the iOS Share Sheet.**

<p align="center">
  <img src="docs/assets/AppIcon-Rounded.png" width="128" height="128" alt="MusicLab App Icon">
</p>

<p align="center">
  <a href="#2-install-the-ios-app"><img src="https://img.shields.io/badge/iOS-26.0%2B-FA2D4B?logo=apple" alt="iOS 26+"></a>
  <a href="#1-set-up-the-backend"><img src="https://img.shields.io/badge/Backend-Node.js_22%2B-339933?logo=node.js" alt="Node.js 22+"></a>
  <a href="#1-set-up-the-backend"><img src="https://img.shields.io/badge/Server-Navidrome_Ready-00A4DC?logo=airplay" alt="Navidrome"></a>
</p>

<p align="center">
  <img src="docs/assets/demo.gif" width="300" alt="MusicLab Demo Workflow">
</p>

## How It Works

1. **Browse in Apple Music:** Find any track, album, or playlist.
2. **Tap Share → "Add to MusicLab":** Straight from the native iOS Share Sheet.
3. **Watch it rip:** MusicLab opens to a live queue with download percentage, speed (MB/s), and ETA.
4. **Stream it:** The files land in your artist/album folders and show up in Navidrome right away.

---

## What You Need

- A server or home-lab host running [Navidrome](https://www.navidrome.org/) with **Node.js 22+**
- An iPhone on **iOS 26+** with a way to sideload (SideStore, AltStore, TrollStore, or LiveContainer)
- A way for your phone to reach the server (LAN or [Tailscale](https://tailscale.com/))

---

## Quick Start

### 1. Set Up the Backend

Run this on the same machine as Navidrome:

```bash
git clone https://github.com/ihatenosebleedz/MusicLab.git && cd MusicLab && ./scripts/setup-backend.sh
```

> You can inspect [scripts/setup-backend.sh](https://github.com/ihatenosebleedz/MusicLab/blob/master/scripts/setup-backend.sh) on GitHub before running it—which is encouraged for anything you run on your machine.

Need more detail (systemd/OpenRC services, the `amdl` CLI, DRM helpers, Navidrome integration)? See the [Self-Hosting Setup Guide](docs/SETUP_GUIDE.md).

To cleanly uninstall the backend (stops services and optionally removes tools/data while keeping your music library untouched):

```bash
./scripts/uninstall-backend.sh
```

### 2. Install the iOS App

**Option A: SideStore (recommended, supports auto-updates)**

<a href="sidestore://source?url=https://raw.githubusercontent.com/ihatenosebleedz/MusicLab/master/community-source.json">
  <img src="https://img.shields.io/badge/SideStore-Add_Source-6B52AE?style=for-the-badge&logo=apple&logoColor=white" alt="Add Source to SideStore">
</a>

Tap the badge on your iPhone, then tap **Install** next to MusicLab. SideStore will show **"Update Available"** whenever a new release is published.

<details>
<summary>Badge not working? Add the source manually</summary>

In **SideStore → Sources → (+) Add Source**, paste:

```
https://raw.githubusercontent.com/ihatenosebleedz/MusicLab/master/community-source.json
```

</details>

**Option B: Direct sideload**

Download the latest `MusicLab.ipa` from [GitHub Releases](https://github.com/ihatenosebleedz/MusicLab/releases) and sideload it with TrollStore, AltStore, or LiveContainer.

**Then:** open MusicLab and enter your backend URL (e.g. `http://100.x.y.z:3000` over Tailscale/LAN) and your secret token.

### 3. Add the Share Sheet Shortcut

<a href="https://www.icloud.com/shortcuts/15de06d0d8034d8c850174ff9e0ebea5">
  <img src="https://img.shields.io/badge/iOS_Shortcut-Add_to_MusicLab-FA2D4B?style=for-the-badge&logo=shortcuts&logoColor=white" alt="Add to Shortcuts">
</a>

1. Tap the badge above on your iPhone to install the shortcut.
2. In **Apple Music**, tap **Share** on any track, album, or playlist.
3. Scroll down in the Share Sheet, tap **Edit Actions**, and tap **(+)** next to **Add to MusicLab** to pin it to your Favorites.

---

## Features

### Downloading
- **Share Sheet import:** a lightweight iOS Shortcut deep link (`musiclab://import?url=...`), no copy-pasting.
- **Live progress:** track number (`Track x of N`), decryption percent, throughput, and ETA.
- **Ordered playlists:** public Apple Music playlists are resolved, downloaded into proper artist/album folders, and saved as an order-preserving `.m3u8` for Navidrome.
- **Per-track or whole-release:** browse full tracklists (beyond 100 tracks, plus your personal MusicKit library playlists) and download one song or everything.
- **Concurrent multi-user queue:** runs 1 active download per account at a time, up to `MAX_CONCURRENT_JOBS` (default `5`) in parallel across users.

### Library & Accounts
- **Multiple libraries:** pick a destination library in Settings or per import.
- **Multi-user:** per-user login (scrypt-hashed passwords), isolated download queues, profile pictures synced across devices, and admin-only destination selection.

### App Experience
- **30-second previews:** play free previews in search rows, song pages, tracklists, and a floating mini-player.
- **Live theming:** switch accent themes (`Music Red`, `Pride`, `Blue`, `Green`, `Purple`, `Orange`, `Indigo`) without losing your search, filters, or navigation.
- **Notifications:** foreground banners and background job polling, with easy queue cleanup (`Clear Done` / swipe to dismiss).
- **Dev Mode:** optional toggle in Settings for execution logs.
- **Web UI:** built-in browser interface served directly by the backend at `http://localhost:<PORT>/` (default `3000`) for searching, queuing imports, and monitoring jobs from any browser.

---

## Architecture

<details>
<summary>Show the full pipeline diagram</summary>

```mermaid
flowchart TD
    subgraph iOS ["iOS Device"]
        AM["Apple Music"] -->|Share Sheet| SC["Add to MusicLab Shortcut"]
        SC -->|musiclab://import?url=...| APP["MusicLab App (SwiftUI)"]
    end

    subgraph Server ["Linux Server / Tailscale"]
        APP -->|"POST /jobs (Bearer Token)"| API["MusicLab Backend (Node.js/Express)"]
        API -->|"Job Runner & Progress Parser"| AMDL["amdl (CLI Downloader)"]
        AMDL -->|"DRM Decryption"| WRP["wrapper-lite DRM Service"]
        AMDL -->|"Lossless Audio (FLAC/ALAC)"| LIB["Music Library (/mnt/media/Music)"]
        API -->|"Write .m3u8"| LIB
        LIB -->|"Auto File-Watch Scan"| NAV["Navidrome Server"]
    end
```

</details>

---

## Security & Privacy

- **No cloud middlemen:** your iPhone talks directly to your own backend over LAN or Tailscale.
- **Timing-safe auth:** constant-time Bearer token verification.
- **Redacted logs:** sensitive tokens are stripped from job logs before you see them in the app.

---

## Building from Source (No Mac Needed)

MusicLab builds natively on Linux using Swift Package Manager and [`xtool`](https://github.com/xtool-org/xtool). No Mac or Xcode required.

```bash
# Make sure swift and xtool are installed
cd MusicLab

# Run tests
swift build --target MusicLabCoreTests-test-runner -Xlinker --allow-shlib-undefined
.build/debug/MusicLabCoreTests-test-runner

# Build the .app bundle
xtool dev build

# Package an unsigned IPA
mkdir -p /tmp/payload/Payload
cp -R xtool/MusicLab.app /tmp/payload/Payload/
(cd /tmp/payload && zip -r MusicLab.ipa Payload)
```

---

## License

Licensed under the [MIT License](LICENSE).

Apple Music is a trademark of Apple Inc. MusicLab is an independent open-source tool for personal home-lab media server integration.
