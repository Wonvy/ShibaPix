# ShibaPix（小柴相册）

**ShibaPix — Your Photos, Your Memories.**  
小柴相册，让每一份回忆井井有条。

一款基于 **Tauri 2 + Rust + React/TypeScript/Tailwind CSS v4** 构建的跨平台个人照片与视频管理中心（支持 Windows / macOS / Linux），继承 ShibaPost 的克制设计语言与主题体系，并专为照片与视频管理打造了全新的照片优先画廊布局。

## 核心能力

- **文件夹引用模式（Reference Mode）**：以只读引用方式添加本地文件夹与 NAS（SMB 网络共享），独立维护 SQLite 索引与缩略图缓存，绝不复制或擅自修改原始文件。
- **照片优先沉浸浏览**：按拍摄时间自动分组的虚拟化自适应比例 / 网格时间轴、右侧年份滑轨、相册管理、收藏、高清灯箱（缩放/平移/幻灯片播放/胶片底栏）、Range 流式视频播放与按需展开的 EXIF 信息面板。
- **智能压缩工作台**：
  - JPEG：内置 **MozJPEG**（默认质量 92、渐进式与 Trellis 优化）
  - PNG：内置 **oxipng** 无损优化
  - HEIC：自动预览与 MozJPEG 转换
  - 视频：FFmpeg **H.265 / HEVC**（最高 1080P、CRF 21、AAC 192kbps）
  - 默认保留原始文件，支持**压缩前后滑杆对比**、持久化任务队列、失败重试与确认后安全清理原文件（移至系统回收站）。
- **离线人脸识别与人物聚类**：基于纯 Rust `tract-onnx` 本地推理（按需下载或手动导入 UltraFace + MobileFaceNet ONNX 模型），自动提取人脸框与特征向量、聚类人物、支持重命名、合并人物、照片内人脸框标注与按人物筛选。
- **重复检测与批量文件管理**：SHA-256 精确查重 + 64 位 dHash 视觉相似查重、一键择优保留、批量重命名（模板预览）、移动、复制与安全删除确认。
- **多存储与空间统计**：支持本地文件夹、NAS（SMB）与 **Cloudflare R2（S3 Compatible API，原生 AWS SigV4 签名）**，支持跨存储复制、归档与迁移，以及格式分布与压缩节省空间统计。
- **主题、语言包与在线更新**：深色 / 浅色 / 纸张质感（含可关闭纸张纤维纹理）、9 款主题强调色与对比度安全自定义色、中英文及自定义 JSON 语言包导出导入、Tauri 2 跨平台在线更新。

## 开发与构建

```bash
# 安装前端依赖
npm install

# 前端类型检查与单元测试
npm run typecheck
npm run test:ui
npm run build

# Rust 工作区单元测试
cargo test --workspace --exclude shibapix-desktop

# 启动跨平台桌面开发版
npm run app
```
