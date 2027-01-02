<div align="center">

<img src="public/app-logo.png" alt="ShibaPix Logo" width="88" height="88" />

# ShibaPix（小柴相册）

**Your Photos, Your Memories · 小柴相册，让每一份回忆井井有条。**  
一款本地优先的跨平台个人照片、视频与音频管理中心，统一管理本地文件夹、NAS 与 Cloudflare R2 —— 基于 **Tauri 2**、**Rust** 与 **React** 构建。

<p>
  <a href="https://github.com/Wonvy/ShibaPix/releases/latest">
    <img src="https://img.shields.io/github/v/release/Wonvy/ShibaPix?style=flat-square&color=e85d75&label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC" alt="最新版本" />
  </a>
  <a href="https://github.com/Wonvy/ShibaPix/releases">
    <img src="https://img.shields.io/badge/%E5%B9%B3%E5%8F%B0-Windows%20%7C%20macOS%20%7C%20Linux-2f363d?style=flat-square" alt="支持平台" />
  </a>
  <img src="https://img.shields.io/badge/%E6%8A%80%E6%9C%AF%E6%A0%88-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React%2019-1f6feb?style=flat-square" alt="技术栈" />
  <a href="LICENSE">
    <img src="https://img.shields.io/github/license/Wonvy/ShibaPix?style=flat-square&color=2ea043&label=%E5%BC%80%E6%BA%90%E5%8D%8F%E8%AE%AE" alt="开源协议" />
  </a>
</p>

<p>
  <a href="README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong>
</p>

<p>
  <a href="#界面一览">界面一览</a> &nbsp;·&nbsp;
  <a href="#下载安装">下载安装</a> &nbsp;·&nbsp;
  <a href="#核心特性">核心特性</a> &nbsp;·&nbsp;
  <a href="#连接-ai-助手mcp">AI 助手 (MCP)</a> &nbsp;·&nbsp;
  <a href="#架构与技术栈">技术架构</a> &nbsp;·&nbsp;
  <a href="#开发与构建">开发构建</a>
</p>

<br />

<img src="docs/screenshots/zh/gallery.webp" alt="小柴相册时间轴画廊、照片色卡与 EXIF 详情面板" width="100%" />

<sub>照片优先的虚拟化时间轴画廊，按需展开 EXIF 详情面板、5 色照片色卡、识别到的人物与「引用模式」原文件保护。</sub>

</div>

---

## 下载安装

