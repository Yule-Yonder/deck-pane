# Deck Pane 异形卡片（Shaped Cards）扩展架构升级设计

> **前置底座**：本方案严格沿用并扩展 [2026-12-14-theme-architecture-v2-design.md](2026-12-14-theme-architecture-v2-design.md)、[2026-12-11-orb-plugin-skin-design.md](2026-12-11-orb-plugin-skin-design.md) 与现有 [EXTENSION-GUIDE.md](../../EXTENSION-GUIDE.md) 的架构约束，不破坏既有标准矩形卡片与主题插件契约。

## 1. 设计目标与定位

当前 Deck Pane 已支持在视觉层面通过 Theme Pack v2 `frameless`（无框）+ 沙箱 `iframe` 透明底色实现“看起来像异形”的卡片，但在**交互与独立声明能力**上仍受限于三点：
1. **单卡无法脱离全局主题隐藏外框**：所有 `CardTypeContribution` 必须经过统一的矩形 `<CardShell>`（固定外框 + `<header>` 标题栏）。
2. **透明边角无法点击穿透**：[DesktopApp.tsx](../../../src/windows/DesktopApp.tsx) 目前按 `[data-hit-region="card"]` 的外接矩形上报 `HitRect` 给 Rust Win32 穿透层，异形轮廓外的透明角落仍会被卡片截获点击。
3. **缺少无边框拖拽与防失联安全网**：去掉标准标题栏后，卡片需要合法、安全的移动入口与“防变成点不到的幽灵卡”兜底机制。

本升级方案旨在打通**卡片级壳体声明 + 精细几何命中区穿透 + 统一拖拽/操作浮层 + 双渲染通道**，让第三方开发者可以原生做出圆形表盘、不规则桌宠挂件、拼贴风贴纸或异形快捷小组件。

---

## 2. 核心设计决策

### 2.1 双轨并行策略：按交互复杂度分流

| 通道 | 适用场景 | 实现机制 | 命中区来源 |
| :--- | :--- | :--- | :--- |
| **通道 A：沙箱 `iframe` 异形卡**（扩展现有 `rendering: "sandbox"`） | 需要自定义 JS 状态、Canvas/SVG 动画、定时网络拉取或复杂交互的异形卡片（如桌宠、动态仪表盘、媒体控制器） | 在 `CardShell` 外壳下开放 `shell: "frameless" \| "shaped"`，通过 `PluginBridgeHost` 上报子几何形状与拖拽意图 | 清单声明几何（`circle` / `ellipse`）或运行时 RPC `hitRegion.setShapes(...)` |
| **通道 B：纯声明式无框微件**（新增 `rendering: "declarative"`，沿用 `OrbPluginSkin` 模型） | 静态/轻交互装饰微件、异形捷径拼图、纯 CSS 动效时钟、天气卡片 | 复用 [OrbPluginSkin](../../../src/components/orb/OrbPluginSkin.tsx) 无 JS/无 iframe 宿主直渲机制（HTML 模板 + CSS + 数据/动作绑定） | 宿主直接按带交互绑定的 DOM 子节点上报多个 `HitRect`，天然局部透明穿透 |

> **为什么同时保留两条通道？**
> 通道 A 保证三方 JS 逻辑 100% 仍在无同源权限的沙箱中运行；通道 B 让纯视觉/轻交互微件零进程、零 iframe 内存占用，与悬浮球共用一套安全清洗与绑定基建。

---

## 3. 清单契约扩展（Manifest v1.1 向后兼容）

在 [manifest.rs](../../../src-tauri/src/plugins/manifest.rs) 的 `CardTypeContribution`（及前端 [ipc.ts](../../../src/shared/ipc.ts) 对应类型）新增以下可选字段，缺省行为与现版完全一致：

```json
{
  "typeId": "desk-pet",
  "title": "桌面电子宠物",
  "entry": "index.html",
  "rendering": "sandbox",
  "defaultSize": { "width": 224, "height": 224 },
  "shell": "shaped",
  "hitShape": "custom",
  "dragMode": "handle",
  "drawerBehavior": "compact",
  "resizable": false
}
```

### 字段语义与校验规则

