# WReader — Windows 轻量 TXT 小说阅读器

基于 Tauri 2 的 Windows 桌面 TXT 小说阅读器。单文件 exe 仅约 2.8 MB，无需安装、绿色便携。

![技术栈](https://img.shields.io/badge/Tauri-2-blue) ![平台](https://img.shields.io/badge/platform-Windows-lightgrey) ![协议](https://img.shields.io/badge/license-GPL--3.0-green)

## 功能特性

- **打开小说**：支持 UTF-8 / UTF-16 / GBK(GB18030) 自动编码探测，支持文件拖放，最大 150 MB
- **章节解析**：自动识别 `第X章/回/卷` 等常见章节标题，可筛选的章节目录，相邻重复空白章节自动去重
- **排版**：两端对齐、字号（Ctrl+滚轮 / Ctrl±）、行距、段间距、正文宽度、多种字体，末行间距与正文一致
- **主题**：深色 / 浅色 / 护眼 / 暖夜预设 + 自定义配色，主题即时生效
- **便携配置**：配置默认保存在 exe 同目录（`<exe名>_config.json`），可在设置中自定义保存位置；阅读进度、窗口位置大小、最后阅读章节自动记忆
- **无边框窗口**：自绘标题栏，工具按钮集成在标题栏，支持拖动/双击最大化
- **自动更新**：启动静默检测 + 设置页手动检测（GitHub Releases API + Atom 双源），弹窗提示、多线程分块下载、下载完成后自动替换升级
- **体积**：单文件 exe ≈ 2.8 MB，安装包 ≈ 1.4 MB

## 下载

前往 [Releases](https://github.com/SJJ-dot/win-reader/releases) 下载：

- `wreader.exe` — 单文件版，双击即用
- `WReader_x.y.z_x64-setup.exe` — NSIS 安装包

## 从源码构建

依赖：Node.js（仅用于安装 Tauri CLI）、Rust stable、Windows 10/11（自带 MSVC）。

```powershell
npm i -g @tauri-apps/cli
cd src-tauri
tauri build
```

产物：

- 单文件：`src-tauri/target/release/wreader.exe`
- 安装包：`src-tauri/target/release/bundle/nsis/WReader_*_x64-setup.exe`

## 发版 / 自动打包

推送 `v*` 标签即触发 GitHub Actions 构建，版本号取自标签，产物自动上传到 Release：

```powershell
git tag v0.1.0
git push origin v0.1.0
```

## 配置与数据

| 内容 | 位置 |
|---|---|
| 主题 / 排版 / 进度 | exe 同目录 `<exe名>_config.json`（可自定义） |
| WebView2 缓存 | `%LOCALAPPDATA%\com.reader.wreader\` |

## 开源协议

[GPL-3.0](LICENSE)
