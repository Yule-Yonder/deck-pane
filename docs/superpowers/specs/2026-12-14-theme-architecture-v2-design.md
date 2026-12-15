# Deck Pane 主题与桌面 UI 扩展底座架构设计（v2）

- 日期：2026-12-14
- 分支：`feat/theme-architecture-v2`
- Stitch 参考项目：`projects/13344201978440307256`（Screen `d22897c92c4540ddb8093aad21727a4d` · `Alpine Glass`）
- 关联交接记录：`docs/handoffs/theme-architecture-v2.md`

---

## 1. 架构目标与核心原则

1. **底座优先（Unified Foundation First）**：将主题扩展从「配色表 + 零散 CSS」升级为统一的「Theme Pack 主题套件引擎 + 稳定 DOM 语义原语 + 桌面多层级渲染框架」。
2. **平等消费（Dogfooding）**：官方默认 3 套内置主题（`light-frosted`、`adaptive-clear`、`soft-mica`）与新设计的「极简无框主题（`minimal-frameless`）」完全走同一套底座契约；默认 3 套主题保持既有 UI 观感零突变。
3. **有限屏幕高密度卡片可交互（Dense Multi-Card Ergonomics）**：支持单屏 7~10+ 张密集卡片在无框模式下的视觉降噪、悬停聚焦隔离、安全区避让、区域内分页与快捷折叠收放。
4. **复用并升级现有悬浮球扩展体系**：保留 [2026-12-11-orb-plugin-skin-design.md](2026-12-11-orb-plugin-skin-design.md) 的无 JS 沙箱 `data-orb` 绑定机制，补齐象限防越界、主题联动与「悬浮球 / 底部居中胶囊 Dock」双模统一承载。
5. **严守 GPU 与内存红线**：借鉴 150 机器性能分析结论，桌面透明层**严禁使用大面积 `backdrop-filter: blur`**，全部玻璃/光晕质感以高对比半透明底色 + 1px 内发光边框 + 紧致投影 + 可读文字阴影实现，主题 CSS 净化器明确拦截 `backdrop-filter`。

---

## 2. 现有悬浮球扩展架构评估与演进策略

对现行 `OrbContribution` + `OrbPluginSkin.tsx`（`docs/superpowers/specs/2026-12-11-orb-plugin-skin-design.md`）的架构审计结果：

| 维度 | 现行实现 | 与新底座契合度 | 演进方案 |
|---|---|---|---|
| HTML+CSS 模板（无 JS）+ `data-orb` 绑定 | 安全隔离、无 iframe 死区、`reportHitRects` 同步 | **高度契合（直接复用）** | 保留全部 `ORB_BINDINGS`、`ORB_VALUE_NAMES`、`template[data-orb-repeat="pages"]` 引擎 |
| 位置与显隐控制 | 硬编码 `left: xPct * 100%; top: yPct * 100%` + `hover` 才展开 `panel` | **不契合底部 Dock 与自动翻转** | 为 `OrbPluginSkin` 增加象限防越界翻转，并扩展 `OrbBinding` 支持 `dock-bar`（常驻胶囊）与 `collapse`（折叠开关） |
| 主题包联动 | 主题与悬浮球完全独立，切换主题无法推荐配套球皮肤 | **缺失** | Theme Pack 增加 `chrome` 声明，支持推荐 `orbId`（且支持随插件包自带主题联动球/Dock 皮肤） |
| 动作清单 | 5 个动作（新建、切主题、重排、隐藏全卡、设置） | **基本够用，缺极简桌面动作** | 扩展白名单增加 `toggle-ambient`（开关时钟微件）、`toggle-collapse-all`（全卡折叠/展开切换） |

---

## 3. 五层基础架构设计

### 3.1 第一层：Theme Pack 清单契约 v2（Rust + TS）

在保持旧版 `{ id, name, tokens, css }` 100% 向后兼容的前提下，扩展 `ThemeContribution`（`src-tauri/src/plugins/manifest.rs`、`loader.rs`、`src/shared/ipc.ts`、`src/shared/themeEngine.ts`）：

