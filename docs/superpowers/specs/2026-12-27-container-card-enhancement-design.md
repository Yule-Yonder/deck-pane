# 通用容器卡片（ContainerCard）增强设计规范

- 日期：2026-12-27
- 状态：已确认，实施中
- 适用模块：`sync::checklist`、`commands::desktop_shell` / `win32::shell_ops`、`ContainerCard`、`EntryRow`、`TileGrid`、`useCardWorkspace`、`DesktopApp`

## 1. 目标与已确认决策

1. **云同步策略（从简）**：
   - 将 `container`（「通用容器」）在 `sync::checklist` 中设为 **`syncable: true, default_enabled: false`**（默认不勾选，说明文案：`常含本机软件与目录路径，默认不同步，可按需手动开启`）。
   - 用户如仅存放网址等跨设备内容，仍可在设置中心「云同步」里手动勾选开启。
2. **保留卡片标题栏齿轮 `⚙`**：
   - `CardShell` 标题栏保留折叠（`⌄`）、卡片设置（`⚙`）、更多（`⋯`）；新增的内容操作（`多选`、`拆分`、`合并`）全部放在正文工具栏。
3. **本机路径有效性提示（卡片自身能力）**：
   - 后端提供轻量只读批量探测命令 `check_local_paths_exist(paths: Vec<String>) -> HashMap<String, bool>`（不做递归目录扫描）。
   - `ContainerCard` 对失效的本机路径条目（`tool` / `folder` / `file`）降权显示 `失效` 角标并附原路径 tooltip，支持右键「重新指定路径」或移除。
4. **按内容类型一键拆分**：
   - 卡片内存在 ≥2 种 `EntryType` 时启用「拆分」按钮，弹出确认弹窗预览可拆分分组（工具 / 目录 / 文件 / 网页 / 随笔 / 保险箱），默认全选；
   - 确认后批量新建对应的 `container` 卡片并自动在当前页找空位排布；原卡片若全部拆空可选择移除或保留。
5. **通用卡片合并（双入口）**：
   - **入口 1**：正文工具栏「合并」按钮打开合并弹窗，选择一张或多张其他通用卡片合入当前卡；
   - **入口 2**：在桌面自由布局下拖动整张通用卡片悬停在另一张通用卡片的**中央合并热区**（≥250ms 高亮显示「松开以合并到此处」），松手后弹出同样的合并确认弹窗（不直接静默销毁卡片）。
   - **去重规则**：仅当 `item.id` 相同，或 **`type` 相同且规范化路径/URL 完全一致** 时自动去重；**仅标题相同但路径/URL 不同** 的条目绝不静默丢弃，并存并在弹窗里提示同名项数量。
6. **跨通用卡片批量条目拖拽**：
   - 支持 `Ctrl/Cmd+点击` 多选、`Shift+点击` 连选及工具栏「多选」开关（适合纯鼠标/触控）；
   - 使用自定义 MIME 类型 `application/x-deck-pane-items`，**仅限 `container ↔ container`**，与外部文件拖放彻底隔离，防止误拖入随笔/待办/保险箱；
   - 释放时通过宿主一次原子更新 `moveCardItems(sourceCardId, targetCardId, itemIds)` 同时完成源卡移除与目标卡去重追加。

## 2. 模块划分（遵循单文件 ≤600 行）

- Rust：
  - `src-tauri/src/sync/checklist.rs`：将 `container` 默认启用改为 `false` 并补充原因常量。
  - `src-tauri/src/commands/desktop_shell.rs` + `src-tauri/src/lib.rs`：新增只读命令 `check_local_paths_exist(paths: Vec<String>) -> HashMap<String, bool>`。
- 前端共享层：
  - `src/shared/ipc.ts`：新增 `checkLocalPathsExist(paths: string[])`。
  - `src/shared/containerCardHelpers.ts`（新增）：纯函数工具集（条目规范化去重键 `itemDedupKey`、去重合并 `mergeUniqueCardItems`、统计同名异路径项 `countSameTitleDifferentTarget`、按类型分组 `groupItemsByType`、`ENTRY_TYPE_LABELS`、拖拽 MIME 常量与序列化/反序列化、批量移动计算 `applyMoveCardItems`）。
- 前端组件层：
  - `src/components/ContainerCardModals.tsx`（新增）：`SplitContainerModal`（按类型拆分预览弹窗）与 `MergeContainerModal`（选择/确认合并弹窗），均声明 `data-hit-region="modal"` 与 `role="dialog"`，严格使用 `--td-*` / `td-modal-surface`。
  - `src/components/EntryRow.tsx` & `src/components/TileGrid.tsx`：可选支持 `invalid`（失效角标）、`selected` / `selectionMode`（多选高亮与点击切换）、`draggable`（输出 `application/x-deck-pane-items`）。
  - `src/components/ContainerCard.tsx`：接线本机路径检测、多选状态、拆分/合并弹窗、跨通用卡条目拖放接收及 `dragOver` 区分（外部文件 vs 内部条目）。
  - `src/shared/useCardWorkspace.ts`：新增原子方法 `handleMoveCardItems`、`handleSplitContainerCard`、`handleMergeContainerCards`。
  - `src/windows/DesktopApp.tsx`：在通用卡片拖动期间支持检测悬停另一张 `container` 卡中央热区（≥250ms 触发合并确认弹窗）。

## 3. 测试与门禁

- Rust：`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`（更新 `checklist.rs` 与相关 sync 测试对 `container` 默认不同步的断言）。
- 前端：新增 `src/__tests__/containerCardHelpers.test.ts` 与 `src/__tests__/containerCardActions.test.tsx`，并通过 `npx tsc --noEmit`、`npx vitest run`（含 `styleGuard.test.ts`）、`npm run build`、`git diff --check`。
