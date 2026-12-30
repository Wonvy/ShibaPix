# Changelog

## 0.1.1 - 2026-12-31

### English
- Enabled signed cross-platform auto-updates with dedicated ShibaPix updater signing keys and automatic `latest.json` publishing.
- Interactive Places & Map View with zoom-aware photo thumbnail clustering, theme-matched map tiles, and Inspector-to-Map jumps.
- 3-tier zero-jank thumbnail cache (`L0` immutable browser cache, `L1` 64 MB RAM LRU, `L2` local SSD cache), single-pass scan thumbnailing, incremental fast-skip, and singleflight concurrency limiting.
- Full cross-platform GitHub Actions release pipeline generating Windows (`.exe`/`.msi`), macOS Universal (`.dmg`), and Linux (`.AppImage`/`.deb`/`.rpm`) installers.

### 中文
- 正式启用跨平台签名自动在线更新：配置 ShibaPix 独立更新签名密钥，自动生成并发布带签名的 `latest.json`。
- 新增地图足迹视图：支持按缩放层级聚合的照片缩略图标记、主题联动底图与卫星影像切换，以及详情面板一键跳转定位。
- 升级三级防卡顿缩略图缓存（WebView 不可变缓存 + 64 MB 内存 LRU + 本地 SSD 缓存）、扫描单次读盘生成缩略图、增量快跳过与 Singleflight 并发限流。
- 完善 GitHub Actions 三平台自动打包发布流水线，自动生成 Windows / macOS 通用 / Linux 全平台安装包。

## 0.1.0 - 2026-12-31

### 中文
- 首个完整版本发布：跨平台个人照片与视频管理中心（Windows / macOS / Linux）。
- 支持添加本地文件夹（引用模式，不复制、不修改原始文件）、NAS（SMB 网络共享）与 Cloudflare R2（S3 兼容 API），支持跨存储复制、迁移与归档。
- 照片优先的沉浸式时间轴、虚拟化自适应网格、右侧年份/月份快速定位滑轨、相册、收藏与高清灯箱（缩放、幻灯片播放、视频播放与信息面板）。
- 智能压缩工作台：JPEG（MozJPEG 质量 92）、HEIC 预览与转换、PNG 无损优化、视频 H.265/HEVC（最高 1080P、CRF 21、AAC 192kbps），支持任务队列、失败重试、压缩前后滑杆对比及原文件确认后清理。
- 重复检测：支持完全一致（SHA-256）与视觉相似（dHash）双重查重与一键择优保留。
- 离线人脸识别：本地 ONNX 推理（按需下载轻量检测与特征提取模型或手动导入），支持自动人物聚类、命名、合并、拆分与按人物筛选。
- 继承 ShibaPost 视觉风格与主题体系：深色 / 浅色 / 纸张质感（含可关闭纹理）、9 款主题强调色与自定义对比度安全配色、中英文及自定义 JSON 语言包导出导入、跨平台在线更新。

### English
- Initial cross-platform release (Windows / macOS / Linux).
- Reference-based local folders (never mutates or duplicates originals), NAS (SMB shares), and Cloudflare R2 (S3 API) with cross-storage copy, migrate, and archive jobs.
- Photo-first timeline with virtualized adaptive grid, timeline scrubber, albums, favorites, immersive lightbox with pan/zoom, slideshow, video playback, and on-demand EXIF inspector.
- Smart compression workbench: JPEG (MozJPEG Q92), HEIC preview & conversion, lossless PNG optimization, H.265/HEVC video transcode (max 1080P, CRF 21, AAC 192kbps), resumable task queue, retry, before/after comparison slider, and confirmed original cleanup.
- Exact (SHA-256) and visual (dHash) duplicate detection with smart keep-best selection.
- Offline ONNX face recognition & people clustering with on-demand model downloads, naming, merging, and face overlays.
- ShibaPost visual language: Dark / Light / Paper themes with optional grain, 9 accent presets + contrast-safe custom hex, built-in zh/en + custom JSON language packs, and built-in online updater.