```ts
export type ThemeSurfaceMode = "card" | "minimal" | "frameless";
export type ThemeItemSurface = "pill" | "bare";
export type ThemeTileStyle = "badge" | "icon-only";
export type ThemeChromeVisibility = "always" | "hover";
export type ThemeChromeKind = "orb" | "bottom-dock";

export interface ThemeSurfaceSpec {
  mode?: ThemeSurfaceMode;               // 默认 "card"
  itemSurface?: ThemeItemSurface;        // 默认 "pill"
  tileStyle?: ThemeTileStyle;            // 默认 "badge"
  chromeVisibility?: ThemeChromeVisibility; // 默认 "always"
}

export interface ThemeChromeSpec {
  kind?: ThemeChromeKind;                // 默认 "orb"
  orbId?: string;                        // 推荐配套的悬浮球皮肤 id
}

export interface ThemeAmbientSpec {
  clock?: boolean;                       // 是否默认开启桌面顶部居中时钟日期
  clockStyle?: "thin" | "regular";       // 默认 "regular"
  scrim?: boolean;                       // 是否在桌面四边/文字区背后启用极淡护眼渐变衬底
}

export interface ThemeLayoutPresetSpec {
  kind: "compact-bento" | "minimal-symmetric";
}
```

- **Rust 侧（`manifest.rs` + `loader.rs`）**：
  - `ThemeContribution`、插件清单及 `LoadedTheme` 增加上述可选字段（`#[serde(default)]`）；
  - 校验非法枚举值回退默认（未知外延字段直接忽略，保持向前兼容）；
  - `sanitize_theme_css` 增强性能红线守卫：剥离主题 CSS 中的 `backdrop-filter` / `-webkit-backdrop-filter` 属性声明，防止第三方主题引爆 WebView2 GPU 合成内存。

### 3.2 第二层：分窗口角色令牌编译引擎（`themeEngine.ts` + `index.css`）

#### 新增标准基础令牌（同步登记 `THEME_TOKEN_NAMES` 与 `themeTokens.test.ts`）
- `--td-card-shadow`：桌面卡片默认外阴影（默认 `0 4px 12px rgb(15 23 42 / 0.09)`；`frameless` 默认 `none`）；
- `--td-hover-card-bg`：无框/极简态悬停聚焦时的微玻璃衬底（默认与 `--td-card-bg` 一致；`frameless` 为 `rgb(15 23 42 / 0.44)`）；
- `--td-hover-card-border`：悬停聚焦边框（默认 `var(--td-card-border)`）；
- `--td-text-shadow`：无底透明文字可读投影（默认 `none`；`frameless` 为 `0 2px 8px rgb(15 23 42 / 0.62)`）；
- `--td-item-border`：条目微边框（`bare` 模式下设为 `transparent`）；
- `--td-item-radius`：条目圆角（默认 `10px`）。

#### 四窗口作用域分流
`applyThemeTokens` 在 `:root` 写入核心调色板、字体、新表面令牌，同时在 `document.documentElement.dataset` 写入：
- `data-td-scheme="light" | "dark"`
- `data-td-surface="card" | "minimal" | "frameless"`
- `data-td-item-surface="pill" | "bare"`
- `data-td-tile-style="badge" | "icon-only"`
- `data-td-chrome-visibility="always" | "hover"`

通过作用域选择器精准分流（不污染非桌面窗口）：
1. **`[data-window="desktop"]`**：全量启用主题的 `frameless` / `hover` 显隐 / `--td-text-shadow` / `icon-only` 磁贴 / 环境微件 / 控制岛形态；
2. **`[data-window="drawer"]`**：继承主题明暗、强调色与字体；若桌面为 `frameless`，抽屉强制回退为可读磨砂玻璃盒（因为抽屉浮在第三方应用窗口之上，必须有实底可读性）；
3. **`[data-window="settings"]` & `[data-window="capsule"]`**：仅继承 `scheme` + 强调色 + 字体；无论主题是否把桌面设为透明无框，设置窗强制保持可读卡片底面与对比边框 `--td-card-border: rgb(var(--td-scrim-rgb) / 0.16)`，提醒胶囊强制保持可读胶囊底色与文字零重影。

### 3.3 第三层：稳定 DOM 语义原语与组件解耦（`CardShell` + 全内置卡）

1. **`CardShell.tsx` 公开语义契约**：
   - 外壳 `<section>` 挂载：`data-td-card={cardKind}`、`data-td-surface={effectiveSurface}`、`data-td-locked={layoutLocked ? "true" : "false"}`、`data-collapsed={isCollapsed ? "true" : "false"}`；
   - 结构锚点：`data-td-part="header" | "title" | "actions" | "body" | "resize"`。
   - **三态表面逻辑（均走 CSS 属性与令牌，无组件硬分叉）**：
     - `card`：现有经典磨砂盒（圆角、可见背景与边框、1px 轻阴影、`pt-3 pb-2` 标题栏）；
     - `minimal`：极简细框（轻透明底 + 细描边 + 无外阴影）；
     - `frameless`（仅桌面端生效）：
       - **静止态**：卡片底色 `transparent`、边框 `transparent`、阴影 `none`、标题栏操作按钮（折叠/`+`/`⋯`）与缩放手柄完全隐身、文字附带 `var(--td-text-shadow)` 清晰浮在壁纸上；
       - **未锁布局且鼠标悬停**：平滑淡入 `--td-hover-card-bg`（轻暗/亮半透明磨砂底晕）、`1px --td-hover-card-border` 与标题栏操作按钮/缩放手柄；
       - **开启「布局锁定」后悬停**：保持边框不闪烁或仅现极其微弱的可滚动边界提示（不显示拖拽手型与外框扰动），内容仍可正常点击与滚动。
