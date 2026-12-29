# Deck Pane 项目整体架构与卡片开发指南

> 本文档面向后续继续开发、重构或扩展卡片模块的工程师与 AI Agent，汇总当前工程的最新架构、数据流、Win32 双态机制与卡片开发约束。

---

## 1. 技术栈与整体定位

- **定位**：轻量级 Windows 桌面双态效率工作台（桌面壁纸层 Bento 卡片 + 屏幕边缘滑出抽屉）。
- **核心栈**：
  - **桌面壳与后端**：Tauri 2（Rust 2021）+ `windows-rs` 0.58 + `webview2-com`
  - **前端与样式**：React 19 + TypeScript 5.7 + Tailwind CSS v4 + Vite 6
  - **本地存储**：原子快照 JSON（`settings.json` / `cards.json`）、Markdown + SQLite FTS5（随笔）、SQLite（`deck-pane.db`：剪贴板、邮件缓存、提醒、AI 会话与总线收件箱）、DPAPI + AES-256-GCM 加密保险箱（`secrets.enc`）
  - **测试工具**：`cargo test`（Rust 单元测试）、Vitest + React Testing Library + jsdom（前端组件与桥接测试）

---

## 2. 窗体生命周期与 Win32 双态引擎

为兼顾桌面常驻体验与低内存占用，运行时采用 **「启动单窗体 + 按需懒创建」** 模型（见 [tauri.conf.json](../src-tauri/tauri.conf.json)、[src-tauri/src/commands/](../src-tauri/src/commands/)、[lib.rs](../src-tauri/src/lib.rs)）：

| 窗口 Label | HTML 入口 | React 根组件 | 生命周期与内存策略 |
| :--- | :--- | :--- | :--- |
| `desktop` | `index.html` | `DesktopApp.tsx` | 启动唯一预创建窗口；对齐主显示器工作区，置底紧贴 `Progman`/`WorkerW` 之上、普通应用之下（`GWLP_HWNDPARENT` 绑定 Shell 宿主免疫 `Win+D`），并在「桌面态置顶覆盖」模式下复用同一窗体切换 Z 序 |
| `drawer` | `drawer.html` | `DrawerApp.tsx` | 首次边缘悬停或快捷键（默认 `Shift+Space`）触发时 `ensure_drawer_window` 懒创建；启用 Win32 DWM Acrylic；关闭/隐藏时 `hide()` + WebView2 `TrySuspend` 挂起 |
| `settings` | `settings.html` | `SettingsApp.tsx` | 点击打开设置时 `ensure_settings_window` 懒创建；关闭窗口直接销毁回收 WebView2 进程 |
| `capsule` | `capsule.html` | `CapsuleApp.tsx` | 提醒到点时 `ensure_capsule_window` 懒创建：透明、置顶、跳过任务栏、`WS_EX_NOACTIVATE` 防夺焦；折叠 220×44 / 展开 380 宽，未读清零后 `hide()`，空闲 5 分钟由前端主动关闭 |
| `command-bar` | `command-bar.html` | `CommandBarApp.tsx` | 全局快捷键 `Ctrl+Alt+Space`（或划词 AI `Ctrl+Alt+A`）触发时按需懒创建；失焦或按 `Esc` 收起 |

