# 桌面整理卡「自由分区」增强设计

- 日期：2026-12-28
- 方案选型：**方案 3 — 增强现有 `builtin.desktop-organizer` 的「自由分区（`organizerMode: "custom"`）」**
- 状态：设计待审阅（尚未进入编码）
- 关联代码：`src/shared/organizerLayout.ts`、`src/components/OrganizerBoard.tsx`、`src/components/OrganizerBoard.css`、`src/components/BuiltinPluginCards.tsx`、`src/components/CardShell.tsx`、`src/shared/hitShapes.ts`、`src/components/MechanicalReelStage.tsx`

## 1. 背景与目标

当前桌面整理卡把内容放在一张矩形大卡里，「自由分区」模式虽然已有基础拖拽、缩放、对齐线与分区壁纸能力，但存在四个核心体验问题：

1. **视觉套娃与死板**：外层大框套内层 `rounded-xl` 矩形分区，所有分区外观千篇一律。
2. **创建与调整门槛高**：进入编辑态变成十字准星（`cursor: crosshair`）在空白处硬拉框，碰撞即报红拦截；日常想挪动某个分区也必须先点「编辑分区」。
3. **新文件缺乏专属位置**：「未分区（`loose`）」固定在底部窄栏，且新出现的桌面项会被 `projectShortcuts()` 自动塞进 `default-<kind>` 默认分区，难以及时发现新文件。
4. **此前真拆分方案不可逆**：旧版“按分类拆分为独立卡片”拆完无法无损合回（已于 `organizer-mail-fixes-2026-12-18` 清理），且多张真卡会破坏机械轮转舞台（`MechanicalReelStage`）的槽位模型。

### 设计目标

- **逻辑 1 张卡，UI 多张独立子卡**：`cards.json` 中始终保持单个 `CardInstance`（`unique: true`、`pluginTypeId: "desktop-organizer"`），天然兼容机械轮转舞台、左栏 `splitMode`、布局快照、云同步与消息总线 `organizer.*`。
- **100% 无损可逆的拆分/合并**：不新建独立 `CardInstance`，切换「展示模式」或开关「无外框子卡」即可在“一体单卡 ↔ 多张独立子卡”之间随时来回切换，数据零丢失。
- **直接增强「自由分区」并完全兼容老用户**：不新增第 4 个展示模式；老用户升级后默认保持「有外框 + 圆角矩形 + 既有行为」。
- **自由感与可玩性提升**：支持 8 种可选分区形状、复用 `loose` 作为可自由摆放的「桌面新文件」子卡、支持自由画布/自动流式排布可选，以及无外框模式下**免进编辑态直接拖拽/调整任意分区**。

### 非目标（本次不做）

- 不做“插件市场 B 替代 A（`replaces`）”机制（属独立平台议题）。
- 不以主题包作为“是否分卡”的开关（主题仅通过 `--td-*` 令牌控制子卡配色/圆角/质感）。
- 不做跨屏幕任意散落的 B 方案（多 `CardShell` 投影虚卡）：所有子卡仍位于整理卡逻辑区域内，但在无外框模式下视觉完全去框。
- 不修改 `分类列表`（`auto`）与 `3D 轮播`（`orbit`）既有交互与数据。

---

## 2. 数据模型与向后兼容

所有新增字段均为**可选字段**，缺省值严格等于现有行为，确保老数据、快照与跨版本同步零破坏。

### 2.1 `OrganizerArea`（`src/shared/organizerLayout.ts`）

```ts
export type OrganizerAreaShape =
  | "rounded"   // 圆角矩形（默认，兼容老用户）
  | "folder"    // 文件夹标签耳
  | "pebble"    // 有机卵石 / 柔和云弧
  | "circle"    // 圆形气泡
  | "hexagon"   // 圆角六边形
  | "chamfer"   // 切角面板
  | "capsule"   // 胶囊条
  | "floating"; // 无框浮岛（仅标题胶囊，悬停浮出柔底）
```

