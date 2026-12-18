# 主题 v4 · 风格 E「机械轮转舞台」实现规格

- 状态：已实现并完成真实 Tauri 窗口验收（2026-12-17）
- 主题 id：`mechanical-reel`；显示名：风格 E · 机械轮转舞台
- 布局插件：`builtin.mechanical-reel`（内置 native 布局，`src/components/MechanicalReelStage.tsx`）
- 变体：`waterwheel`（默认）/ `ferris` / `film` / `cardstack`
- 视觉真值：`docs/designs/stitch3d-waterwheel-v1.png`（1376×768）；用户四条标注见 `docs/designs/theme-v4-ui-annotations-2026-12-17.jpg`

## 1. 布局与视觉结构（1376×768 设计坐标，等比缩放居中）

```
左侧踏板 (tray) ── 横轴/铰链 ── 搜索 + 四样式切换 ── 右侧轮盘 + 轮缘卡片
```

- 左侧踏板：不透明木/金属托架资产（`tray-clean.png`）+ 3 张空白磨砂卡壳；真实卡片标题/命中/拖拽层叠加在卡壳上（`.mr-free-slot` 槽位，绕中心 `rotate(-7deg)`）。
  - 槽位（left/top/width/height）：`122/122/300/200`、`151/258/318/200`、`190/410/335/205`。
  - 托架与卡壳整体不横向压缩：舞台内 `img { max-width: none }`（修复宿主全局 `img { max-width:100% }` 压扁 660px 踏板容器导致托架过窄、卡片溢出的根因）。
  - 悬停/聚焦/拖拽时踏板立起（`rotateZ(7deg)`、`translateX(14px)`、`scale(1.02)`，0.32s）；移出回落。
- 横轴/铰链：DOM 绘制于 `x=493..920, y=360`；水车变体由 DOM 绘制，其余变体已烘焙在整板资产中。
- 搜索框：`543/258/311×48`；四个样式切换：`545/390/310×44`。
- 右侧轮盘（水车）：
  - 前轮缘/轮毂中心 `(920,360)`；`rx≈133, ry≈268`；后轮缘偏移在资产内部完成。
  - 焦点卡中心 `(1210, 374)`，卡基 `112×182`，焦点 `scale(1.65)` → 约 `185×300`，从轮缘槽位抽出并保持正对可读。
  - 非焦点卡基础 `112×182`：邻卡（±1）`1.28×`、远卡（±2）`1.12×`；槽位角 `±30° / ±58°`，弧半径 `rx=165, ry=190`，聚拢在轮盘右前弧（不绕整圈散开）。
  - 逐样式姿态：水车随轮面倾斜（rotateZ ±0.28×角度、rotateY ±18°）；摩天轮始终竖直（0°）；胶片卷随带倾斜；卡栈竖向堆叠。

## 2. 前后轮缘夹层（水车）

- `waterwheel-clean.png` 由 `docs/designs/waterwheel-slice/build_assets.py` 拆为：
  - `waterwheel-back.png`：后轮缘/后辐条/后毂（z-index 4）
  - `waterwheel-front.png`：前轮缘环 + 前辐条 + 前毂 + 轴筒（z-index 8）
- 真实层级（从后到前）：壁纸 → 后轮层 → 非焦点 DOM 卡（z 5/6）→ 前轮层 → 焦点 DOM 卡（z 12）。
- 非焦点卡因此真实夹在前后轮缘之间：前轮缘/辐条/轮毂压住卡片边缘，卡片又在后轮缘之前可见；焦点卡整体抽出到最前。
- 槽宽收窄为 `112`（基础卡宽），落在前后轮缘厚度区间内。

## 3. 数据模型与持久化

- 单队列 + 左自由区，无分页；数据源仍是宿主 `CardInstance[]`（唯一事实源）。
- 分区/顺序：`localStorage["td_mechanical_reel_layout_v1"] = { tray: string[], queue: string[] }`。
  - 首次进入：`desktop-organizer` / `todo-list` / `quick-commands` 优先进入踏板（UI 稿 3 槽，按最新视觉优先于早期“最多 2 张”文档决策），其余按原目录顺序进队列；无预设卡时取前 3 张填满踏板。
  - 持久化只保存卡片 id，每次渲染与当前卡片目录对账；隐藏卡忽略，新卡按规则补位/入队尾。
- 焦点：`localStorage["td_mechanical_reel_focus"]`；必须属于队列，否则回退队首。
- 样式：`localStorage["td_mechanical_reel_variant"]`，默认 `waterwheel`。

