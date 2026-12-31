# WReader — Windows 轻量 TXT 小说阅读器

基于 Tauri 2 的 Windows 桌面 TXT 小说阅读器。单文件 exe 仅约 2.8 MB，无需安装、绿色便携。

![技术栈](https://img.shields.io/badge/Tauri-2-blue) ![平台](https://img.shields.io/badge/platform-Windows-lightgrey) ![协议](https://img.shields.io/badge/license-GPL--3.0-green)

## 界面预览

![WReader 主界面](docs/screenshot.png)

无边框窗口，顶部为自绘工具栏：左上角为书架、搜索、目录、导入 TXT，右侧为字号、上一章/下一章、深浅色切换、主题与书源设置、最小化/最大化/关闭；工具栏底边为横向阅读进度条。书架、搜索、目录三个侧栏按需展开且互斥，书源管理为独立弹出页面。

## 功能特性

- **书架**：左上角书架图标打开侧栏，展示所有已导入的本地 TXT 与在线书源书籍（封面首字、作者、章数、来源、阅读进度），支持导入本地 TXT、点击切换、移除（仅移除记录，不删原文件）
- **搜索**：左上角搜索图标打开侧栏，可按书名/作者与正文全文搜索（范围可选全部书籍或当前书籍），正文命中高亮显示，点击直接跳到对应章节并高亮关键词；`Ctrl+F` 快速打开
- **书源管理**：设置面板 →「书源管理」弹出独立页面，支持导入书源文件（JSON / base64+gzip）、粘贴 JSON 导入、新建、筛选、编辑、启用/停用、删除；导入为增量合并（同名更新、脚本变化时版本号 +1）；每个书源带独立测试页，可依次验证 search → getDetails → getChapterContent 并一键加入书架
- **打开小说**：支持 UTF-8 / UTF-16 / GBK(GB18030) 自动编码探测，支持文件拖放，最大 150 MB；导入时即完成章节查找并将章节标题与正文写入数据库
- **章节解析**：自动识别 `第X章/回/卷` 等常见章节标题，可筛选的章节目录，相邻重复空白章节自动去重；在线书籍章节正文按需抓取并缓存入库
- **排版**：两端对齐、字号（Ctrl+滚轮 / Ctrl±）、行距、段间距、正文宽度、多种字体，末行间距与正文一致
- **主题**：深色 / 浅色 / 护眼 / 暖夜预设 + 自定义配色，主题即时生效
- **SQLite 存储**：配置项、书籍信息、章节正文、书源全部存放在 exe 同目录的 SQLite 数据库 `<exe名>.db` 中，可在设置中更改保存位置；首次启动会自动迁移旧版 `<exe名>_config.json` 与 `booksource.json` 并导入上次阅读的 TXT；阅读进度、窗口位置大小、最后阅读书籍自动记忆
- **无边框窗口**：自绘标题栏，工具按钮集成在标题栏，支持拖动/双击最大化
- **自动更新**：启动静默检测 + 设置页手动检测（GitHub Releases API + Atom 双源），弹窗提示、多线程分块下载、下载完成后自动替换升级
- **体积**：单文件 exe ≈ 2.8 MB，安装包 ≈ 1.4 MB

## 下载

前往 [Releases](https://github.com/SJJ-dot/win-reader/releases) 下载：

- `wreader.exe` — 单文件版，双击即用
- `WReader_x.y.z_x64-setup.exe` — NSIS 安装包

## 发版 / 自动打包

推送 `v*` 标签即触发 GitHub Actions 构建，版本号取自标签，产物自动上传到 Release：

```powershell
git tag v0.1.0
git push origin v0.1.0
```

## 配置与数据

| 内容 | 位置 |
|---|---|
| 配置 / 书籍 / 章节 / 书源（SQLite） | exe 同目录 `<exe名>.db`（可在设置中自定义位置） |
| 旧版 JSON 配置 | 首次启动自动迁移进数据库，不再使用 |
| WebView2 缓存 | `%LOCALAPPDATA%\com.reader.wreader\` |

## 开源协议

[GPL-3.0](LICENSE)