在 `OrganizerArea` 上新增可选字段：

- `shape?: OrganizerAreaShape`（缺省 `"rounded"`）
- `collapsed?: boolean`（单分区独立折叠/展开，缺省 `false`）

`loose`（桌面新文件）相关可选字段放在 `OrganizerLayout` 上（零破坏复用 `loose: string[]` 路径列表）：

- `looseTitle?: string`（展示名，默认 `"桌面新文件"`，老用户若未开启新配置则仍可按需展示）
- `looseShape?: OrganizerAreaShape`（默认 `"capsule"`，视觉上与普通分类区分）
- `looseRect?: AreaRect`（在自由画布中允许「桌面新文件」脱离底部横条、自由拖拽摆放与缩放；未设置时保持原有位置兜底）
- `loosePinnedTop?: boolean`（可选：固定置顶显示）
- `looseAlwaysVisible?: boolean`（空时是否保留轻量占位提示“暂无新文件”）
- `looseCollapsed?: boolean`（既有字段，继续复用）

`readOrganizerLayout()` 增加对 `shape` 枚举白名单与 `looseRect` 几何合法性的校验（未知枚举值一律回退 `"rounded"`，防止异常快照崩溃）。

### 2.2 卡片级 `pluginConfig` 可选配置

在 `card.pluginConfig` 新增以下可选键（均缺省回退老行为）：

- `organizerBoardChrome?: "framed" | "frameless"`
  - `"framed"`（默认）：保持现有外层大框卡片（老用户升级无感）。
  - `"frameless"`：隐藏外层 `CardShell` 背景、边框、阴影与常驻标题栏，仅展示内部独立子卡。
- `organizerAreaLayout?: "free" | "flow"`
  - `"free"`（默认）：现有自由画布坐标布局。
  - `"flow"`：自动流式排列子卡（免去手工对齐坐标，仍可调整顺序、形状与折叠）。
- `organizerNewFilesFirst?: boolean`
  - `false`（默认）：保持 `projectShortcuts()` 现有行为（未登记项自动归入 `default-<kind>`）。
  - `true`：关闭 `default-<kind>` 自动吞入，**新出现的桌面项一律落入 `loose`（「桌面新文件」）**，已有 `default-*` 内的老文件原地不动。

### 2.3 `LayoutHistoryCardSnapshot.organizer`（`src/shared/types.ts`）

快照中保存 `organizerLayout` 已包含新增的可选 `shape` / `looseRect` / `collapsed`；同步补齐 `organizerBoardChrome`、`organizerAreaLayout`、`organizerNewFilesFirst` 三个可选字段，使布局历史还原能完整恢复外观与形态。

---

## 3. 分区形状系统与低内存实现

### 3.1 新增独立模块

遵循 `AGENTS.md` 单文件体积规范（`BuiltinPluginCards.tsx` 已超 3,700 行，禁止继续堆叠业务），新增模块按职责拆分：

- `src/shared/organizerShapes.ts`：形状元数据（标签、推荐场景、安全内边距策略、默认尺寸、相对几何 `RelativeHitShape` 生成函数、图标排版模式）。
- `src/components/OrganizerShapeMenu.tsx`：轻量形状选择器浮层（含缩略轮廓预览 + `--td-*` 令牌配色，`data-hit-region="modal"`）。
- `src/components/OrganizerZoneCard.tsx`：单个分区子卡渲染组件（含形状外壳、安全内边距、独立折叠、壁纸层、悬停轻量操作、直拖句柄与调整大小手柄）。
- `src/components/OrganizerFlowBoard.tsx`：自动流式子卡排布视图（对应 `organizerAreaLayout === "flow"`）。

### 3.2 8 种形态的渲染与安全内边距策略

