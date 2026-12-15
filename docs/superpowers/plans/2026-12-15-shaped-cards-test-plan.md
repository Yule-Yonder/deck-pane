# Deck Pane 异形卡片测试与验收方案

## 1. 测试分层清单

| 层级 | 模块/文件 | 核心覆盖场景 |
| :--- | :--- | :--- |
| **Rust 判点与 IPC 单元** | `src-tauri/src/win32/desktop_layer.rs` | `Rect` / `RoundedRect` 四角切角穿透、`Ellipse` 内外判点、`Polygon` 凹凸多边形射线法、>32 顶点截断、>128 图形限制、零宽/负数边界安全 |
| **Rust 清单校验与加载** | `src-tauri/src/plugins/manifest.rs`<br>`src-tauri/src/plugins/loader.rs` | 新字段解析与默认值、`rendering: "declarative"` 允许通过并保留 HTML 清洗、`backdrop-filter` / `<script>` 剥离、非法枚举拦截、旧 v1 manifest 兼容 |
| **Bridge 安全与几何工具** | `src/__tests__/shapedCards.test.tsx`<br>`src/__tests__/pluginBridge.test.ts` | `sanitizeRelativeHitShapes` 越界裁剪、超数量截断、非矩形图形转物理坐标、`circle`/`ellipse` 自动派生 `Ellipse`、`custom` 空态保留 32×32 安全抓手防止失联 |
| **外壳与宿主集成** | `src/__tests__/shapedCards.test.tsx` | `CardShell` 在 `shaped` 模式下隐去固定标题栏/边框并挂载悬停微工具条、`resizable=false` 隐藏缩放柄、`DrawerApp` 跳过 `desktopOnly` 并按标准矩形渲染 |
| **声明式无 JS 微件** | `src/__tests__/shapedCards.test.tsx` | `DeclarativeCardHost` 剥离危险脚本、局部节点挂载 `data-hit-region`、实时渲染 `time/date/card-title`、`data-action` 动作触发 |
| **全量回归** | 全库 60+ 前端测试文件 + Rust 全量单测 | `tsc --noEmit`、`npx vitest run`、`npm run build`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`、`git diff --check` |

## 2. 关键通过准入标准

1. **零回归**：所有既有测试（包括 `desktopUi.test.tsx`、`pageDots.test.tsx`、`orbPluginSkin.test.tsx`、`styleGuard.test.ts`、`themeTokens.test.ts`）保持 100% 通过。
2. **显存与性能红线**：桌面端 `shaped` 外壳、`DeclarativeCardHost` 与清洗后 CSS 均无 `backdrop-filter:` 声明。
3. **安全防线**：`hitRegion.setShapes` 不允许上报超出卡片包围框的矩形或多边形，避免三方插件劫持全屏桌面点击。
