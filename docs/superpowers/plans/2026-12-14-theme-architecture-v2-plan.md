# Deck Pane 主题与桌面 UI 扩展底座架构实施计划

- 关联设计文档：`docs/superpowers/specs/2026-12-14-theme-architecture-v2-design.md`
- 关联测试文档：`docs/superpowers/plans/2026-12-14-theme-architecture-v2-test-plan.md`
- 实时进度账本：`docs/handoffs/theme-architecture-v2.md`
- 目标分支：`feat/theme-architecture-v2`

---

## 实施总原则

- 按 Stage 1 → Stage 6 连续实施，每完成一个独立 Stage 进行小步提交（仅保留在功能分支 `feat/theme-architecture-v2`）并同步更新 `docs/handoffs/theme-architecture-v2.md` 进度勾选与最近恢复锚点，**不在中间向用户汇报阶段成果，全部完成后全量验收再一次性交付**。
- 所有新增与修改注释使用中文，块式排版，严守 `--td-*` 令牌约束与禁用 `backdrop-filter: blur` GPU 红线。

---

## Stage 1：Theme Pack v2 清单契约与后端 CSS 净化扩展（Rust + TS 类型）

### 目标
让插件/内置主题不仅能传 `tokens + css`，还能声明 `surface`、`chrome`、`ambient`、`layoutPreset` 元数据，并在 Rust 加载期拦截 `backdrop-filter` 与非法枚举值。

### 涉及文件
- `src-tauri/src/plugins/manifest.rs`
- `src-tauri/src/plugins/loader.rs`
- `src/shared/ipc.ts`
- `src/shared/types.ts`
- `src-tauri/src/commands.rs`

### 具体步骤
1. 在 `manifest.rs` 新增结构化可选声明：`ThemeSurfaceSpec`、`ThemeChromeSpec`、`ThemeAmbientSpec`、`ThemeLayoutPresetSpec`，挂载到 `ThemeContribution`（全 `#[serde(default)]`）。
2. 在 `loader.rs` 为 `LoadedTheme` 透传上述字段；扩展 `sanitize_theme_css` 剥离 `backdrop-filter` 与 `-webkit-backdrop-filter` 属性（防止第三方主题把桌面 GPU 拉爆）。
3. 在 `src/shared/ipc.ts` 同步更新 `LoadedTheme`、扩展 `OrbActionId` / `ORB_ACTION_IDS`（支持 `toggle-ambient`、`toggle-collapse-all` 等动作）与 `ORB_BINDINGS`（预留 `dock-bar` / `collapse`）；在 `src/shared/types.ts` 与 `commands.rs` 的 `DockSettings` / `DockSettingsData` 增加用户覆写字段：`desktopChromeMode?: "auto" | "orb" | "bottom-dock"`、`ambientClock?: "auto" | "on" | "off"`（向后兼容缺省回退 `"auto"`）。
4. 运行 `cargo test --manifest-path src-tauri/Cargo.toml` 校验清单解析、向前兼容与 CSS 清洗单测。

---

## Stage 2：分窗口角色令牌编译引擎与核心 CSS 语义原语（`themeEngine.ts` + `index.css`）

### 目标
建立跨窗口隔离的表面/阴影/文字投影令牌体系，保证任何创意桌面主题都不会把设置窗、抽屉或提醒胶囊搞坏。

### 涉及文件
- `src/shared/themeEngine.ts`
- `src/index.css`
- `src/shared/useCardWorkspace.ts`
- `src/windows/DesktopApp.tsx`
- `src/windows/DrawerApp.tsx`
- `src/windows/SettingsApp.tsx`
- `src/windows/CapsuleApp.tsx`
- `src/__tests__/themeEngine.test.ts`
- `src/__tests__/themeTokens.test.ts`