## 4. 交互规格

- **滚轮智能分流**：指针位于右侧轮转区（设计 x ≥ 690）或卡片上时生效；若焦点卡 `.mr-slot-body` 内容可沿该方向滚动，则放行原生滚动；到达边界后才轮转焦点。轮转 110ms 节流、首尾循环、阻止默认滚动。
- **键盘**：`/` 聚焦搜索框；`ArrowDown/ArrowRight` 下一张，`ArrowUp/ArrowLeft` 上一张（首尾循环）；输入态不劫持。
- **点击**：点击任意后排/邻卡/远卡 → 先旋转聚焦该卡；焦点卡保持交互；Enter/Space 等效点击。
- **hover 3D**：指针进入轮盘区域进入可滚动交互态（卡片 rotateY 幅度 ×1.45、焦点卡微抬升并略增缩放）；左侧踏板悬停/聚焦/拖拽立起。
- **实时窗口**：只渲染焦点 ±2（最多 5 张），队列不足 5 张时环绕计算相对位置。
- **左区拖拽**：
  - 踏板内拖拽到另一卡槽 → 重排（持久化 order）；溢出时末张进入队首。
  - 踏板卡拖到轮盘区/队列卡上 → 迁入队列（无落点加队尾，落在卡上加在该卡前）。
  - 非焦点轮缘卡可拖回踏板槽或队列内调序；焦点卡锁定不可拖。
- **搜索**：输入即过滤全量可见卡（踏板 + 队列，匹配标题/徽标/条目文本），下拉显示标题、位置、徽标与摘要；`ArrowUp/Down` 选结果，`Enter` 定位（队列卡旋转聚焦并高亮 1.8s；踏板卡高亮），`Esc` 清空/收起。
- **踏板编辑锁定**：指针悬停、踏板内可编辑元素聚焦或拖拽进行中保持立起；拖拽结束/失焦后回落。
- **样式切换**：实时切换 `data-mechanical-reel`；非水车样式暂用隔离整板资产（`-plate.png`）并裁分左右区域。

## 5. 性能与命中

- 动画仅使用 `transform` / `opacity` / 受控 `filter: blur()`；不使用 `backdrop-filter`，不使用大面积 WebGL/canvas；非焦点卡按邻/远分层限制模糊（0.9px / 1.8px）。
- 命中：卡片、标题层、搜索、样式切换、轮盘热区均带 `data-hit-region`；焦点卡内容区 `overflow-y: auto` 支持滚轮优先。

## 6. 验证

- 单元测试：`src/__tests__/mechanicalReelStage.test.tsx`（6 项：左区 3 卡/焦点/点击/方向键/滚轮循环/样式持久化；±2 窗口与首尾循环；卡内滚动优先与边界轮转；搜索下拉/回车定位/高亮/Esc；踏板拖拽重排与跨区迁入；踏板悬停/拖拽立起）。
- 全量：`npx tsc --noEmit`、`npx vitest run`（65 files / 572 tests）、`npm run build`、`cargo check` 均通过。
- 真实 Tauri 窗口：单实例 `src-tauri/target/debug/deck-pane.exe`（Vite 1420）经 WebView2 远程调试验证滚轮/方向键/点击/搜索/拖拽/踏板立起；`PrintWindow` 抓取 2560×1551 真实窗口截图并与 `stitch3d-waterwheel-v1.png` 对比（`docs/designs/waterwheel-slice/out/actual-window-waterwheel-final.png`、`compare-ref-vs-window-final.png`）。

## 7. 已知边界 / 后续

- 水车已拆分前后轮缘夹层；`ferris/film/cardstack` 仍为 Stitch 单张整板资产（含烘焙空白卡槽），DOM 卡叠在其上，未做逐样式前后夹层与精确槽位校准。
- 卡片内容为宿主只读摘要渲染（标题/徽标/条目），未嵌入完整可编辑 `CardShell`（编辑器/弹窗交互仍由后续接入）。
- 轮盘实体连续旋转帧未做（当前为卡片沿弧位 240ms 插值过渡 + 轮盘姿态），后续如需机械辐条逐帧旋转需专门分层/渲染资产。
- 左侧预设 3 槽与早期文档“最多 2 张”的冲突按 UI 稿 3 卡收口，如需改回 2 张仅需调整 `TRAY_CAPACITY` 与托架资产。