全部使用**纯 CSS (`border-radius` / `clip-path`) 与轻量内联 SVG 轮廓**实现，严禁使用 `backdrop-blur-xl` / `backdrop-blur-2xl` 等大半径背景模糊，严格复用 `td-surface-item` / `td-border-soft` / `--td-accent-rgb` 等主题令牌（保证 `styleGuard.test.ts` 通过）：

| `shape` | 实现方式 | 标题与内容安全区 |
|---|---|---|
| `rounded` | `rounded-xl` + `td-surface-item` + 柔和描边 | 常规内边距，兼容现状 |
| `folder` | 顶部左侧凸起标签耳 SVG/CSS 轮廓 | 标题落在耳部，主体矩形全宽排布图标 |
| `pebble` | 非对称大 `border-radius`（卵石软曲线） | 四周加大安全内边距，图标居中紧致排布 |
| `circle` | `border-radius: 9999px`（取正方形或椭圆） | 内接安全区 + 居中网格，超出可滚动 |
| `hexagon` | 轻量圆角六边形 SVG `clip-path` + 描边 | 左右上下内缩安全区，避免切角遮挡文字 |
| `chamfer` | `clip-path: polygon(...)` 对角/四角斜切 | 标题与底角略内缩，保持锐利科技感 |
| `capsule` | `rounded-full` 横向胶囊 | 适合窄条与「桌面新文件」收件箱 |
| `floating` | 平时透明无底无边，仅保留轻量标题胶囊；悬停时淡入柔和底色与描边 | 与「无外框子卡」搭配实现极致通透感 |

---

## 4. 无外框与交互设计

### 4.1 `CardShell` 外框模式扩展（`src/components/CardShell.tsx`）

当前 `CardShell.tsx` 中只有 `effectiveShell === "shaped"` 会触发 `framelessShapedDesktop` 透明外壳；本次补齐 `effectiveShell === "frameless"`（仅在 `!isEmbedded && !isDrawer && !isCollapsed` 时生效）：

- **浏览态（平时）**：外层 `backgroundColor: "transparent"`、`borderColor: "transparent"`、`boxShadow: "none"`，不渲染常驻大标题栏。
- **悬停区域顶边（幽灵工具条）**：鼠标进入逻辑区域或顶边触发带时，在顶部边缘淡入一条极薄、绝对定位（**不撑跳子卡布局**）的幽灵工具条，包含：
  - `⋮⋮` 拖拽句柄（拖动整个整理卡逻辑区域位置，`layoutLocked` 时禁用）
  - `编辑分区`（进入/退出画布编辑态）
  - `⚙` 卡片设置（直接打开现有设置浮层）
  - `⋯` 更多菜单（同样保留切回分类列表、恢复外框、隐藏、删除）
- **编辑态**：外层隐形画布立刻显形为**虚线边框 + 柔和点阵背景 + 右下角整体缩放手柄**；退出编辑态后立即再次隐身。
- **抽屉态与只读缩略预览**：自动回退 `effectiveShell = "standard"`（带框），保证小尺寸和抽屉内可读性。

### 4.2 免进编辑态直接拖拽与调整（核心需求）

当处于 `自由分区` 且 `organizerBoardChrome === "frameless"` 且未锁定桌面（`!layoutLocked`）且非只读预览（`!isReadOnlyPreview`）时：

- **直接拖动分区**：鼠标按住任意子卡的**标题栏 / 顶部耳部**（不含按钮与图标）拖动超过 4px 阈值，即可直接移动该分区（含已放入画布的「桌面新文件」子卡），自动显示柔和磁吸辅助线（`Alt` 临时暂停吸附）。
- **直接调整大小**：悬停某张子卡时，右下角淡入轻量缩放手柄，可直接拖动缩放。
- **直接换形状 / 折叠 / 改名 / 换壁纸 / 删区**：悬停子卡标题栏时淡出轻量图标按钮（默认不干扰视觉），点形状图标弹出 `OrganizerShapeMenu` 即时切换。
- **直接整理条目**：
  - 图标支持跨子卡拖拽更换归属（按指针落点高亮目标子卡，与启动点击通过位移阈值区分）。
  - 图标右键菜单新增 **「移动到分区…」** 子菜单，无需长距离拖拽即可更换所属类型。
