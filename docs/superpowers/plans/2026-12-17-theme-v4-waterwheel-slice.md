# 主题 v4 · 水车垂直切片实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按已验收的 Stitch「3D 材质草图」水车稿（`docs/designs/stitch3d-waterwheel-v1.png`）完成一个 1376×768 的水车垂直切片：分层机械资产 + 真实卡片 DOM + 左踏板倾斜/悬停 + 横轴接轮毂 + 焦点卡抽出，并建立后续四样式与产品接入可复用的几何/分层契约。

**Architecture:** 固定相机 2.5D 合成：轮盘前后景为透明 SVG 分层资产（未来可无痛替换为 Blender 渲染的 PNG/WebP），真实卡片 DOM 夹在后景层与前轮缘层之间，焦点卡在覆盖层之上。卡片只做 2D 平移/缩放/模糊，不引入运行时 WebGL/CSS 全 3D 旋转。统一几何坐标放在 `geometry.json`，HTML/CSS/JS 与后续 React 组件都读取同一组数值。

**Tech Stack:** 静态 HTML/CSS/SVG/ES modules（React 19 + Tauri 2 接入放到后续阶段）；Playwright（本地 1376×768 截图 + 交互验证）。

## Global Constraints

- 本切片只做水车；摩天轮/胶片卷/卡栈与主题清单/布局插件/Phase 0 回归修复不在本计划内。
- 禁止 `git commit`（用户未授权），本计划步骤不包含提交。
- 不覆盖当前工作区里 `card-communication-upgrade` 等未提交改动。
- 不把 Stitch 截图或 AI 伪字当最终素材；切片中所有卡片文字/输入均为真实 DOM 文本。
- 参考尺寸固定为 1376×768；`geometry.json` 的坐标是该画布的设计坐标，后续产品按统一比例缩放。
- 不引入 `backdrop-filter`；邻卡只允许小范围 `filter: blur()`。
- 真实结构必须保持：左踏板 3 卡并悬停摆正；横轴从前轮毂中心接到踏板铰链；卡片嵌在轮缘层级之间；焦点卡抽出放大且不遮轮毂；无应用顶栏/导航/任务栏/重复残影。

## 参考与几何契约

参考图：`docs/designs/stitch3d-waterwheel-v1.png`（1376×768）。

从参考图量取并冻结（切片验收基准，±2px）：

| 元素 | 几何 |
| --- | --- |
| 前轮缘中心/轮毂 | `(920, 360)` |
| 前轮缘椭圆半径 | `rx=125, ry=263` |
| 后轮缘中心 | `(986, 346)`（厚度投影 `dx=66, dy=-14`） |
| 横轴 | 左端铰链 `(493, 360)`，右端轮毂中心 `(920, 360)`，高约 24px |
| 搜索框 | `x=543, y=258, w=311, h=48` |
| 四样式切换 | `x=545, y=390, w=310, h=44` |
| 左踏板托架 | `x=60, y=100, w=480, h=580`，静止倾斜、悬停摆正 |
| 轮上焦点卡 | 中心约 `(1205, 372)`，约 `193×280`（基准槽卡 `156×226 × 1.24`） |
| 轮上邻/远卡 | 槽位角 `[0, 32, -32, 60, -60]`；非焦点缩放 `.80/.80/.70/.70`，模糊且被前轮缘部分遮挡 |

`geometry.json` 是唯一数值源；验收时先校验它，再验收像素。

## 文件结构

- `docs/designs/waterwheel-slice/geometry.json`：冻结几何与层级常量。
- `docs/designs/waterwheel-slice/assets/waterwheel-back.svg`：后轮缘、后辐条、厚度连接、后轮毂（透明背景，1376×768 画布坐标）。
- `docs/designs/waterwheel-slice/assets/waterwheel-front.svg`：前轮缘、前辐条、前轮毂（透明背景，1376×768 画布坐标）。
- `docs/designs/waterwheel-slice/index.html`：舞台 DOM（左踏板/横轴/控件/卡片/前后景层/焦点卡）。
- `docs/designs/waterwheel-slice/qa.py`：Playwright 截图、交互断言、与参考图并排对比产物。
- `docs/designs/waterwheel-slice/out/slice.png`：验收截图（1376×768）。
- `docs/designs/waterwheel-slice/out/compare.png`：参考图与切片并排对比（供人工验收）。
- `docs/handoffs/theme-v4-wheel-scroll-zone.md`：回写决策、命令与验证结果。

## Task 1: 冻结几何与分层契约

