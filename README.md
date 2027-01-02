<div align="center">

<img src="public/app-logo.png" alt="ShibaPix Logo" width="88" height="88" />

# ShibaPix

**Your Photos, Your Memories.**  
A local-first, cross-platform photo, video & audio management center for local folders, NAS, and Cloudflare R2 — powered by **Tauri 2**, **Rust**, and **React**.

<p>
  <a href="https://github.com/Wonvy/ShibaPix/releases/latest">
    <img src="https://img.shields.io/github/v/release/Wonvy/ShibaPix?style=flat-square&color=e85d75&label=Release" alt="Latest Release" />
  </a>
  <a href="https://github.com/Wonvy/ShibaPix/releases">
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-2f363d?style=flat-square" alt="Platforms" />
  </a>
  <img src="https://img.shields.io/badge/Stack-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React%2019-1f6feb?style=flat-square" alt="Tech Stack" />
  <a href="LICENSE">
    <img src="https://img.shields.io/github/license/Wonvy/ShibaPix?style=flat-square&color=2ea043&label=License" alt="License" />
  </a>
</p>

<p>
  <strong>English</strong> &nbsp;·&nbsp; <a href="README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="#interface-showcase">Screenshots</a> &nbsp;·&nbsp;
  <a href="#download">Download</a> &nbsp;·&nbsp;
  <a href="#features">Features</a> &nbsp;·&nbsp;
  <a href="#connect-an-ai-assistant-mcp">AI Assistant (MCP)</a> &nbsp;·&nbsp;
  <a href="#architecture--tech-stack">Architecture</a> &nbsp;·&nbsp;
  <a href="#development">Development</a>
</p>

<br />

<img src="docs/screenshots/en/gallery.webp" alt="ShibaPix Timeline Gallery, Photo Color Card & EXIF Inspector" width="100%" />

<sub>Photo-first virtualized timeline with on-demand EXIF inspector, 5-swatch Photo Color Card, detected people, and non-destructive Reference Mode.</sub>

</div>

---

## Download