- **编辑态保留的进阶能力**：
  - `+ 新建分区`（一键弹出名称 + 形状选择并落到可用空位，不再强迫用户用十字准星画框）。
  - 空白处拖画新建矩形（作为进阶快捷保留）。
  - 虚线外框与整体范围缩放手柄。
  - 批量调图标小/中/大、智能分组入口。

> **桌面锁定防误触**：当全局 `layoutLocked === true` 时，禁用直接拖拽分区与缩放，但保留点击启动图标、子卡折叠/展开、以及通过 `⚙` / `⋯` / 右键进入设置切换外框或合并回单卡。

### 4.3 冲突与「重叠不报错」改善

- 自由画布拖动或新建分区时，仍避免严重压死导致标题栏不可见；但当用户拖动落点轻微重叠时，优先通过 **自动吸附到最近不重叠位置**（使用轻量候选位移尝试）替代冷硬的“红框拒绝”。仅在画布实在放不下时回弹并给出柔和提示。

### 4.4 「桌面新文件」子卡（复用 `loose`）

- 默认分区函数 `classifyShortcuts()` 生成默认分区时，可一并初始化 `loose` 的默认外观元数据（标题 `"桌面新文件"`、默认形状 `"capsule"`、位于顶部可用位置、`looseAlwaysVisible: true`）。
- 当 `organizerNewFilesFirst === true` 时，`projectShortcuts(layout, items, { autoRouteDefaults: false })` **关闭 `default-<kind>` 自动归入**，新出现在桌面的快捷方式/文件统一进入 `loose`，而老的 `default-*` 里已有的条目保持不动。
- 用户拖走或右键「移动到分区…」后即离开「桌面新文件」；「桌面新文件」支持与其他分区完全相同的折叠、换形状、拖动位置与缩放能力。

### 4.5 双态覆盖层与点击命中

- 在无外框浏览态下，尽量将 `[data-hit-region]` 与命中收集绑定到**各子卡轮廓**与**顶边幽灵工具条触发带**，并复用 `src/shared/hitShapes.ts` 的 `roundedRect` / `ellipse` / `polygon` 计算各形状的真实命中轮廓，减少透明间隙误拦截。
- 在编辑态与外部文件拖入期间，整个画布区域临时作为有效接收面，确保拖画与“复制到桌面”不失效。

---

## 5. 「设置浮层」与「合并/拆分」入口

在现有「卡片设置浮层 → 展示模式」（`BuiltinPluginCards.tsx` 的 `settingsExtraContent`）中保持原有 3 选 1：

- **`分类列表` / `3D 轮播` / `自由分区`**：**合并回单卡**直接点 `分类列表` 或 `3D 轮播`，数据 100% 保留。
- 当选中 **`自由分区`** 时，在原有 `编辑分区` / `智能分组` 下方新增精简配置块（全部默认兼容老用户）：
  1. **外框形态**：`整体卡片`（默认） / `无框子卡`（开关即“拆出独立子卡 UI ↔ 合回大框”）。
  2. **排布方式**：`自由画布`（默认） / `自动流式`。
  3. **新文件收件箱**（开关）：`新桌面项先进入「桌面新文件」`（关闭时保持原有 `default-<kind>` 自动归类）。
  4. 快捷按钮：`+ 新建分区`（可从设置浮层或编辑态触发）。

---

## 6. 机械轮转舞台（Style E）与跨主题兼容