### 关键 Win32 原生模块（`src-tauri/src/win32/`）
- `desktop_layer.rs`：通过无锁 `WH_MOUSE_LL` 钩子记录光标坐标，唤醒单一串行线程 `deck-pane-hit-test-apply` 结合 `HitRegionTracker` 与 `WindowFromPoint` 切换 `WS_EX_TRANSPARENT`，实现**卡片可交互、空白壁纸 100% 鼠标穿透**，并防跨线程脱节锁死。
- `desktop_overlay.rs` / `window_visibility.rs` / `virtual_desktop.rs`：桌面态置顶覆盖 Z 序切换、`Alt+Tab` / `Win+Tab` 隐藏与全虚拟桌面固定（可选开关）。
- `foreground_hook.rs` / `desktop_watcher.rs` / `fullscreen.rs`：基于 `SetWinEventHook` 零轮询监听前台窗口变化、桌面文件变动监听及全屏免打扰检测。
- `edge_handle.rs`：屏幕边缘中段 30%~70% 区域 4px 原生感应条（桌面态激活或全屏免打扰时自动抑制触发）。
- `hotkeys.rs`：原生 `RegisterHotKey` 全局快捷键（默认 `Shift+Space` 呼出抽屉、`Ctrl+Alt+N` 新建卡片、`Ctrl+Alt+Q` 随笔速记、`Ctrl+Alt+F` 全局搜索、`Ctrl+Alt+Space` 指令栏、`Ctrl+Alt+A` 划词 AI）。
- `shell_ops.rs`：程序启动、目录/终端打开、桌面快捷方式扫描与进程内图标 DataURL 缓存（512 项上限）、桌面图标显示/隐藏（含 `desktop_icons_hidden.flag` 崩溃自愈）、隔离剪贴板读写与 URL 打开校验。
- `acrylic.rs` / `capsule.rs` / `context_menu.rs` / `fonts.rs` / `hello.rs` / `selection.rs` / `clipboard_watcher.rs` / `clipboard_image.rs`：抽屉亚克力、胶囊置顶、原生右键菜单、系统字体枚举、Windows Hello 解锁、划词采集与剪贴板监听。

---

## 3. 目录结构与模块职责

```text
deck-pane/
├── index.html / drawer.html / settings.html / capsule.html / command-bar.html
├── bundled-plugins/                           # 随应用分发的 5 个内置插件源（构建时映射成安装目录的 bundled/）
│   ├── builtin.ai/                            # AI 桌面助手
│   ├── builtin.desktop-organizer/             # 桌面快捷整理
│   ├── builtin.mail/                          # 邮箱聚合
│   ├── builtin.themes/                        # 内置主题包（adaptive-clear / minimal-frameless / mechanical-reel）
│   └── builtin.todo/                          # Todo 待办清单
├── docs/
│   ├── ARCHITECTURE.md                        # 本架构指南
│   ├── EXTENSION-GUIDE.md                     # 插件扩展开发规范
│   ├── USAGE.md                               # 详细使用与发版指南
│   └── superpowers/{specs,plans}/             # 规格书与分步实施计划
├── src/                                       # React + TypeScript 前端
│   ├── windows/                               # DesktopApp / DrawerApp / SettingsApp / CapsuleApp / CommandBarApp
│   ├── components/                            # CardShell / CardContent / ContainerCard / NotesCard / 各类卡片 / Orb / Gallery
│   │   └── orb/OrbPluginSkin.tsx              # 插件悬浮球渲染器：HTML 模板 + data-orb 绑定 + repeat + 值节点
│   ├── shared/                                # types / ipc / useCardWorkspace / layoutEngine / settingsNav / cardBus / reminderOccurrence / containerCardHelpers / themeEngine / pluginBridge
│   │   └── orbSkin.ts                         # 悬浮球皮肤契约（绑定名/值名/旧值映射/回退解析）
│   └── __tests__/                             # Vitest 测试套件
└── src-tauri/                                 # Rust 后端与 Tauri 配置
    ├── tauri.conf.json / tauri.updater.conf.json / Cargo.toml
    ├── nsis/hooks.nsh                         # 安装/卸载刷新桌面快捷方式与 Shell 图标缓存
    └── src/
        ├── lib.rs                             # 应用初始化、托盘菜单、Win32 Hook 装配、IPC 注册
        ├── dual_mode.rs                       # 双态切换与隐私锁失焦防死锁控制
        ├── ingress.rs                         # 本地事件网关 HTTP 服务
        ├── updater.rs                         # 后台低频巡检、失败退避重试与 Minisign 在线更新
        ├── organizer_wallpaper.rs             # 桌面整理分区与场景壁纸
        ├── commands/                          # AppState 与全部 #[tauri::command]（按子域拆分为多文件）
        ├── ai/                                # AI 编排、Provider、MCP、工具发现与记忆
        ├── bus/                               # 消息总线与防环因果守卫
        ├── reminders/                         # 提醒模型、存储、调度器（含跨日过期结算）与通知
        ├── sync/                              # WebDAV 云同步清单、合并引擎与墓碑管理
        ├── storage/                           # paths / atomic_json / notes / vault / clipboard_db / mail_db / privacy / maintenance
        ├── mail/                              # 邮箱预设 / IMAP / SMTP / EWS / LDAP / Gmail OAuth2 PKCE
        ├── plugins/                           # manifest 权限校验 / 本地插件扫描 / 市场安装与迁移
        └── win32/                             # 双态与系统集成 Win32 模块
```

