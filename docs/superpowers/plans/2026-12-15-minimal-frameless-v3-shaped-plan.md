# Minimal Frameless v3（风格 D 方向 3 重构）实施计划

- 关联设计文档：[2026-12-15-minimal-frameless-v3-shaped-design.md](file:///d:/file_save/workspace/github/tool-dock/docs/superpowers/specs/2026-12-15-minimal-frameless-v3-shaped-design.md)
- 目标分支：当前 `feat/shaped-cards`（保留未提交改动审阅后由用户决定是否提交，严禁擅自 commit）
- 硬约束：
  1. 卡片（`CardInstance`）是唯一最小单元，不使用固定浮层代替时钟；
  2. 全链路严禁 `backdrop-filter: blur`；
  3. 边缘抽屉内（`variant === "drawer"`）自动回退标准矩形完整卡；
  4. 修改 Rust / TS / CSS 后必须跑通对应单测与全量 `tsc --noEmit` + `npm run build` + `cargo test`。

---

## Phase 1：主题包与多形态卡片解析底座（M1）

### Task 1.1 Rust 清单与主题结构支持 `cardPresets`
- 文件：
  - `src-tauri/src/plugins/manifest.rs`
  - `src-tauri/src/plugins/loader.rs`
- 改动：
  1. 新增 `ThemeCardAppearanceSpec`（`variant`, `shell`, `hitShape`, `dragMode`, `resizable`）并以 `HashMap<String, ThemeCardAppearanceSpec>` 挂载在 `ThemeContribution.card_presets` 与 `LoadedTheme.card_presets`。
  2. 在 `loader.rs` 加载主题资产时透传 `card_presets`。
  3. 为 Rust `manifest.rs` / `loader.rs` 补充解析与序列化单元测试。

### Task 1.2 前端类型、主题引擎与单卡覆写接口
- 文件：
  - `src/shared/types.ts`
  - `src/shared/ipc.ts`
  - `src/shared/themeEngine.ts`
- 改动：
  1. `CardInstance` 增加可选字段 `appearanceVariant?: "auto" | "standard" | "compact"`。
  2. `ipc.ts` 的 `ThemeCardAppearanceSpec` 与 `LoadedTheme.cardPresets` 与 Rust 对齐。
  3. `themeEngine.ts` 新增 `resolveCardPresentation(card, themeAppearance, containerVariant, cardTypeSpec)`，严格遵守：
     - `drawer` 强制回退 `{ variant: "standard", shell: "standard", hitShape: "rect", dragMode: "header", resizable: true }`；
     - `card.appearanceVariant` 优先覆写；
     - 否则读取 `themeAppearance.cardPresets[cardTypeKey]` 或内置卡片默认策略。
  4. 同步升级 `BUILTIN_FALLBACK_THEMES` 中的 `"minimal-frameless"` 与 `bundled-plugins/builtin.themes/manifest.json` + `themes/minimal-frameless.json` + `themes/minimal-frameless.css`：
     - 配色切换为 `Alpine Frost` 高对比亮底深墨（`--td-card-bg: rgba(246, 250, 255, 0.86)`, `--td-text-primary: #0f172a` 等），消除浅色天空壁纸纯白字发虚问题；
     - `ambient.clock = false`（时钟由正式圆形卡片承担）；
     - `chrome: { kind: "orb", orbId: "builtin.orb-halo" }`（回归右下角悬浮球总控）。

### Task 1.3 `CardShell` 与 `CardContent` 形态穿透与单卡菜单控制
- 文件：
  - `src/components/CardShell.tsx`
  - `src/components/CardContent.tsx`
  - `src/components/BuiltinPluginCards.tsx`
  - `src/components/MailCard.tsx`
  - `src/index.css`
- 改动：
  1. `CardShell` 新增可选属性 `supportCompactVariant?: boolean` 与单卡 `⋯` 菜单项「外观形态（跟随主题 / 贴纸紧凑 / 完整卡片）」切换。
  2. 当紧凑贴纸高度低于 `120px`（如 `52px` 胶囊条）时，解除 `BuiltinPluginCard` / `CardShell` 强制 `min-h-[120px]` 约束，防止内容溢出胶囊外壳。
  3. 当 `effectiveShell === "shaped"` 时，`section` 支持全透明外壳、`p-0`、悬停浮出控制胶囊条，`CardContent` 将解析后的 `presentation` 统一透传给 `MailCard`、`BuiltinPluginCard` 等。

---

## Phase 2：新增圆形时钟声明式卡片 & 微光星环点按增强（M2）

### Task 2.1 `builtin.clock`（`desktop-clock`）圆形声明式卡片
- 文件：
  - `bundled-plugins/builtin.themes/manifest.json`
  - `bundled-plugins/builtin.themes/cards/clock.html`（新建）
  - `src/components/DeclarativeCardHost.tsx`
- 改动：
  1. 在 `builtin.themes/manifest.json` 的 `contributes.cardTypes` 注册 `typeId: "desktop-clock"`（`rendering: "declarative", shell: "shaped", hitShape: "circle", dragMode: "body", resizable: false, drawerBehavior: "compact", defaultSize: { width: 148, height: 148 }`）。
  2. 编写 `cards/clock.html`：`148×148` 正圆形高山白昼雪瓷表盘（含内圈柔和描边、大数字时间、中文月日周几、`[data-widget-value="time"]` / `["date"]` 与可点击底部小徽章）。
  3. 在 `DeclarativeCardHost` 支持 `hitShape: "circle"` 时不冗余覆盖外层 `shaped-card` 几何圆区（保证四角完美鼠标穿透），并补强实时分钟校时。
  4. 允许用户从画廊新增「桌面时钟」，且应用 `minimal-frameless` 推荐布局时若不存在时钟卡则自动创建一张（进入旧布局备份历史，可一键恢复）。

### Task 2.2 微光星环悬浮球（`builtin.orb-halo`）点击/悬停双稳态总控
- 文件：
  - `src/components/orb/OrbPluginSkin.tsx`
  - `bundled-plugins/builtin.themes/orb/halo.css`
- 改动：
  1. `OrbPluginSkin.tsx` 增加点击悬浮球切换锁定的展开态（再点击或点面板外部 / 按 `Esc` 收起），解决触控板轻微滑出就关闭总控面板的误触问题；悬停依然顺滑响应。
  2. 更新 `halo.css`：对齐 `dir3-preview.png` 的右下角深色高对比星环圆球 + 左上方弹出总控菜单样式（新建卡片 / 一键全折叠 / 紧凑重排 / 主题 / 设置 / 工作区切换），零 `backdrop-filter`。

---

## Phase 3：三大高频业务卡的桌面紧凑形态与原地浮层交互（M3）

> 抽取出独立轻量视图子组件，避免膨胀现有大文件：
> - `src/components/CompactMailPill.tsx`（新建）
> - `src/components/CompactCommandsStrip.tsx`（新建）
> - `src/components/CompactTodoSticker.tsx`（新建）

### Task 3.1 邮箱聚合卡 · 紧凑胶囊条 (`CompactMailPill`)
- 桌面紧致态高度 `52px`、圆角全满深色胶囊条（`#0f172ae0` + `#f8fafc` + `#22d3ee` 未读徽章 + 直接拖拽抓手 + 一键「写邮件」触发原有 `ComposeModal`）。
- 点击胶囊主体在 `ModalPortal` 内弹出快速收件箱浮层（展示最新邮件列表、未读标记、一键打开原阅读详情/回复/转发弹窗，点击外部关闭）。

### Task 3.2 快捷命令台 · 横向胶囊命令带 (`CompactCommandsStrip`)
- 桌面紧致态高度 `54px`、亮白磨砂/深墨高对比横向胶囊条，左侧 `⌘` 抓手 + 平铺前 2~3 条收藏/高频命令直达胶囊按钮（点击就地执行并在胶囊内显示执行态/结果微徽章）+ `＋ 更多` 按钮打开完整管理与日志浮层。

### Task 3.3 Todo 待办卡 · 轻量贴纸 + 按需展开月历 (`CompactTodoSticker`)
- 默认隐藏大网格 `TodoCalendar`，只显示「今日待办 · N」、单行回车快添与前 3 条最高优待办；点右上角「展开月历 ▸」在 `ModalPortal` 弹出完整 `TodoCalendar` 与全量待办切换面板。

---

## Phase 4：桌面快捷整理小智分区化 + 智能环绕布局重排（M4）

### Task 4.1 `desktop-organizer` 分区独立卡片与零留白紧凑自适应
- 文件：
  - `src/components/BuiltinPluginCards.tsx`
  - `src/shared/organizerLayout.ts`
- 改动：
  1. `pluginConfig` 支持 `categoryFilter?: string`（指定分类名称时，该整理卡片只筛选渲染该分类图标，如「常用开发」「日常工具」；`undefined` 兼容全量视图）。
  2. 整理头部精简为单行紧凑胶囊头，底部翻页点紧贴图标末尾，去除底部无效高度拉扯；支持按内容行高自适应并在标题栏一点击折叠卷起成 `44px` 横条。
  3. 整理卡右上角 `⋯` 或设置中支持一键「拆分为分类分区卡」（每个有条目的分类生成一张紧凑高度独立卡片，并支持随时还原）。

### Task 4.2 `arrangeMinimalSymmetricLayout` 方向 3 环绕构图
- 文件：
  - `src/shared/pagination.ts`
  - `src/shared/useCardWorkspace.ts`
  - `src/windows/DesktopApp.tsx`
- 改动：
  1. 更新 `arrangeMinimalSymmetricLayout`：中间 45% 主视景留白；左侧停靠紧凑整理分区卡（依自身合理高度），右侧依次停靠「圆形时钟卡片（`148×148`）」+「轻量 Todo 贴纸」，右中下方停靠「邮箱胶囊条（`320×52`）」+「命令胶囊带（`340×54`）」，其余多出的卡片自动按页排至第 2 页。
  2. 当应用推荐布局到 `minimal-frameless` 时，将相关内置卡的建议尺寸同步对齐紧凑高度，同时完整保留旧布局到 `LayoutHistoryEntry`，可随时还原。

---

## Phase 5：测试、构建与真机级 UI 回归验收（M5）

- 见独立测试计划：[2026-12-15-minimal-frameless-v3-shaped-test-plan.md](file:///d:/file_save/workspace/github/tool-dock/docs/superpowers/plans/2026-12-15-minimal-frameless-v3-shaped-test-plan.md)。
- 运行前端 `tsc --noEmit`、全量 `npx vitest run`、`npm run build`、Rust `cargo test`，并更新交接文档 `docs/handoffs/minimal-frameless-v3-shaped.md`。
