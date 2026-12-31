# Changelog

## 0.2.0 - 2026-12-31

### English
- Phone access: scan a QR code to browse photos and videos and download originals in your phone's browser over the local network. Off by default, with a new random key every time it is turned on. Phones cannot change or delete anything.
- Sign in with a password instead of the code, if you set one. Import from the phone: photos and videos go to a folder you choose, never replace existing files, and skip what is already there.
- Large libraries: folders are listed first and photo info and thumbnails follow in the background, resumable and newest first. Files are no longer read in full, later scans only touch what changed, and the 10,000 item limit is gone.
- Find screenshots, chat screenshots and pictures saved from chat apps such as WeChat, then review and delete them together.
- Photo info (Space): shutter, aperture, ISO, histogram and more, plus an advanced mode with per-channel histograms, clipping and all EXIF fields.
- Share pictures: polaroid, date stamp and camera data frame, and collages in five layouts.
- Full-screen slideshow, 1-5 star ratings with a rating filter, and keyboard shortcuts with an overview (`?`).
- Files deleted from network shares move to `.shibapix_trash` in the root of that storage, because shares have no recycle bin.
- In the viewer, `0` now clears the rating; `Z` switches the zoom.
- Simpler interface and new icon in magenta.

### 中文
- 手机扫码访问：手机连接同一局域网，扫码即可在浏览器里查看照片和视频、下载原图。默认关闭，每次开启都会更换随机密钥；手机不能修改或删除照片。
- 局域网密码登录：设置密码后，不扫码也能在浏览器打开地址登录。手机导入：把照片和视频传到你指定的文件夹，不会覆盖已有文件，重复的自动跳过。
- 大图库优化：先列出文件，再在后台补全照片信息和缩略图（新照片优先，中断后可继续）；不再完整读取每个文件，之后的扫描只处理有变化的文件，并取消 1 万张的显示上限。
- 可筛选手机截图、微信等聊天截图和聊天软件保存的图片，浏览确认后批量删除。
- 空格查看照片信息：快门、光圈、ISO、直方图等；高级模式另有分通道直方图、过曝比例和全部 EXIF 字段。
- 制作分享图：拍立得、日期水印、相机参数边框，以及 5 种版式的拼图。
- 全屏自动播放、1–5 星评分与按星级筛选、快捷键及一览（按 `?`）。
- 网络共享没有系统回收站，从 NAS 删除的文件会移到该存储根目录的 `.shibapix_trash` 文件夹。
- 大图中 `0` 键改为清除星级，缩放改用 `Z` 切换。
- 界面更简洁，主色和图标换成洋红色。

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