---

## 4. 卡片体系全景（核心扩展点）

所有卡片在桌面态（`variant="desktop"`）与滑入抽屉态（`variant="drawer"`）**共用同一套组件与同一套数据源**，由 [CardContent.tsx](../src/components/CardContent.tsx) 统一分发：

```mermaid
flowchart LR
  C["CardInstance (cards.json)"] --> D["CardContent.tsx"]
  D -->|"kind = container"| K1["ContainerCard.tsx (通用容器)"]
  D -->|"kind = folder_mirror"| K2["FolderMirrorCard.tsx (文件夹镜像)"]
  D -->|"kind = notes"| K3["NotesCard.tsx (Markdown 随笔)"]
  D -->|"kind = vault"| K4["VaultCard.tsx (密钥保险箱)"]
  D -->|"plugin + mail"| K5["MailCard.tsx (邮箱聚合·原生渲染插件)"]
  D -->|"kind = plugin (builtin.*)"| K6["BuiltinPluginCards.tsx (免 iframe 原生组件)"]
  D -->|"kind = plugin (第三方)"| K7["PluginCardHost.tsx (sandbox iframe + RPC Bridge)"]
```

### 4.1 公共外壳与布局管理
- **`CardShell.tsx`**：统一承载卡片外观、标题重命名、16px 网格吸附拖拽移动、右下角拖拽缩放（尺寸预设 256×224 ~ 448×416）、44px 折叠态（`collapsed`）、抽屉排序按钮（`↑/↓`、`←/→`）、固定/隐藏/删除。
- **`layoutEngine.ts` & `useCardWorkspace.ts`**：
  - `desktopLayout`（`xPct` / `yPct` / `width` / `height`）仅作用于桌面画布；`drawerOrder` 与 `hiddenInDrawer` 控制抽屉列表展示，二者互不覆盖；
  - 新建卡片自动查找桌面空白槽位（`findEmptyDesktopSlot`）；默认开箱支持 14px 错落 Bento 布局（`td_starter_bento_v4`）。
- **`CardGalleryModal.tsx`**：定义所有内置模板入口（`BUILTIN_TEMPLATES`）与插件扩展模板入口，以及隐身卡片恢复、「一键补齐」与「重排紧凑布局」。

### 4.2 当前已有卡片分类清单

