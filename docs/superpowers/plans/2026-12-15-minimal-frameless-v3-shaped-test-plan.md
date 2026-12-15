# Minimal Frameless v3（方向 3）测试计划

- 关联设计：[2026-12-15-minimal-frameless-v3-shaped-design.md](file:///d:/file_save/workspace/github/tool-dock/docs/superpowers/specs/2026-12-15-minimal-frameless-v3-shaped-design.md)
- 关联计划：[2026-12-15-minimal-frameless-v3-shaped-plan.md](file:///d:/file_save/workspace/github/tool-dock/docs/superpowers/plans/2026-12-15-minimal-frameless-v3-shaped-plan.md)

## 1. 单元测试矩阵

1. **Rust 插件清单与加载测试（`cargo test`）**
   - `manifest.rs`：能正确解析 `minimal-frameless` 的 `cardPresets` 字段与 `builtin.themes` 新增的声明式 `desktop-clock` 卡片类型。
   - `loader.rs`：`load_plugins_from_dirs` 加载 `bundled-plugins/builtin.themes` 无错误，且 `desktop-clock` 入口经过 XSS 与 `backdrop-filter` 净化。

2. **主题解析与形态多态纯逻辑测试（`src/__tests__/themeEngine.test.ts` & 新增用例）**
   - `resolveCardPresentation`：
     - 在 `minimal-frameless` 主题下自动为 `mail` / `quick-commands` / `todo-list` / `desktop-organizer` / `desktop-clock` 返回紧凑或 `shaped` 规格；
     - `card.appearanceVariant = "standard"` 时强制覆盖回标准形态；
     - `variant = "drawer"` 时无视主题与单卡设置，强制回退标准 `standard` 矩形。
   - `minimal-frameless` token 检查：不含有 `backdrop-filter`，主字色为高对比深墨 `#0f172a` 体系且卡片默认底色不再是纯透明。

3. **圆形时钟卡片 & 几何点击穿透测试（`src/__tests__/shapedCards.test.tsx`）**
   - `desktop-clock` 在桌面态挂载 `data-hit-region="shaped-card"` + `data-td-hit-shape="circle"`，`collectDesktopHitRegions` 正确生成椭圆物理命中区域（四角可穿透）；
   - `DeclarativeCardHost` 正确注入 `time` 与 `date` 实景文案并在定时器触发时刷新；
   - 切入边缘抽屉时回退标准卡片外壳。

4. **三大业务卡紧凑变体 & 浮层测试**
   - **`CompactMailPill`（`mailCard.test.tsx`）**：在 `compact` 形态下显示高对比深色胶囊条（未读徽章 + 写邮件）；点击「写邮件」触发写信弹窗，点击胶囊展开快速收件箱浮层且浮层携带 `data-hit-region="modal"`。
   - **`CompactCommandsStrip`（`quickCommands.test.tsx`）**：显示横向命令胶囊带，点击某条命令胶囊直接调用 `runQuickCommand`，点击「更多」打开管理浮层。
   - **`CompactTodoSticker`（`todoReminder.test.tsx`）**：默认收起 `TodoCalendar` 且仅渲染紧凑核心待办；点击「展开月历」后成功渲染 `TodoCalendar` 浮层。

5. **桌面快捷整理分区、微光星环点击态与环绕布局重排（`organizerLayout.test.ts` / `desktopChrome.test.tsx` / `orbPluginSkin.test.tsx`）**
   - `desktop-organizer` 带 `categoryFilter` 时只展示目标分类图标并按内容紧凑渲染，点击折叠可收起；
   - `OrbPluginSkin` 支持点击悬浮球开启面板，再次点击或外部点击关闭，不误闪退；
   - `arrangeMinimalSymmetricLayout` 将桌面卡排布于四周环绕区（左侧整理 + 右侧时钟/Todo/胶囊条），卡片互不重叠，不破坏历史快照备份与分页规则。

## 2. 样式保护与静态红线检查

- 运行 `src/__tests__/styleGuard.test.ts`，确认零 `backdrop-filter` 违规、新增主题 CSS 通过 `sanitizeThemeCss`。
- `npx tsc --noEmit` 0 错误。
- `npx vitest run` 全量测试 100% 通过。
- `npm run build` 前端产物构建成功。
- `cargo test`（Rust 目录内）全部通过。
