# ShibaPix（小柴相册）

**ShibaPix — Your Photos, Your Memories.**  
小柴相册，让每一份回忆井井有条。

一款基于 **Tauri 2 + Rust + React / TypeScript / Tailwind CSS v4** 构建的跨平台个人照片与视频管理中心（支持 Windows / macOS / Linux），统一管理本地文件夹、NAS 与 Cloudflare R2 云端媒体。

[English](README.md) | 简体中文

---

## 下载安装

每个版本均由 GitHub Actions 自动构建三平台安装包（[查看全部发布版本](https://github.com/Wonvy/ShibaPix/releases)）：

| 平台 | 安装包 |
| --- | --- |
| **Windows (x64)** | [ShibaPix-Windows-setup.exe](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Windows-setup.exe) · [ShibaPix-Windows.msi](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Windows.msi) |
| **macOS (Apple Silicon & Intel)** | [ShibaPix-macOS.dmg](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-macOS.dmg) |
| **Linux (x64)** | [ShibaPix-Linux.AppImage](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.AppImage) · [ShibaPix-Linux.deb](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.deb) · [ShibaPix-Linux.rpm](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.rpm) |

---

## 核心特性

- **照片优先的现代画廊布局**：克制、简洁、内容优先；支持按拍摄时间分组的虚拟化时间轴（自适应比例瀑布行 / 整齐方格）、右侧年份快速滑轨、相册、收藏、全屏沉浸灯箱（缩放/平移/幻灯片播放/胶片底栏/HTTP Range 流式视频播放）及按需展开的 EXIF 详情面板。
- **文件夹「引用」模式（不改原文件）**：以只读引用方式添加本地文件夹与 NAS（SMB / UNC / 挂载目录），独立维护 SQLite 索引与 SSD 缩略图缓存，绝不擅自复制、移动或改写原始文件。
- **手机扫码访问**：在侧栏打开「手机访问」，手机连接同一局域网后扫码，即可在浏览器里浏览照片墙、播放视频、下载原图，也可设置密码登录，或允许手机把照片导入指定文件夹。手机可以收藏和打星，不能修改或删除文件。默认关闭；传输未加密，请仅在信任的网络中使用。
- **截图清理与星级**：自动识别手机截图、微信等聊天截图和聊天软件保存的图片；支持 1–5 星评分与筛选。
- **回收站与备份**：删除的照片可以恢复，星级、相册和标签都在；图库数据每天自动备份，可另存到第二个文件夹。
- **整理成果跟着照片走**：星级、标签、相册、人物和宠物的名字同时存在照片文件夹的 `.shibapix` 里，其他电脑打开同一个文件夹或 NAS 就能看到。
- **标签、筛选与智能相册**：按标签、相机、镜头、日期和大小筛选，筛选条件可存为自动更新的相册；时间轴顶部显示「那年今日」。
- **实况照片与编辑**：播放实况照片和安卓动态照片；旋转、镜像、裁剪、调整光线和色彩，可存为新照片，或替换原图并把原图留在回收站。
- **专业照片信息**：空格查看曝光参数与直方图，高级模式显示分通道直方图、过曝比例和全部 EXIF 字段。
- **分享图与拼图**：拍立得、日期水印、相机参数边框，以及 5 种拼图版式；支持全屏自动播放。
- **地图足迹视图**：自动解析照片 EXIF GPS 定位，按缩放层级智能聚合显示照片缩略图标记点；支持深色 / 浅色 / 彩色街道 / 卫星影像底图切换，支持从详情面板一键飞行定位到地图。
- **智能压缩工作台**：
  - JPEG：内置原生 **MozJPEG**（默认质量 92、渐进式与 Trellis 优化）
  - PNG：内置 **oxipng** 无损优化
  - HEIC：支持预览与 MozJPEG 转换
  - RAW（DNG、CR2、CR3、NEF、ARW、RAF、ORF、RW2、PEF、SRW 等）：直接显示相机存在文件里的预览图，并读取拍摄信息，无需另装软件
  - 视频：FFmpeg **H.265 / HEVC**（最高 1080P、CRF 21、AAC 192kbps）
  - 默认完整保留原始文件，支持**压缩前后滑杆对比**、持久化任务队列、断网/重启自动恢复、失败重试及确认后安全清理原文件（移入系统回收站）。
- **离线 ONNX 人脸识别与人物聚类**：基于纯 Rust `tract-onnx` 本地推理（按需下载或手动导入轻量 UltraFace + MobileFaceNet ONNX 模型），自动裁切头像、余弦相似度人物聚类、支持人物重命名/合并、灯箱人脸框标注与按人物筛选，隐私数据永不出本机。
- **宠物**：找出照片和视频里的猫和狗，并提示是你的哪一只，由你确认（YOLOX-tiny + DINOv2-small，均为 Apache-2.0，按需下载，本机识别）
- **AI 助手（MCP）**：让 Claude 等 AI 助手按日期、相册、标签、宠物查找照片和视频，查看画面，并把选出的内容显示在软件里让你确认。默认关闭，默认只读，见[连接 AI 助手](#连接-ai-助手)。
- **Vlog**：把一次出游或选中的照片和视频做成短片，自动挑出好镜头，带标题、字幕、淡入淡出、缓慢推近和音乐。音乐可以用自己的文件，也可以在软件里按情绪、风格、速度和时长搜索并试听免费音乐（Kevin MacLeod，incompetech.com，CC BY 4.0，片尾自动署名）。草稿可以自己改，也可以让 AI 助手改。Windows 自带即可生成，其他系统需要 FFmpeg
- **拖进剪辑软件与导入导出**：从时间线把原文件直接拖进剪辑软件；把外面的文件拖进窗口就能导入图库
- **重复检测与批量文件管理**：SHA-256 精确查重 + 64 位 dHash 视觉相似查重、一键「保留最佳」与安全清理副本；支持模板化批量重命名（实时预览）、移动、复制与安全删除确认。
- **多存储与空间统计**：统一管理本地引用文件夹、NAS（SMB 网络共享）与 **Cloudflare R2（原生 AWS SigV4 S3 API）**，支持跨存储复制、归档备份与迁移，以及格式分布与压缩节省空间统计。
- **三级缩略图缓存与零卡顿优化**：WebView 不可变缓存（L0）+ 64 MB 内存 LRU 缓存（L1，零 SQLite 锁、零硬盘读取）+ 本机 SSD 独立缓存（L2）+ 扫描单次读盘生成缩略图、增量快跳过（`size+mtime`）、Singleflight 请求去重与并发解码限流，大容量机械盘/NAS 同样保持 60fps 流畅浏览。
- **主题、自定义语言包与在线更新**：支持深色 / 浅色 / 纸张质感（含可关闭纸张纤维纹理）、9 款主题强调色与自动满足 4.5:1 对比度的自定义颜色、内置中英文及 JSON 自定义语言包导出导入、跨平台 Tauri 在线更新。

---

## 连接 AI 助手

在“设置 → AI 助手”里开启，然后：

- **Claude Desktop 等**：点“复制 MCP 配置”，粘贴到它的 MCP 配置文件里，重启它。
- **Claude Code**：点“复制 Claude Code 命令”，在终端里运行。

之后就可以说：“找出 10 月 3 日的视频和最好的 20 张照片，在 ShibaPix 里给我看。”使用时 ShibaPix 需要开着。

也可以说：“把 10 月的旅行做成一分钟的 vlog，换地点时加一句字幕。”草稿会出现在“Vlog”页面里，你可以接着改。

AI 助手看到的缩略图、文件名和相册名会发送给它的服务商。人名和拍摄地点默认不提供，可以单独开启。

| 工具 | 作用 |
| --- | --- |
| `get_status` | 图库概况 |
| `list_days` | 每天或每月有多少照片和视频 |
| `find_names` | 相册、标签、宠物和人物的名字 |
| `search_media` | 按日期、类型、相册、标签、宠物、星级等查找 |
| `get_media` | 文件路径和详细信息 |
| `preview_media` | 带编号的缩略图；单个视频则是整段视频的抽帧 |
| `show_in_app` | 在 ShibaPix 里显示并选中 |
| `group_events` | 把同一段时间拍的照片和视频归成一次次事件 |
| `pick_best` | 从一段时间、相册等里挑出拍得好、不重复的，并给出视频里值得用的部分 |
| `find_music` | 按情绪、风格、速度、时长查找免费音乐（会联网） |
| `get_vlog` | 查看 vlog 草稿和每个镜头的画面 |
| `save_vlog` * | 新建或修改 vlog 草稿：镜头、顺序、时长、标题、字幕、音乐 |
| `render_vlog` * | 把草稿生成 MP4，放到导出文件夹 |
| `export_media` * | 复制到导出文件夹里的一个新文件夹，可编号、可转 JPEG |
| `import_media` * | 把本机文件复制进图库，可加入相册 |
| `organize_media` * | 加入相册、加标签、收藏、给没有星级的打星 |
| `get_job`、`cancel_job` * | 导出、导入和生成视频的进度、取消 |

带 * 的工具要先在设置里打开“允许导出、导入和整理”。除了 vlog 草稿，它们只会增加内容，不会删除、移动、改名或覆盖任何文件。

脚本可以直接调用同一组工具。地址和令牌在数据目录的 `ai-access.json` 里，每次启动都会更换；`GET /v1/tools` 列出所有工具和参数。

```powershell
$a = Get-Content "$env:LOCALAPPDATA\app.shibapix.desktop\ai-access.json" | ConvertFrom-Json
Invoke-RestMethod "$($a.url)/v1/tools/search_media" -Method Post -Headers @{ Authorization = "Bearer $($a.token)" } -Body '{"from":"2026-10-03","type":"video"}'
```

---

## 开发与构建

```bash
# 安装前端依赖
npm install

# 启动跨平台桌面开发版
npm run app

# 前端类型检查、单元测试与生产构建
npm run typecheck
npm run test:ui
npm run build

# Rust 工作区单元测试与检查
cargo test --workspace --exclude shibapix-desktop
cargo check --workspace
```

> 提示：图片浏览、MozJPEG/oxipng 压缩、重复检测与离线人脸识别均内置开箱即用；视频 H.265 转码需安装 `ffmpeg`（或于「设置 → 媒体引擎与压缩」中配置路径）。

---

## 开源协议

GPL-3.0-or-later，详见 [LICENSE](LICENSE)。