> 卡片分为「核心卡片」（工作台骨架）与「扩展卡片」（可插拔能力）。核心卡片声明在 `src/shared/cardTemplates.ts` 的 `CORE_CARD_TEMPLATES`；**扩展卡一律以插件形式交付**，通过 `manifest.json` 的 `contributes.cardTypes` 声明（官方邮箱聚合为 `plugins/builtin.mail`，用 `rendering: "native"` 交给宿主原生组件渲染）。新增卡片不再扩展 `CardKind`。
>
> **唯一卡片**：声明 `unique: true` 的卡片同类只允许存在一张（画廊置灰 + 隐藏卡片计数 + 创建守卫三层保障）。当前唯一：`vault`、`mail`、`ai-assistant`、`clipboard-history`、`quick-commands`、`desktop-organizer`、`system-monitor`、`todo-list`；可多实例：`container`、`notes`、`pomodoro-timer`（`folder_mirror` 已标记废弃，仅保留历史实例兼容）。
| `kind` / `pluginTypeId` | 组件实现 | 存储介质 | 同步广播事件 |
| :--- | :--- | :--- | :--- |
| `container` | `ContainerCard.tsx`（+ `ContainerCardModals.tsx`） | `cards.json` (`items`)，云同步默认不勾选 | `state:cards-updated` |
| `folder_mirror`（已废弃） | `FolderMirrorCard.tsx` | `cards.json` (`mirrorFolderPath`) | `state:cards-updated` |
| `notes` | `NotesCard.tsx` | `notes/*.md` + `deck-pane.db` FTS5 | `state:notes-updated` |
| `vault`（唯一） | `VaultCard.tsx` | `vault/secrets.enc`（禁入总线） | `state:vault-updated` |
| `plugin`（`builtin.mail` / `mail`） | `MailCard.tsx` | `deck-pane.db` (`mail_accounts` / `mail_messages` / `mail_channel_settings` / `mail_drafts` / `contacts`) + `VaultStore` | `state:mail-updated` / `state:contacts-updated` |
| `plugin`（`builtin.ai` / `ai-assistant`） | `AiChatCard.tsx` / `CommandBarApp.tsx` | `deck-pane.db`（AI 会话）+ `ai_secrets.enc` | `state:ai-*` |
| `plugin` (`builtin.*`) | `BuiltinPluginCards.tsx` | `cards.json` (`pluginConfig`) / `deck-pane.db` | `state:cards-updated` / `state:clipboard-updated` |
| `plugin`（第三方外部） | `PluginCardHost.tsx` | `cards.json` (`pluginConfig`) | `state:cards-updated` + `td-plugin-context` |
| `plugin` (`reminder-board`) | `ReminderManagerPanel.tsx`（设置/胶囊承载，桌面自动隐藏） | `deck-pane.db` (`reminders` / `reminder_events`) | `state:reminders-updated` / `reminder:due` / `reminder:acted` |

---

## 5. 双态同步与安全/性能硬约束（改写或新增卡片必看）

1. **桌面态 ⇄ 抽屉态数据一致**：
   - 若卡片数据存在 `card.items` / `card.pluginConfig` / `card.mirrorFolderPath` 中，直接调用 `onUpdateCard(next)` 即可自动落盘并广播 `state:cards-updated`；
   - 若卡片拥有独立 SQLite 表或文件存储（如 `notes`、`vault`、`mail`、`clipboard`），后端命令修改后**必须**在 `src-tauri/src/commands/` 广播自定义 `state:<domain>-updated` 事件，且卡片组件内部需同时监听该事件、`drawer:shown`、`focus` 与 `visibilitychange`。
2. **命中穿透与弹出层守卫**：
   - `CardShell` 根节点自带 `data-hit-region="card"` 与 `data-card-id={card.id}`；
   - **任何卡片内的全屏弹窗/下拉浮层容器，必须加上 `data-hit-region="modal"`**，否则桌面态鼠标会直接穿透到壁纸；
   - 在抽屉内打开弹窗/编辑态时，务必触发 `onModalOpenChange?.(true/false)`（或挂载 `data-hit-region="modal"`），防止抽屉失焦自动隐藏。
3. **原生拖放体系**：
   - Tauri 2 会截获 OS 级拖放事件，桌面与抽屉通过 [useNativeFileDrop.ts](../src/shared/useNativeFileDrop.ts) 监听 `onDragDropEvent`，由 Rust `classify_dropped_paths` 判断目录/工具/文件后，通过自定义事件 `td:native-file-drop` 精确派发给命中的 `[data-card-id]` 卡片。
