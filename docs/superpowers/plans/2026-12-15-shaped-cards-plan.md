# Deck Pane 异形卡片（Shaped Cards）实施计划

> 依据设计文档 [2026-12-15-shaped-cards-design.md](../specs/2026-12-15-shaped-cards-design.md) 拆分为 4 个渐进实施阶段（Phase A–D），按阶段推进、落盘校验与交接记录。

## 任务拆分总览

### Phase A：Win32 几何命中引擎与清单契约（Rust + TS IPC）
1. **[src-tauri/src/win32/desktop_layer.rs](../../../src-tauri/src/win32/desktop_layer.rs)**
   - 新增 `HitShape` 枚举（`Rect` / `RoundedRect` / `Ellipse` / `Polygon`），复用现有 `HitRegionTracker`，同时保留 `set_rects(Vec<HitRect>)` 兼容旧调用并新增 `set_shapes(Vec<HitShape>)`；
   - 实现 `HitShape::contains_point(px, py)`：AABB 快筛 + 圆角四角半径校验 + 椭圆不等式 + Ray-Casting 射线法多边形判点，硬限单多边形 ≤ 32 顶点、总图形 ≤ 128 个；
   - 补齐椭圆、圆角矩形、凹/凸多边形穿透边界单测。
2. **[src-tauri/src/commands.rs](../../../src-tauri/src/commands.rs) + [src-tauri/src/lib.rs](../../../src-tauri/src/lib.rs)**
   - 新增 `update_desktop_hit_shapes(shapes: Vec<HitShape>)` 命令并注册到 Tauri invoke handler；保留 `update_desktop_hit_rects`。
3. **[src-tauri/src/plugins/manifest.rs](../../../src-tauri/src/plugins/manifest.rs) + [src-tauri/src/plugins/loader.rs](../../../src-tauri/src/plugins/loader.rs)**
   - `CardTypeContribution` 新增可选字段：`shell`、`hit_shape`、`drag_mode`、`drawer_behavior`、`resizable`、`declarative_css`（可选复用 `css`）；
   - `rendering` 允许 `"sandbox" | "native" | "declarative"`，校验所有枚举合法值，保持旧 manifest 100% 向后兼容；
   - `loader.rs` 加载 `rendering == "declarative"` 插件卡片 HTML 模板时复用无脚本安全清洗，剥离 `<script>`/`on*`/`<iframe>`/`backdrop-filter`。
4. **[src/shared/ipc.ts](../../../src/shared/ipc.ts)**
   - 新增 `CardShellMode`、`CardHitShape`、`CardDragMode`、`CardDrawerBehavior`、`HitShape` 类型及 `updateDesktopHitShapes(shapes: HitShape[])`（浏览器/Mock 环境自动降级按包围框兼容调用 `updateDesktopHitRects`）。

### Phase B：壳体解耦与声明式圆/椭圆免代码穿透（前端外壳 & 坐标转换）
1. **[src/shared/hitShapes.ts](../../../src/shared/hitShapes.ts)**（新增纯工具模块）
   - `collectDesktopHitShapes(root, options)`：扫描 `[data-hit-region="card"|"orb"|"modal"]` 与 `[data-td-shaped-card]`，结合 `devicePixelRatio`、物理窗口原点、运行时自定义形状映射 `customShapesByCard` 输出物理坐标 `HitShape[]`；
   - `hitShape === "circle" | "ellipse"` 自动生成 `Ellipse`；`hitShape === "custom"` 读取相对形状并强制裁剪在 `[0..width, 0..height]` 内；未上报前自动保留左上角 32×32 安全抓手防止幽灵失联。
2. **[src/components/CardShell.tsx](../../../src/components/CardShell.tsx) + [src/index.css](../../../src/index.css)**
   - 支持 `shell`（`"standard" | "frameless" | "shaped"`）、`hitShape`、`dragMode`（`"header" | "body" | "handle"`）、`resizable`；
   - `shaped` 模式下隐藏静态标题栏与矩形底框，悬停卡片或聚焦时浮现顶部轻量控制微条（拖拽抓手 `⋮⋮`、折叠/配置、⋯ 更多菜单，并打 `data-hit-region="card"`），支持 `dragMode === "body"` 非按钮区域直接拖拽。
3. **[src/components/PluginCardHost.tsx](../../../src/components/PluginCardHost.tsx) + [src/windows/DesktopApp.tsx](../../../src/windows/DesktopApp.tsx) + [src/windows/DrawerApp.tsx](../../../src/windows/DrawerApp.tsx)**
   - 将 `cardType` 中的 `shell` / `hitShape` / `dragMode` / `resizable` 透传到 `CardShell`；
   - `DrawerApp` 按 `drawerBehavior` 过滤 `desktopOnly` 卡片并在抽屉端强制按 `standard` 外壳兜底；
   - `DesktopApp` 维护 `shapedHitByCardRef`，在仅含标准 `Rect` 时继续调用 `updateDesktopHitRects`（兼容现有测试断言），存在非 `Rect` 形状时调用 `updateDesktopHitShapes`。

### Phase C：Bridge 运行时自定义形状上报与拖拽控制
1. **[src/shared/pluginBridge.ts](../../../src/shared/pluginBridge.ts)**
   - `CARD_SCOPED_METHODS` 新增 `"hitRegion.setShapes"` 与 `"card.requestDrag"`；
   - 新增 `sanitizeRelativeHitShapes(raw, maxW, maxH)` 边界裁剪、顶点截断（≤32）与图形数量上限（≤16）校验，并补齐单元测试。
2. **[src/components/PluginCardHost.tsx](../../../src/components/PluginCardHost.tsx) + [src/components/CardShell.tsx](../../../src/components/CardShell.tsx)**
   - 接入 `hitRegionSetShapes`（100ms 节流 + 差异比对，仅在卡片可见及活跃分页通知宿主重算命中区）；
   - 接入 `cardRequestDrag`（通知宿主更新卡片坐标或启动受控移动，遵循 16px 栅格与屏幕防越界）。

### Phase D：纯声明式无 JS 微件通道 + 主题与开发文档更新
1. **[src/components/DeclarativeCardHost.tsx](../../../src/components/DeclarativeCardHost.tsx) + [src/components/PluginCardHost.tsx](../../../src/components/PluginCardHost.tsx)**
   - 接入 `rendering === "declarative"`：宿主安全注入清洗后 HTML + CSS（前缀作用域隔离），绑定 `[data-td-drag]` 拖拽、`[data-hit-region="card"]` 局部命中、`[data-action]` 快捷动作与 `[data-widget-value="time|date|card-title|cpu|memory"]` 只读实时数据；零 iframe、零 `<script>`。
2. **[docs/EXTENSION-GUIDE.md](../../EXTENSION-GUIDE.md)**
   - 同步更新 Theme Pack v2 完整开发规范 + Shaped Cards（`shell`、`hitShape`、`hitRegion.setShapes`、`declarative`）+ Orb v2 扩展能力指南。
3. **全量验收与收尾**
   - `tsc --noEmit`、全量 `vitest run`、`npm run build`、`cargo fmt --check`、`cargo clippy`、`cargo test`、`git diff --check`。
