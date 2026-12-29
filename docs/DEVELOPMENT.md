# Deck Pane 开发与发版指南

> 本文档面向仓库贡献者与维护者，汇总版本规范、CI 自动发版、本地构建、目录结构与验证门禁。终端用户操作说明见 [USAGE.md](USAGE.md)，架构细节见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 版本规范与自动发版

- **正式 Release Tag 规范**：`vX.Y.Z`（3 段语义化版本，如 `v2.4.0`），每次正式发版**至少递增其中一位**；仅用于触发 GitHub Release（带 `-beta` / `-rc.1` 等后缀时自动标为 Pre-release）。
- **开发调试构建规范**：`vX.Y.Z.<时间戳>`（4 段格式，如 `v2.4.0.202612281100`），只迭代第 4 位时间戳；运行 `npm run dev:build` 自动输出至 `dist-dev/<tag>/` 且不改动仓库内清单版本号。
- **CI 自动构建与发布**（[.github/workflows/release.yml](../.github/workflows/release.yml)）：推送 `v*` Tag 或手动触发 `workflow_dispatch` 后，先在 `windows-latest` 执行全部类型检查、单测、Rust fmt/clippy 与 `cargo test`，再产出并校验免管理员用户态 NSIS 安装包、Minisign 签名 `.sig`、`latest.json` 与绿色 `.zip` 便携包；最后生成更新日志、`SHA256SUMS.txt` 并发布 Release，同时回写产物校验哈希至 [version.json](../version.json)（`[skip ci]`）。

```powershell
# 标准发版命令（不会由脚手架自动提交或推送）
npm run version:bump patch
git add -- version.json package.json src-tauri/Cargo.toml src-tauri/tauri.conf.json src-tauri/src/mail/presets.rs
git commit -m "chore(release): 升级版本至 v2.4.1"
git tag v2.4.1
git push origin main --tags
```

默认构建产物位置（名称随当前工作区 `productName` / Cargo 包名生成）：

- 绿色可执行文件：`src-tauri/target/release/deck-pane.exe`
- NSIS 安装包：`src-tauri/target/release/bundle/nsis/Deck Pane_<version>_x64-setup.exe`

本地一键构建与校验：

```powershell
.\scripts\build_local.ps1 -CleanRelease -StopRunningApp
```

`-StopRunningApp` 只关闭当前仓库构建目录（`src-tauri\target`、`dist-dev`、`dist-release`）中的 Deck Pane 实例，不会结束已安装版或其他目录中的进程。

## 目录结构

```text
deck-pane/
├── index.html / drawer.html / settings.html / capsule.html / command-bar.html
├── bundled-plugins/                           # 随应用分发的 5 个内置插件源（构建时映射成安装目录的 bundled/）
├── src/
│   ├── windows/       # DesktopApp / DrawerApp / SettingsApp / CapsuleApp / CommandBarApp
│   ├── components/    # CardShell、ContainerCard、NotesCard、LayoutHistoryPanel、FloatingOrb 及各类卡片
│   ├── shared/        # types / ipc / layoutEngine / settingsNav / cardBus / reminderOccurrence / themeEngine / pluginBridge
│   └── __tests__/     # Vitest 回归测试套件
├── src-tauri/src/
│   ├── commands/      # AppState、异步窗口调度与全部 Tauri IPC 命令（按子域拆分）
│   ├── ai/            # AI 编排、Provider 适配、工具发现、MCP 与记忆
│   ├── bus/           # 卡片消息总线与防环因果守卫
│   ├── reminders/     # 提醒时间模型、SQLite 存储、调度器与通知
│   ├── sync/          # WebDAV 云同步清单、合并引擎与墓碑管理
│   ├── storage/       # 原子 JSON / 随笔 / 保险箱 / 剪贴板 / 邮件缓存 / 隐私会话 / 存储维护
│   ├── mail/          # IMAP / SMTP / EWS（Exchange）、LDAP、服务商预设、Gmail OAuth2 PKCE
│   ├── plugins/       # 清单校验、市场安装与本地插件加载
│   ├── win32/         # 桌面挂载、置顶覆盖、虚拟桌面、鼠标穿透、边缘热区、亚克力、快捷键与 Windows Hello
│   ├── dual_mode.rs   # 双态切换与隐私锁失焦防死锁控制
│   ├── ingress.rs     # 本地事件网关 HTTP 服务
│   └── updater.rs     # tauri-plugin-updater 后台巡检、退避重试与 Minisign 验签安装
├── docs/              # USAGE.md、DEVELOPMENT.md、ARCHITECTURE.md、EXTENSION-GUIDE.md、设计规格书
└── LICENSE            # MIT 开源协议
```

## 开发与验证

提交或打包前请确保以下检查全部通过（详细工程规范见 [ARCHITECTURE.md](ARCHITECTURE.md) 与 [AGENTS.md](../AGENTS.md)）：

```powershell
npx tsc --noEmit                                                       # TypeScript 类型检查
npx vitest run                                                         # 前端单元测试与组件测试
npm run build                                                          # 前端生产构建校验
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check              # Rust 格式检查
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml                        # Rust 单元测试
```

## 已知限制

- **仅支持 Windows**：核心交互深度依赖 Win32 桌面层（`WorkerW`/`Progman`）、DWM 亚克力、DPAPI 与 Windows Hello。
- **邮箱卡片**：收发已通（IMAP 收件 + SMTP 发件、Exchange EWS、富文本、≤10MB 附件、本地草稿、LDAP/GAL 通讯录），暂未覆盖撤回/定时发送、离线队列与多文件夹浏览；企业邮箱的 SMTP 登录名形态需按现场用「测试发件通道」自检。