### 具体步骤
1. 在 `themeEngine.ts` 的 `BASE_TOKENS_LIGHT` / `BASE_TOKENS_DARK` 新增：`--td-card-shadow`、`--td-hover-card-bg`、`--td-hover-card-border`、`--td-text-shadow`、`--td-item-border`、`--td-item-radius`，更新 `THEME_TOKEN_NAMES`。
2. 新增纯函数 `resolveThemeAppearance(theme: LoadedTheme)` 归一化 `surface / chrome / ambient / layoutPreset`；扩展 `applyThemeTokens(doc, tokens, cssText, options)` 支持注入 `surface / itemSurface / tileStyle / chromeVisibility` 并同步设置 `document.documentElement.dataset` 属性。
3. 在 `src/index.css` 建立按窗口隔离与语义原语规则：
   - `[data-window="desktop"]` 根据 `data-td-surface`（`card` / `minimal` / `frameless`）、`data-td-item-surface`（`pill` / `bare`）、`data-td-tile-style`（`badge` / `icon-only`）映射局部表现；
   - `[data-window="drawer"]` 保障即便桌面是 `frameless` 也保留可读磨砂表面；
   - `[data-window="settings"]` 与 `[data-window="capsule"]` 禁用 `--td-text-shadow` 与 `frameless` 隐身行为，保留对比线框。
   - 定义共享条目/磁贴原语类 `td-card-item`、`td-card-badge` 与卡片无框悬停规则（结合 `data-td-locked`）。
4. 更新 4 个窗口调用 `applyThemeTokens` 时传入完整 `theme` 外观声明，跑通 `themeEngine.test.ts` 与 `themeTokens.test.ts`。

---

## Stage 3：CardShell 与全内置卡片语义化改造（原语解耦 + 无框悬停交互）

### 目标
让 `CardShell` 与所有业务卡片彻底摆脱对单一盒式外观的硬编码依赖，支持 `card / minimal / frameless` 平滑切换。

### 涉及文件
- `src/components/CardShell.tsx`
- `src/components/EntryRow.tsx`
- `src/components/BuiltinPluginCards.tsx`
- `src/components/NotesCard.tsx`
- `src/components/VaultCard.tsx`
- `src/components/MailCard.tsx`
- `src/components/ContainerCard.tsx`
- `src/components/FolderMirrorCard.tsx`
- `src/components/OrganizerBoard.tsx`
- `src/components/OrganizerOrbit.tsx`
- `src/components/CardContent.tsx`

### 具体步骤
1. 为 `CardShell.tsx` 根节点挂载 `data-td-card`、`data-td-surface`、`data-td-locked`、`data-collapsed`，结构部位挂载 `data-td-part="header | title | actions | body | resize"`；外阴影改用 `shadow-[var(--td-card-shadow)]` 而非写死阴影。
2. 实现 `frameless` + `hover` 控制显隐规则（静止零框零底、未锁悬停淡出 `--td-hover-card-bg` + `--td-hover-card-border` + 操作按钮与缩放角、已锁悬停不扰动结构）。
3. 改造 `EntryRow.tsx`、`BuiltinPluginCards.tsx` 中的磁贴与列表项，使用 `td-card-item`、`td-card-badge` 与 `data-td-part`（使 `itemSurface="bare"` 去掉条目底框，`tileStyle="icon-only"` 隐藏角标、路径副标题及方框背景，保留干净图标 + 名称 + `< • • • >` 分页）。
4. 改造 `NotesCard`、`VaultCard`、`MailCard`、`ContainerCard`、`FolderMirrorCard`、`OrganizerBoard`、`OrganizerOrbit` 内部列表行与分隔线，确保在 `frameless` + `bare` 下文字附带可读阴影且 `hover` 行有轻柔反馈。

---

## Stage 4：桌面四层画布、安全区引擎、环境时钟与统一控制岛（含 Dock 与悬浮球升级）

### 目标
落地桌面安全边距（避让顶部时钟 & 底部 Dock）、原生居中数字时钟微件、统一控制岛渲染器（升级 `OrbPluginSkin` 支持 `floating-orb` + 四象限防越界 + 新增原生 `BottomCapsuleDock`）与有限屏密集卡片交互支持。

### 涉及文件
- `src/shared/layoutEngine.ts`
- `src/shared/useCardWorkspace.ts`
- `src/shared/orbSkin.ts`
- `src/components/orb/OrbPluginSkin.tsx`
- `src/components/AmbientClock.tsx`（新增）
- `src/components/BottomCapsuleDock.tsx`（新增）
- `src/windows/DesktopApp.tsx`

