# Deck Pane 主题与桌面 UI 扩展底座测试流程与验收文档

- 关联设计文档：`docs/superpowers/specs/2026-12-14-theme-architecture-v2-design.md`
- 关联实施文档：`docs/superpowers/plans/2026-12-14-theme-architecture-v2-plan.md`

---

## 1. 测试层级与覆盖目标

| 层级 | 覆盖对象 | 验证目标 |
|---|---|---|
| Rust 单元测试 | `plugins::manifest`、`plugins::loader`、`commands::DockSettingsData` | Theme Pack v2 扩展字段解析、旧 manifest 兼容、`backdrop-filter` CSS 剥离、`desktopChromeMode` / `ambientClock` 读盘默认回退 |
| 前端纯函数单测 | `themeEngine.ts`、`layoutEngine.ts`、`orbSkin.ts` | 分窗口角色令牌补齐、`THEME_TOKEN_NAMES` 白名单、Safe Insets 防碰撞计算、`minimal-symmetric` 版面输出与不重叠验证 |
| 守卫测试 | `themeTokens.test.ts`、`styleGuard.test.ts` | 新增令牌全部在基线/白名单登记；无新增硬编码颜色或违规渐变 |
| 组件集成测试 | `CardShell`、`EntryRow`、`BuiltinPluginCards`、`OrbPluginSkin`、`BottomCapsuleDock`、`AmbientClock`、`DesktopApp`、`SettingsApp` | `frameless` 静止隐身与悬停显框（解锁显框 vs 锁定不扰动）、高密度 7 卡互不遮挡与一键折叠、Bottom Dock 页签切换与卡片速览、Halo 悬浮球象限不越界与动作触发、设置页独立覆写与白底线框可读性、默认 3 套主题零回归 |
| 本地预览与构建检查 | 全仓库构建 + 代码格式/Clippy | 零 TS 错误、零 Rust 警告、零 diff 空白异常 |

---

## 2. 核心测试用例清单

### 2.1 Rust 测试（`src-tauri`）
1. `manifest`:
   - 含完整 v2 字段（`surface / chrome / ambient / layoutPreset`）的 `manifest.json` 正常解析；
   - 缺失全部 v2 字段的 v1 `manifest.json` 正常解析；
   - 未知字段忽略，不报错（向前兼容）。
2. `loader`:
   - `sanitize_theme_css` 正确剥离 `backdrop-filter: blur(16px)` 与 `-webkit-backdrop-filter: blur(20px)`，保留合法变量与阴影规则；
   - `load_plugin_themes` 正确透传 `LoadedTheme` 扩展字段。
3. `commands`:
   - 旧版缺失 `desktopChromeMode` / `ambientClock` 的 `settings.json` 反序列化自动回退为 `"auto"`，非法值被纠正。

### 2.2 前端单测与集成测试（Vitest + Testing Library）
1. **`themeEngine.test.ts` & `themeTokens.test.ts`**：
   - 验证 `applyThemeTokens` 根据 `LoadedTheme.surface / chrome / ambient` 写入正确 `data-td-surface`、`data-td-item-surface`、`data-td-tile-style`、`data-td-chrome-visibility` 及 `--td-card-shadow`、`--td-text-shadow`、`--td-hover-card-bg` 等令牌；
   - 验证 `Settings` 与 `Capsule` 窗口即便在 `minimal-frameless` 主题下也不会继承 `frameless` 无边框隐身行为。
2. **`CardShell` 与密集卡片交互（新增测试 `themeFoundation.test.tsx`）**：
   - `data-td-surface="frameless"` 且未锁布局时：卡片含完整无框钩子与 `data-td-part`，操作区默认隐藏/悬停可读；
   - `tileStyle="icon-only"` 下，`EntryRow` / `DesktopOrganizerNativeCard` 隐藏徽标角标与路径副标题，只展示干净图标与标题。
3. **`layoutEngine` 安全区与推荐排版（`layoutEngine.test.ts`）**：
   - 传入 `{ top: 96, bottom: 76 }` 安全区时，`findEmptyDesktopSlot` 与 `arrangeCompactPagedLayout` 输出全部卡片的 `y >= 96` 且 `y + height <= viewport.height - 76`，无任何卡片与顶部时钟或底部 Dock 重叠；
   - 7+ 张高密度卡片在 `1280×720` 下能正常按页落位，不会报错或互相重叠。
4. **`DesktopApp` + `AmbientClock` + `BottomCapsuleDock` + `builtin.orb-halo`（`pageDots.test.tsx` / `desktopChrome.test.tsx`）**：
   - 启用 `minimal-frameless` 主题后，默认展示 `AmbientClock`（带 `pointer-events: none`）、`BottomCapsuleDock`（展示所有页签并支持点击切页、一键全卡折叠、全局 HIDDEN）；
   - 设置页或代码切换 `desktopChromeMode: "orb"` 后展示配套的 `builtin.orb-halo` 悬浮球皮肤并支持拖拽、悬停展开与 5 个动作点击；
   - 切换至 `minimal-frameless` 时提示可选「应用推荐版面」，点击应用前先调用布局快照保存（保证可回滚）；
   - 切回 `light-frosted` 时恢复默认 `card` 表面与既有悬浮球形态。
5. **`SettingsApp` 覆写与可见性（`drawerAndSettings.test.tsx`）**：
   - 「主题与外观」展示第 4 套内置主题 `minimal-frameless` 与新悬浮球皮肤 `builtin.orb-halo`；
   - 用户切换「桌面控制岛偏好」与「桌面时钟开关」立即写入设置并广播。

---

## 3. 全量回归验收执行步骤（交付前必须一次性跑通）

按顺序运行以下全部检查，要求全部退出码为 `0` 且无警告/跳过新增断言：

1. TypeScript 静态类型检查：
   ```powershell
   npx tsc --noEmit
   ```
2. UTC 时区全量前端单元与集成测试（覆盖 CI 时区环境）：
   ```powershell
   $env:TZ="UTC"; npx vitest run
   ```
3. 前端多窗口生产构建检查（核验 4 个 HTML 入口 CSS/JS 产物完整）：
   ```powershell
   npm run build
   ```
4. Rust 代码格式检查：
   ```powershell
   cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
   ```
5. Rust Clippy 严格检查：
   ```powershell
   cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
   ```
6. Rust 全量单元测试：
   ```powershell
   cargo test --manifest-path src-tauri/Cargo.toml
   ```
7. Git 工作区格式与残留检查：
   ```powershell
   git diff --check
   ```
8. GPU 红线静态核对：确认新增桌面样式（`src/index.css`、主题插件 CSS、悬浮球模板 CSS）中不包含作用于大面积桌面卡片的 `backdrop-filter: blur`。
