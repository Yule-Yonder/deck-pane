# Minimal Frameless v3（「风格 D · 极简无框雪镜」方向 3 重构）设计规格书

- 日期：2026-12-15
- 状态：已对齐核心决策，待用户确认后进入实施计划拆分
- 分支基线：`feat/shaped-cards`（已合入 `main` @ `c5a1d5c`）
- 关联方案：交互原型 `dir3-preview.png`（「小智分区 + 异形微件卡片」）

---

## 1. 背景与目标

当前内置第 4 套主题 `minimal-frameless` 在真实亮色雪山湖面壁纸与多卡并行场景下暴露出 4 类核心痛点：
1. **浅色壁纸发虚**：卡片全透明 + 纯白字体在亮天空白云区域对比度崩塌，Todo 月历、命令台、整理卡顶栏可读性极差；
2. **整理卡空间浪费**：`desktop-organizer` 拉高占满左侧，内部图标却停在半腰，`1/9` 翻页点和 `< • • • >` 孤立悬停在左下角；
3. **多卡右侧拥挤**：Todo、快捷命令、开发入口、邮箱聚合等 5+ 张完整矩形卡挤在同一窄右栏，画面中区 70% 完全空置；
4. **控制入口退化**：`chrome.kind = "bottom-dock"` 把悬浮球隐藏成底栏一枚微型 `1/2` 胶囊，操作路径反而变藏、变难找。

本次重构直接升级 **`minimal-frameless`（「风格 D · 极简无框雪镜」）**，依托 `feat/shaped-cards` 已落地的 `shell="shaped"` 与声明式异形点击穿透底座，用 **「一切皆卡片」** 的架构将其改造为 **方向 3：小智分区 + 异形贴纸工作台**。

---

## 2. 已拍板的核心设计原则

1. **升级替换风格 D**：沿用主题 ID `minimal-frameless`，现有主题配置无缝升级，同步在 `themeEngine.ts`（兜底数组 `BUILTIN_FALLBACK_THEMES`）与 `bundled-plugins/builtin.themes/` 保持单一事实来源（禁止漂移）。
2. **卡片（`CardInstance`）是唯一最小单元**：
   - 不做非卡片 DOM 浮层时钟；时钟本身就是一张可拖拽、可删改、可跨页、进抽屉自动变矩形的标准卡片（圆形异形声明式卡片 `builtin.clock`）。
   - 桌面上的所有模块（分区应用格、时钟、待办贴纸、命令胶囊带、邮箱胶囊条、随笔、保险箱）均以 `CardInstance` 存在。
3. **外观形态双层控制（主题联动 + 单卡覆盖）**：
   - 主题层面可声明各卡片类型的默认外观形态映射（`themeCardVariants`）；切入 `minimal-frameless` 时，支持的卡片默认呈「紧致/异形贴纸态」；
   - 单卡层面（`CardInstance.appearanceVariant?: "auto" | "standard" | "compact"`）允许用户在卡片右上角 `⋯` 菜单中随时把单张卡覆写为「完整标准卡」或恢复「跟随主题」；
   - **边缘抽屉保护**：只要处于 `variant === "drawer"`，无论主题或单卡设置了什么异形/贴纸形态，一律自动回退为标准 `standard` 矩形卡片。
4. **多卡高密度防拥挤策略**：
   - 整理卡按分类折叠分区，不强撑全高；
   - 邮箱、快捷命令、Todo 等高频大卡在桌面保持超紧凑贴纸高度，点击主按钮/展开区原地弹出完整浮层或月历（不再占死常驻面积）；
   - 右下角恢复并增强 **`builtin.orb-halo` 微光星环悬浮球**，支持**点击稳定展开/收起桌面总控面板**（新建卡片、一键全折叠、紧凑重排、暂隐看壁纸、切换主题、设置）。
5. **渲染性能红线**：**全链路严禁 CSS `backdrop-filter: blur`**，全部采用高对比度半透明纯色/柔和渐变实底 + 轻投影实现通透质感。

---

## 3. 整体视觉系统（Alpine Frost 高对比自适应）

针对浅天/雪山/深湖/暗夜壁纸均清晰可读的统一方案：