2. **内部条目的纯享 / 胶囊解耦**：
   - 在 `src/index.css` 新增语义表面工具类：`td-card-item`（`pill` 下为现有 `--td-item-bg` + 微边框；`frameless + bare` 下平时零底色零边框、仅在行 `:hover` 时浮现柔和半透明高亮底）、`td-card-badge`（`icon-only` 下隐去文件扩展名小角标、路径副标题与方框背景，仅留干净图标 + 标题）。
   - 将 `EntryRow.tsx`、`BuiltinPluginCards.tsx`（含 `desktop-organizer`、`todo-list`、`clipboard-history`、`quick-commands`、`system-monitor`、`pomodoro-timer`）、`NotesCard.tsx`、`VaultCard.tsx`、`MailCard.tsx` 的列表行/磁贴接入对应语义原语类（保持现有测试 testid 100% 不变）。

### 3.4 第四层：有限屏幕多卡片交互体系 & 桌面四层画布

针对「有限屏幕同时放置 7~10+ 张高密度卡片」的场景，在 `DesktopApp.tsx` 与 `layoutEngine.ts` 建立 4 项基础设施：

1. **桌面四层结构**：
   - **L1 衬底层（`AmbientScrim`）**：仅当 `ambient.scrim` 开启时渲染边缘极淡渐变（`pointer-events: none`），增强亮壁纸下无框文字可读性。
   - **L2 环境微件层（`AmbientClock`）**：宿主原生超轻数字时钟（参考 Stitch `Alpine Glass`：`09:41` 极细体 + `12月14日 星期一` + `var(--td-text-shadow)`，`pointer-events: none` 鼠标穿透不占卡片位）。
   - **L3 卡片画布层**：继续沿用滑动轨道 + 静止 `visibility: hidden` + 60s 冷页回收；**新增桌面安全区 `DesktopSafeInsets`**：当顶部时钟显示时预留顶部安全高度（如 `96px`），当底部 Dock 显示时预留底部安全高度（如 `76px`），拖拽越界限制、`findEmptyDesktopSlot` 与 `arrangeCompactPagedLayout` 统一扣除安全区，杜绝卡片遮住时钟或被 Dock 遮住操作区。
   - **L4 统一控制岛层（`DesktopChrome`）**：统一协调「悬浮球（`FloatingStack` / `OrbPluginSkin`）」与「底部居中胶囊 Dock（`BottomCapsuleDock`）」。

2. **密集卡片交互 4 项护航能力**：
   - **独立焦点聚焦（Hover Focus Elevation）**：多张密集无框卡并存时，只有鼠标所在卡片会浮现 `hover-card-bg` 焦点衬底与微边框，其余卡片保持无框静默，视觉与鼠标边界互不打架；
   - **快捷全量/单卡折叠（Collapse Toggle）**：Dock 工具按钮与热键/按钮支持一键将当前页高密度卡片折叠/还原为 `44px` 紧凑标题条（保留核心计数）；
   - **卡片体独立弹性滚动（Contained Scroll）**：卡片正文区域保持 `min-h-0 flex-1 overflow-y-auto` 且智能滚轮不抢整页滑动（非溢出卡片才触发桌面翻页）；
   - **Bottom Dock 多页直达与卡片数洞察**：底部居中胶囊 Dock 直接把所有分页名称横排外显，悬停页签可弹出该页卡片微缩速览一键聚焦跳转，右侧收纳搜索、专注（全隐桌面）、锁定与展开悬浮面板快捷按钮。

---

## 4. 新主题包视觉与悬浮球 UI 设计（基于 Stitch `Alpine Glass` 适配 GPU 规范）

由于环境成功调用 `stitch` MCP（Screen `d22897c92c4540ddb8093aad21727a4d`），结合本项目 Windows 透明层无 `backdrop-filter: blur` 的 GPU 红线，将 Stitch 产出的 **Alpine Glass（极简无框桌面）** 定稿为内置第 4 套示范主题包 + 配套悬浮球皮肤：