每个版本均由 GitHub Actions 自动构建三平台安装包（[查看全部发布版本](https://github.com/Wonvy/ShibaPix/releases)）：

| 平台 | 安装包 |
| --- | --- |
| **Windows (x64)** | [ShibaPix-Windows-setup.exe](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Windows-setup.exe) · [ShibaPix-Windows.msi](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Windows.msi) |
| **macOS (Apple Silicon & Intel)** | [ShibaPix-macOS.dmg](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-macOS.dmg) |
| **Linux (x64)** | [ShibaPix-Linux.AppImage](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.AppImage) · [ShibaPix-Linux.deb](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.deb) · [ShibaPix-Linux.rpm](https://github.com/Wonvy/ShibaPix/releases/latest/download/ShibaPix-Linux.rpm) |

> **在线更新与内置 FFmpeg**：支持跨平台一键在线更新与中文更新日志展示；无需手动折腾环境变量，可在「设置 → 媒体引擎与压缩」中一键安装内置 FFmpeg。

---

## 界面一览

### 地图足迹、时间轴轨迹动画与高清 MP4 导出

按拍摄时间顺序自动串联你的每一次出行：到达不同地点弹出实时地点与照片卡片，重复走过的路线自动叠加（支持**加深**、**变粗**、**加深+变粗**三种模式，一眼看清常去路线）；支持 **`0.5×–64×` 连续滑块调速**、底部照片条一键折叠，以及**自定义时长（`3–180s`）高清 MP4 视频导出**。

<img src="docs/screenshots/zh/map-trail.webp" alt="地图足迹、时间轴轨迹动画叠加与高清 MP4 导出" width="100%" />

<br />

### 核心功能预览

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/zh/color-filter.webp" alt="照片色卡与 12 色系筛选（含微信截图）" width="100%" />
      <p><strong>照片色卡与按颜色筛选（含微信截图）</strong><br />
      为照片、视频与微信等聊天截图自动提取 5 色主色调色卡与 12 色系索引；支持顶栏/筛选器/内联色卡快速找图，点击色块即可复制 HEX，并可结合文字密度排序高效清理截图。</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/zh/people.webp" alt="纯本地离线三档 ONNX 人脸识别与人物分组" width="100%" />
      <p><strong>离线 ONNX 人脸识别与人物分组</strong><br />
      纯 Rust 本机推理，提供三档精度模型自由切换（轻量快速 / 高精度主力 / 旗舰最强）；支持自定义人物分组、拖拽头像直接合并与批量管理，生物特征永不上传云端。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/zh/compress.webp" alt="智能压缩工作台：MozJPEG、oxipng 与 H.265 视频转码" width="100%" />
      <p><strong>智能压缩工作台</strong><br />
      内置 MozJPEG、oxipng 无损压缩、HEIC 转换与 H.265/HEVC 转码；提供大体积图片/视频/截图一键清理引导、压缩前后滑杆对比、断点续传队列与回收站安全清理。</p>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/zh/paper-theme.webp" alt="纸张质感主题与自适应瀑布流画廊" width="100%" />
      <p><strong>纸张质感主题与自适应瀑布流</strong><br />
      深色、浅色与暖调纸张质感（含可开关纸张纤维纹理）三套主题，支持自适应行 / 瀑布流 / 整齐方格，<code>Ctrl + 滚轮</code> 微缩卡片缩放，以及 9+ 对比度安全强调色。</p>
    </td>
  </tr>
</table>

---

## 核心特性

### 现代画廊、色卡找图与智能筛选
- **照片优先的现代画廊布局**：克制、简洁、内容优先；支持按拍摄时间分组的虚拟化时间轴（自适应行 / 瀑布流 / 整齐方格）、右侧年份快速滑轨、`Ctrl + 滚轮` 微缩卡片缩放、累加式框选、顶部「那年今日」回顾，以及全屏沉浸灯箱（缩放/平移/幻灯片/胶片底栏/HTTP Range 流式视频播放/曝光直方图与全量 EXIF）。
- **照片色卡与 12 色系筛选**：本机离线提取 5 色视觉主调色卡与 12 色系位掩码，全面支持普通照片、视频封面及微信/聊天截图（兼容浅色与深色模式）；信息面板与灯箱内支持点击复制 HEX 或点击色系标签反向筛选，旧图库启动时自动后台静默补齐。
- **微信截图清理与智能相册**：按文件名、分辨率与对话版式自动识别手机截图、微信等聊天截图和聊天软件保存图片，支持按文字密度筛选与排序、1–5 星评分、标签、相机/镜头/日期/大小多维筛选，筛选条件可一键保存为自动更新的智能相册。
- **主题、自定义语言包与分享拼图**：深色 / 浅色 / 纸张质感（含可开关纸张纤维纹理）、9 款主题强调色及自动满足 4.5:1 对比度的自定义颜色；内置中英文并支持 JSON 语言包导入导出；内置拍立得、日期水印、相机参数边框与 5 种拼图版式。

### 地图足迹、路线轨迹与视频导出
- **高精度地图足迹视图**：自动解析照片 EXIF GPS 坐标并按缩放层级智能聚合缩略图标记点；精准适配高德地图（GCJ-02）与 OpenStreetMap（WGS-84），支持深色 / 浅色 / 街道 / 卫星底图切换、底部照片面板一键折叠，以及从详情面板一键飞行定位。
- **时间轴轨迹动画与高清 MP4 导出**：按拍摄时间顺序动态演示足迹路线与到达地点卡片，重复经过的路线支持**加深 / 变粗 / 加深+变粗**叠加呈现；内置 `0.5×–64×` 连续滑块调速，并可自定义视频时长（`3–180s`）、画幅分辨率与帧率，通过原生 Windows Media Foundation 或 FFmpeg 导出高清 MP4。

### 100% 本机离线 AI（人脸、宠物、语义搜图）
- **三档离线 ONNX 人脸识别**：基于纯 Rust `tract-onnx` 本地推理，支持**轻量快速**（`SCRFD-500M + MobileFaceNet`）、**高精度主力**（`SCRFD-10G + ResNet50 ArcFace`）与**旗舰最强**（`SCRFD-10G + Glint360K R100`）按需下载或离线导入；支持人物分组、拖拽合并、批量管理与灯箱人脸框标注。
- **宠物识别**：自动找出照片和视频里的猫与狗，并提示对应宠物身份供确认（`YOLOX-tiny + DINOv2-small`，Apache-2.0 协议，按需下载，本机运行）。
- **离线语义搜图与单次统一 AI 扫描**：内置 Chinese-CLIP 中文自然语言语义搜图与「以图搜相似」，通过统一单次解码管线并行完成人脸、宠物与语义索引，大幅降低磁盘与 CPU 占用。

### 智能压缩、全格式媒体与 Vlog 创作
- **智能压缩工作台**：内置原生 Rust **MozJPEG**（默认质量 92、渐进式与 Trellis 优化）、**oxipng** 无损 PNG 优化、HEIC 预览与转换、以及 FFmpeg **H.265 / HEVC** 视频转码（最高 1080P、CRF 21、AAC 192 kbps）。默认完整保留原文件，支持**压缩前后滑杆对比**、持久化断点续传队列、失败重试及确认后安全移入系统回收站。
- **广泛格式支持与实况编辑**：内置相机 **RAW** 预览与拍摄参数读取（`DNG、CR2、CR3、NEF、ARW、RAF、ORF、RW2、PEF、SRW` 等）、**Apple 实况照片**（兼容 HEVC `.mov` 播放）与安卓动态照片、独立**音频库**、无损旋转/镜像/裁剪/光影调色，支持将原文件直接拖入外部剪辑软件或拖拽外部文件导入。
- **Vlog 制作**：把一次出游或选中的照片和视频自动串联成短片，支持自动挑片、8 种转场效果、标题字幕、缓慢推近，以及本地配乐或内置免费音乐库检索试听（Kevin MacLeod，incompetech.com，CC BY 4.0，片尾自动署名）；Windows 开箱即用，其他平台需 FFmpeg。

### 引用存储、隐私保护、极致性能与局域网访问
- **文件夹「引用」模式与多存储管理**：以只读引用方式统一管理本地文件夹、NAS（SMB / UNC / 挂载目录）与 **Cloudflare R2**（原生 AWS SigV4 S3 API），绝不擅自复制或改写原始文件；支持跨存储复制、归档备份与迁移，以及格式分布与压缩节省空间统计。
- **整理成果跟着照片走 & 数据目录安全迁移**：星级、标签、相册、人物和宠物名称同步写入照片目录旁的 `.shibapix`，多台电脑打开同一文件夹或 NAS 即刻共享；支持回收站恢复、每日自动备份，以及数据/缓存目录安全迁移（含异常自动回滚）。
- **两级重复检测与批量工具**：SHA-256 精确查重 + 64 位 dHash 视觉相似查重，一键「保留最佳」；支持模板化批量重命名（实时预览）、移动、复制与安全删除确认。
- **三级缩略图缓存与零卡顿体验**：WebView 不可变缓存（L0）+ 64 MB 内存 LRU 缓存（L1，零 SQLite 锁、零硬盘读取）+ 本机 SSD 独立缓存（L2）+ 扫描单次读盘生成缩略图、增量快跳过（`size+mtime`）、Singleflight 去重与并发解码限流，大容量机械盘/NAS 依然保持 60fps 流畅浏览。
- **手机扫码局域网访问**：侧栏开启「手机访问」后，同局域网手机扫码即可在浏览器浏览照片墙、播放视频、下载原图、收藏打星或上传照片到指定目录；无法修改或删除已有文件。默认关闭，传输未加密，请仅在信任的局域网内使用。

---

## 连接 AI 助手（MCP）

在 **设置 → AI 助手** 中开启后，按所用客户端选择接入方式：

- **Claude Desktop 等 MCP 客户端**：点击「复制 MCP 配置」，粘贴至客户端的 MCP 配置文件并重启。
- **Claude Code**：点击「复制 Claude Code 命令」并在终端中执行。

开启后即可直接对话（使用时需保持 ShibaPix 运行）：
> *“找出 10 月 3 日的视频和最好的 20 张照片，在 ShibaPix 里给我看。”*  
> *“把 10 月的旅行做成一分钟的 vlog，换地点时加一句字幕。”*

> **隐私提示**：AI 助手查看的缩略图、文件名和相册名会发送给对应的模型服务商；人名与拍摄地点默认不提供，需在设置中单独开启。

| 工具 | 作用 |
| --- | --- |
| `get_status` | 图库概况与存储状态 |
| `list_days` | 每天或每月有多少照片和视频 |
| `find_names` | 查找相册、标签、宠物和人物名称 |
| `search_media` | 按日期、类型、相册、标签、宠物、星级等条件查找 |
| `get_media` | 获取文件路径和完整拍摄信息 |
| `preview_media` | 返回带编号的缩略图拼图；单个视频返回整段抽帧 |
| `show_in_app` | 在 ShibaPix 界面中直接定位并选中 |
| `group_events` | 将同一时间段拍摄的照片和视频聚类为事件 |
| `pick_best` | 从时段或相册中挑选画质佳、不重复的精选及视频高光片段 |
| `find_music` | 按情绪、风格、速度与时长搜索免费音乐（会联网） |
| `get_vlog` | 查看 vlog 草稿及每个镜头预览 |
| `save_vlog` \* | 新建或修改 vlog 草稿（镜头、顺序、时长、标题、字幕、配乐） |
| `render_vlog` \* | 将草稿渲染为 MP4 输出到导出文件夹 |
| `export_media` \* | 复制到导出文件夹中的新目录（支持自动编号与转 JPEG） |
| `import_media` \* | 将本机文件复制进图库并可加入指定相册 |
| `organize_media` \* | 加入相册、添加标签、收藏、为未打星照片打星 |
| `get_job`、`cancel_job` \* | 查询或取消导出、导入及视频生成进度 |

<sub>\* 带 <code>*</code> 的工具需先在设置中打开「允许导出、导入和整理」。除 vlog 草稿外均为纯增量操作，不会删除、移动、重命名或覆盖任何已有文件。</sub>

本地脚本也可直接通过 HTTP 调用全部工具。服务地址与每次启动随机刷新的令牌保存在数据目录的 `ai-access.json` 中；访问 `GET /v1/tools` 可获取完整工具列表与参数定义：

```powershell
$a = Get-Content "$env:LOCALAPPDATA\app.shibapix.desktop\ai-access.json" | ConvertFrom-Json
Invoke-RestMethod "$($a.url)/v1/tools/search_media" `
  -Method Post `
  -Headers @{ Authorization = "Bearer $($a.token)" } `
  -Body '{"from":"2026-10-03","type":"video"}'
```

---

## 默认压缩策略

| 媒体类型 | 引擎 / 编码 | 默认参数 |
| --- | --- | --- |
| **JPEG** | MozJPEG（内置） | 质量 92、渐进式编码与 Trellis 量化优化 |
| **HEIC / HEIF** | 预览与转换 | 自动解码预览，可选转换为 MozJPEG Q92 |
| **RAW**（`DNG / CR2 / CR3 / NEF / ARW / RAF / ORF / RW2 / PEF / SRW…`） | 相机内嵌预览 & EXIF | 开箱即用，直接读取内嵌预览图与拍摄参数 |
| **PNG** | oxipng（内置） | 无损体积优化 |
| **视频** | FFmpeg H.265 / HEVC | 最高 1080P、CRF 21、AAC 192 kbps |
| **原始文件** | 安全保留策略 | 默认完整保留，仅在用户确认后移入系统回收站 |

---

## 架构与技术栈

| 层级 | 核心技术 |
| --- | --- |
| **桌面容器** | Tauri 2（Windows / macOS / Linux）、自定义 `shibapix://` 媒体协议、内置在线更新器 |
| **Rust 后端工作区** | 模块化 Crate：`store`、`media`、`faces`、`storage`、`core`、`shibapix-desktop` |
| **前端界面** | React 19、TypeScript、Tailwind CSS v4、Radix UI、TanStack Virtual、Zustand、Leaflet |
| **图像与视频引擎** | `mozjpeg`、`oxipng`、`fast_image_resize`、`kamadak-exif`、Windows Media Foundation / FFmpeg |
| **离线 AI 推理** | 纯 Rust `tract-onnx`（SCRFD + ArcFace / MobileFaceNet、YOLOX-tiny + DINOv2、Chinese-CLIP） |
| **数据库与云存储** | 内嵌 SQLite（`rusqlite` bundled）、原生 AWS SigV4 S3 兼容 API（Cloudflare R2） |

---

## 开发与构建

### 环境要求

- **Rust 1.90+** & Cargo
- **Node.js 22+** & npm
- **可选依赖**：`ffmpeg` / `ffprobe`（用于 H.265 视频转码与非 Windows 视频缩略图，亦可在应用内一键安装）；`magick`（用于 Windows/Linux 下 HEIC 解码及无内嵌大预览图的 RAW 文件）

### 常用命令

```bash
# 安装前端依赖
npm install

# 启动跨平台桌面开发版
npm run app

# 前端类型检查、单元测试与生产构建
npm run typecheck
npm run test:ui
npm run build

# Rust 工作区单元测试与编译检查
cargo test --workspace --exclude shibapix-desktop
cargo check --workspace
```

---

## 开源协议

基于 **GPL-3.0-or-later** 协议开源，详见 [LICENSE](LICENSE)。