### 具体步骤
1. **安全区排版引擎（`layoutEngine.ts` + `useCardWorkspace.ts`）**：
   - `SlotBounds` 与 `arrangeCompactPagedLayout` 支持 `safeInsets: { top, bottom, left, right }`（扣除顶时钟与底 Dock 保留高度）；`DesktopApp` 拖拽、缩放与建卡自动避让。
2. **衬底层与原生时钟微件（`AmbientClock.tsx`）**：
   - 实现轻量桌面时钟日期微件（参考 Stitch `Alpine Glass`：`09:41` 极细数字 + 本地日期星期，纯展示 `pointer-events: none` 绝不拦截桌面点击）。
3. **升级 `OrbPluginSkin` + 新建 `BottomCapsuleDock`**：
   - 为 `OrbPluginSkin` 增加四象限边界对齐（球靠近右侧/底边时展开面板自动向左/上生长，防止截断溢出）并补齐扩展动作分发；
   - 新增 `BottomCapsuleDock.tsx`，居中底部胶囊承载多页页签 + 卡片摘要速览 + 快捷工具（新增、切换主题、一键全页折叠/还原、隐藏全部卡片、时钟显隐、设置中心、最小化收起）。
4. **密集多卡片收敛交互（`DesktopApp.tsx`）**：
   - 支持 Dock / 动作一键折叠当前页卡片（与全部展开互切），支持单卡悬停聚焦层（Focus Elevation），且与现有滑动翻页、静止 `visibility: hidden` 及 60s 冷页回收无缝协同。

---

## Stage 5：内置主题包集成（默认 3 套迁移 + 新无框主题 `minimal-frameless` + 配套光环球 `builtin.orb-halo`）

### 目标
让默认 3 套主题与全新极简无框主题同跑同一套底座，补齐设置中心的用户独立覆写与推荐排版一键应用。

### 涉及文件
- `bundled-plugins/builtin.themes/manifest.json`
- `bundled-plugins/builtin.themes/themes/*`（新增 `minimal-frameless.json`、`minimal-frameless.css`）
- `src/shared/orbSkin.ts` / 内置球预设（新增 `builtin.orb-halo` 内置光环悬浮球皮肤模板）
- `src/shared/layoutEngine.ts`（增加 `minimal-symmetric` 对称版面计算器）
- `src/windows/SettingsApp.tsx`
- `src/windows/DesktopApp.tsx`

### 具体步骤
1. 在 `builtin.themes` 为现有 `light-frosted`、`adaptive-clear`、`soft-mica` 显式补全 `surface / chrome / ambient` v2 声明（外观 100% 不变）；在 `themeEngine.ts` `BUILTIN_FALLBACK_THEMES` 保持对齐。
2. 按 Stitch `Alpine Glass` 视觉规范落地 **`minimal-frameless`（「风格 D · 极简无框浮空」）** 与 **`builtin.orb-halo`（「微光星环」）**：含精确色板、`--td-text-shadow`、`#e0f7fa` 青白微光外发光、无模糊透亮玻璃悬停层与纯图标磁贴外观。
3. 在 `SettingsApp.tsx`「主题与外观」补充「桌面控制岛（跟随主题 / 悬浮球 / 底部胶囊 Dock）」与「桌面时钟（跟随主题 / 开启 / 关闭）」独立覆写控件。
4. 在 `DesktopApp.tsx` 实现切到带 `layoutPreset` 的主题时弹出轻量可选提示条（点击「应用推荐版面」前自动入 `LayoutHistory` 快照）。

---

## Stage 6：全量测试补全、文档收口与终验

### 目标
按测试流程文档补全全部单测与端到端回归断言，全量通过前端、Rust 与 Git 规范检查，交付最终验收。

### 具体步骤
1. 补全并跑通所有新增与存量单测/集成测试（详情见测试流程文档）。
2. 检查工作区、运行 `git diff --check` 与全部 7 项构建验收指令。
3. 更新 `docs/handoffs/theme-architecture-v2.md` 至 `done` 状态并一次性向用户汇报最终成果。