4. **低内存与渲染红线**：
   - 官方新增内置卡片**一律采用原生 React 组件 + `CardKind`**，不要用 `iframe`（防 OOPIF 额外渲染进程），也不要在 `tauri.conf.json` 预建常驻窗体；
   - **禁止**在桌面透明画布卡片、弹窗、悬浮球或抽屉内使用 CSS `backdrop-blur-xl/2xl`（会引发 `gpu-process` 大量离屏模糊纹理占用）；
   - 后台轮询（如系统监控、邮箱定时拉取）必须在 `document.hidden` 或 `card.collapsed` 时停止/跳过。
5. **凭据与安全渲染红线**：
   - 任何密码/授权码/Token 必须加密存进 `VaultStore`（参考 `mail:<account_id>`），`Debug` 脱敏为 `<REDACTED>`，绝不返回明文给前端；
   - 展示外部不可信 HTML（如邮件正文）时必须先清洗危险标签与脚本协议，并放入无脚本 `sandbox=""` `iframe`。
6. **主题系统一致**：
   - 颜色/圆角严格使用 CSS 变量：`--td-card-bg`、`--td-card-border`、`--td-card-radius`、`--td-text-primary`、`--td-text-muted`、`--td-item-bg`、`--td-accent`、`--td-avatar-1…6`、`--td-danger`、`--td-success`；
   - 开关与复选框统一使用 [src/index.css](../src/index.css) 提供的 `.td-switch` 与 `.td-checkbox`。

### 5.1 邮箱卡片的收发双通道（第 2 期 + Exchange EWS）

| 能力 | 后端模块 | 说明 |
| :--- | :--- | :--- |
| Exchange 统一通道 | `mail/ews_client.rs` | 通用 EWS SOAP over HTTPS 443 + NTLM/Basic（SChannel 复用）：一条通道完成收信（`FindItem`/`GetItem`）、已读同步（`UpdateItem`）、发件并自动保存「已发送」（`CreateItem SendAndSaveCopy`） |
| SMTP 发件 | `mail/smtp_client.rs` + `mail/mime.rs` | SMTP 587 STARTTLS / 465 隐式 TLS；`AUTH PLAIN`、`AUTH LOGIN` 与 `AUTH NTLM`（`mail/ntlm.rs` MS-NLMP，支持 `域\账号` 与 UPN 兜底）；附件 ≤10MB 以 base64 过 IPC，后端组 MIME 后一次性 DATA |
| 存档 | `imap_client::append_to_sent` | IMAP 模式发送成功后按 `\Sent` 特殊用途标记（兜底名称匹配）IMAP APPEND；失败只作为告警返回，不推翻「已发出」结论 |
| 草稿 | `mail_drafts` 表 | 只存本地，`to/cc/bcc` 以 JSON 数组落库；草稿箱不进服务器（读写受 `plugin:mail` 统一隐私锁保护） |
| 地址簿 | `mail/ldap_client.rs` / `mail/ews_client.rs` | 标准/IMAP 账号走 LDAP 389（RFC 2696 分页 + `uSNChanged` 增量）；Exchange 账号支持 EWS 个人联系人全量同步 + `ResolveNames` 企业 GAL 实时检索缓存；前端统一用 `pinyin-pro` 做全拼/首字母检索 |
| 通道配置 | `mail_channel_settings` 表 | 与账号一对一独立成表；密码沿用 `VaultStore` 的 `mail:<account_id>` 条目（读写受 `plugin:mail` 统一隐私锁保护） |