| 视觉元素 | `minimal-frameless` v3 设计取值 | 说明 |
| --- | --- | --- |
| 默认轻量贴纸卡底色 | `rgba(246, 250, 255, 0.84)` + `1px solid rgba(255, 255, 255, 0.92)` | 在浅蓝天空与深湖面上均保持高边界识别，不发灰不刺眼 |
| 主/次/弱文字色 | `#0f172a` / `#334155` / `#64748b` | 深墨分级色系，消除纯白文字在亮壁纸上失踪的问题 |
| 高对比深色反差贴纸 | 邮箱胶囊条 & 星环总控面板使用 `rgba(15, 23, 42, 0.88)` + `#f8fafc` 文字 + `#22d3ee` 点缀 | 形成深浅点缀节奏（如效果图右中黑色邮箱胶囊） |
| 主强调色 | `#0284c7` / `#0ea5e9`（Hover 亮青） | 图标与运行按钮高亮色 |
| 投影规范 | `0 10px 28px rgba(15, 23, 42, 0.14)`（轻量单层软阴影） | 与底层性能优化保持一致，不用重多层滤镜 |
| 桌面环境时钟开关 | `ambient.clock = false` | 关闭旧版不可拖拽固定顶栏时钟，改由**圆形时钟卡片**承载 |

---

## 4. 数据契约与底座扩展设计

### 4.1 主题包规格扩展（`src/shared/ipc.ts` & `src/shared/themeEngine.ts`）

在 `LoadedTheme` 中新增可选字段 `cardVariants`，声明“主题激活时不同卡片类型的默认外观”：

```ts
export type CardAppearanceVariant = "auto" | "standard" | "compact";

export interface ThemeCardAppearanceSpec {
  variant?: "standard" | "compact";
  shell?: CardShellMode;
  hitShape?: CardHitShape;
  dragMode?: CardDragMode;
  resizable?: boolean;
}

// LoadedTheme 新增：按 card.pluginTypeId ?? card.kind 索引
cardPresets?: Record<string, ThemeCardAppearanceSpec>;
```

在 `minimal-frameless` 的主题配置 `bundled-plugins/builtin.themes/themes/minimal-frameless.cardPresets` 中定义：
- `"builtin.clock"` / `"clock"`：`{ variant: "compact", shell: "shaped", hitShape: "circle", dragMode: "body", resizable: false }`
- `"mail"`：`{ variant: "compact", shell: "shaped", hitShape: "custom", dragMode: "body", resizable: false }`
- `"quick-commands"`：`{ variant: "compact", shell: "shaped", hitShape: "custom", dragMode: "body", resizable: false }`
- `"todo-list"`：`{ variant: "compact", shell: "standard", hitShape: "rect", dragMode: "header", resizable: true }`
- `"desktop-organizer"`：`{ variant: "compact", shell: "standard", hitShape: "rect", dragMode: "header", resizable: true }`

### 4.2 单卡级覆写持久化（`src/shared/types.ts`）

在 `CardInstance` 增加可选字段：
```ts
/** 外观形态覆写：undefined/'auto' 跟随主题；'standard' 强制完整卡；'compact' 强制紧凑贴纸 */
appearanceVariant?: "auto" | "standard" | "compact";
```

### 4.3 形态解析纯函数（`src/shared/themeEngine.ts`）

新增统一解析函数 `resolveCardPresentation(card, resolvedTheme, variant)`：
1. 若 `variant === "drawer"`：**直接强制返回** `{ effectiveVariant: "standard", shell: "standard", hitShape: "rect", dragMode: "header", resizable: true }`；
2. 若 `card.appearanceVariant === "standard"`：强制返回标准形态；
3. 若 `card.appearanceVariant === "compact"`：强制启用该卡片类型对应的紧凑/异形规格（兜底查内置紧凑表或主题 `cardPresets`）；
4. 否则（`"auto"` 或未设置）：读取 `resolvedTheme.cardPresets[card.pluginTypeId ?? card.kind]`；无配置则回落为标准矩形，并尊重外部插件卡原有的 `cardType.shell / hitShape / dragMode`。

### 4.4 `CardShell` 统一接入与右键/菜单入口

