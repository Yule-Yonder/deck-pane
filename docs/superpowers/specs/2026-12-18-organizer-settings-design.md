# 桌面快捷整理卡设置与 3D 背景设计（2026-12-18）

- 范围：整理卡展示模式、3D 轮播与背景、图标尺寸预设、卡片 `⋯` 菜单、全局透明度适配
- 来源：PR #10 `630b247` 的设置精简 + 用户确认的修正（保留/恢复 3D 整卡背景与分区壁纸、删除拆分区）

## 1. 展示模式

- 卡片设置浮层（`CardSettingsModal`）第一区为「展示模式」：
  - 分类列表（`organizerMode: "auto"`）
  - 自由分区（`organizerMode: "custom"`）
  - 3D 轮播（`organizerMode: "orbit"`）
- 三选一即时切换，取消旧的二级「个性化」弹窗流程（分类展示 / 自定义卡片展示 → 卡片平铺 / 3D → 应用）。
- 自由分区下就地显示「编辑分区」「智能分组」；智能分组预览后采纳才写入。
- 3D 轮播下就地显示「3D 切换形态」：3D 环 / 3D 卡廊 / 3D 扇面（`ORBIT_STYLES`）。

## 2. 场景背景与分区壁纸

- 3D 整卡背景保留：`OrbitBackground` 在 `organizerMode === "orbit"` 且有 `orbitBackground` 时覆盖整卡渲染。
- 背景设置入口固定在「卡片设置浮层 → 展示模式 → 3D 切换形态」下方：
  - 一行「场景背景」（显示当前预设名/自定义图片/跟随主题）
  - 「设置背景」按钮（`data-testid="organizer-background-open"`），仅 3D 轮播模式显示
  - 点击后关闭设置浮层并打开既有 `WallpaperEditor`（预设：星空/草原/大海、本地图片、不透明度、清除背景）
- 分区壁纸保留原入口：自由分区编辑态下，分区标题栏的图片按钮打开 `WallpaperEditor(area)`；`OrganizerBoard` / `OrganizerOrbit` 恢复 `AreaBackground` 渲染。
- 布局历史继续记录 `organizerMode`、`orbitStyle`、`orbitBackground` 和分区壁纸配置。

## 3. 图标尺寸与入口

- 「排列样式」使用磁贴流 / 方格墙双态分段器；纯图标主题（`surface.tileStyle === "icon-only"`）的分类列表模式隐藏该分段。
- 「图标尺寸」使用 `ORGANIZER_FLOW_PRESETS` / `ORGANIZER_GRID_PRESETS` 4 档预设，不再为整理卡渲染连续滑杆与假预览；旧滑杆非预设值高亮最近档位。
- 原设置中的「刷新」「拆分分区」「恢复全部分类」移到卡片标题栏 `⋯` 菜单：
  - 刷新桌面项目（始终显示）
  - 恢复显示全部分类（仅在 `categoryFilter` 锁定时显示）
  - **不再提供「按分类拆分为独立卡片」**，相关 `handleSplitOrganizer` / `onSplitOrganizer` 链路全部删除。
- 删除 `OrganizerPersonalization` 旧流程的入口；`TileSizeEditor` 仅供其他磁贴卡复用。

## 4. 全局透明度

- `OrganizerOrbit.css` 的 `.orbit-card` 背景改为 `var(--td-card-bg)`（而非无 alpha 的 `rgb(var(--td-card-rgb))`），并移除 `.orbit-background ~ div .orbit-card` 固定 `0.95` 覆盖。
- `.orbit-footer`、背景编辑器按钮等表面同样使用 `--td-card-bg`；`orbit-background::after` 的遮罩渐变按 `--td-alpha` 缩放。
- 该问题为 3D 轮播组件通病，非风格 D 专属；修复后所有主题跟随全局卡片透明度设置。

## 5. 风格 D 保持一致

- `minimal-frameless`（风格 D）使用同一套 `DesktopOrganizerNativeCard` / `CardSettingsModal`，展示模式、3D 切换形态、场景背景、排列样式/尺寸、桌面接管与全部隐藏项均保持一致。
- 风格 D 的整理卡为 `variant: compact` + `surface.tileStyle: "icon-only"`：仅分类列表模式按既有设计隐藏「排列样式」，其余设置不因主题而缺失。

## 验证点

- `metroTile.test.tsx`：展示模式三选一、场景背景入口位置与预览/取消/应用/清除、重新渲染 `.orbit-background`、非 3D 模式不渲染。
- 拆分区相关菜单项与 `onSplitOrganizer` 链路不再存在；保留 `splitMode` / `splitOrganizerEnabled` 的左栏分栏布局逻辑。
- Rust / TS 全量检查通过。
