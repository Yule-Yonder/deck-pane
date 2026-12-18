<div align="center">

# Deck Pane

**Windows 桌面双态效率工作台：桌面壁纸层铺开 Bento 卡片，工作时从屏幕边缘滑出抽屉，两态共享同一份数据。**

[![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D4?logo=windows&logoColor=white)](https://github.com/lylyuanliang/deck-pane)
[![Tauri](https://img.shields.io/badge/Tauri-2.2-24C8DB?logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-2021-000000?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

`windows` · `tauri` · `rust` · `desktop-app` · `bento` · `productivity` · `edge-drawer` · `organizer`

</div>

---

## 核心特性

### 双态协同引擎
- **桌面散开态（Desktop）**：多卡片在桌面壁纸层独立定位与自由缩放（16px 微网格吸附），空白区域 100% 鼠标穿透；拦截 `Win+D` 最小化消息不闪退；重叠卡片点击任意位置即时置顶。
- **边缘抽屉态（Drawer）**：鼠标划入屏幕边缘中段 4px 感应条自动滑出（支持全屏静默防误触与多屏跨屏边避让），采用原生 DWM 亚克力材质，取完即走、隐藏即挂起释放内存。
- **全局控制球**：56px 桌面可拖拽悬浮控制球，悬停展开扇形菜单（新建卡片 / 切换主题 / 重排紧凑布局 / 纯净桌面一键隐藏 / 设置与插件中心）。

### 外观定制与布局恢复
- **三套内置主题 & 绝对透明度**：提供「清爽浅色磨砂」「自适应通透玻璃」「温和深灰云母」，支持 `30% 通透 ~ 100% 实心` 卡片透明度实时调节，切主题自动同步默认浓度。
- **桌面布局历史记录**支持在拖动、缩放或重排卡片前自动备份，连续调整会合并，最多保留 20 条，可收藏。在「设置 → 主题与外观」中可查看缩略图与桌面快捷整理的布局明细。恢复会还原卡片位置、尺寸、显隐与快捷整理布局，保留随笔、待办等内容。
- **卡片设置浮层**：各卡片右上角齿轮统一打开贴靠卡片外侧的设置浮层（无全屏暗遮罩），配置与尺寸修改即时生效，点击外部、窗口失焦或按 Esc 自动保存并关闭。

### 数据隐私与本地安全
- **密钥保险箱 & 会话锁**：敏感密码、邮箱授权码与 OAuth2 Token 经 Windows DPAPI 包装 + AES-256-GCM 加密写入 `vault/secrets.enc`，前端全程零明文暴露；支持 Windows Hello / 主密码解锁与失焦/超时自动锁定。
- **隔离防护**：剪贴板密码复制 30 秒自动清空；邮箱 HTML 正文先做安全清洗后再通过 `sandbox=""` 无脚本 `iframe` 渲染。
- **零侵入便携存储**：运行时数据默认置于 `%APPDATA%/deck-pane` 或同级便携 `data/` 目录，支持自定义数据根目录、滚动原子快照写入与配置 JSON 导入导出。

---

## 内置卡片与扩展插件

核心卡片直接内置宿主，其余扩展能力全部以 `<id>/manifest.json` 声明式接入：其中 **4 个核心插件随应用分发**（源码在 `bundled-plugins/`，安装后落在 `<安装目录>\bundled\`），剪贴板、快捷命令台、系统监控番茄钟这 3 个从插件市场安装：

| 分组 | 卡片 / 插件 | 实例约束 | 说明 |
| :--- | :--- | :--- | :--- |
| 核心卡片 | 通用容器 (`container`) | 多实例 | 支持拖放应用/脚本/网页/文件夹及关联保险箱凭据入口 |
| 核心卡片 | 文件夹镜像 (`folder_mirror`) | 多实例 | 实时映射本地目录，支持在目录或终端中打开 |
| 核心卡片 | Markdown 随笔 (`notes`) | 多实例 | 独立 Markdown 文件持久化 + SQLite FTS5 全文检索 |
| 核心卡片 | 密钥保险箱 (`vault`) | 唯一 | DPAPI + AES-256-GCM 加密凭据管理（联动邮箱账号安全存储） |
| 官方插件 | 邮箱聚合 (`builtin.mail`) | 唯一 | 对接 QQ / 163 / 企业邮箱 / Gmail：多账号未读聚合、原文阅读、SMTP 发件（PLAIN / NTLM）、富文本写信与附件、本地草稿、LDAP 通讯录拼音补全 |
| 官方插件 | 桌面快捷整理 (`builtin.desktop-organizer`) | 唯一 | 按类型自动分类或自定义矩形分区，支持拖拽排序与隐藏系统桌面图标 |
| 官方插件 | 剪贴板历史 (`builtin.clipboard`) | 唯一 | 文本与图片历史管理、关键字搜索、星标置顶与自动配额清理 |
| 官方插件 | Todo 待办清单 (`builtin.todo`) | 唯一 | 优先级筛选与双态实时同步 |
| 官方插件 | 快捷命令台 (`builtin.commands`) | 唯一 | 一键执行预设命令并截断展示最近输出 |
| 官方插件 | 系统监控 & 番茄时钟 (`builtin.monitor-pomodoro`) | 单卡 / 多实例 | 轻量 CPU / 内存占用监控与专注计时 |
| 官方主题 | 主题资产包 (`builtin.themes`) | 主题扩展 | 提供 3 套官方磨砂 / 玻璃 / 云母设计令牌主题 |

> 「唯一」卡片在画廊创建过一次后置灰并标记「已添加」，同时有后端/工作区双重防重复守卫（已隐藏卡片同样计入）。

### 桌面快捷整理怎么分区

- 点卡片右上角齿轮打开「卡片设置」，在「展示模式」中直接选择「分类列表」「自由分区」或「3D 轮播」，修改即时生效；三种模式共用分区和图标顺序。
- 在「自由分区」下可点「编辑分区」调整，或点「智能分组」按名称和扩展名预览分组，勾选需要的内容后生成分区。分组在本地完成，保留手绘分区；已编辑的原始分类默认不参与，无法识别的应用归入「其他应用」。
- 「卡片设置」的「排列样式」可切换磁贴流 / 方格墙，「图标尺寸」提供 4 档预设；纯图标网格主题下直接显示尺寸档位。想调整单个图标的大小时，在「自由分区 → 编辑分区」里点图标右上角下拉框选小、中、大，中号沿用当前卡片设置。
- 「3D 轮播」模式下，在「3D 切换形态」中选择「3D 环」「3D 卡廊」或「3D 扇面」。点击底部分区名可直接跳转，也可以用滚轮、左右拖动、方向键或底部箭头切换分区；卡内列表可滚动时优先浏览列表，滚到边缘后继续滚动即可切换分区。
- 在「3D 切换形态」下方点「场景背景」入口，可选择星空、草原、大海或本地 JPG、PNG、WebP 图片，调节不透明度后点「应用」。背景覆盖整张桌面快捷整理卡片，不影响单个分区的壁纸。布局历史会记录 3D 样式和背景。自选图片保存在配置目录的 `organizer-wallpapers` 下，跨设备迁移时请一并复制。
- 在「设置 → 边缘与热区」选择「仅鼠标悬停」「仅快捷键」或「同时启用」（默认）。鼠标悬停从停靠边滑出，快捷键在光标所在屏幕居中置顶。两种方式打开同一个抽屉，共享显隐、排序、搜索和分页。在「通用与双态」中勾选桌面快捷整理后，它会同时出现在两个入口。
- 默认按 Shift + 空格呼出或收起抽屉，可在「边缘与热区」或「全局快捷键」重新录制。居中时移出鼠标不会收起，未钉住时启动工具、打开文件夹或按 Esc 会收起。旧版优先保留自定义抽屉键，其次沿用原快捷启动键。

首次使用「自由分区」时，会按应用与快捷方式、网页捷径、桌面文件夹、桌面文件生成有内容的分区。已保存的布局会保留，包括手动清空后的布局。

在空白处按住鼠标左键拖出矩形，拖动标题移动分区，拖动右下角调整大小。靠近对齐线 6 像素以内会自动吸附并显示辅助线，按住 Alt 暂停吸附。分区不能重叠。点铅笔改名，按 Esc 可取消拖动或改名。

拖动图标排序或换区，松手后自动保存。点「未分区」标题收起或展开，收起时仍可把图标拖到标题上。点「完成」恢复打开和右键操作，点「编辑分区」继续调整，切回「分类列表」会保留布局。

点分区标题栏的图片按钮，选择 16 MB 以内的 JPG、PNG 或 WebP 图片，调整不透明度后点「应用」。壁纸仅作用于所在分区。为便于恢复历史快照，本地数据目录下的 `organizer-wallpapers` 会保留压缩后的图片。配置 JSON 只记录图片编号，迁移到另一台电脑时请一并复制该目录。

需要保留某一版布局时，前往「设置 → 桌面布局」，点「保存当前布局」。选中记录后展开「布局明细」，可查看分区名称、坐标、大小、图标顺序、壁纸不透明度和未分区折叠状态。旧快照没有分区信息，恢复时保留当前分区。

卡片标题栏的 `⋯` 菜单提供「刷新桌面项目」、锁定分类时的「恢复显示全部分类」等操作；不再提供按分类拆分为多张独立卡片的「拆分区」功能。

分区只改变卡片里的显示，不移动或删除桌面文件。移除分区后，里面的图标回到「未分区」。布局按文件路径匹配，新增或改名的项目刷新后会出现在「未分区」。

### 插件怎么装

| 方式 | 操作 | 落点 |
| :--- | :--- | :--- |
| 插件市场（推荐） | 设置 → 插件管理 → 发现 → 安装 | `<安装目录>\plugins\<插件id>\` |
| npm | `npm install @deckpane/xxx` 后把包目录拷过去 | 同上 |
| 手动 | 下载 Release 的 `.tgz`，解压后整个目录拷过去，再点「热重载插件」 | 同上 |

三种方式装出来的是同一份插件，**只维护 `<安装目录>\plugins\` 一个位置**；随应用分发的内置插件在 `<安装目录>\bundled\`，升级时只覆盖后者，用户插件不受影响。1.0.0 及以前装在 `%APPDATA%\deck-pane\plugins\` 的插件，升级后首次启动会自动迁移过来（程序目录不可写时保留原处）。

---

## 技术栈

| 层次 | 技术选型 |
| :--- | :--- |
| **桌面框架** | Tauri 2.2 · Rust 2021 · `windows-rs` 0.58 · WebView2 |
| **前端界面** | React 19 · TypeScript 5.7 · Tailwind CSS v4 · Vite 6 |
| **持久化与安全** | 原子写盘 JSON（`cards.json` / `settings.json` / `layout_history.json`）、`notes/*.md` + SQLite FTS5、`data.db`（剪贴板与邮件缓存）、`vault/secrets.enc`（DPAPI + AES-256-GCM + Argon2） |
| **质量保障** | `cargo test` · `cargo clippy` · `cargo fmt` · `tsc --noEmit` · Vitest & React Testing Library |

---

## 快速开始

### 环境要求
- Windows 10 / 11（依赖 Win32 桌面层 API、DPAPI、Windows Hello 与 WebView2 运行时）
- Node.js ≥ 20 与 npm
- Rust `stable` 工具链（`msvc` ABI，含 Visual Studio C++ Build Tools）

### 获取源码与运行

```powershell
git clone https://github.com/lylyuanliang/deck-pane.git
cd deck-pane

npm install            # 安装前端依赖
npm run tauri dev      # 启动开发模式（热重载 + 桌面态）
npm run dev:build      # 开发调试打包（自动产出 vX.Y.Z.<时间戳> 4段产物到 dist-dev/）
npm run tauri build    # 构建 Release 可执行文件与 NSIS 安装包
```

### 版本规范与自动发版

- **正式 Release Tag 规范**：`vX.Y.Z`（3 段语义化版本，如 `v0.1.1`），每次正式发版**至少递增其中一位**；仅用于触发 GitHub Release（带 `-beta` / `-rc.1` 等后缀时自动标为 Pre-release）。
- **开发调试构建规范**：`vX.Y.Z.<时间戳>`（4 段格式，如 `v0.1.0.202612031520`），只迭代第 4 位时间戳；运行 `npm run dev:build` 自动输出至 `dist-dev/<tag>/` 且不改动仓库内清单版本号。
- **CI 自动构建与发布**（[.github/workflows/release.yml](.github/workflows/release.yml)）：
  - 推送 `v*` Tag 或手动触发 `workflow_dispatch` 后，先在 `windows-latest` 执行全部类型检查、单测、Rust fmt/clippy 与 `cargo test`，再产出并校验免管理员用户态 NSIS 安装包与绿色 `.zip` 便携包；最后生成更新日志、`SHA256SUMS.txt` 并发布 Release，同时回写产物校验哈希至 [version.json](version.json)（`[skip ci]`）。

```powershell
# 标准发版命令（不会由脚手架自动提交或推送）
npm run version:bump patch
git add -- version.json package.json src-tauri/Cargo.toml src-tauri/tauri.conf.json src-tauri/src/mail/presets.rs
git commit -m "chore(release): 升级版本至 v0.1.1"
git tag v0.1.1
git push origin main --tags
```

默认构建产物位置（名称随当前工作区 `productName` / Cargo 包名生成）：

- 绿色可执行文件：`src-tauri/target/release/deck-pane.exe`
- NSIS 安装包：`src-tauri/target/release/bundle/nsis/Deck Pane_0.1.0_x64-setup.exe`

---

## 开发与验证

提交或打包前请确保以下五项检查全部通过（详细规范见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)）：

```powershell
npx tsc --noEmit                                                       # TypeScript 类型检查
npx vitest run                                                         # 前端单元测试与组件测试
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check              # Rust 格式检查
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml                        # Rust 单元测试
```

---

## 目录结构

```text
deck-pane/
├── index.html / drawer.html / settings.html   # 桌面、边缘抽屉、设置中心三窗体入口
├── bundled-plugins/                           # 随应用分发的 4 个内置插件源（构建时映射成安装目录的 bundled/）
├── src/
│   ├── windows/       # DesktopApp / DrawerApp / SettingsApp
│   ├── components/    # CardShell、LayoutHistoryPanel、FloatingOrb 及各类卡片
│   ├── shared/        # types / ipc / layoutEngine / layoutHistory / themeEngine / cardLayer / pluginBridge
│   └── __tests__/     # Vitest 回归测试套件
├── src-tauri/src/
│   ├── commands.rs    # AppState、异步窗口调度与全部 Tauri IPC 命令
│   ├── storage/       # 原子 JSON / 随笔 / 保险箱 / 剪贴板 / 邮件缓存 / 隐私会话
│   ├── mail/          # IMAP（含兼容 TLS 适配）、服务商预设、Gmail OAuth2 PKCE
│   ├── plugins/       # 清单校验与本地插件加载
│   └── win32/         # 桌面挂载、鼠标穿透、边缘热区、亚克力、快捷键与 Windows Hello
├── docs/              # ARCHITECTURE.md、EXTENSION-GUIDE.md、设计规格书与交接记录
└── LICENSE            # MIT 开源协议
```

---

## 扩展开发

Deck Pane 采用声明式插件规范接入新卡片与新主题，详细协议、权限模型、`configSchema` 自动表单生成与调试清单请阅读 **[扩展开发指南](docs/EXTENSION-GUIDE.md)** 与 **[整体架构说明](docs/ARCHITECTURE.md)**：

- `contributes.cardTypes[]` 声明 `typeId`、`title`、`entry`、`defaultSize`、`configSchema` 与 `unique`；
- `contributes.themes[]` 仅声明 `--td-*` 设计令牌；
- 第三方插件运行于受控沙箱 `iframe`，须使用 `--td-*` 表面令牌并禁止高开销 `backdrop-blur-xl/2xl` 与隐藏态后台轮询。

---

## 已知限制与后续规划

- **仅支持 Windows**：核心交互深度依赖 Win32 桌面层（`WorkerW`/`Progman`）、DWM 亚克力、DPAPI 与 Windows Hello。
- **邮箱卡片**：收发已通（IMAP 收件 + SMTP 发件、富文本、≤10MB 附件、本地草稿、LDAP 通讯录），暂未覆盖撤回/定时发送、离线队列与多文件夹浏览；企业邮箱的 SMTP 登录名形态需按现场用「测试发件通道」自检。

---

## 参与贡献

欢迎通过 Issue 反馈问题或提交 Pull Request：

1. Fork 本仓库并创建功能分支（`git checkout -b feat/your-feature`）
2. 确保遵循 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 与 [docs/EXTENSION-GUIDE.md](docs/EXTENSION-GUIDE.md) 的架构及样式守卫约束
3. 跑通前后端全部 5 项测试与 lint 检查后提交中文 Conventional Commit 信息并发起 PR

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源，你可以自由使用、修改与分发，但请保留原作者版权与协议声明。
