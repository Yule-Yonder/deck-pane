# 使用指南

> README 只保留项目概览；这里放详细操作、插件安装、发版规范、目录结构与开发检查。

## 桌面快捷整理

- 点卡片右上角齿轮打开「卡片设置」，在「展示模式」中选择「分类列表」「自由分区」或「3D 轮播」，修改即时生效；三种模式共用分区和图标顺序。
- 「自由分区」下可点「编辑分区」调整，或点「智能分组」按名称与扩展名预览分组，勾选需要的内容后生成分区。分组在本地完成，保留手绘分区；已编辑的原始分类默认不参与，无法识别的应用归入「其他应用」。
- 「卡片设置 → 排列样式」可切换磁贴流 / 方格墙；「图标尺寸」提供 4 档预设。纯图标网格主题下直接显示尺寸档位。调整单个图标时，在「自由分区 → 编辑分区」中点击图标右上角下拉框选择小、中、大；中号沿用当前卡片设置。
- 「3D 轮播」模式下，在「3D 切换形态」中选择「3D 环」「3D 卡廊」或「3D 扇面」。点击底部分区名可直接跳转，也可以用滚轮、左右拖动、方向键或底部箭头切换分区；卡内列表可滚动时优先浏览列表，滚到边缘后继续滚动即可切换分区。
- 在「3D 切换形态」下方点「场景背景」，可选择星空、草原、大海或本地 JPG、PNG、WebP 图片，调节不透明度后点「应用」。背景覆盖整张桌面快捷整理卡片，不影响单个分区的壁纸。布局历史会记录 3D 样式和背景；自选图片保存在配置目录的 `organizer-wallpapers` 下，跨设备迁移时请一并复制。
- 在「设置 → 常规」选择触发方式为「仅鼠标悬停」「仅快捷键」或「同时启用」（默认），也可切换双态展示形式（边缘抽屉 / 桌面态置顶覆盖）以及「在所有虚拟桌面上显示」。鼠标悬停从停靠边滑出，快捷键在光标所在屏幕居中置顶；两种方式打开同一个抽屉，共享显隐、排序、搜索和分页。
- 默认按 `Shift + 空格` 呼出或收起抽屉，可在「设置 → 常规」重新录制。居中时移出鼠标不会收起，未钉住时启动工具、打开文件夹或按 `Esc` 会收起。此外默认全局快捷键还包括：`Ctrl+Alt+N` 新建卡片、`Ctrl+Alt+Q` 随笔速记、`Ctrl+Alt+F` 全局搜索、`Ctrl+Alt+Space` 呼出指令栏、`Ctrl+Alt+A` 划词 AI。
- 在「设置 → 外观」（布局区域）可切换「经典栅格」与「弹性卡片自适应」布局模式，后者基于 DPI 感知档案优先压缩间距以保证不同分辨率下零重叠、不越界。

首次使用「自由分区」时，会按应用与快捷方式、网页捷径、桌面文件夹、桌面文件生成有内容的分区。已保存的布局会保留，包括手动清空后的布局。

在空白处按住鼠标左键拖出矩形，拖动标题移动分区，拖动右下角调整大小。靠近对齐线 6 像素以内会自动吸附并显示辅助线，按住 `Alt` 暂停吸附。分区不能重叠。点铅笔改名，按 `Esc` 可取消拖动或改名。

拖动图标排序或换区，松手后自动保存。点「未分区」标题收起或展开，收起时仍可把图标拖到标题上。点「完成」恢复打开和右键操作，点「编辑分区」继续调整；切回「分类列表」会保留布局。

点分区标题栏的图片按钮，选择 16 MB 以内的 JPG、PNG 或 WebP 图片，调整不透明度后点「应用」。壁纸仅作用于所在分区。为便于恢复历史快照，本地数据目录下的 `organizer-wallpapers` 会保留压缩后的图片；配置 JSON 只记录图片编号，迁移到另一台电脑时请一并复制该目录。

需要保留某一版布局时，前往「设置 → 外观」（桌面布局区域），点「保存当前布局」。选中记录后展开「布局明细」，可查看分区名称、坐标、大小、图标顺序、壁纸不透明度和未分区折叠状态。旧快照没有分区信息，恢复时保留当前分区。