Pre-built installers for all three desktop platforms are built automatically by GitHub Actions on every release ([View All Releases](https://github.com/Wonvy/ShibaPix/releases)):

| Platform | Installer |
| --- | --- |
| **Windows (x64)** | [ShibaPix-Windows-setup.exe](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Windows-setup.exe) · [ShibaPix-Windows.msi](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Windows.msi) |
| **macOS (Apple Silicon & Intel)** | [ShibaPix-macOS.dmg](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-macOS.dmg) |
| **Linux (x64)** | [ShibaPix-Linux.AppImage](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.AppImage) · [ShibaPix-Linux.deb](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.deb) · [ShibaPix-Linux.rpm](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.rpm) |

> **Built-in Updater & FFmpeg:** ShibaPix includes cross-platform online updates with localized release notes, plus one-click built-in FFmpeg setup inside **Settings → Media Engine & Compression**.

---

## Interface Showcase

### Places, Animated Route Trail & HD MP4 Export

Replay your entire travel history in chronological order with location arrival cards, repeated-route overlap stacking (**Depth**, **Width**, or **Both**), a continuous **`0.5×–64×` speed slider**, collapsible bottom photo strip, and custom-duration HD MP4 video export (`3–180s`, 4 aspect/resolution presets, `30/60 fps`).

<img src="docs/screenshots/en/map-trail.webp" alt="Interactive Map with Chronological Route Trail, Overlap Stacking and Video Export" width="100%" />

<br />

### Core Workflows at a Glance

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/en/color-filter.webp" alt="12-Color Swatch Filter and WeChat Screenshot Cleanup" width="100%" />
      <p><strong>Photo Color Cards &amp; 12-Color Swatch Filter</strong><br />
      Extract 5-color palettes automatically for photos, videos, and WeChat/chat screenshots. Filter by dominant color swatch, copy HEX codes in one click, or sort chat screenshots by text density for fast cleanup.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/en/people.webp" alt="Offline 3-Tier ONNX Face Recognition and People Groups" width="100%" />
      <p><strong>Offline ONNX Face Recognition &amp; People Groups</strong><br />
      Pure-Rust local inference with 3 selectable accuracy tiers (<code>buffalo_s</code>, <code>buffalo_l</code>, <code>antelopev2</code>). Organize people into custom groups, drag avatars to merge, and keep all biometrics 100% on-device.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/en/compress.webp" alt="Smart Compression Studio with MozJPEG, oxipng and H.265" width="100%" />
      <p><strong>Smart Compression Studio</strong><br />
      Built-in MozJPEG, lossless oxipng, HEIC conversion, and H.265/HEVC video transcoding with one-click space cleanup guides, interactive Before/After visual comparison, and confirmed OS Trash cleanup.</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/en/paper-theme.webp" alt="Warm Archival Paper Theme and Adaptive Masonry Layout" width="100%" />
      <p><strong>Archival Paper Theme &amp; Adaptive Masonry</strong><br />
      Switch seamlessly between Dark, Light, and Warm Archival Paper (with toggleable paper fiber grain), Justified / Masonry / Uniform grid layouts, <code>Ctrl + Wheel</code> micro-card zoom, and 9+ contrast-safe accent colors.</p>
    </td>
  </tr>
</table>

---

## Features

### Gallery, Color Cards & Discovery
- **Photo-First Modern Gallery** — Virtualized timeline with Justified rows, Adaptive Masonry, and Uniform Grid modes, year/month scrubber, `Ctrl + Wheel` micro-card zooming, cumulative drag marquee selection, "On This Day" memories, and a full-screen lightbox (pan/zoom, filmstrip, HTTP Range video playback, exposure & per-channel RGB histograms).
- **Photo Color Cards & Swatch Filtering** — Offline perceptual 5-swatch palette extraction and 12-color bucket filtering across photos, videos, and WeChat/chat screenshots. Inspect and copy HEX swatches in the Inspector & Lightbox Info panels; existing libraries backfill automatically in the background.
- **Chat Screenshot Cleanup & Smart Albums** — Recognizes phone screenshots, WeChat/chat screenshots, and images saved from chat apps, with text-density filtering & sorting, 1–5 star ratings, tags, camera/lens/date/size facets, and self-updating Smart Albums.
- **Themes, Language Packs & Share Studio** — Dark, Light, and Warm Archival Paper themes, 9 accent presets + automatic 4.5:1 contrast-safe custom hex colors, built-in English & Simplified Chinese with JSON language pack import/export, Polaroid / date / EXIF frames, 5 collage layouts, and full-screen slideshows.

### Places, Map & Route Trail Video
- **Interactive Places & Map View** — Automatically plots EXIF GPS geotagged media with zoom-aware thumbnail clusters, accurate GCJ-02 (AMap) and WGS-84 (OpenStreetMap) alignment, Dark / Light / Street / Satellite basemaps, collapsible bottom photo strip, and instant Inspector-to-Map jumps.
- **Animated Route Trail & MP4 Export** — Replays trips chronologically with floating arrival cards, repeated-route overlap stacking (**Depth** / **Width** / **Both**), a continuous `0.5×–64×` logarithmic speed slider, and custom-duration HD MP4 export (native Windows Media Foundation or FFmpeg streaming).

### 100% Local Offline AI
- **3-Tier Offline ONNX Face Recognition** — Pure-Rust local inference via `tract-onnx` supporting **Fast & Light** (`SCRFD-500M + MobileFaceNet`), **High Accuracy** (`SCRFD-10G + ResNet50 ArcFace`), and **Flagship Max** (`SCRFD-10G + Glint360K R100`), with person groups, drag-to-merge, batch manage, and lightbox face overlays.
- **Pet Recognition** — Detects cats and dogs across photos and videos and suggests matching pets for one-click confirmation (`YOLOX-tiny + DINOv2-small`, Apache-2.0, downloaded on demand, runs locally).
- **Offline Semantic Search & Unified AI Scan** — Built-in Chinese-CLIP text-to-image search and visual similarity lookup, orchestrated by a single-pass unified AI scan pipeline so photos are decoded only once.

### Smart Compression, Media Formats & Vlogs
- **Smart Compression Studio** — Native Rust **MozJPEG** (default Q92, progressive + trellis), lossless **oxipng**, HEIC preview & conversion, and FFmpeg **H.265 / HEVC** transcoding (max 1080P, CRF 21, AAC 192 kbps). Originals are always preserved by default with an interactive **Before / After comparison slider**, resumable persistent job queue, failure retry, and confirmed OS Trash cleanup.
- **Broad Media Format Support & Live Editing** — Built-in camera **RAW** preview & EXIF (`DNG, CR2, CR3, NEF, ARW, RAF, ORF, RW2, PEF, SRW…`), **Apple Live Photos** (including HEVC `.mov` playback) and Android motion photos, dedicated **Audio Library**, non-destructive editing (rotate, mirror, crop, light & color), drag-out originals straight into video editors, and drag-and-drop import.
- **Vlog Studio** — Turns an outing or selection into a short film with best-shot picking, 8 transitions, titles & location captions, slow zooms, and your own music or free in-app searchable tracks by mood, genre, tempo, and duration (Kevin MacLeod, incompetech.com, CC BY 4.0, auto-credited). Built in on Windows; uses FFmpeg elsewhere.

### Storage, Privacy, Performance & Sync
- **Non-Destructive Reference Mode & Multi-Storage** — Manage local folders, NAS (SMB / UNC / mounted), and **Cloudflare R2** (S3-compatible API with native AWS SigV4 signing) without moving or mutating originals, plus cross-storage Copy, Archive, and Migrate jobs and format/savings analytics.
- **Portable `.shibapix` Metadata & Safe Migration** — Stars, tags, albums, and people/pet names are mirrored into a `.shibapix` sidecar next to your photos so other computers sharing the same folder or NAS see them immediately. Includes Recycle Bin restore, daily automated backups, and safe data/cache directory migration with rollback protection.
- **Two-Tier Duplicate Finder & Batch File Tools** — Exact SHA-256 + 64-bit perceptual dHash detection with one-click *Keep Best*, plus template-based batch rename (live preview), move, copy, and confirmed safe deletion.
- **3-Tier Zero-Jank Thumbnail Cache** — Browser immutable cache (`L0`) + bounded 64 MB in-memory LRU (`L1`, zero SQLite lock / zero disk I/O) + local SSD cache (`L2`) + single-pass scan thumbnailing, incremental `size+mtime` fast-skip, singleflight request deduplication, and bounded decode concurrency for smooth 60fps browsing on huge HDD/NAS libraries.
- **Phone Access by QR Code** — Browse the library, stream videos, download originals, favorite/rate, or optionally upload photos from a phone browser over your local network. Off by default, optional password sign-in, cannot change or delete files. Unencrypted HTTP — use on trusted LANs only.

---

## Connect an AI Assistant (MCP)

Enable it under **Settings → AI access**, then:

- **Claude Desktop & compatible MCP clients**: click *Copy MCP configuration*, paste it into the client's MCP config file, and restart.
- **Claude Code**: click *Copy Claude Code command* and run it in your terminal.

Example prompts (with ShibaPix open):
> *"Find the videos and the 20 best photos from October 3 and show them in ShibaPix."*  
> *"Make a one-minute vlog of our trip in October, with a short caption whenever the location changes."*

> **Privacy Notice:** Thumbnails, file names, and album names viewed by an assistant are sent to its AI provider. People's names and GPS locations are excluded by default unless you explicitly enable them.

| Tool | Description |
| --- | --- |
| `get_status` | Library overview and active storage status |
| `list_days` | Daily or monthly photo and video counts |
| `find_names` | Search albums, tags, pets, and people names |
| `search_media` | Query by date, type, album, tag, pet, rating, etc. |
| `get_media` | File paths and full metadata for an item |
| `preview_media` | Numbered thumbnail contact sheet; frame strip for a single video |
| `show_in_app` | Reveal and select matching items directly inside ShibaPix |
| `group_events` | Cluster photos and videos taken around the same time into events |
| `pick_best` | Select sharp, non-duplicate highlights and useful video segments |
| `find_music` | Search free CC BY 4.0 music by mood, genre, tempo, and length (online) |
| `get_vlog` | Inspect a vlog draft and preview each shot |
| `save_vlog` \* | Create or update a vlog draft (shots, order, duration, titles, captions, music) |
| `render_vlog` \* | Render a vlog draft into an MP4 in the export folder |
| `export_media` \* | Copy selected items into a new export folder (optional numbering & JPEG conversion) |
| `import_media` \* | Copy local files into the library and optionally add to an album |
| `organize_media` \* | Add to albums, apply tags, favorite, or rate unrated items |
| `get_job`, `cancel_job` \* | Track progress or cancel export, import, and vlog render jobs |

<sub>\* Requires enabling <strong>Allow export, import and organizing</strong> in Settings. Apart from vlog drafts, write tools are strictly additive — no original file is ever deleted, moved, renamed, or overwritten.</sub>

Scripts can call the same tools directly over HTTP. The local URL and per-session bearer token are written to `ai-access.json` in the data directory on each launch; `GET /v1/tools` lists every tool and schema:

```bash
# macOS (Linux: ~/.local/share/app.shibapix.desktop · Windows: %LOCALAPPDATA%\app.shibapix.desktop)
cd ~/Library/Application\ Support/app.shibapix.desktop
curl -H "Authorization: Bearer $(jq -r .token ai-access.json)" \
  -d '{"from":"2026-10-03","type":"video"}' \
  "$(jq -r .url ai-access.json)/v1/tools/search_media"
```

---

## Recommended Compression Defaults

| Media Type | Engine / Codec | Default Settings |
| --- | --- | --- |
| **JPEG** | MozJPEG (built-in) | Quality 92, progressive + trellis optimization |
| **HEIC / HEIF** | Preview & Convert | Auto-preview, optional convert to MozJPEG Q92 |
| **RAW** (`DNG, CR2, CR3, NEF, ARW, RAF, ORF, RW2, PEF, SRW…`) | Embedded Preview & EXIF | Built-in; reads camera-embedded preview & shooting metadata |
| **PNG** | oxipng (built-in) | Lossless compression optimization |
| **Video** | FFmpeg H.265 / HEVC | Max 1080P, CRF 21, AAC 192 kbps |
| **Originals** | Safe Retention | Always preserved by default; moved to OS Trash only after confirmation |

---

## Architecture & Tech Stack

| Layer | Technologies |
| --- | --- |
| **Desktop Shell** | Tauri 2 (Windows / macOS / Linux), custom `shibapix://` media protocol, built-in updater |
| **Rust Workspace** | Modular crates: `store`, `media`, `faces`, `storage`, `core`, `shibapix-desktop` |
| **Frontend UI** | React 19, TypeScript, Tailwind CSS v4, Radix UI, TanStack Virtual, Zustand, Leaflet |
| **Media & Video** | `mozjpeg`, `oxipng`, `fast_image_resize`, `kamadak-exif`, Windows Media Foundation / FFmpeg |
| **Local AI Inference** | Pure-Rust `tract-onnx` (SCRFD + ArcFace / MobileFaceNet, YOLOX-tiny + DINOv2, Chinese-CLIP) |
| **Database & Cloud** | Embedded SQLite (`rusqlite` bundled), S3-compatible API with native AWS SigV4 (Cloudflare R2) |

---

## Development

### Prerequisites

- **Rust 1.90+** & Cargo
- **Node.js 22+** & npm
- **Optional**: `ffmpeg` / `ffprobe` (for H.265 video transcoding & video thumbnails outside Windows — can also be installed from within the app) and `magick` (for HEIC on Windows/Linux and RAW files without an embedded large preview)

### Commands

```bash
# Install frontend dependencies
npm install

# Launch desktop app in development mode
npm run app

# Frontend typecheck, unit tests, and production build
npm run typecheck
npm run test:ui
npm run build

# Rust workspace unit tests and full check
cargo test --workspace --exclude shibapix-desktop
cargo check --workspace
```

---

## License

Licensed under the **GNU General Public License v3.0 or later** (`GPL-3.0-or-later`) — see [LICENSE](LICENSE) for details.