- 正文富文本用 TipTap 3，只开粗/斜/下划线/删除线/标题/列表/引用/链接/图片；发送前经 `src/shared/mailHtml.ts` 清洗并注入内联样式（Outlook 桌面版只认内联样式）。
- 正文内嵌图片走 `multipart/related`：前端把 `data:` 配图抽成 `cid:` 引用并通过 `inlineImages` 上行，后端写入 `Content-ID`；配图不计入附件列表，与附件共享 10 MB 上限。
- 重试幂等：前端为每次写信生成一个 `messageId` 并在重试时复用，后端原样写进 `Message-ID` 头，避免重复投递。
- 新增命令：`get/save_mail_channel_settings`、`test_smtp_channel`、`send_mail`、`list/save/delete_mail_draft`、`test_ldap_connection`、`sync_contacts`、`query_contacts`。

---

### 5.2 提醒服务：唯一事实源与三态通道

提醒不再从 `cards.json` 派生，而是独立服务（`src-tauri/src/reminders/`）：

- **存储**：`deck-pane.db` 的 `reminders`（规则：一次性 / 周期、`state`）与 `reminder_events`（`fired` / `done` / `skip` / `snooze` 追加流水）。幂等键 `(producer_card_id, source_entry_id)`，同一来源永远只有一行；`reminder_events` 的 `UNIQUE(reminder_id, occurrence_at, action)` 负责去重，**进程重启不会补发旧提醒**。
- **过期结算与测试隔离**：调度器每轮先执行 `expire_stale_recurring_fired`，将已跨自然日或被新一期替代的周期提醒未处理 `fired` 自动写入 `skip`（`note = "missed"`）；一次性待办永久保留并在胶囊内按「今日待提醒 / 已逾期」分组展示日期与逾期天数。设置页测试提醒固定使用 `SETTINGS_TEST_CARD_ID = "settings-test"`，已从 `expand()` 日历展开与 WebDAV 云同步中排除。
- **命令**：`reminder_put` / `reminder_patch` / `reminder_query` / `reminder_expand` / `reminder_act` / `reminder_delete` / `reminder_delete_by_source`；事件 `state:reminders-updated`、`reminder:due`、`reminder:acted`、`card:reveal`。
- **调度**：每 30 秒查表，错过 10 分钟内补发一次、更久不补。全屏（`SHQueryUserNotificationState`）或勿扰时段下胶囊不展示，提醒记成未读，恢复后仍可查看。
- **通道求值**：行上 `delivery` > 来源卡 `pluginConfig.reminderDelivery` > 全局 `settings.reminders.defaultDelivery`。`auto` 在胶囊窗口可用时走胶囊，否则降级系统通知；全局关掉胶囊开关（`capsule_enabled = false`）时一律降级系统通知；`capsule` 模式下即使胶囊暂时不可用（全屏 / 勿扰）也**不弹系统通知**，与设置页文案一致；勿扰时段连系统通知也不弹。
- **胶囊**：`capsule.html` 是独立顶层窗口（不预建、到点懒创建、未读清零即隐藏）。窗口尺寸等于胶囊尺寸（折叠 220×44，展开 380×(62+行数×34)，最多 4 行、超出内部滚动）。**放弃跨窗口毛玻璃**（WebView2 + DirectComposition 下 `SetWindowCompositionAttribute` / `DWMWA_SYSTEMBACKDROP_TYPE` 都拿不到背景模糊），表面取主题卡片色与 `max(0.9, var(--td-alpha))` 的较大值做高对比底板；折叠态在多条待提醒之间每 4 秒轮播。
- **旧数据**：启动时一次性迁移 `pluginConfig.todos[].remindAt` / `recurrence`，迁移完成写 `settings.reminders.migratedAt`；旧字段只读保留，便于回退。

### 5.3 核心子系统索引（2026-12 新增）

