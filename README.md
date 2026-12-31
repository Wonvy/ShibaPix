# ShibaPix

**Your Photos, Your Memories.**  
A cross-platform personal photo & video management center for local folders, NAS, and Cloudflare R2 — built with Tauri 2, Rust, and React.

English | [简体中文](README.zh-CN.md)

---

## Download

Pre-built installers are automatically built by GitHub Actions on every release ([All Releases](https://github.com/Wonvy/ShibaPix/releases)):

| Platform | Installer |
| --- | --- |
| **Windows (x64)** | [ShibaPix-Windows-setup.exe](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Windows-setup.exe) · [ShibaPix-Windows.msi](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Windows.msi) |
| **macOS (Apple Silicon & Intel)** | [ShibaPix-macOS.dmg](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-macOS.dmg) |
| **Linux (x64)** | [ShibaPix-Linux.AppImage](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.AppImage) · [ShibaPix-Linux.deb](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.deb) · [ShibaPix-Linux.rpm](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.rpm) |

---

## Highlights

- **Photo-First Modern Gallery** — Clean, distraction-free interface with edge-to-edge virtualized timeline (adaptive aspect-ratio rows & uniform square grid), year/month timeline scrubber, albums, favorites, full-screen lightbox (pan/zoom, slideshow, filmstrip, HTTP Range-streamed video player), and an on-demand EXIF inspector.
- **Reference Mode (Non-Destructive)** — Add local folders and NAS (SMB / UNC / mounted) directories by reference. ShibaPix maintains an independent SQLite index and SSD thumbnail cache without copying, moving, or mutating your original files.
- **Interactive Places & Map View** — Automatically plots EXIF GPS geotagged photos with zoom-aware thumbnail pin clustering, theme-matched map styles (Dark / Light / Street / Satellite), and quick jumps between the Inspector and Map.
- **Smart Compression Studio** — Built-in native Rust **MozJPEG** (default quality 92), lossless PNG optimization via **oxipng**, HEIC preview & conversion, and FFmpeg **H.265 / HEVC** video transcoding (max 1080P, CRF 21, AAC 192kbps). Originals are always preserved by default with an interactive **Before / After comparison slider**, resumable persistent task queue, failure retry, and confirmed safe cleanup (moves to OS Trash).
- **Offline ONNX Face Recognition & People Clustering** — Pure-Rust local inference via `tract-onnx` (on-demand download or offline import of lightweight UltraFace + MobileFaceNet ONNX models). Detects faces, generates cropped avatars, clusters people via cosine similarity, supports renaming, merging, lightbox face bounding-box overlays, and filtering by person — 100% private and offline.
- **Pets** — Finds cats and dogs in photos and videos, and suggests which of your pets it is for you to confirm (YOLOX-tiny + DINOv2-small, both Apache-2.0, downloaded on demand, runs locally)
- **AI Access (MCP)** — Let an AI assistant such as Claude find photos and videos by day, album, tag or pet, look at them and show you its choice. Off by default, and read-only unless you allow more. See [Connect an AI Assistant](#connect-an-ai-assistant)
- **Vlogs** — Turns an outing or a selection into a short film: the best shots, title and captions, soft cuts, slow zooms, and your own music or free music found in the app by mood, genre, tempo and length (Kevin MacLeod, incompetech.com, CC BY 4.0; the credit is added to the video). Edit the draft in the app or let an AI assistant do it. Built in on Windows, needs FFmpeg elsewhere
- **Drag to Editors, Import & Export** — Drag the original files from the timeline into a video editor; drop files on the window to import them
- **Duplicate Detection & Batch File Tools** — Two-tier duplicate finder (exact SHA-256 + 64-bit perceptual dHash) with one-click *Keep Best*, plus template-based batch rename (live preview), move, copy, and confirmed safe deletion.
- **Phone Access by QR Code** — Browse the library, play videos and download originals in a phone's browser over the local network. Optional password sign-in, and optional import from the phone into a folder you choose. Phones can add hearts and stars, but cannot change or delete files. Off by default. The connection is not encrypted, so use it on trusted networks only.
- **Screenshot Clean-up & Ratings** — Finds phone screenshots, chat screenshots and pictures saved from chat apps; 1-5 star ratings with filtering.
- **Recycle Bin & Backup** — Deleted photos can be restored with their stars, albums and tags. Library data is backed up daily, optionally to a second folder.
- **Your Work Stays with the Photos** — Stars, tags, albums and names are also kept in a `.shibapix` folder next to the photos, so another computer that opens the same folder or NAS share has them too
- **Tags, Filters & Smart Albums** — Filter by tag, camera, lens, date and size, and keep a filter as an album that updates itself. Photos of the same day in earlier years appear on top of the timeline.
- **Live Photos & Editing** — Plays Live Photos and Android motion photos. Rotate, mirror, crop and adjust light and colour, as a new photo or in place with the original kept in the recycle bin.
- **Photo Info** — Exposure data and histogram on Space; an advanced mode adds per-channel histograms, clipping and all EXIF fields.
- **Share Pictures & Collages** — Polaroid, date stamp, camera data frame and five collage layouts, plus a full-screen slideshow.
- **Multi-Storage & Space Statistics** — Unified management for Local Referenced Folders, NAS (SMB), and **Cloudflare R2 (S3 Compatible API with native AWS SigV4 signing)**, supporting cross-storage Copy, Archive, and Migrate jobs alongside format & compression savings analytics.
- **3-Tier Zero-Jank Thumbnail Cache** — Immutable browser caching (`L0`) + bounded 64 MB in-memory LRU byte cache (`L1`, zero SQLite lock / zero disk I/O) + local SSD cache (`L2`) + single-pass scan thumbnailing, incremental `size+mtime` fast-skip, singleflight request deduplication, and bounded decode concurrency for effortless 60fps browsing even on large HDD / NAS libraries.
- **Themes, Custom Language Packs & Online Updates** — Dark, Light, and Warm Archival Paper themes (with optional paper fiber grain), 9 accent presets + automatic 4.5:1 contrast-safe custom hex colors, built-in English & Simplified Chinese with JSON custom language pack import/export, and built-in cross-platform Tauri online updater.

---

## Connect an AI Assistant

Turn it on under **Settings → AI access**, then:

- **Claude Desktop and similar**: choose *Copy MCP configuration*, paste it into the assistant's MCP configuration file and restart it.
- **Claude Code**: choose *Copy Claude Code command* and run it in a terminal.

Then ask, for example: “Find the videos and the 20 best photos from October 3 and show them in ShibaPix.” ShibaPix has to be open.

Or: “Make a one-minute vlog of our trip in October, with a short caption where the place changes.” The draft shows up under **Vlog**, where you can change it too.

Thumbnails, file names and album names that an assistant looks at are sent to its provider. People's names and places are left out unless you allow them.

Tools: `get_status`, `list_days`, `find_names`, `search_media`, `get_media`, `preview_media`, `show_in_app`, `group_events`, `pick_best`, `find_music`, `get_vlog`.

With **Allow export, import and organizing** turned on, also `export_media`, `import_media`, `organize_media`, `save_vlog`, `render_vlog` and `cancel_job` (`get_job` tells how far they are). They only ever add: apart from vlog drafts, nothing is changed, and no file is deleted, moved, renamed or replaced.

Scripts can call the same tools over HTTP. Address and token are in `ai-access.json` in the data folder and change on every start; `GET /v1/tools` lists all tools and their arguments.

```bash
# macOS; the data folder is ~/.local/share/app.shibapix.desktop on Linux and %LOCALAPPDATA%\app.shibapix.desktop on Windows
cd ~/Library/Application\ Support/app.shibapix.desktop
curl -H "Authorization: Bearer $(jq -r .token ai-access.json)" -d '{"from":"2026-10-03","type":"video"}' \
  "$(jq -r .url ai-access.json)/v1/tools/search_media"
```

---

## Recommended Compression Defaults

| Media Type | Engine / Codec | Default Settings |
| --- | --- | --- |
| JPEG | MozJPEG (built-in) | Quality 92, progressive + trellis |
| HEIC / HEIF | Preview & Convert | Auto-preview, convert to MozJPEG Q92 |
| RAW (DNG, CR2, CR3, NEF, ARW, RAF, ORF, RW2, PEF, SRW, …) | Preview & shooting data | Built in, uses the preview stored by the camera |
| PNG | oxipng (built-in) | Lossless optimization |
| Video | FFmpeg H.265 / HEVC | Max 1080P, CRF 21, AAC 192kbps |
| Originals | Safe Retention | Preserved by default; move to OS Trash only after confirmation |

---

## Tech Stack

- **Desktop Shell**: Tauri 2 (Windows / macOS / Linux) with custom `shibapix://` media protocol & online updater
- **Core Backend**: Rust workspace (`store`, `media`, `faces`, `storage`, `core`)
- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Radix UI, TanStack Virtual, Zustand, Leaflet
- **Image & Video**: `mozjpeg`, `oxipng`, `fast_image_resize`, `kamadak-exif`, FFmpeg
- **Face Recognition**: Pure-Rust `tract-onnx` (UltraFace-RFB-320 + MobileFaceNet)
- **Database & Cloud**: SQLite (`rusqlite` bundled), S3 Compatible API (AWS SigV4 for Cloudflare R2)

---

## Development

### Prerequisites

- Rust 1.90+ & Cargo
- Node.js 22+ & npm
- Optional: `ffmpeg` / `ffprobe` (for H.265 video transcoding & video thumbnails outside Windows) and `magick` (for HEIC on Windows/Linux, and for RAW files without a large preview inside)

### Commands

```bash
# Install frontend dependencies
npm install

# Run desktop app in development mode
npm run app

# Frontend typecheck, unit tests, and production build
npm run typecheck
npm run test:ui
npm run build

# Rust workspace tests and check
cargo test --workspace --exclude shibapix-desktop
cargo check --workspace
```

---

## License

GPL-3.0-or-later — see [LICENSE](LICENSE).