**Files:**
- Create: `docs/designs/waterwheel-slice/geometry.json`
- Create: `docs/designs/waterwheel-slice/README.md`（一页说明参考图、层级与替换资产接口）

**Interfaces:**
- Produces: `{ "canvas": {...}, "wheel": {...}, "beam": {...}, "search": {...}, "styleSwitch": {...}, "pedal": {...}, "slots": {...}, "cardstack": {...} }`

- [ ] **Step 1:** 写 `geometry.json`，数值严格取自「参考与几何契约」表（`canvas.width=1376, height=768`，前轮缘、后轮缘、横轴、控件、踏板、槽卡尺寸/角度/缩放/焦点偏移）。
- [ ] **Step 2:** 写 `README.md` 说明图层顺序（后景轮盘 → 邻卡/远卡 → 前轮缘 → 焦点卡）、资产替换接口（SVG 可换成同画布坐标的透明 PNG）、以及切片不包含的范围。
- [ ] **Step 3:** 校验 JSON 可解析并按坐标检查关键关系：`beam.right === wheel.front.x`、`beam.centerY === wheel.front.y`、`search`/`styleSwitch` 位于横轴上下两侧、`focus` 槽位不覆盖轮毂 `(920,360)`。

**验收：** JSON 合法；几何关系断言通过；不写任何产品源码。

## Task 2: 生成轮盘分层资产

**Files:**
- Create: `docs/designs/waterwheel-slice/assets/waterwheel-back.svg`
- Create: `docs/designs/waterwheel-slice/assets/waterwheel-front.svg`

**Interfaces:**
- Consumes: `geometry.json` 的前/后椭圆中心、半径、前后偏移。
- Produces: 两张 `viewBox="0 0 1376 768"`、透明背景、无文字、无卡片的轮盘分层 SVG；前层可被 `pointer-events:none` 覆盖。

- [ ] **Step 1:** 用生成脚本按几何画后层：后轮缘椭圆（深木渐变）、8 根后辐条、前后轮缘间的厚度连接条、后轮毂、后层阴影；不要画卡片/文字。
- [ ] **Step 2:** 画前层：前轮缘椭圆（暖木渐变、highlight/内阴影）、8 根前辐条、前轮毂盖、轮缘水斗/木板刻线；不要画卡片/文字；保持轮毂中心 `(920,360)` 不被覆盖物挡住。
- [ ] **Step 3:** 用 Playwright 单独加载两张 SVG 截图检查透明背景、无裁切、椭圆中心与半径符合几何契约。

**验收命令（临时脚本）：** 用 `http://127.0.0.1` 本地静态服务加载 SVG，`locator.screenshot(omit_background=True)` 或页面截图检查；预期两张 1376×768、无 console error、边界未超出画布。

## Task 3: 搭建真实 DOM 舞台

**Files:**
- Create: `docs/designs/waterwheel-slice/index.html`

**Interfaces:**
- Consumes: `geometry.json`、两张轮盘 SVG、`../stitch-wallpaper.png`（仅作为桌面壁纸示例，产品中换为用户壁纸）。
- Produces: 可在 1376×768 视口截图的完整水车切片；所有卡片/搜索/切换均为真实 DOM。

- [ ] **Step 1:** 写 DOM 分层（从后到前）：壁纸 → 踏板 DOM（3 张真卡片）→ 横轴/铰链/搜索/切换 → `img.wheel-back` → 邻/远槽卡 DOM → `img.wheel-front` → 焦点卡 DOM。
- [ ] **Step 2:** 写 CSS：参考图 1376×768 固定舞台；3D 材质用 CSS 渐变/阴影/圆角/描边；左踏板 `perspective` + 倾斜 transform，`:hover` 摆正；搜索为玻璃胶囊；切换为胶囊 + 蓝色激活态；槽卡 `filter: blur()` 与缩放；`pointer-events` 只给卡片和控件，两个轮盘层 `pointer-events:none`。
- [ ] **Step 3:** 写 JS：从内联 `GEOMETRY`（与 `geometry.json` 同值）渲染 5 张槽卡（`待办清单` focus；`邮箱/快捷命令/桌面整理/便签` 邻/远卡），设置槽位 transform：角度 `[0,32,-32,60,-60]`、焦点额外 `dx=160,dy=12`；点击非焦点卡重排焦点；点击背景不触发；`/` 聚焦搜索框；切换按钮只有水车可响应，其余按钮阻止默认并保留当前样式。
- [ ] **Step 4:** 卡片使用真实中文内容：注意 Stitch 图里是 AI 伪字，切片按设计意图写真实文案（待办 3 项、邮箱 2 封未读、快捷命令 3 条、桌面整理文件数、便签摘要）。