| 字段 | 可选值 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `shell` | `"standard" \| "frameless" \| "shaped"` | `"standard"` | `standard`：始终带壳体与标题栏；`frameless`：保留矩形占位与标题隐身，桌面融入壁纸；`shaped`：隐藏静态标题栏与矩形边框，仅悬停工具条出现、支持透明边角穿透 |
| `hitShape` | `"rect" \| "circle" \| "ellipse" \| "custom"` | `"rect"` | `circle` / `ellipse` 由宿主按卡片包围盒自动推导几何穿透公式（插件零代码即可穿透四角）；`custom` 允许插件在 `hitRegion.setShapes` 上报多区域 |
| `dragMode` | `"header" \| "body" \| "handle"` | `"header"` | `shaped` 模式下通常隐藏固定标题栏，需改为 `"handle"`（按住宿主悬停手柄或卡片声明拖拽事件）或 `"body"`（非交互点击区域触发拖拽） |
| `drawerBehavior` | `"card" \| "compact" \| "desktopOnly"` | `"card"` | 控制边缘抽屉中如何呈现异形卡：`card` 回退为标准矩形卡保障抽屉排版；`compact` 缩小高宽适配；`desktopOnly` 仅在桌面画布展示 |
| `resizable` | `boolean` | `true` | 为 `false` 时隐藏宿主右下角 `↘` 缩放柄（如固定比例的圆形挂件） |

校验约束：
- 当 `rendering === "declarative"` 时：复用 `OrbPluginSkin` 级 HTML/CSS 安全清洗（剥离 `<script>`、`on*`、`<iframe>`、`@import`、外链 `url(http...)` 及 `backdrop-filter`），不要求 `hitRegion.setShapes`。
- `defaultSize` 仍保持 `MIN_CARD_WIDTH (224)` 与合理上限约束（或为 `shaped` 小微件开放独立最小下限如 `96×96`）。

---

## 4. Win32 命中区升级（核心穿透机制）

### 4.1 从单一 `HitRect` 升级为结构化 `HitShape`

目前 [desktop_layer.rs](../../../src-tauri/src/win32/desktop_layer.rs) 的 `HitRect` 仅支持轴对齐矩形 `{ x, y, width, height }`，升级为兼容结构化几何描述（后端仍维持微秒级纯数学判点，**不使用 Win32 GDI `HRGN` 避免内存分配与句柄泄漏**）：

```rust
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HitShape {
    /// 矩形（现有 HitRect 兼容形态）
    Rect { x: i32, y: i32, width: i32, height: i32 },
    /// 圆角矩形（如大胶囊/圆角广场卡片，切掉四角三角死区）
    RoundedRect { x: i32, y: i32, width: i32, height: i32, radius: i32 },
    /// 椭圆 / 正圆（圆形表盘、气泡、环形控件）
    Ellipse { cx: f32, cy: f32, rx: f32, ry: f32 },
    /// 任意简单多边形（不规则立绘、菱形、星形；顶点数硬上限 <= 32）
    Polygon { points: Vec<[f32; 2]> },
}
```

### 4.2 线程判点算法与性能上限

- **后端判点（`HitRegionTracker::contains_point`）**：
  - `Rect`：保持原有整型边界判断；
  - `RoundedRect`：先做外接矩形快筛，四角区域做圆角半径平方判断；
  - `Ellipse`：外接矩形快筛后，用 `(dx / rx)^2 + (dy / ry)^2 <= 1.0` 判断；
  - `Polygon`：先做 AABB 包围盒快筛，再跑标准射线法（Ray-Casting），单个多边形顶点数硬截断 ≤ 32，整屏幕所有异形形状总数上限 ≤ 128；
- **兼容策略**：IPC 命令 `update_desktop_hit_rects` 可新增轻量版本 `update_desktop_hit_shapes`（或以带 `#[serde(untagged)]` 的兼容枚举承接旧 `{ x, y, width, height }` 结构体），确保所有既有单测与悬浮球零改动通过。

---

## 5. 前端宿主外壳与 Bridge 协议扩展

### 5.1 `CardShell` 的 `shaped` 形态规范

在 [CardShell.tsx](../../../src/components/CardShell.tsx) 新增与主题共存的卡片级覆写机制（仅作用于 `variant === "desktop"`）：

1. **外壳去框**：当卡片自身声明 `shell === "shaped"` 时，桌面端`<section>` 注入 `data-td-card-shell="shaped"`：
   - 静态隐藏 `<header>`（标题文字移入 `aria-label` 与悬停气泡），`<section>` 不再设置 `background-color`、`border` 与 `box-shadow`；
   - **悬停/聚焦浮动微工具条**：当光标悬停卡片有效区域或卡片获得焦点时，在卡片顶部外缘（或内顶角）浮现极简半透小胶囊工具条（拖拽手柄 `⋮⋮`、折叠/配置、⋯ 菜单），并把该悬浮工具条节点直接标记为 `data-hit-region="card"`，保证任何形状的卡片都能随时打开菜单或拖动。
2. **宿主拖动接管**：
   - 当 `dragMode === "handle"`：悬停手柄 `⋮⋮` 触发 `handleHeaderMouseDown`；
   - 当 `dragMode === "body"`：悬停捕获或插件在 `mousedown` 命中非按钮元素后通过 Bridge 发出拖拽指令（或 `CardShell` 在 `layoutLocked === false` 时支持按住 Alt / 右键菜单移位）。