- **AI 能力与消息总线**：`src-tauri/src/ai/`、`src-tauri/src/bus/`（`hop >= 4` 防环与 `source.kind = "external"` 身份强覆写，`vault.*` 永久禁入）；规格见 [2026-12-22-ai-capability-design.md](superpowers/specs/2026-12-22-ai-capability-design.md) 与 [2026-12-21-card-bus-contract-design.md](superpowers/specs/2026-12-21-card-bus-contract-design.md)。
- **WebDAV 云同步**：`src-tauri/src/sync/`，基于 HLC 与墓碑合并（`schemaVersion: 1`）；`container` 保持 `syncable: true` 但默认不勾选（常含本机路径）。规格见 [2026-12-24-webdav-cloud-sync-design.md](superpowers/specs/2026-12-24-webdav-cloud-sync-design.md)。
- **在线自动更新**：`src-tauri/src/updater.rs`，启动 10 秒后及每小时低频巡检（24 小时冷却 + 失败退避 `2min → 10min → 1h`），发现未跳过新版本时在托盘菜单顶部动态插入入口。规格见 [2026-12-16-app-updater-design.md](superpowers/specs/2026-12-16-app-updater-design.md)。
- **通用容器与随笔增强**：规格见 [2026-12-27-container-card-enhancement-design.md](superpowers/specs/2026-12-27-container-card-enhancement-design.md) 与 [2026-12-25-notes-card-enhancement-design.md](superpowers/specs/2026-12-25-notes-card-enhancement-design.md)。


## 6. 开发新卡片的标准步骤与验证门禁

### 新增一种扩展卡片的标准改动路径
1. **声明清单与类型**：新扩展卡片一律以插件形式在 `bundled-plugins/<id>/manifest.json`（随应用分发）或用户插件目录的 `plugins/<id>/manifest.json` 中声明 `contributes.cardTypes`（明确 `unique` 与 `rendering: "sandbox" | "native"`，不再扩展 `CardKind`）。
2. **后端支撑（按需）**：在 `src-tauri/src/storage/`（或业务子模块）建立持久化与单元测试，在 `src-tauri/src/commands/` 对应子模块新增命令并于 `src-tauri/src/lib.rs` 的 `invoke_handler!` 注册（涉及独立存储时广播 `state:<domain>-updated` 且受隐私锁保护的命令须调用 `ensure_mail_unlocked` 类门禁）；隐私 domain 统一走 `PrivacyState` 动态 map，卡片私密属性由 `resolveCardPrivacy` 解析后由 `CardContent` 的 `PrivateCardGate` 统一门控。
3. **卡片组件 / 沙箱页面**：沙箱插件走 `PluginCardHost.tsx` + RPC Bridge；官方原生渲染卡片在 `src/components/` 新建 `<Name>Card.tsx` 并用 `<CardShell>` 包裹（含 `collapsed`、`variant="desktop" | "drawer"` 与弹窗 `data-hit-region="modal"` 适配），然后在 `src/components/CardContent.tsx` 分发对应 `pluginTypeId`。私密卡片在插件 manifest 的 `cardTypes[]` 声明 `privacy: true`（核心卡片在 `CORE_PRIVACY_CARDS` 注册），锁定时由外层门控直接不挂载业务组件。
4. **测试补齐**：在 `src/__tests__/` 增加组件测试（模拟桌面/抽屉状态、隐私锁与跨窗口事件广播）并在 Rust 侧补单测。

### 扩展开发与文档

新增或修改卡片/插件前，先读 [EXTENSION-GUIDE.md](EXTENSION-GUIDE.md)：它定义了 `manifest.json` 契约、`unique` 唯一性规则、`configSchema` 自动表单、沙箱 Bridge、样式与低内存红线、发布检查清单。仓库根目录 [README.md](../README.md) 提供快速开始与命令速查。

### 每次改完必须全绿通过的验证门禁
```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
npx tsc --noEmit
npx vitest run
npm run build
```

*(工程约束提醒：代码注释使用中文；未获用户明确指令禁止擅自执行 `git commit`；公开开源前注意避免在默认模板或文档中硬编码私有服务器域名或真实凭据。)*