1. `BuiltinPluginCard`（[BuiltinPluginCards.tsx](file:///d:/file_save/workspace/github/tool-dock/src/components/BuiltinPluginCards.tsx)）、`MailCard`（[MailCard.tsx](file:///d:/file_save/workspace/github/tool-dock/src/components/MailCard.tsx)）、`ContainerCard` 等通过 `CardContent` 统一接收计算后的 `presentation` 属性并透传 `shell / hitShape / dragMode / resizable` 到 `<CardShell>`。
2. **`CardShell.tsx` 样式支持**：
   - 当 `effectiveShell === "shaped"` 且内层渲染紧凑贴纸组件时，外层 `<section>` 透明无矩形框（`backgroundColor: "transparent"`, `borderColor: "transparent"`, `boxShadow: "none"`），仅靠内部 `data-hit-region="shaped-card"`（或 `data-hit-region="card"`）的异形轮廓节点接收鼠标与阴影；
   - `⋯` 菜单中对支持形态切换的卡片新增「**外观形态**」分段按钮组：`跟随主题 / 贴纸紧凑 / 完整卡片`，一键写入 `card.appearanceVariant` 并自动调整推荐高宽（写入撤销快照）。

---

## 5. 五类核心卡片与悬浮球的形态重设计

### 5.1 圆形时钟卡片（新增内置声明式卡片：`builtin.clock`）
- **载体**：官方极简插件或 `builtin.themes` 贡献一只声明式卡类型 `typeId: "desktop-clock"`（`rendering: "declarative", shell: "shaped", hitShape: "circle", dragMode: "body", resizable: false, drawerBehavior: "compact"`）。
- **形态**：
  - 桌面态：`148×148` 正圆形白昼雪瓷表盘，外圈高对比柔光描边，透明四角完全鼠标穿透到壁纸；
  - 内部实时显示 `HH:MM` 大数字、日期+星期（例：`12/15 周二`）、点击底部小胶囊徽章支持切换样式/打开今日提醒预览；
  - `DeclarativeCardHost.tsx` 已具备 `[data-widget-value="time"]` / `["date"]` 刷新机制，扩展增加秒级/分钟级轻量定时器即可保持精准跳变。
- **切入主题辅助**：当用户首次应用 `minimal-frameless` 一键布局时，若工作区尚无时钟卡片，自动提供生成一张圆形时钟卡（并在 `CardGalleryModal` 中随时可手动添加）。

### 5.2 邮箱聚合卡片（`MailCard.tsx` 紧凑胶囊条变体）
- **标准态**（抽屉 / 用户切回完整）：保持现有完整账户切换 + 邮件列表 + 写信/转发/签名。
- **紧凑异形胶囊态**（默认桌面）：
  - 变成一枚 `~320×48` 像素的深色高反差大圆角胶囊条（`data-hit-region="shaped-card"`, `rounded-full`）：
    - 左侧：`[图标] 邮箱聚合`
    - 中间：`N 未读` 高亮青色数字徽章（0 未读则展示 `已读清` 柔灰徽章）
    - 右侧：`写邮件` 直达按钮 + `展开` 箭头
  - **交互**：
    - 点击 `写邮件`：直接拉起现有写信弹窗（`ComposeModal`）；
    - 点击胶囊主体：向上/左原地弹出轻量邮件收件箱浮层（`data-hit-region="modal"`，带最新未读列表、快速查看详情、回复/转发、点击外部自动收起）。

### 5.3 快捷命令台卡片（`QuickCommandsNativeCard` 横向胶囊带变体）
- **标准态**：现有 Shell 下拉 + 命令输入框 + 完整多行列表。
- **紧凑异形胶囊带态**（默认桌面）：
  - 变为一条横向圆角胶囊条（`data-hit-region="shaped-card"`, `rounded-full`，支持单排溢出自动切小圆点或微缩滚动）：
    - 左侧：`⌘` 标志（兼作悬浮球式拖拽抓手）；
    - 中部：直接平铺前 2~3 条收藏/常用命令的**圆角胶囊直达按钮**（点击直接静默或终端执行，按钮上即时显示执行中微动画/✓成功/`!`失败状态反馈）；
    - 右侧：`＋ 更多` 按钮，点击原地打开完整命令管理/输入框/执行日志浮层。

### 5.4 Todo 待办卡（`TodoListNativeCard` 轻量清单 + 按需展开月历）
- **标准态**：现有上方输入框 + 固定占位月历网格 + 下方待办列表。
- **紧凑贴纸态**（默认桌面）：
  - 默认**收起** `TodoCalendar` 月历网格，卡片高度压至 `~150–190px`：
    - 顶行：`今日待办 · N` + `展开月历 ▸` 胶囊开关；
    - 内容：仅展示最紧迫的前 3 条未完成待办（含勾选框与单行回车快添入口）；
  - 点击 `展开月历 ▸`：在卡片原位置向下/向左无缝弹出 `TodoCalendar` 月历与完整待办抽屉浮层（不挤占平时的壁纸空间）。

### 5.5 桌面快捷整理卡（`desktop-organizer` 分区化 & 一键卷起）
针对“应用过多、单卡撑满整屏左半边留下大量空白”的问题，做两层协同升级：
1. **顶部工具栏去冗 + 图标零留白自适应**：
   - 将整理栏原本厚重的双行/全宽顶栏压缩为紧凑胶囊分类头（分类名 + 数量徽章 + 一键折叠小三角 `▾/▸`）；
   - 取消无效底留白：卡高按实际内容网格行高收缩（如 2 行或 3 行自适应），翻页圆点紧贴图标矩阵下方 `8px` 处。
2. **多分类独立分区卡模式（小智分区）**：
   - 在 `desktop-organizer` 的 `card.pluginConfig` 新增可选配置 `categoryFilter?: string`（`undefined` = 全部或按分类标签页；指定值如 `"常用开发"` / `"日常工具"` = **该卡片仅承载该分区图标**）；
   - 一键布局Preset（`minimal-symmetric`）及整理卡右上角菜单提供「**按分类拆分为独立分区卡**」操作（或默认由一张收紧到实际高度的“常用开发 ▾” + “日常工具 ▾” 两张紧凑分区卡组成），用户可随时点击右上角 `▾` 将任意分区卷起成一条 `40px` 高的极简标题栏，图标再多也不会霸屏。

### 5.6 微光星环悬浮球（`builtin.themes` + `OrbPluginSkin.tsx`）
- 将 `minimal-frameless` 的 `chrome.kind` 从 `"bottom-dock"` 切回 `"orb"` 并绑定 `"builtin.orb-halo"`；
- **增强 `OrbPluginSkin.tsx` 交互**：
  - 支持「点击悬浮球锁定展开 / 再点收起」与「悬停展开」双兼容（触控板/鼠标不再因为误滑出界立刻消失，面板内支持直接操作新建卡片、一键全折叠、推荐紧凑重排、暂隐全部看壁纸、切换主题、打开设置）；
  - 为 `halo.css` 注入主题 Adaptive Frost 配色联动，在明亮天空与深色壁纸上均有清晰环形描边与深色主控面板对比度。

---

## 6. 智能推荐布局Preset升级（`arrangeMinimalSymmetricLayout`）

针对用户触发“切换 `minimal-frameless` 并应用推荐布局”时，升级 [pagination.ts](file:///d:/file_save/workspace/github/tool-dock/src/shared/pagination.ts) 的 `arrangeMinimalSymmetricLayout`：
- **安全区解放中景**：不再需要顶部居中为 `AmbientClock` 预留巨幅 dead-zone；改为**四周环绕式分布，中央 45% 主视景区完全留白**：
  - **左侧区（x ≈ 24px，宽 340~380px）**：放置整理分区卡（依实际内容紧凑高度，不拉满全高）；
  - **右上区（x 靠右）**：圆形时钟卡（`148×148`）与轻量 Todo 卡并排或紧邻停靠；
  - **右中/右下区（x 靠右）**：邮箱胶囊条（`320×48`）+ 快捷命令胶囊带（`340×52`）；
  - **其余卡片**（随笔、保险箱等）：若第 1 页右列放不下，自动按紧凑间距落到第 2 页并在悬浮球/页码上标明页数，绝不堆叠压缩或重叠；
  - **旧布局备份不丢失**：切换布局前照旧自动写入一条 `LayoutHistoryEntry` 快照，支持设置页一键还原。

---

## 7. 向后兼容性与迁移保护

1. 历史用户若已在使用 `minimal-frameless`：升级后所有卡片自动切到高对比浅底/深字 + 紧凑贴纸外观，但**绝不自动打乱卡片位置**——依然沿用桌面底部温和提示条（「极简贴纸桌面已就绪，是否一键重排推荐构图？」），点应用才备份旧版并重排。
2. 第三方或自定义沙箱插件卡片：完全不强改，继续走现有 `PluginCardHost` 与 `CardShell` 异形通道。
3. 所有卡片单卡 `⋯` 菜单均可一键「切换为完整卡片」，零不可逆风险。