- **逻辑 1 张卡**：`MechanicalReelStage` 的 `TRAY_CAPACITY = 3`、`TRAY_PRIORITY`、`trayIds` / `queueIds` / `focusId` **零改动**。
- **缩略层**（`ScaledCardThumb`）：`isReadOnlyPreview === true`，`CardShell` 自动回退 `standard` 外框，`OrganizerBoard` 在窄缩略画布里保持可读、不触发直拖与幽灵工具条。
- **悬停放大浮层**（`interactive === true`，`500×420`）：可完整交互子卡、切换形状、拖放图标与打开设置（二级弹窗打开期间沿用现有 `isAnyDesktopModalOpen` 锁定逻辑不自动关闭）。
- **左栏 `splitMode`**：经典主题 B 下仍由同一个 `desktop-organizer` 计算 `paneLeftPx`；无框模式下仅视觉去框，分页与左栏边界稳定不抖动。
- **主题令牌**：所有子卡形状填充、边框、选中/悬停强调色、幽灵工具条均走 `td-surface`、`td-surface-item`、`td-border-soft`、`--td-accent-rgb` 等令牌，自动适配主题 B / D / E 与第三方主题。

---

## 7. 边界与异常处理

1. **老数据兼容**：缺少 `shape`、`looseRect`、`organizerBoardChrome`、`organizerAreaLayout`、`organizerNewFilesFirst` 时全部走老默认值，测试覆盖反序列化与渲染回归。
2. **未知枚举降级**：同步或手动编辑写入未知 `shape` 值时回退 `"rounded"`，不崩溃。
3. **重命名同步**：`renameOrganizerLayoutPath()` 继续同步更新 `areas[].paths`、`loose[]` 与 `sizes`，不因形状/排布变化失效。
4. **窄卡片 / 小窗口**：圆形、六边形、卵石在极小尺寸下保持最小安全宽高（`MIN_WIDTH` / `MIN_HEIGHT`），内部图标允许垂直滚动，禁止文字被 `clip-path` 硬切。
5. **键盘与无障碍**：形状选择器、幽灵工具条、折叠按钮、右键移动菜单均带清晰 `aria-label` / `aria-pressed` / `Esc` 关闭与键盘聚焦支持。
6. **防锁死**：即使开启「无框子卡」且桌面处于 `layoutLocked` 状态，右键子卡与托盘/设置入口仍可打开卡片设置浮层恢复外框或切回分类列表。

---

## 8. 测试与验证计划

### 单元测试（Vitest）
- `organizerLayout.test.ts`：扩展测试 `readOrganizerLayout` 校验 `shape` / `looseRect` / 未知枚举回退；测试 `projectShortcuts(..., { autoRouteDefaults: false })` 确保新文件落入 `loose` 而老 `default-*` 项不动；测试 `classifyShortcuts` 默认包含「桌面新文件」配置。
- `organizerShapes.test.ts`（新增）：8 种形状的安全内边距、最小尺寸、命中轮廓（`RelativeHitShape`）生成与边界裁剪。
- `organizerBoard.test.tsx`（扩展）：无外框免编辑态直拖移动子卡、悬停缩放手柄、`layoutLocked` 禁止直拖、`+ 新建分区`、右键「移动到分区…」、形状切换、`flow` 自动流式排布、切换回 `framed` / `auto` 数据无损。
- `styleGuard.test.ts`：确保新增组件无硬编码表面色、无大半径 `backdrop-blur-*`、弹窗带 `data-hit-region="modal"`。

### 集成与回归
- `MechanicalReelStage` 回归：确认开启 `frameless` 后缩略层自动带框只读、放大浮层正常交互。
- 全量门禁：
  - `npx tsc --noEmit`
  - `npx vitest run`
  - `npm run build`
  - `git diff --check`
- 本机 UI 实测（按项目规范在实现阶段调用 `playwright-local-testing`）：截图检查「整体卡片 vs 无框子卡」、8 种形状在浅/深/无框主题下的可读性与裁切、幽灵工具条悬停与编辑态虚线显形。