卡片标题栏的 `⋯` 菜单提供「刷新桌面项目」、锁定分类时的「恢复显示全部分类」等操作；不再提供按分类拆分为多张独立卡片的「拆分区」功能。

分区只改变卡片里的显示，不移动或删除桌面文件。移除分区后，里面的图标回到「未分区」。布局按文件路径匹配，新增或改名的项目刷新后会出现在「未分区」。

## 完整卡片与插件清单

核心卡片直接内置宿主，其余扩展能力全部以 `<id>/manifest.json` 声明式接入。5 个内置插件随应用分发（源码在 `bundled-plugins/`，安装后落在 `<安装目录>\bundled\`），剪贴板、快捷命令台、系统监控番茄钟等扩展从插件市场安装。

| 分组 | 卡片 / 插件 | 实例约束 | 说明 |
| :--- | :--- | :--- | :--- |
| 核心卡片 | 通用容器 (`container`) | 多实例 | 聚合工具/脚本/网页/文件夹及保险箱凭据入口；支持本机失效路径提示、按类型拆分、双入口卡片合并（工具栏按钮或整卡拖至目标卡中央悬停）与跨通用卡批量拖拽；云同步默认不勾选 |
| 核心卡片 | Markdown 随笔 (`notes`) | 多实例 | 「列表 + 钉选单条 Markdown 便签」双视图、三模编辑弹窗（编辑 / 分栏 / 预览）、全屏阅读/编辑、5 秒延迟删除撤回及 SQLite FTS5 全文检索 |
| 核心卡片 | 密钥保险箱 (`vault`) | 唯一 | DPAPI + AES-256-GCM 加密凭据管理（联动邮箱账号安全存储，永久禁入消息总线） |
| 核心卡片（已废弃） | 文件夹镜像 (`folder_mirror`) | 历史兼容 | 仅保留既有实例渲染与迁移提示，新增画廊已隐藏；请改用「通用容器」 |
| 官方插件（内置） | AI 桌面助手 (`builtin.ai`) | 唯一 | 基于卡片消息总线自然语言查询与操控桌面卡片（禁访保险箱），联动 `Ctrl+Alt+Space` 指令栏与 `Ctrl+Alt+A` 划词 AI |
| 官方插件（内置） | 邮箱聚合 (`builtin.mail`) | 唯一 | 对接 QQ / 163 / 企业邮箱 / Exchange (EWS) / Gmail：多账号未读聚合、原文阅读、SMTP 发件（PLAIN / NTLM）、富文本写信与附件、本地草稿、通讯录补全 |
| 官方插件（内置） | 桌面快捷整理 (`builtin.desktop-organizer`) | 唯一 | 按类型自动分类或自定义矩形分区，支持 3D 轮播形态、拖拽排序与隐藏系统桌面图标 |
| 官方插件（内置） | Todo 待办清单 (`builtin.todo`) | 唯一 | 待办 / 周期 / 日历三视图与双态实时同步；周期提醒跨自然日未处理自动跳过，一次性待办保留并区分「今日待提醒 / 已逾期」 |
| 官方插件（内置） | 主题资产包 (`builtin.themes`) | 主题扩展 | 提供自适应通透玻璃 / 极简无框雪镜 / 机械轮转舞台主题 |
| 官方插件（市场） | 剪贴板历史 (`builtin.clipboard`) | 唯一 | 文本与图片历史管理、关键字搜索、星标置顶与自动配额清理 |
| 官方插件（市场） | 快捷命令台 (`builtin.commands`) | 唯一 | 一键执行预设命令并截断展示最近输出 |
| 官方插件（市场） | 系统监控 & 番茄时钟 (`builtin.monitor-pomodoro`) | 单卡 / 多实例 | 轻量 CPU / 内存占用监控与专注计时 |

> 「唯一」卡片在画廊创建过一次后置灰并标记「已添加」，同时有后端/工作区双重防重复守卫（已隐藏卡片同样计入）。

## 设置中心导航、云同步与在线更新

设置中心当前为 **4 组 8 项** 结构：

- **常用**：`常规`（边缘触发、双态形式、快捷键、开机自启）、`外观`（主题、字体透明度、布局模式与历史快照）
- **功能**：`插件`（已安装 / 发现市场）、`AI 助手`（模型服务商、记忆/预设/自动化）、`提醒`（胶囊、免打扰、测试提醒）
- **隐私和数据**：`隐私`（统一隐私锁保护范围、自动锁定）、`数据`（WebDAV 云同步、备份导入导出、存储与缓存清理）
- **系统**：`关于`（版本与环境、在线更新、高级与本地事件网关/卡片总线目录）

**在线更新**：仅 NSIS 安装版支持原地签名更新（绿色便携版提示前往 GitHub Releases 下载）；开启「自动静默检查新版本」后，启动约 10 秒及后台每小时低频巡检（遵循 24 小时冷却期，失败退避重试），发现新版且未跳过时在托盘菜单顶部动态显示「发现新版本 vX.Y.Z…」并在设置「关于」侧栏亮红点。

**提醒胶囊**：周期提醒跨自然日或被新一期替代的未处理触发点自动标记为跳过；普通一次性待办保留并按 `昨天 HH:MM · 已逾期` / `MM/DD HH:MM · 逾期 N 天` 分组展示；设置页「测试提醒」仅作本机链路验证，不进入 Todo 日历且不参与 WebDAV 云同步。

## 插件安装与目录

| 方式 | 操作 | 落点 |
| :--- | :--- | :--- |
| 插件市场（推荐） | 设置 → 插件 → 发现 → 安装 | `<安装目录>\plugins\<插件id>\` |
| npm | `npm install @deckpane/xxx` 后把包目录拷过去 | 同上 |
| 手动 | 下载 Release 的 `.tgz`，解压后整个目录拷过去，再点「热重载插件」 | 同上 |

三种方式装出来的是同一份插件，**只维护 `<安装目录>\plugins\` 一个位置**；随应用分发的内置插件在 `<安装目录>\bundled\`，升级时只覆盖后者，用户插件不受影响。1.0.0 及以前装在 `%APPDATA%/deck-pane/plugins/` 的插件，升级后首次启动会自动迁移过来（程序目录不可写时保留原处）。

## 版本规范与自动发版

- **正式 Release Tag 规范**：`vX.Y.Z`（3 段语义化版本，如 `v0.1.1`），每次正式发版**至少递增其中一位**；仅用于触发 GitHub Release（带 `-beta` / `-rc.1` 等后缀时自动标为 Pre-release）。
- **开发调试构建规范**：`vX.Y.Z.<时间戳>`（4 段格式，如 `v0.1.0.202612031520`），只迭代第 4 位时间戳；运行 `npm run dev:build` 自动输出至 `dist-dev/<tag>/` 且不改动仓库内清单版本号。
- **CI 自动构建与发布**（[.github/workflows/release.yml](../.github/workflows/release.yml)）：推送 `v*` Tag 或手动触发 `workflow_dispatch` 后，先在 `windows-latest` 执行全部类型检查、单测、Rust fmt/clippy 与 `cargo test`，再产出并校验免管理员用户态 NSIS 安装包与绿色 `.zip` 便携包；最后生成更新日志、`SHA256SUMS.txt` 并发布 Release，同时回写产物校验哈希至 [version.json](../version.json)（`[skip ci]`）。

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
├── docs/              # ARCHITECTURE.md、EXTENSION-GUIDE.md、USAGE.md、设计规格书与交接记录
└── LICENSE            # MIT 开源协议
```

## 开发与验证

提交或打包前请确保以下检查全部通过（详细规范见 [ARCHITECTURE.md](ARCHITECTURE.md) 与 [AGENTS.md](../AGENTS.md)）：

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
- **邮箱卡片**：收发已通（IMAP 收件 + SMTP 发件、富文本、≤10MB 附件、本地草稿、LDAP 通讯录），暂未覆盖撤回/定时发送、离线队列与多文件夹浏览；企业邮箱的 SMTP 登录名形态需按现场用「测试发件通道」自检。
