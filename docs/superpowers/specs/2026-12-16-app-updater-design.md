# Deck Pane 在线更新设计方案（v1.2.0+）

## 1. 背景与目标

为 Deck Pane（Tauri 2.2 + Windows NSIS / Portable 双分发桌面应用）接入安全、低打扰的在线更新能力：
- **仅对 NSIS 安装版**提供「检查 → 下载 → Minisign 公钥验签 → 优雅退出 → 覆盖安装重启」闭环；
- **绿色便携 ZIP 版**正常展示新版信息与更新日志，但明确提示「当前为绿色便携版，不支持原地在线更新」，引导前往 GitHub Release 下载新便携包覆盖；
- **纯 GitHub Releases 托管**：清单固定走 `https://github.com/lylyuanliang/deck-pane/releases/latest/download/latest.json`；
- **低频静默检查 + 红点提示 + 开关可控**：冷启动延迟静默检查（24 小时冷却期），发现新版后仅在设置中心导航与版本卡显示红点提醒，不主动弹打扰窗。

---

## 2. 技术路线：官方 `tauri-plugin-updater` 核心 + 工程适配

### 2.1 Cargo 依赖特性隔离
- 启用 `tauri-plugin-updater = { version = "2", default-features = false, features = ["native-tls", "system-proxy", "zip"] }`：
  - 复用 `Cargo.toml` 既有的 `reqwest` + `native-tls`（Windows SChannel，信任系统根证书，无需编译 `rustls`）；
  - 启用 `system-proxy` 以自动继承 Windows 系统代理；
  - 前端不直接暴露底层插件权限，统一通过 Rust 受控 Tauri Command 收口。

### 2.2 运行态分流规则（NSIS vs 绿色便携）
基于 [package_windows.py](file:///d:/file_save/workspace/github/tool-dock/scripts/package_windows.py) 与 [paths.rs](file:///d:/file_save/workspace/github/tool-dock/src-tauri/src/storage/paths.rs)：
- `detect_install_mode(exe_dir)`:
  - 当 `exe_dir.join("uninstall.exe").exists()` 且 `!exe_dir.join("PORTABLE-README.txt").exists()` 且 `!exe_dir.join("data").exists()` 时判定为 `installed`（NSIS 安装版）；
  - 其余情况判定为 `portable`（绿色便携版或本地直接运行产物），服务端与客户端双重拦截原地更新调用。

### 2.3 低频检查冷却与优雅退出
- 缓存文件：`cache_dir/app_update_state.json`，记录 `lastCheckedAt`、最近状态、版本号、发布日期与更新日志；
- **24h 冷却**：启动 10 秒后后台异步触发，若 `settings.autoCheckUpdates == false` 直接跳过；若距 `lastCheckedAt` 不足 24h 直接回放缓存状态（不发起网络请求）；
- **安全重启前清理**：`download_and_install_app_update` 在下载及 Minisign 验签完成后，显式调用 `cleanup_on_exit` 执行 SQLite WAL checkpoint、桌面图标还原与 Win32 钩子关闭，再移交给 `update.install(bytes)` 与 `app.exit(0)`（并由 `nsis/hooks.nsh` 的 `taskkill` 做双保险）。

---

## 3. CI 发布流水线与本地构建兼容

- `src-tauri/tauri.conf.json`：保持 `bundle.createUpdaterArtifacts = false`，写入 `plugins.updater`（含 Minisign 公钥与 GitHub `latest.json` endpoint，`windows.installMode = "passive"`）；保证本地日常 `npm run dev` / `build_local.ps1` 在无私钥时正常构建；
- 新增 `src-tauri/tauri.updater.conf.json`：`{ "bundle": { "createUpdaterArtifacts": true } }`；
- `.github/workflows/release.yml`：注入 `TAURI_SIGNING_PRIVATE_KEY` 与 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`，使用 `--config src-tauri/tauri.updater.conf.json` 构建；
- `scripts/package_windows.py` 与 `scripts/generate_release_notes.py`：收集 NSIS `.exe.sig` 签名文件并生成标准的 `latest.json`（含 `version`、`notes`、`pub_date`、`platforms["windows-x86_64"]` 的签名与 Release 下载链接），随 `.exe` / `.zip` / `SHA256SUMS.txt` 一并上传至 GitHub Release。

---

## 4. 设置与外观交互

- `DockSettings` 新增：
  - `autoCheckUpdates?: boolean`（默认 `true`）
  - `ignoredAppVersion?: string`（用户点「跳过此版本」时记录，之后红点隐藏直到更高版本发布）
- 「设置与插件中心 → 通用与双态」：
  - 左侧导航按钮右侧：当存在未忽略新版时展示小红点 `nav-general-update-dot`；
  - 顶部新增「版本与在线更新」区块：当前版本、运行模式、24h 自动检查开关、手动「检查更新」、更新日志、下载进度条、`立即更新并重启` / `跳过此版本` / 便携版提示与跳转 Release 按钮。