**验收：** 打开 `index.html?style=waterwheel` 后 1376×768 截图无缺失资源/console error；DOM 存在 `.slot-card.focus`、`.pedal`、`.beam`、`.controls`、`img.wheel-back/front`。

## Task 4: 交互与命中自检

**Files:**
- Create: `docs/designs/waterwheel-slice/qa.py`
- Update: `docs/designs/waterwheel-slice/index.html`（仅修 QA 暴露的问题）

**Interfaces:**
- Consumes: 本地静态服务、Playwright Chrome。
- Produces: `out/slice.png`、`out/compare.png`、控制台断言、交互断言结果。

- [ ] **Step 1:** 在 `qa.py` 启动临时 HTTP 服务（`finally` 停止），以 1376×768 打开切片与参考图；截图 `out/slice.png`；拼接参考图与切片为 `out/compare.png`；收集 console/pageerror。
- [ ] **Step 2:** 断言：`body[data-style=waterwheel]`；`.slot-card.focus` 存在且文本含真实标题；横轴右端在 DOM/几何上等于轮毂中心；点击邻卡后 `data-card-id` 焦点切换；`.pedal:hover` 前后 transform 不同；`/` 后 `document.activeElement.id==="search-input"`。
- [ ] **Step 3:** 运行 `python qa.py`，预期 `errors: []`、所有断言通过；若点击/悬停失败，修 CSS 的 `pointer-events` 或点击层级后重跑。

## Task 5: 严格视觉验收与迭代

**Files:**
- Update: `docs/designs/waterwheel-slice/index.html` / `assets/*.svg`（仅根据对比结果调参）
- Create: `docs/designs/waterwheel-slice/out/compare.png`

- [ ] **Step 1:** 对照 `out/compare.png` 逐项检查：轮盘中心/大小/前后厚度与参考偏差 ≤ 3px（按 1376×768）；横轴与轮毂连接无断点；左踏板倾斜范围/层叠关系；焦点卡 193×280 的位置（右缘不裁切）；4 项切换/搜索位置；轮上卡片是否被前轮缘/前轮毂正确遮挡。
- [ ] **Step 2:** 核对色彩/材质：水车暖木+黄铜、卡片冰瓷/玻璃、横轴木/金属、控件玻璃；不出现贴图拉伸、锯齿、文字溢出、AI 伪字、重复残影。
- [ ] **Step 3:** 若几何或层叠不达标，只改 `geometry.json`/SVG/对应 CSS 并重跑 `qa.py`；不要改变几何契约或引入运行时 3D。
- [ ] **Step 4:** 在交接文档回写：切片文件、几何基准、Playwright 结果、与参考图仍未达 1:1 的差异清单（供后续 Blender 资产替换时收敛）。

**验收标准（切片）：**
1. 1376×768 切片与参考图在主要结构上对齐（轮盘中心 `(920,360)`、横轴、控件、踏板、焦点卡位置）；视觉材质方向一致，不要求逐像素复刻高光/纹理。
2. 所有可见文字为真实中文 DOM；无 AI 伪字。
3. 前/后轮盘层为独立透明资产；卡片为真实 DOM；焦点卡在覆盖层之上；无顶栏/任务栏/重复元素。
4. Playwright：四类断言通过、无 console error、无资源 404。
5. 不修改产品源码、不执行 git commit。

## 后续（本计划外，不执行）

- 通过切片后：把同样契约接到 `builtin.mechanical-reel` native 布局（React 组件化）；再补摩天轮/胶片卷/卡栈；最后并入主题清单 `workspace.layout` / `contributes.workspaceLayouts[]`、`layoutState` 迁移与 `theme-switch-layout-regression` 的 Phase 0 修复，按最终完整结果一次性验收。

## Self-Review

- [ ] 每条需求都有任务覆盖：几何契约 → Task 1；分层轮盘资产 → Task 2；真实 DOM/左踏板/横轴/控件/焦点卡 → Task 3；交互/命中 → Task 4；严格视觉验收 → Task 5。
- [ ] 无占位符（本计划中的路径、坐标、角度、尺寸均为确定数值）。
- [ ] 类型/字段一致：`geometry.json` 字段名与 HTML 内联 `GEOMETRY` 及 QA 断言一致；资产文件名前后一致。
