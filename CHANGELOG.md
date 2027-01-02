# Changelog

## 0.6.12 - 2027-01-03

### English
- **Historical Shooting Weather, Adaptive Weather Visualization & 24-Hour Capture Time Ruler**: shows historical weather at each geotagged photo's capture location and hour in the Spacebar preview info panel when online (silently hidden offline with local RAM+disk caching); switch freely between **Open-Meteo** (free no-key 1940+ archive with recent forecast fallback), **Visual Crossing** (free no-key or personal API key), and **Custom API** URL templates with optional headers, format auto-detection, and live endpoint testing in **Settings → Weather API**. Added **Weather View** (`W`, enabled by default) overlaying real-time Canvas weather animations fused with each photo's **Scene EV100**, **Exposure Compensation**, and **Color Temperature / Palette** (sunshowers, indoor softening, neon-night highlights, monochrome silver weather), plus an optional **24-Hour Capture Time Ruler** (`R`, hidden by default) at the top of Spacebar preview with solar sunrise/sunset horizon bar and clickable same-day photo markers.
- **Offline Speech Recognition & Audio Transcription Workspace**: added the `shibapix-speech` local ASR engine with downloadable ONNX models (**Settings → Speech Recognition**), a dedicated **Audio** view with list/card layouts, interactive waveform playback (`AudioWaveform`), single and batch offline audio-to-text transcription, timestamped cues, and inspector transcript copy.
- **Non-Destructive Photo Editing, Tone Copy/Paste, Video Trimmer & Frame Capture**: upgraded `EditDialog` to support non-destructive parametric adjustments with hold-to-compare original (`\`), copy/paste tone across photos, and one-click revert; added interactive **Video Trimmer** (`E`) and **Capture Video Frame** (`C`) right inside Lightbox.
- **Multi-Photo Compare View (`K`) & RAW+JPEG / Burst Stacking**: added synchronized 2–4 photo side-by-side **Compare** light table (`CompareView`) and collapsible RAW+JPEG twin & rapid-burst photo stacking in Timeline.
- **Optical Exposure Gauges, Complete EXIF/Altitude/Compass Info & GPX / Batch Time Tools**: added visual camera gauges (`PhotoExposureVisual`: aperture iris, shutter speed arc, focal-length FOV cone, ISO meter, EV bias ruler, and Scene EV100 meter), expanded EXIF/GPS altitude/compass/environmental telemetry, batch capture-time adjustment (offset, fixed time, or filename timestamp parsing), manual map coordinate picking, and GPX track geotagging (`GeoTimeDialogs`).
- **People Groups, Person Smart Albums, Customizable Sidebar & GPU Hardware Video Compression**: added person grouping & folding in **People**, person-linked smart albums & in-album people filters in **Albums**, customizable sidebar order/visibility in `NavRail`, GPU hardware-accelerated video transcoding (`NVENC` / `QSV` / `AMF` / `VideoToolbox`) with automatic CPU fallback and EXIF/ICC preservation on MozJPEG compression, and streamlined storage exclusively around local folders and NAS.

### 中文
- **拍摄时历史天气、光影自适应天气视图与 24 小时时间标尺**：联网且照片含 GPS 时，在空格预览右侧信息面板自动展示拍摄当时的历史天气（本地内存 + 磁盘缓存，离线静默隐藏零干扰）；在「设置 → 拍摄天气接口」支持自由切换 **Open-Meteo**（免 Key 支持 1940 年至今历史天气，近 5 天自动切换预报接口）、**Visual Crossing**（支持免费免 Key 或自填 Key）及**自定义天气接口**（支持 URL 占位符模板、自定义请求头、多格式自动识别与一键测试接口）。新增默认开启的**天气视图**（快捷键 `W`），实时 Canvas 渲染雨雪、光束、云雾、星夜、雷电与风流，并结合照片的**场景 EV100、曝光补偿与色温色卡**智能适配（支持太阳雨、室内柔化、霓虹夜雨与黑白银盐色调）；新增默认隐藏的预览顶部 **24 小时时间标尺**（快捷键 `R`），内置日出/日落昼夜光带、平滑滑动指针及同日其他照片快捷跳转圆点。
- **离线语音转文字与音频工作区**：新增 `shibapix-speech` 纯本地语音识别引擎与「设置 → 语音识别」模型管理，升级独立**音频视图**（列表/卡片双布局、交互式波形播放器 `AudioWaveform`），支持单条与批量离线转写、带时间轴字幕与信息栏一键复制文本。
- **无损参数调色、色调复制粘贴、视频剪辑与截帧**：调色编辑器支持无损参数保存、按住 `\` 对比原图、跨照片复制/粘贴色调及一键还原原图；空格预览视频新增交互式**视频裁剪**（快捷键 `E`）与**截取当前帧**（快捷键 `C`）。
- **多图同步对比视图（`K`）与 RAW+JPEG / 连拍叠放**：新增 2–4 张照片同步缩放/平移**对比灯箱**（`CompareView`），时间轴新增 RAW+JPEG 配对与高速连拍自动折叠叠放。
- **光学曝光可视化仪表、完整 EXIF/海拔/朝向与批量改时间 / GPX 轨迹匹配**：信息面板新增可视化光学参数卡（光圈叶片、快门速度盘、焦段视角扇形、ISO 增益条、曝光补偿尺与场景 EV100 光照条），完整解析海拔、相对高度、拍摄朝向与环境传感器数据；新增批量校准拍摄时间（偏移/指定/文件名解析）、地图手动标注位置与 GPX 轨迹自动匹配坐标。
- **人物分组与智能相册、自定义侧边栏与 GPU 硬件加速压缩**：人物页支持分组管理与折叠，相册页支持按人物生成智能相册与相册内人物筛选；左侧导航支持自定义排序与显隐；视频压缩新增 GPU 硬件编码加速（`NVENC` / `QSV` / `AMF` / `VideoToolbox`，失败自动回退 CPU），MozJPEG 压缩完整保留 EXIF 与 ICC 色彩配置，并聚焦本机目录与 NAS 存储（移除原 Cloudflare R2 模块）。

## 0.6.11 - 2027-01-03

### English
- **Mobile Footprint Map & Animated Trail in Phone Access (LAN)**: added `/api/geo`, `/map/{provider}/{z}/{x}/{y}`, and `/lan_map.js` behind the existing LAN session cookie guard and desktop cached map tiles; tap **Footprints** on your phone to browse clustered photo pins with GCJ-02/WGS-84 auto-projection, switch Dark / Light / Satellite layers, filter by year or month, and play smooth curved footprint animations with overlapping route thickening/deepening, rolling year+date clock, Overview / Dynamic Follow camera, `0.5×–64×` speed slider, and a full-frame data summary card.
- **Full H.265 / HEVC video support (10-bit HDR thumbnails & automatic playback transcoding)**: fixed FFmpeg 10-bit HDR / Dolby Vision H.265 thumbnail extraction (`format=yuvj420p` + `-strict -1`, skipping redundant `ffprobe`), added cached 8-bit H.264/AAC fallback playback for H.265/MKV/AVI/MTS videos (`SmartVideoPlayer` detects both decode errors and Chromium/WebView2 silent `videoWidth === 0` black screens), added one-click built-in FFmpeg download in Lightbox and Videos view, and automatically reset & warm previously failed video thumbnails after installing FFmpeg or upgrading (`PRAGMA user_version = 2`).
- **Polished theme-aware placeholder tiles everywhere**: replaced browser default broken-image icons and clipped `alt` filenames with refined `MediaPlaceholder` / `SmartThumb` cards across Timeline, Memories, Lightbox filmstrip, Duplicates, Trash, Map pins/strips, Albums, Studio, Vlog, and mobile LAN view, with zero-overhead live auto-recovery as thumbnails finish warming.
- **Automatic sync for externally deleted files**: added a fast targeted removal queue in the local folder watcher, scoped empty-folder safety strictly to NAS mounts so local folders empty cleanly, added startup reconciliation for previously scanned local folders, and auto-pruned missing ghost entries on access.
- **Full-frame data-rich Trail Summary & calmer AI Model UI**: redesigned the Map Trail ending summary (live overlay and exported MP4) to fill the frame with larger KPI cards and a ranked Top-5 city bar chart without bottom photos; refined **Settings → Faces & AI** and the People view banner so installed ONNX/CLIP models display a clean green status badge and subtle Re-download action instead of loud primary buttons.

### 中文
- **手机局域网访问支持地图与足迹动画**：新增受原有会话鉴权保护的 `/api/geo`、本地缓存瓦片代理 `/map/{provider}/{z}/{x}/{y}` 与零依赖移动端足迹引擎 `/lan_map.js`；手机顶部新增 **「📍 足迹」** 入口，支持单指拖拽、双指捏合缩放、暗夜/浅色/卫星切换、按年份与月份筛选、聚合照片大头针与底部照片条，以及完整足迹路线动画（重复路线加粗+加深、固定滚动年份日期时钟、全局总览/动态跟随镜头、`0.5×–64×` 调速滑块与全屏数据化片尾汇总）。
- **全面支持 H.265 / HEVC 格式视频（含 10-bit HDR 缩略图与自动兼容播放）**：修复 FFmpeg 抽取 iPhone 10-bit HDR / 杜比视界 H.265 缩略图失败问题（补充 `format=yuvj420p` 与 `-strict -1` 并去除多余 `ffprobe` 调用）；新增智能视频播放器 `SmartVideoPlayer`，自动识别解码报错与 WebView2 黑屏有声（`videoWidth === 0`）并转码缓存为标准 H.264 MP4，支持在预览窗和视频页顶部一键下载内置 FFmpeg，安装或升级后自动重置并后台补齐此前失败的视频缩略图。
- **全应用缺图占位视觉升级**：用主题自适应的磨砂胶片/相片占位卡片（`MediaThumb` / `MediaPlaceholder`）全面替换浏览器默认破损裂图与截断文件名，覆盖时间线、那年今日、大图胶片条、重复检测、回收站、地图大头针与照片条、相册、拼图、Vlog 及手机访问页，并在后台补图完成后自动无感切换为真实封面。
- **外部资源管理器删除文件自动同步**：优化本地目录监听器的快速定向删除同步，放开本地文件夹清空同步（保留 NAS 断连保护），启动时自动核对本地已扫描目录差异，并在访问缺失文件时自动清理幽灵记录。
- **足迹片尾全屏数据化排版与 AI 模型管理界面优化**：足迹片尾（实时预览与导出视频）移除底部照片条，大幅扩充 4 项核心指标卡与 Top 5 城市横向占比条形图；优化「设置 → 人脸与离线 AI」及人物页横幅布局，已安装模型自动收起醒目下载主按钮并展示绿色已安装状态与轻量化「重新下载」入口。

## 0.6.10 - 2027-01-02

### English
- **Single-pass first-scan caching**: pre-computes duplicate `head_hash`, small-file `sha256`, perceptual `dhash`, cached EXIF JSON, and Live Photo clip checks during the initial scan so later duplicate scans and info lookups read straight from SQLite without re-reading the disk.
- **Map time-range filter & auto-fit overview camera**: added year/month/range filtering in Map View, defaulted Trail playback to an auto-fit full overview of all stops, and renamed camera follow to **Dynamic Follow** (`动态跟随`).

### 中文
- **首次扫描单趟完成去重/EXIF/实况缓存**：首次扫描与生成缩略图时同步缓存重复文件指纹（`head_hash`、`sha256`、`dhash`）、EXIF 信息与实况检测标记，后续重复检测与查看信息直接读取索引数据库，避免重复全盘读取硬盘。
- **地图时间范围筛选与默认全局自适应视角**：地图支持按年份/月份筛选足迹范围；轨迹动画默认自动适配完整展示所有去过的地点，并将跟随模式命名为 **「动态跟随」**。

## 0.6.9 - 2027-01-02

### English
- **Rolling Year + Date clock & cinematic camera motion (`运镜`) for Map Route Trail**: added a fixed top-left editorial rolling clock (large bold Year + smaller Month/Day with smooth per-digit vertical reel transitions) shared identically between live playback and exported MP4 videos; added a deterministic cinematic gimbal camera (`sampleCinematicCamera`) with stop close-ups, distance-scaled mid-flight arc pull-back, 5-tap Gaussian temporal smoothing, finale overview pull-back, and multi-zoom tile pyramid rendering for crisp zoomed MP4 export.
- **WYSIWYG aspect-ratio preview stage & 6 video ratios**: switch directly between Full Map and `16:9`, `9:16` (iPhone/Reels), `3:4`, `4:3`, `1:1`, and `21:9` right inside Map View with cinema matte framing and a one-click Cinematic toggle so you can preview the exact video composition before exporting; the Export modal (`720P` / `1080P` H.264) automatically inherits your active preview ratio and cinematic setting.
- **Ending Footprint Summary Page**: added a cinematic travel recap shown automatically at the end of live playback (or anytime via toolbar) and rendered as an animated video outro summarizing total photos & videos, cities/places visited, countries/regions, total distance, most-repeated route, top visited cities, and a highlight photo filmstrip (adapting responsively to portrait and landscape frames).
- **"Reveal in File Manager" everywhere & conflict-free OS file drag-out**: added native Rust `reveal_in_dir` with Windows separator normalization and Explorer `/select` fallback, plus "Reveal in File Manager" (`O` shortcut, toolbar button, Info panel button, and right-click menus) across Lightbox, Bottom Filmstrip thumbnails, Timeline, Map strip, Duplicates, and Pets; replaced HTML5 drag with a unified pointer gesture controller that cleanly separates empty-space / Quick-Select / modifier marquee box-selection from direct drag-to-OS file copy, added a dedicated Selection Dock **Drag Files** handle, and hardened Rust `drag_media` path handling and fallback drag icon.
- **First-run storage location setup modal**: on brand-new installs, detects local fixed drives with free space and recommends a spacious non-system drive (e.g. `D:\ShibaPixData`) with optional separate cache directory before index, thumbnails, and offline AI models accumulate on the OS drive (never interrupts existing users).

### 中文
- **地图轨迹固定「大年份 + 小日期」滚动时钟与电影感运镜**：在地图左上角与导出视频中同步新增固定位置滚动时钟（大字号年份 + 小字号月/日，每位数字独立纵向滚轮翻转）；新增电影感运镜引擎（`sampleCinematicCamera`），支持起点推进、飞行弧线自动拉远、抵达聚焦推进、5 点高斯防抖平滑与终幕拉远全景，并配备多级瓦片金字塔渲染以确保运镜导出 MP4 清晰无糊图。
- **界面内多画幅比例所见即所得预览与 6 种导出比例**：地图轨迹顶栏新增导演预览条，一键切换 **全屏 / `16:9` / `9:16`（iPhone 竖屏） / `3:4` / `4:3` / `1:1` / `21:9`** 与 **`运镜`** 开关，直接在带暗边遮罩的精确画框内播放预演；点击导出视频时自动继承当前比例与运镜设置（支持 `720P` / `1080P` H.264）。
- **片尾足迹汇总页（实时回放 + 导出视频片尾）**：轨迹播完自动弹出（亦可随时点击工具栏查看），导出视频同步带动画过渡片尾，完整汇总照片与视频总数、去过的城市/地点与国家地区数、累计里程、最常往返路线、常去城市榜与精选回忆缩略图（自动适配横屏与竖屏排版）。
- **全站「打开所在位置」与零冲突跨应用原文件拖放**：新增原生 Rust `reveal_in_dir` 命令（自动规范 Windows 路径并内置 `explorer.exe /select` 兜底），在空格预览灯箱顶栏（快捷键 `O`）、灯箱主图与**底部胶片条右键菜单**、信息面板、时间轴、地图照片条、重复检测与宠物页全面支持「打开所在位置」；重构为指针级无冲突手势调度，空白区 / 批量勾选 / 按住修饰键流畅框选，普通模式下按住任意照片或底部 **「拖出文件」** 把手即可将原文件直接拖放到桌面、微信或剪辑软件。
- **首次安装启动「设置数据位置」引导弹窗**：全新安装首次打开时自动扫描本机磁盘剩余空间，一键推荐空间充足的非系统盘（如 `D:\ShibaPixData`）并可选独立缓存目录，安全迁移重启后释放并保护 C 盘空间（老用户升级静默跳过，绝不打扰）。

## 0.6.8 - 2027-01-02

### English
- **Map route trail continuous speed slider (`0.5×–64×`) & custom-duration HD MP4 export**: upgraded the Map Route Trail playback pace with a continuous logarithmic speed slider (`0.5×–64×`) and added one-click **Export Video** (`MapTrailExportModal`) supporting custom durations (`3–180s`), 4 aspect/resolution presets (1080p landscape/portrait, square, 1440p), `30/60 fps`, overlap stacking mode, and HUD/arrival-card toggles, rendered through a shared Canvas trajectory engine and streamed natively to H.264 MP4 in Rust via Windows Media Foundation or FFmpeg.
- **Photo Color Cards & 12-color swatch filtering (including WeChat screenshots)**: added offline perceptual 5-swatch palette and 12-color bucket extraction in Rust (`crates/media/src/color.rs`) tuned for both photography and light/dark WeChat screenshots, backed by indexed SQLite bitmask queries, automatic background backfill for existing libraries, and lazy on-demand extraction. Filter by color from the TopBar popover, Filter Panel, or inline swatch strip in chat-screenshot views, and inspect or copy HEX palettes in the Inspector Drawer and Lightbox Info panel.
- **Duplicate album name guard & People view stability fix**: added live case-insensitive duplicate album name validation across Create, Rename, Smart Album, and Batch Add-to-Album dialogs (`src/lib/albums.ts`), and fixed hook ordering in `PeopleView` by declaring marquee selection hooks before early returns.
- **Professional bilingual GitHub README & 12 localized UI screenshots**: redesigned `README.md` and `README.zh-CN.md` with 12 crisp English & Simplified Chinese WebP screenshots (`docs/screenshots/en/` & `docs/screenshots/zh/`), structured showcase grids, categorized feature highlights, and updated architecture and MCP guides.

### 中文
- **地图轨迹连续滑块调速（`0.5×–64×`）与自定义时长高清 MP4 导出**：大幅优化轨迹动画默认节奏并升级为 `0.5×–64×` 连续对数滑块调速；新增 **「导出视频」** 功能，支持自定义视频时长（`3–180s`）、4 种画幅与分辨率预设、30/60 帧、叠加样式与到达卡片开关，通过共享 Canvas 渲染引擎与 Rust 流水线 H.264 MP4 编码器（原生 Windows Media Foundation / FFmpeg）直接导出高清轨迹视频。
- **照片色卡与 12 色系按颜色筛选（全面支持微信截图）**：新增纯本地离线 5 色主调色卡与 12 色系位掩码提取，针对实拍照片及浅色/深色微信聊天截图专项调优；旧图库启动后后台自动补齐，并在顶栏色卡弹窗、筛选面板、微信截图快捷色带、信息面板与灯箱详情中支持一键按颜色找图、点击复制色号 HEX 及反向筛选同色系照片。
- **相册重名实时校验与人物页稳定性修复**：在新建相册、重命名、保存智能相册及批量加入相册弹窗中新增忽略大小写的实时重名校验；修复 `PeopleView` 中框选 Hook 声明位置，避免条件返回导致的 Hook 顺序异常。
- **中英文 GitHub 主页规范化重构与 12 张界面展示图**：新增中英文各 6 张真实高清 WebP 界面图（`docs/screenshots/zh/` 与 `docs/screenshots/en/`），全面重构 `README.md` 与 `README.zh-CN.md` 视觉排版、功能矩阵与文档说明。

## 0.6.7 - 2027-01-02

### English
- **Collapsible map photo strip & chronological animated route trail**: added a persistent collapse/expand toggle to the bottom photo strip in Map View so it folds into a compact pill for unobstructed map browsing; added an interactive **Route Trail** animation (`src/lib/geoTrajectory.ts`) that plays geotagged memories in chronological order with smooth curved trajectories, comet head animation, expanding sonar ripples, and pop-in arrival photo cards at each stop (with visit counts, scrubbing timeline, `0.5×–8×` speed controls, camera follow, and clickable stop/route inspection).
- **Overlapping historical route stacking (Depth / Width / Both)**: canonicalized return arcs and distance-adaptive corridor matching stack repeated and back-and-forth routes cleanly on top of each other, with switchable **Depth** (progressive color darkening/opacity stacking), **Width** (thicker strokes by traversal count), and **Both** (default) modes plus hover tooltips showing trip counts and distances across your full travel history.
- **Apple HEVC Live Photo playback & one-click built-in FFmpeg**: extended Live Photo pairing and playback to HEIC/MOV pairs with high-compatibility 8-bit H.264/AAC MP4 transcoding, Windows Media Foundation fallback, and LAN/WebView fallback detection; added a one-click **Download Built-in FFmpeg** installer (with live download progress in Settings and inline in Live Photo preview, managed under `data_dir/bin` and included in directory migration).
- **Cumulative drag-marquee selection across views & Pets management upgrades**: unified drag-box selection (`MarqueeOverlay` / `useMarqueeSelect`) across Timeline, People, Pets, and Trash supporting replace, `Ctrl`/`Shift` multi-pass cumulative add, `Alt` subtract, and edge auto-scrolling; added Shift-range selection, quick reassign to another pet, and inline rename/delete dialogs in Pets View.
- **Update dialog promo contact update**: updated the Update Dialog 16:9 ad slot contact method to one-click WeChat ID copy (`ShibaPPT`).

### 中文
- **地图底部照片栏可折叠 & 按时间顺序动画轨迹**：地图下方照片条新增折叠/展开按钮（自动记住折叠状态），折叠后收起为左下角紧凑浮条以释放最大地图视野；新增 **「轨迹动画」** 功能，按拍摄时间先后以流畅曲线与光晕彗尾串起足迹，到达不同地点时触发双层扩散波纹动画与带缩略图/时间/到访次数的弹出卡片，支持时间轴拖动、`0.5×–8×` 倍速、镜头跟随、一键查看完整轨迹及点击历史站点回看照片。
- **重复路线叠加加深与变粗**：采用往返重合的规范化弧线与距离自适应走廊归并，支持一键切换 **「加深」**（重复经过越多次颜色越深）、**「变粗」**（按经过次数加粗线宽）与 **「加深+变粗」** 三种叠加模式，悬停任意走廊即可查看往返次数与里程，一眼看清过往所有常走路线。
- **苹果 HEVC 实况图完整播放与一键安装内置 FFmpeg**：完善 HEIC/MOV 实况图自动配对与检测，新增高兼容 8-bit H.264/AAC 转码、Windows Media Foundation 回退及局域网/WebView 播放兜底；新增 **一键下载内置 FFmpeg**（支持设置页与实况图播放内联触发，实时显示下载进度，存放在 `data_dir/bin` 并纳入目录迁移管理）。
- **全局累计框选与宠物管理体验升级**：在时间轴、人物、宠物与回收站统一接入鼠标框选（支持普通替换、`Ctrl` / `Shift` 多次累计框选、`Alt` 框选减选及边缘自动滚动）；宠物页新增 Shift 连选、改派给其他宠物、重命名与删除确认弹窗。
- **更新弹窗广告位联系方式调整**：更新弹窗 16:9 推广占位调整为点击一键复制微信号（`ShibaPPT`）。

## 0.6.6 - 2027-01-02

### English
- **Clickable main-UI version badge & instant update check**: added a persistent version pill (`VersionUpdatePill`) to the bottom of the left navigation rail (in both expanded and collapsed modes) showing the current app version on first paint; click it anytime to check for updates, view live download/install progress, or open the update dialog directly when highlighted (`vCurrent → vLatest` + `NEW`).
- **Localized release notes in Update Dialog & About**: added a bilingual changelog parser (`extractLocalizedReleaseNotes` / `extractLocalizedChangelog`) and Markdown renderer (`ReleaseNotesView`) so Chinese UI displays only the Chinese (`### 中文`) release notes and English UI displays only English (`### English`), automatically aggregating multi-version upgrade notes cleanly.
- **Skip This Version & smoother update controls**: added persisted **Skip This Version** (`shibapix.updateSkipped`) in both `UpdateDialog` and `UpdateNotice` alongside **Later**, preventing auto-popups for skipped releases while letting you clear the skipped version anytime in **Settings → Updates & About**.
- **Configurable 16:9 ad/promo banner slot in Update Dialog**: added `src/lib/updateAd.ts` and a 16:9 banner inside `UpdateDialog` supporting custom promo images + click-through links, or a clean dashed "Ad Space For Rent" placeholder with one-click contact email copy when unconfigured.

### 中文
- **主界面常驻版本号与一键检查更新**：在左侧导航栏底部新增版本号胶囊按钮（展开与收起态均可见，首帧即展示当前版本），点击即可检查更新；已是最新时轻提示反馈，发现新版本时自动高亮为 `v当前 → v最新` 与 `NEW` 徽标，下载/安装中显示实时进度，点击直接打开更新弹窗。
- **更新弹窗与「关于」页按语言精准展示中文更新说明**：新增双语更新日志解析器与 Markdown 渲染视图，中文界面下自动仅提取并排版展示 `### 中文` 更新说明，英文界面展示 `### English` 说明，跨多个版本升级时自动汇总区间变更。
- **支持跳过此版本与更灵活的更新控制**：更新弹窗与右下角提醒气泡新增持久化「跳过此版本」与「暂不更新」操作，已跳过版本不再重复弹窗打扰，并可在「设置 → 更新与关于」中随时查看或一键「取消跳过」。
- **更新弹窗新增 16:9 广告位**：参考 ShibaFont 接入可配置的 16:9 推广横幅位（`src/lib/updateAd.ts`），配置图片/链接后可展示带角标的可点击横幅，未配置时展示简洁「广告位招租」占位与点击一键复制联系邮箱。

## 0.6.5 - 2027-01-02

### English
- **Safe local index & cache directory migration**: move **Local Index & Config Directory** (`data_dir`) or **Thumbnail & Preview Cache Directory** (`cache_dir`) to any folder/drive in **Settings → Cache & Data** (or reset to default) while automatically reclaiming old disk space; cache migration runs live with zero restart (copy + per-file byte verification, `faces.crop_path` rewrite, immediate old-cache cleanup), while data migration uses SQLite `VACUUM INTO` + `PRAGMA quick_check(1)` + internal path rewriting + atomic `paths.json` switch + automatic restart cleanup of Windows-locked files, with automatic dedicated subfolder protection (`ShibaPixData` / `ShibaPixCache`) for non-empty target directories.
- **Unified single-pass AI & thumbnail pipeline**: thumbnails compute `dhash`, chat-screenshot layout, and text density directly in memory during creation without re-reading JPEG cache files; when 2+ offline AI models (Faces, Pets, Semantic CLIP) are installed, imports and scans run a unified single-pass scanner (`scan_unified_ai`) that decodes each photo or samples each video **once**, feeds all active models from the same pixels/frames, opportunistically writes missing `Sm` thumbnails, and commits results in batches.
- **Text-density filtering & sorting for screenshot cleanup**: added a fast, zero-model offline visual text-density estimator (`0–100`, `CLASSIFIER_VERSION = 3`) using local flat-background bimodal ink contrast, RGB linear-segment anti-aliasing fit, and horizontal stroke-line coherence to separate text-heavy screenshots (chat logs, notices, articles, receipts) from photos captured inside WeChat screenshots; added one-click **All / Has Text / Text-Heavy / Photo (No Text)** filter pills, **Most Text First** (`text_desc`) sorting, and subtle `Txt` density badges in screenshot/chat views and Filter Panel.
- **Referenced folder context menu & path relocation**: added a right-click menu to sidebar **Referenced Folders** (and unified dialogs in **Storage & Stats**) supporting **Scan Now**, **Change Location** (editable path + folder picker, preserving ratings/albums/faces with explicit warnings for missing vs unmatched folders and optional force switch), **Rename**, **Reveal in File Manager**, **Copy Path**, **Test Connection**, and **Remove Reference**.
- **Lightbox preview UX & desktop interaction polish**: moved photo/trash preview exit from the top-right `×` to an unmistakable top-left **`← Back`** button (with `Esc` / `Space` shortcut badges, window drag region, macOS inset titlebar support, and a hairline separator + dark hover fix on `WindowControls`) so exiting preview never conflicts with the parent window close button; disabled all native WebView default context menus and blocked accidental non-input text selection (`selectstart`, `Ctrl+A`, and transparent non-input `::selection`).

### 中文
- **本机索引与缓存目录安全更换迁移（自动释放旧空间）**：在「设置 → 缓存与数据目录」支持将**本机索引与配置目录**和**独立缩略图与预览缓存目录**更换至其他盘符/文件夹或一键恢复默认，并自动清理旧目录避免占空间；缓存目录支持不停机热迁移（逐文件复制并校验字节数、同步更新人脸裁剪路径、立即释放旧缓存），索引目录通过 SQLite `VACUUM INTO` 在线快照 + `PRAGMA quick_check(1)` 完整性校验 + 内部路径重写 + 原子 `paths.json` 切换，立即清理大体积目录并在重启首阶段清理 Windows 占用的旧 DB/日志残余；选择非空目标目录时自动创建 `ShibaPixData` / `ShibaPixCache` 专属子目录，绝不误删用户其他文件。
- **导入与扫描效率优化（单次解码 + 多模型统一扫描）**：缩略图生成阶段直接从内存像素同步完成 `dhash`、聊天截图布局和文字密度计算，消除二次读盘解码；当已安装 2 个及以上离线 AI 模型（人脸、宠物、离线语义搜图）时，导入/扫描自动进入单趟统一识别管线（`scan_unified_ai`），每张照片仅解码一次、每个视频仅抽帧一次即可同时喂给所有待跑模型并按批次提交，大幅降低磁盘/NAS 读写与 CPU 开销。
- **微信截图与截图按文字含量二次筛选**：新增零外部模型、毫秒级离线文字密度检测引擎（`0–100` 分，`CLASSIFIER_VERSION = 3`），通过局部平坦背景、单极性墨色对比、抗锯齿 RGB 线性拟合与水平笔画行连贯度精准区分「纯照片 / 微信里截的照片」与「带文字 / 文字较多」的聊天记录、通知、文章和账单；筛选栏一键提供**「全部 / 带文字 / 文字较多 / 无文字(照片)」**切换、**「文字多→少」**排序与卡片文字密度角标，配合框选安全批量清理纯文字截图。
- **侧边栏「引用位置」右键菜单与位置/名称修改**：为左侧引用位置文件夹新增完整右键菜单（同步复用到「存储与空间」页），支持**立即扫描、修改位置**（支持手动编辑路径/SMB 路径与选择文件夹，保留星级/相册/人脸，区分目录不存在与未匹配并支持确认强制切换）、**重命名、在文件管理器中打开、复制路径、测试连接、移除引用**。
- **空格预览与桌面交互体验优化**：将大图预览与回收站预览的退出按钮从右上角 `×` 移至左上角醒目的 **`← 返回`** 按钮，彻底避免与父窗口关闭按钮混淆，同时优化深色预览下窗口控制区的分隔线、悬停态与顶栏拖拽；全局禁用浏览器/WebView 默认右键菜单，并禁止非输入文本被意外拖选或全选变蓝。

## 0.6.4 - 2027-01-01

### English
- **High-precision chat screenshot recognition & review-before-delete**: replaced the old green-pixel heuristic with a multi-platform UI geometry detector supporting **WeChat** (light/dark, including left-only messages with no green bubbles), **QQ**, **WeCom**, **DingTalk**, **Feishu**, **iMessage / SMS**, **WhatsApp**, **Telegram**, and tall scrolling screenshots, while rejecting bills/receipts, chat lists, green buttons, and camera photos; existing libraries automatically upgrade via `CLASSIFIER_VERSION = 2`, plus an on-demand **Re-scan** button and direct **Delete selected** confirmation flow in the filter bar.
- **Micro-card minimization & smooth wheel zoom**: lowered the gallery card size floor from `130 px` down to **`44 px`** (`44–360 px`) across Justified, Adaptive Masonry, and Uniform Grid layouts with tighter gaps and clutter-free micro-tile overlays; added **`Ctrl + Wheel`** (and trackpad pinch / slider wheel) zooming with pointer-anchored scroll preservation and an on-screen zoom readout so hundreds of screenshots can be scanned and box-selected at a glance.
- **Audio & voice recording library support**: added full indexing, dedicated **Audio** navigation and filter views, waveform `AudioTile` cards across the grid, duplicates, trash, map, and LAN mobile view, and a built-in `AudioPlayer` with interactive waveform scrubber, playback speed, ±10 s skip, volume/mute controls, and cached AAC fallback playback for non-web-native audio formats (e.g. WMA, AMR, FLAC).
- **Vlog multi-transition engine & per-shot overrides**: expanded Vlog transitions to 8 styles (**Crossfade**, **Cut**, **Fade to black**, **Slide left / right / up**, **Wipe left**, **Cross zoom**) with per-shot transition overrides, live transition preview, **Apply to all clips**, and cached WAV fallback decoding for background music preview.
- **Interactive Timeline Scrubber**: added a proportional right-edge year/month scrubber rail (`TimelineScrubber`) with collision-free year labels and smooth drag-to-jump scrolling.

### 中文
- **高精度聊天记录截图识别与「先筛选、确认后删除」闭环**：用多平台对话版式几何检测引擎替代原单色占比判断，精准识别**微信**（浅/深色及仅对方发消息无绿气泡）、**QQ、企业微信、钉钉、飞书、iMessage/短信、WhatsApp、Telegram** 与长截屏，有效排除支付账单、聊天首页列表、绿按钮页面及真实相机照片；旧库启动时自动重算升级，筛选条新增**「重新识别」**与**「删除所选」**确认入口。
- **列表支持卡片最小化与滚轮缩放**：卡片最小尺寸由 `130 px` 下探至 **`44 px`**（支持 `44–360 px` 全范围），自适应行、瀑布流与统一网格全面解除最小像素限制并在超密视图下自动精简角标与间距；列表内支持 **`Ctrl + 滚轮`**（及触控板双指捏合 / 滑块滚轮）以鼠标位置为锚点平滑缩放，一屏可快速扫视上百张截图并拖动框选清理。
- **音频与录音完整管理播放**：支持常见音频/录音文件扫描入库与独立「音频」导航/筛选视图，全视图（时间轴、重复项、回收站、地图、手机访问）展示波形卡片，内置支持波形拖动、倍速、快进/快退 10 秒、音量控制的音频播放器，并为浏览器不支持的格式（如 WMA/AMR/FLAC）提供自动转码缓存播放。
- **Vlog 多样化转场与分镜头自定义**：新增 8 种转场效果（交叉叠化、直接切换、黑场过渡、向左/右/上推入、向左擦除、缩放叠化），支持按单镜头单独设置转场、一键应用全部片段、转场实时预览，以及背景音乐（含 WMA）自动 WAV 预览解码。
- **时间轴右侧年份/月份快滑导轨**：新增按比例映射且标签防碰撞的交互式时间轴快滑条，支持按住拖拽直达任意年月。

## 0.6.3 - 2027-01-01

### English
- **3-tier offline face recognition models (`buffalo_s` / `buffalo_l` / `antelopev2`)**: added built-in one-click download and switching between **Fast & Light** (`SCRFD-500M + MobileFaceNet`, ~16 MB), recommended **High Accuracy** (`SCRFD-10G + ArcFace ResNet50`, ~191 MB), and **Flagship Max** (`SCRFD-10G + Glint360K ResNet100`, ~277 MB) directly in People & Settings, with automatic rescan prompt when switching embedding spaces.
- **Improved multi-year face clustering & strictness control**: fixed exact average-linkage merging so large multi-year person clusters with high centroid similarity (`cohesion ~0.62`) no longer stay split behind a fixed floor, while guarding against diffuse chaining via exact O(1) post-merge cohesion; added a **Loose / Balanced / Strict** grouping selector calibrated per model tier.
- **Map accuracy overhaul**: integrated fast **AutoNavi (AMap)** street & satellite+label tiles with exact **WGS-84 → GCJ-02** projection for mainland China/HK/Macau while keeping Taiwan and international coordinates pure WGS-84 (plus a layer-menu source switcher for Auto / AMap / OSM), filtered invalid `(0, 0)` Null Island GPS tags (and added video ISO-6709 GPS extraction), replaced rigid grid bucketing with zoom-adaptive radius clustering expandable to street level (`z=18`), and expanded the offline Chinese prefecture-level city gazetteer.
- **Butter-smooth map zooming**: eliminated per-frame CSS `filter` re-rasterization by pre-tinting dark/light tiles once in Rust with a 512-tile RAM LRU + disk cache and non-blocking async tile serving, switched marker rendering to keyed incremental diffing (O(1) selection updates without DOM/image teardown), removed heavy `backdrop-filter` stalls over the map canvas, disabled mid-zoom tile spam, and deferred bottom strip updates.

### 中文
- **内置三档高精度离线人脸识别模型（`buffalo_s` / `buffalo_l` / `antelopev2`）**：在人物页与设置页支持一键下载与切换**轻量快速**（`SCRFD-500M + MobileFaceNet`，约 16 MB）、推荐的**高精度主力**（`SCRFD-10G + ArcFace ResNet50`，约 191 MB）与**旗舰最强**（`SCRFD-10G + Glint360K ResNet100`，约 277 MB）；切换模型档位时自动提醒执行「全库重新识别」以统一新特征空间。
- **修复跨年份大人物簇拆分并新增合并倾向调节**：引入精确 O(1) 合并后簇凝聚度与自适应平均相似度门槛，解决跨年份同一人大簇被固定下限拦截未合并的问题；新增按模型档位校准的**「宽松 / 均衡 / 严格」**合并倾向切换。
- **地图精准度全面修复**：接入高速高精**高德地图**（矢量底图与卫星+路网标注）并内置精确 **WGS-84 → GCJ-02** 纠偏（中国大陆/港澳自动贴合街道建筑，台湾及海外保持原始 WGS-84，图层菜单可随时切换智能 / 高德 / OSM 国际图源）；过滤大疆/旧手机无 GPS 锁定时写入的 `(0, 0)` 零点假坐标并支持视频 ISO-6709 GPS 读取；改用随缩放自适应收缩的 O(N) 半径空间聚合（支持点击展开至 `z=18` 街道级）并扩充离线中国地级市地名库。
- **彻底解决地图缩放卡顿**：移除缩放期触发逐帧重绘的 CSS `filter`，改为 Rust 端首次下载一次性着色缓存 + 512 块内存 LRU 与纯异步瓦片响应；地图标记改为按簇 ID 增量复用 DOM 与缩略图（点击选中 O(1) 切样式不重建）；移除地图上方多处高频毛玻璃回读，关闭缩放中途无效瓦片请求并延迟更新底部照片条，实现丝滑缩放体验。

## 0.6.2 - 2027-01-01

### English
- **Stop button for face scanning**: added a clickable **Stop Scan** button during face recognition (backed by `faces.stop_scan`), cleanly stopping photo and video frame loops while keeping already-discovered faces and preventing auto-restart until resumed.
- **Unblocked Re-cluster & Rescan Library during scans**: **Re-cluster** and **Rescan Library** remain clickable even while a face scan is running; triggering **Rescan Library** automatically winds down any active scan before resetting unnamed fragments and starting a fresh aligned scan.

### 中文
- **支持随时停止人脸扫描**：人脸识别扫描进行中时，右上角按钮切换为可点击的「停止扫描」，可即时中断当前照片与视频帧扫描，保留已识别结果且不会在后台自行重启。
- **解除扫描期间按钮置灰限制**：扫描人脸过程中仍可随时点击「重新聚类」合并重复人物，也可直接点击「全库重新识别」（确认后会自动安全停止当前扫描，清理旧碎片并开启全新五点对齐重扫）。

## 0.6.1 - 2027-01-01

### English
- **Face recognition & clustering accuracy overhaul**: upgraded the face detector to **SCRFD-500M with 5-point facial landmarks** (~2.5 MB, with domestic mirror support) and added exact **2D Umeyama similarity alignment (`112×112`)**, horizontal-flip TTA averaging, and micro-face noise filtering (`< 28 px` / eye distance `< 10 px`).
- **Eliminated duplicate person fragmentation**: replaced single-pass greedy clustering and drifting EMA centroids with **exact 2-stage Average-Linkage (Heap-UPGMA) clustering + multi-exemplar matching**, periodic & end-of-scan auto-consolidation, and full auto-face re-clustering that preserves all named, grouped, excluded, and manually edited people. Added an in-app **Upgrade Detector Model** prompt and **Rescan Library** option (upgrading named faces’ embeddings in place).
- **Smooth gallery performance during background scans**: isolated background indexing, face, pet, and semantic scans onto a dedicated SQLite reader (`bg_reader`) with lowered worker thread priorities, viewer-yield scheduling, cached preview reuse, targeted refresh events, and an isolated frontend activity store so browsing stays smooth at 60 fps while scanning.
- **System tray & close behavior control**: added a native system tray icon and menu with a first-close confirmation dialog (**Minimize to tray** vs **Quit**, configurable in Settings) and clean exit handling during in-app updates.

### 中文
- **人脸识别与聚类算法全面升级**：检测模型升级为带五点面部关键点的 **SCRFD-500M**（约 2.5 MB，内置国内镜像），新增精确的 **2D Umeyama 仿射对齐（112×112）**、水平翻转特征融合（TTA）及超小模糊人脸过滤（`< 28px` / 眼距 `< 10px`），大幅提升同一人在不同角度、光照、表情下的特征一致性并拉开不同人之间的区分度。
- **彻底解决同一个人被拆成多个重复人物**：用 **精确两阶段平均链接层次聚类（Heap-UPGMA）+ 多样本验证** 替代原有单遍贪心聚类与会漂移的指数滑动质心；扫描中与扫描结束自动执行碎片合并；「重新聚类」改为全局重算未命名碎片；人物页新增「升级高精度检测模型」与「全库重新识别」入口（完整保留已命名、分组、已排除与手动纠错的人物，并原地升级其对齐特征）。
- **后台扫描流畅度优化**：为后台索引、人脸、宠物与语义扫描拆分独立只读数据库连接（`bg_reader`），降低后台线程优先级、优先让位前台视图浏览、复用预览缓存，并将高频扫描进度隔离到独立状态存储，避免后台识别期间照片墙掉帧卡顿。
- **系统托盘与关闭窗口行为控制**：新增系统托盘图标与右键菜单，首次关闭窗口弹窗可选择「最小化到托盘」或「直接退出」并记住偏好（支持在设置中随时调整），同步优化在线更新重启退出流程。

## 0.6.0 - 2027-01-01

### English
- **Vlog live preview & lightweight editor**: preview drafts inline with Ken Burns motion, synced video clips, background music auto-ducking, proportional timeline track, edge-drag trim handles, split (`S`), duplicate, Undo/Redo, and in-editor media picker — plus inline playback of exported MP4s.
- **Gallery view options (adaptive card height & crop controls)**: added a View Options panel supporting **Justified Rows**, **Adaptive-Height Masonry**, and **Uniform Grid** (`1:1`, `4:3`, `3:2`, `3:4`, `16:9`), plus **Fill & Crop (`cover`)** vs **Fit Whole (`contain`)**, global **Flat / By-Date** grouping, and global **Quick Select** (click, Shift-range, drag-marquee) across every gallery view.
- **Spacebar Quick Look everywhere**: pressing `Space` now previews hovered or selected photos reliably across Timeline, People, Map (clusters & pins), Pets (unnamed/suggested/confirmed crops & photos), Duplicates, Trash, and all filtered views. In Lightbox, `Space` closes photo preview or plays/pauses video, while `I` toggles EXIF info.
- **People management overhaul**: drag avatars directly onto another person to merge or onto groups to organize, multi-select merge & exclude into a dedicated **Excluded** tab, persisted collapsible **Person Groups**, and batch **“Not this person” / “Reassign to another person”** error correction inside a person’s photos.
- **Albums & Smart Cleanup Guide**: set any photo as album cover or remove items from manual albums right from the grid; added a 4-card **Smart Space Cleanup Guide** in Smart Compress for large images (>5 MB), large videos (>50 MB), screenshots, and batch cleaning retained originals.
- **Local folder auto-watcher**: automatically watches enabled local folders with 2.5 s debounced incremental syncing (toggleable in Settings → Media).
- **Offline reverse geocoding**: resolves GPS coordinates offline into bilingual city/region names (China & global hubs) searchable right from the search bar, displayed in Inspector, and selectable as clickable city quick-jump pills on the Map.
- **Offline semantic image search (Chinese-CLIP ONNX)**: pure-Rust `tract-onnx` Chinese & English text-to-image search and “Find Visually Similar” powered by cached SQLite embeddings (optional model download or local import in Settings).
- **Auto recognition on import, hover QR, logging & crash hardening**: new photos automatically scan for faces, pets, and semantic embeddings when models are ready; Phone Access supports hover QR popover and sits cleanly above Map layers; added 7-day rolling logs + panic crash log + Windows STA delete crash protection; localized Chinese app & shortcut identity (“小柴相册”); code-split secondary views for ~27% faster cold start.

### 中文
- **Vlog 实时预览与轻量化剪辑**：支持草稿内实时播放预览（肯·伯恩斯推拉、视频片段同步、背景音乐自动闪避）、比例时间轴拖拽裁剪边缘、拆分（`S`）、复制镜头、撤销/重做、编辑器内直接加素材，以及导出 MP4 内置直接播放。
- **照片墙视图优化（瀑布流自适应高度 & 裁剪控制）**：顶部新增「视图设置」面板，支持**自适应行 / 瀑布流（自适应卡片框高度）/ 统一网格（1:1、4:3、3:2、3:4、16:9）**、**填充裁剪 / 完整显示不裁剪**切换，并在全视图提供**平铺/按日期分组**与**批量勾选/框选**开关。
- **全视图空格快速预览闭环**：修复点击筛选/人物/宠物按钮后空格失效的问题，时间轴、人物、地图（聚合点与气泡）、宠物（未命名/待确认/已确认裁剪图与照片）、重复检测、回收站及所有筛选结果均支持空格预览；大图内按 `Space` 关闭图片预览或控制视频播放/暂停，按 `I` 开关照片信息栏。
- **人物管理全面升级**：支持拖拽头像合并与拖入分组、多选批量合并与排除（独立「已排除」分类）、持久化可折叠人物分组，以及人物详情页批量**「不是此人 / 改派给其他人」**纠错。
- **相册管理与空间清理一键引导**：普通相册支持右键/多选栏「设为相册封面」与「从当前相册移出」；智能压缩页新增「空间清理一键引导」（大体积图片、大体积视频、截图平铺清理、待清理原文件批量替换）。
- **本地文件夹自动增量监听**：本地引用目录增删照片后 2.5 秒防抖自动增量同步入库（可在「设置 → 媒体引擎」开关）。
- **离线反地理编码（经纬度 → 城市地名）**：纯本地内置国内外主要城市坐标库，自动解析拍摄地点并支持在搜索框直接搜城市名、详情栏显示地名、地图左上角一键按城市快跳。
- **离线语义搜图（Chinese-CLIP ONNX）与找相似照片**：支持中英文自然语言离线搜图（如“海边日落”“柴犬”“发票”）及右键「找视觉相似照片」，向量一次计算存入 SQLite 缓存，支持在线下载与本地模型导入。
- **体验与稳定性加固**：首次导入与下载模型后自动后台识别人物/宠物并缓存；手机访问支持悬停直接显示二维码且修复地图层级遮挡；新增 7 天滚动运行日志与崩溃堆栈记录、修复 Windows 删除文件时的 COM 线程闪退；中文界面下软件名称与快捷方式统一为「小柴相册」；前端路由按需拆包，首屏体积减少约 27%。

## 0.5.1 - 2027-01-01

### English
- Fixed: on newer Macs, titles, captions and the music credit in vlogs could be faint or missing. A font is now used only for the letters it can really draw.

### 中文
- 修复：在较新的 Mac 上，vlog 里的标题、字幕和音乐署名可能不清楚或不显示。现在只用真正能画出文字的字体。

## 0.5.0 - 2027-01-01

### English
- Vlogs: pick an outing or select photos and videos, and get a short film with the best shots, a title, soft cuts, slow zooms and music. Change the order, lengths, captions and shape before you create the MP4. Needs nothing else on Windows; macOS and Linux need FFmpeg.
- Free music for vlogs: search more than 1,400 pieces by Kevin MacLeod (incompetech.com) by mood, genre, tempo and length, listen, and use one with a click. They are under CC BY 4.0, also for commercial use; the credit is shown at the end of the video. The app goes online for this only when you open the music window or an assistant looks for music.
- With your permission, an AI assistant can prepare and change such a vlog and create the video. You can edit the same draft in the app.
- Drag photos and videos from the timeline straight into a video editor or any other program; several selected ones go together, always as copies.
- Import: drop files or folders on the window, or use the import button. They are copied into a folder of the library, sorted by month if you like and added to an album.
- Export to folder shows its progress, can number the files and turn HEIC and RAW into JPEG.
- AI access can also export, import and add to albums, tags and stars, once you allow it. It still cannot delete, move, rename or replace anything.
- Real-time face clustering: newly recognised faces are grouped into People incrementally during scanning and unclustered faces from interrupted scans recover automatically on startup.
- Fixed: cancelling a task now really stops it (including on non-UTF-8 Windows locales), and tasks show their progress.
- Fixed: copying or moving to another storage no longer replaces a different file with the same name there.
- Fixed: a scan asked for shortly after the start is no longer skipped, which left new photos missing until the next scan.
- Fixed: the same person could appear twice when faces were grouped from two places at once.

### 中文
- Vlog：选一次出游，或自己选几张照片和视频，自动挑出好的镜头做成短片，带标题、淡入淡出、缓慢推近和音乐。生成 MP4 前可以调整顺序、时长、字幕和画面比例。Windows 上不需要安装别的软件；macOS 和 Linux 需要 FFmpeg。
- Vlog 可以用在线免费音乐：Kevin MacLeod（incompetech.com）的 1400 多首曲子，能按情绪、风格、速度和时长筛选、试听，一键使用。许可为 CC BY 4.0，可商用，片尾会自动署名。只有打开音乐窗口或 AI 助手找音乐时，软件才会为此联网。
- 在你允许后，AI 助手也能准备、修改这样的 vlog 并生成视频；你可以在软件里继续改同一份草稿。
- 可以把照片和视频从时间线直接拖进剪辑软件或其他程序；选中多项时一起拖，始终是复制。
- 导入：把文件或文件夹拖到窗口里，或点导入按钮。文件会复制到图库的文件夹里，可以按月份存放，并加入相册。
- “导出到文件夹”会显示进度，可以给文件编号，也可以把 HEIC 和 RAW 转成 JPEG。
- AI 助手在你允许后，还能导出、导入、加入相册、加标签和星级；仍然不能删除、移动、改名或覆盖任何文件。
- 人脸识别实时聚类：扫描过程中会边识别边增量分组并在人物页即时刷新，中断扫描遗留的未归类人脸启动时自动补齐聚类。
- 修复：取消任务现在会真正停下来（兼容中文 Windows 命令行输出编码），任务会显示进度。
- 修复：复制或迁移到其他存储时，不再覆盖那里同名的其他文件。
- 修复：刚启动时要求的扫描不再被跳过；以前新照片可能要等下一次扫描才出现。
- 修复：同时从两处给人脸分组时，同一个人不会再变成两个人。

## 0.4.1 - 2026-12-31

### English
- Brand-new 3D Rose ShibaPix icon across desktop apps (Windows, macOS, Linux), sidebar, favicon, and installers.
- Unified Windows NSIS installer UI with a full-bleed animated GIF hero banner, high-DPI scaling, localized Chinese shortcuts (“小柴相册”), and matching MSI banners.

### 中文
- 全面焕新 3D 玫瑰粉小柴相册（ShibaPix）应用图标、侧栏/网页图标及全平台安装包图标。
- 升级 Windows NSIS 安装向导界面：顶部全程展示动态 GIF 横幅（支持高 DPI 自适应缩放与静态回退），并统一中文化窗口标题与「小柴相册」快捷方式，配套更新 MSI 安装横幅。

## 0.4.0 - 2026-12-31

### English
- AI access: let an AI assistant such as Claude find photos and videos by day, album, tag or pet, look at them and show you its choice in ShibaPix. It can look but not change anything, is off by default, and is set up under Settings > AI access. Scripts on this computer can use it too.
- Length and size of videos are known without FFmpeg on Windows.
- Pets: finds the cats and dogs in photos and videos. Name an animal from a few photos, and the app suggests similar ones for you to confirm. Its models (104 MB) are downloaded once, when you ask for it, and everything is recognised on this computer.
- People are now recognised in videos too. Scan again to include the videos already in the library.
- Video covers and recognition work without FFmpeg on Windows, for the formats Windows can play.
- Your work is kept with the photos: stars, favorites, tags, albums, places and the names of people and pets are also saved in a `.shibapix` folder inside each photo folder. Add the same folder on another computer, or again on this one, and everything is there. Several computers can share one NAS: for each mark, the newest change wins. Anyone who can open the folder can read it; switch it off under Settings > Backup.
- New photos are searched for people and pets by themselves, in the background, once the models have been downloaded. Switch it off under Settings > People & Pets.
- Looking for faces again keeps the names you gave, no longer stops after 5,000 photos, and no longer skips photos for good when the NAS drops out meanwhile. A face you took out of a person stays out.

### 中文
- AI 助手：让 Claude 等 AI 助手按日期、相册、标签、宠物查找照片和视频，查看画面，并把选出的内容显示在 ShibaPix 里让你确认。只能查看，不能修改；默认关闭，在“设置 → AI 助手”里开启。本机脚本也能使用。
- Windows 上不装 FFmpeg 也能读到视频的时长和尺寸。
- 宠物：自动找出照片和视频里的猫和狗。选几张照片给它起名后，软件会找出相似的让你确认。识别模型（104 MB）在你点击后下载一次，全部在本机识别。
- 人物识别支持视频。已在库中的视频，再扫描一次即可。
- Windows 上不装 FFmpeg 也能显示视频封面和识别视频，只要是 Windows 能播放的格式。
- 整理成果跟着照片走：星级、收藏、标签、相册、位置、人物和宠物的名字，会同时存到每个照片文件夹的 `.shibapix` 里。换电脑或重新添加同一个文件夹，内容都还在。几台电脑可以共用一个 NAS，同一项内容以最后一次修改为准。能打开这个文件夹的人也能看到这些内容，可在“设置 → 备份”里关闭。
- 有新照片时，自动在后台识别人物和宠物（需要先下载过识别模型），可在“设置 → 人物和宠物识别”里关闭。
- 重新扫描人脸会保留你起过的名字；一次不再只扫 5000 张；扫描中途 NAS 断开，照片不会再被当成“没有人脸”而永久跳过；从某个人物里移出的脸不会再被自动放回去。

## 0.3.1 - 2026-12-31

### English
- RAW photos show without extra software, using the preview the camera stored in the file. Shooting data is now also read from CR3, RAF, ORF and RW2, and more formats are recognised: NRW, SR2, SRF, RWL, PEF, SRW, X3F, 3FR, IIQ, ERF, GPR. RAW photos already in the library are updated by themselves.
- The map works again: its supplier now asks for a key, so it comes from OpenStreetMap. Areas you have seen are kept on this computer.

### 中文
- RAW 照片不装其他软件也能看，直接显示相机存在文件里的预览图。CR3、RAF、ORF、RW2 也能读到拍摄时间和参数，并新增识别 NRW、SR2、SRF、RWL、PEF、SRW、X3F、3FR、IIQ、ERF、GPR。已入库的 RAW 会自动更新。
- 修复地图不显示：原底图供应商开始要求密钥，已换成 OpenStreetMap，看过的区域会缓存在本机。

## 0.3.0 - 2026-12-31

### English
- Recycle bin: deleted photos stay in a folder of their storage for 30 days (adjustable) and come back with their stars, albums and tags.
- Backup: ratings, albums, people and tags are saved every day, also to a folder you choose, and can be restored. A damaged library is recovered from the last backup when the app starts.
- Tags, filters by tag, camera, lens, date and size, and smart albums that fill themselves from a filter.
- On this day: photos taken on the same day in earlier years, on top of the timeline.
- Live Photos and Android motion photos: one item with a LIVE button. The clip is moved, renamed, deleted and restored together with its photo.
- Editing: rotate, mirror, crop, light and colour. Saved as a new photo, or in place of the original, which moves to the recycle bin.
- Phone access: add hearts and stars, play Live Photos, jump to a month, and sort imports into folders by month.

### 中文
- 回收站：删除的照片在原存储里保留 30 天（可调整），恢复后星级、相册和标签都在。
- 备份：每天自动备份星级、相册、人物和标签，可另存到你选的文件夹，随时还原；图库文件损坏时，启动时自动用最近的备份恢复。
- 标签；按标签、相机、镜头、日期和大小筛选；智能相册按筛选条件自动收录照片。
- 那年今日：时间轴顶部显示往年同一天拍的照片。
- 实况照片和安卓动态照片：合并成一项，点 LIVE 播放；移动、改名、删除和恢复时，照片与短片始终在一起。
- 编辑：旋转、镜像、裁剪、调整光线和色彩。可存为新照片，也可替换原图，原图会移到回收站。
- 手机访问：可收藏、打星、播放实况、跳到指定年月，导入的照片可按年月分文件夹。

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
