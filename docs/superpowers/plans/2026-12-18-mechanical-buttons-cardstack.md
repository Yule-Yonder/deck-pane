# 机械卡栈机械按钮实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development to implement task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 在机械卡栈主题落地横杆 3 按钮、四处加/减卡机械按钮、管理浮层（含隐藏恢复/新建落位/满位替换）并重建安装版验证。

**Architecture:** 交互与布局操作集中在 `MechanicalReelStage`；浮层 UI 抽成受控展示组件 `MechanicalCardPanel`；按钮与浮层样式放 `MechanicalReelStage.css`；`DesktopApp` 接入主题切换、打开卡片库与已有卡片回调。

**Tech Stack:** React 19 + TypeScript + Vitest + @testing-library/react + Tauri 2。

**Global Constraints:** 不 git commit；不覆盖既有未提交改动；注释中文；不改主题扩展机制；统一 `data-hit-region` 上报；所有新行为有单测；最终 `npx tsc --noEmit`、全量 `npx vitest run`、`npm run build`、`npx tauri build --no-bundle` 通过并替换 `D:\soft\Deck Pane\deck-pane.exe`。

---

### Task 1: 横杆 3 按钮与搜索展开/收起

**Files:** Modify `src/components/MechanicalReelStage.tsx`、`src/components/MechanicalReelStage.css`、`src/__tests__/mechanicalReelStage.test.tsx`

**Interfaces:**
- 新 props：`onCycleTheme?: () => void`、`onOpenGallery?: () => void`、`newCardDialogOpen?: boolean`
- 状态：`searchOpen: boolean`；`openSearch()`、`closeSearch()`；搜索按钮 `data-search-trigger`

- [ ] 写失败测试：默认不渲染 `.mr-search`，存在 `搜索/切换主题/设置` 三个 `button.mr-beam-btn`；点搜索后渲染 `.mr-search input` 并聚焦；Esc/点外部收起并恢复按钮；主题按钮调用 `onCycleTheme`、设置调用 `onOpenSettings`；移除旧齿轮按钮用例。
- [ ] 实现横杆按钮渲染 + 搜索条件渲染；移除旧 `.mr-search-settings` 按钮及样式；调整 `selectSearchMatch`/`handleSearchKeyDown` Esc 收起、`/` 快捷键展开聚焦；click-outside/blur 收起。
- [ ] 跑 `npx vitest run src/__tests__/mechanicalReelStage.test.tsx`、`npx tsc --noEmit` 通过。

### Task 2: 四处机械按钮与浮层开关状态

**Files:** Modify `src/components/MechanicalReelStage.tsx`、`MechanicalReelStage.css`、`src/__tests__/mechanicalReelStage.test.tsx`

**Interfaces:**
- 状态 `cardPanel: "add-left" | "add-right" | "remove-left" | "remove-right" | null`、`panelSlot: 0|1|2`
- 按钮：`.mr-mech-btn--side/--rail`、`--add/--remove`，`data-panel-trigger`，`data-hit-region="orb"`，aria-label `向左侧托架加卡/从左侧托架减卡/向右侧卡栈加卡/从右侧卡栈减卡`
- 打开浮层：清除 hover 预览、关闭搜索；浮层打开期间在 pointermove/keydown/wheel/blur 处理器中早退/关闭；Esc/点外部/窗口失焦关闭。

- [ ] 写失败测试：四处按钮存在且具对应 aria-label / data-hit-region / 加卡减卡类名；点击打开对应浮层（`.mr-card-panel`，`data-hit-region="modal"`）；再点同按钮关闭；Esc/外部 pointerdown 关闭；浮层打开时 pointerenter 卡片不出预览、wheel 不切焦点；左/右减在对应区域为空时 disabled。
- [ ] 实现按钮 JSX/CSS（左侧 `rotate(-9deg) scaleX(.56)` + 侧壁伪元素；右侧环内圆钮；减卡钢蓝边红 minus）与状态/事件守卫。
- [ ] 跑测试与 tsc。

### Task 3: 管理浮层组件与全部卡片操作

**Files:** Create `src/components/MechanicalCardPanel.tsx`; Modify `src/components/MechanicalReelStage.tsx`、`MechanicalReelStage.css`、`src/windows/DesktopApp.tsx`、`src/__tests__/mechanicalReelStage.test.tsx`

**Interfaces:**
- `MechanicalCardPanelProps`：`kind`、`trayCards`、`queueCards`、`hiddenCards`、`replacementSlot`、`onReplacementSlotChange`、`onAddToLeft(cardId, slot?)`、`onAddToRight(cardId)`、`onRemoveToRight(cardId)`、`onRemoveToLeft(cardId, slot?)`、`onRestoreHiddenToLeft(cardId, slot?)`、`onRestoreHiddenToRight(cardId)`、`onHideCard(cardId)`、`onDeleteCard(cardId)`、`onRequestNewCard(destination, slot?)`、`onClose`。
- 舞台布局操作：`placeInTray(cardId, slotIndex)`（满位替换 -> 被替换卡 push 右侧队尾；未满插入）、`placeInQueue(cardId, focus)`（队尾 push + 可选聚焦）、`hideCard`、`deleteCard`、`restoreHidden`、`pendingNewCard` effect 监听 `cards` + `newCardDialogOpen`。
- `DesktopApp` 传入 `onCycleTheme={handleCycleTheme}`、`onOpenGallery={() => setGalleryOpen(true)}`、`newCardDialogOpen={galleryOpen}`。

- [ ] 写失败测试：
  - 左＋浮层列出右侧卡片；点 `＋ 加入左侧` 后右侧卡进入左托架；满 3 张时显示 上/中/下 槽位、选槽后替换成功、被替换卡到右侧队尾。
  - 右＋把左卡移到右侧并成为焦点。
  - 左－：行内 `移到右侧/隐藏/删除`；隐藏调用 onUpdateCard hidden true；删除先 `确认删除` 再 onDeleteCard。
  - 右－：行内 `移到左侧/隐藏/删除`；满位时出现槽位选择并替换。
  - 隐藏分区列出 hidden 卡片，点恢复到左侧/右侧触发 onUpdateCard hidden false 且放入对应区域。
  - 新建卡片：点击触发 `onOpenGallery`；`cards` 新增卡片 & `newCardDialogOpen` true→false 时落位到对应区域（左满位替换 / 右侧聚焦）。
  - 浮层搜索框过滤候选与隐藏卡片。
- [ ] 实现 `MechanicalCardPanel.tsx` 与舞台操作/持久化/回调；接入 `DesktopApp`；按需更新既有用例（搜索输入、齿轮已移除等）。
- [ ] 跑 `npx vitest run src/__tests__/mechanicalReelStage.test.tsx`、`npx tsc --noEmit`。

### Task 4: 样式与全量验证

**Files:** `MechanicalReelStage.css`、`docs/handoffs/cardstack-mechanical-buttons.md`

- [ ] 补齐机械按钮/浮层/行内按钮/槽位 chip/hover/active/disabled/focus 样式，控制设计坐标与缩放。
- [ ] `npx tsc --noEmit`；全量 `npx vitest run`；`npm run build`；`npx tauri build --no-bundle`。
- [ ] 替换 `D:\soft\Deck Pane\deck-pane.exe`（记录字节/SHA256），带 CDP 启动；CDP 实测横杆 3 按钮/搜索展开、四处按钮与四个浮层、隐藏恢复、新建落位、点外部/Esc 关闭；截图存档 `docs/designs/cardstack/`。
- [ ] 回写交接记录（改动文件、测试结果、安装版 hash、恢复入口、剩余差距）。