3. **抽屉与设置兜底**：在边缘抽屉（`variant === "drawer"`）中，`shaped` 卡按 `drawerBehavior` 决策——`"card"` 时强制回退为标准带框矩形容器，确保在窄抽屉列表与四边停靠状态下视觉不散乱。

### 5.2 Bridge 运行时协议扩展（[pluginBridge.ts](../../../src/shared/pluginBridge.ts)）

将卡片级命中区同步纳入 `CARD_SCOPED_METHODS`（无需用户在 `permissions` 里单独授权，受宿主边界与频率强约束）：

- **`hitRegion.setShapes`**：
  - 入参：`{ shapes: RelativeHitShape[] }`（坐标均采用相对卡片 `0..cardWidth`、`0..cardHeight` 的 CSS 像素，禁止上报超出 `[0, width]` × `[0, height]` 的越界图形！防止恶意插件全屏遮挡点击）。
  - 校验与节流：
    1. 每张卡片最多提交 **16 个**子图形；多边形最多 **32 个**顶点；
    2. **≥ 100ms 节流 + 数值去重**，未变化时不触发 [DesktopApp.tsx](../../../src/windows/DesktopApp.tsx) 的 `reportHitRects`；
    3. 非激活分页（`data-page-active="false"`）内的卡片自动忽略上报。
- **`card.requestDrag`**（可选增强）：
  - 当插件内自定义拖拽手柄触发 `pointerdown` 时可调用宿主进入移动态，复用现有 16px 栅格吸附、左右边缘自动跨页与布局历史自动入档，不让插件自己管全局坐标。

---

## 6. 多卡共存、防“幽灵卡”安全网与布局引擎兼容

1. **防幽灵失联保护（核心安全原则）**：
   - 如果 `shaped` 卡片在 `iframe` 加载完成前未上报形状、或 `setShapes([])` 传空数组，宿主**绝不允许整卡永久无法点击**，而是在左上角保留一个默认 32×32 的安全抓手 `HitRect`（`悬停显形`）；
   - 右键卡片本体或从「卡片画廊 / 设置 → 桌面布局」中，永远支持对任意卡片执行 **“重置位置”、“恢复为标准矩形框”、“隐藏 / 删除”**。
2. **布局引擎与翻页兼容**：
   - [layoutEngine.ts](../../../src/shared/layoutEngine.ts) 的碰撞检测、`findEmptyDesktopSlot` 与 [pagination.ts](../../../src/shared/pagination.ts) 的紧凑排版继续以 `desktopLayout.width × height` 作为逻辑占位盒；
   - 新增桌面层叠规则说明：异形贴纸默认仍参与分页避让与 `SafeInsets` 避让，只有用户手动拖叠放或通过 `bringToFront` 调整 `zIndex` 时允许局部边缘穿插视觉叠加。
3. **GPU 与显存红线延续**：
   - `shaped` 卡片同样禁止使用 `backdrop-filter`，动画优先 `transform`/`opacity` 且在 `document.hidden` 或非当前页时遵循现有暂停规则（见 [EXTENSION-GUIDE.md §8](../../EXTENSION-GUIDE.md)）。

---

## 7. 推荐分阶段落地路径（供后续排期参考）

| 阶段 | 内容范围 | 预期改动文件 |
| :--- | :--- | :--- |
| **Phase A：Win32 & 清单骨架** | `HitShape` 枚举 + 后端几何判点单测；`CardTypeContribution` 扩展 `shell` / `hitShape` / `dragMode` / `drawerBehavior` | `src-tauri/src/win32/desktop_layer.rs`、`src-tauri/src/commands.rs`、`src-tauri/src/plugins/manifest.rs`、`src/shared/ipc.ts` |
| **Phase B：圆形/椭圆免代码穿透 + 壳体模式** | `CardShell` 支持 `shell: "shaped"` 与悬停微工具条；`DesktopApp.reportHitRects` 支持按 `hitShape="circle/ellipse"` 直接上报 `Ellipse` | `src/components/CardShell.tsx`、`src/components/PluginCardHost.tsx`、`src/windows/DesktopApp.tsx`、`src/index.css` |
| **Phase C：Bridge 动态多边形上报与拖拽** | `PluginBridgeHost` 增加 `hitRegion.setShapes` 边界裁剪与节流；支持 `dragMode="handle/body"` | `src/shared/pluginBridge.ts`、`src/components/PluginCardHost.tsx` |
| **Phase D：纯声明式微件（可选） + 模板示例** | `rendering: "declarative"` 复用 `OrbPluginSkin` 渲染直通通道；提供一个“圆形模拟时钟”或“桌面异形徽章”官方示例并补齐 `EXTENSION-GUIDE.md` | `src/components/BuiltinPluginCards.tsx`、`bundled-plugins/`、`docs/EXTENSION-GUIDE.md` |