### 4.1 主题包：`minimal-frameless`（「风格 D · 极简无框浮空」）
- **核心契约声明**：
  - `surface`: `{ mode: "frameless", itemSurface: "bare", tileStyle: "icon-only", chromeVisibility: "hover" }`
  - `chrome`: `{ kind: "bottom-dock", orbId: "builtin.orb-halo" }`（默认开启底部 Dock，同时也自带配套的极简光环悬浮球皮肤供切换或辅助入口）
  - `ambient`: `{ clock: true, clockStyle: "thin", scrim: true }`
  - `layoutPreset`: `{ kind: "minimal-symmetric" }`（左区整理卡 + 中留白给顶部时钟 + 右区待办/随笔/命令，留白充足且避开上下安全区）
- **核心颜色与光影令牌**（严格落盘 JSON，不写 `backdrop-filter`）：
  - `--td-text-primary`: `#ffffff`
  - `--td-text-secondary`: `rgba(241, 245, 249, 0.88)`
  - `--td-text-muted`: `rgba(203, 213, 225, 0.78)`
  - `--td-accent`: `#e0f7fa`（冰青白光晕，与 `--td-on-accent: #0f172a` 配高对比选中胶囊）
  - `--td-card-bg`: `rgba(15, 23, 42, 0.56)`（供抽屉兜底及面板使用）
  - `--td-hover-card-bg`: `rgba(15, 23, 42, 0.44)`
  - `--td-hover-card-border`: `rgba(255, 255, 255, 0.16)`
  - `--td-text-shadow`: `0 2px 8px rgba(15, 23, 42, 0.62)`
  - `--td-card-shadow`: `none`

### 4.2 配套极简光环悬浮球：`builtin.orb-halo`（「微光星环」）
完全遵循现行 `OrbPluginSkin` 契约（HTML + CSS + `data-orb` 绑定，零 JS），视觉对应 Stitch 设计右下角球与预览卡：
- **常态球体（48×48px）**：深石板暗玻璃环（`rgba(15, 23, 42, 0.68)` + `1px rgba(255, 255, 255, 0.18)` 内亮边），中央一颗 `#e0f7fa` 青白微光核心球（`box-shadow: 0 0 14px rgba(224, 247, 250, 0.5)`），悬停轻度放大。
- **展开面板（`[data-orb="panel"]`）**：紧凑卡片（`rgba(15, 23, 42, 0.82)` + `1px rgba(255, 255, 255, 0.16)` 边框 + 四象限自适应方向展开，绝不溢出屏幕）：
  - 上半部横向展示各页微缩布局缩略图（`template[data-orb-repeat="pages"]`，当前页带 `#e0f7fa` 细亮边与微光点）；
  - 下半部一行 5 个极简动作图标按钮（新建卡片、切换主题、重排布局、显隐卡片、打开设置）+ 增删空页入口。

### 4.3 原生「底部居中胶囊 Dock」（`BottomCapsuleDock`）
作为新底座控制岛形态之一（所有主题皆可在设置中选择「跟随主题 / 悬浮球 / 底部胶囊 Dock」）：
- 居于底部中央（`bottom: 14px`, `left: 50%` 居中），深色半透明胶囊（`rgba(15, 23, 42, 0.72)` + `1px rgba(255, 255, 255, 0.16)` + 轻投影）；
- 左侧外显全部工作区页签（复用 `orbSkinData.pages`，当前页采用高对比白底 `#ffffff` + 深色字或 `--td-accent` + `--td-on-accent` 药丸高亮，悬停页签复用卡片速览弹层）；
- 右侧分割线后提供快捷动作按钮（新建卡片、切换主题、一键折叠/展开、隐藏/显示全部卡片、开关顶部时钟、打开设置中心及收起 Dock 按钮）。

---

## 5. 设置中心独立覆盖与布局提示交互

在 `SettingsApp.tsx` 的「主题与外观」页签补充简洁的控制区（遵循 `[data-window="settings"]` 线框与对比度隔离）：
1. **桌面控制岛偏好**（`desktopChromeMode`: `跟随主题默认` / `悬浮球` / `底部胶囊 Dock`）—— 选「悬浮球」或「跟随主题（且为悬浮球）」时展示现有的悬浮球皮肤卡片；
2. **桌面环境时钟开关**（`ambientClock`: `跟随主题` / `开启` / `关闭`）；
3. **无框卡片悬停框与布局锁联动**：无需新增多余复杂开关，自动跟随现有「布局锁定」状态；
4. **切换至带 `layoutPreset` 的主题时的可选推荐排版提示**：在桌面顶部 toast 条（复用现有 `layoutNotice` 机制）提示「已切换至极简无框主题，是否应用配套对称排版？（原布局已可随时撤销）」，点「应用推荐排版」前自动调 `appendLayoutHistorySnapshot` 保存历史快照，绝不擅自毁坏用户当前摆位。
