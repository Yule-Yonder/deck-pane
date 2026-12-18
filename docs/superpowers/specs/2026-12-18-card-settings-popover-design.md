# 卡片设置浮层设计（2026-12-18）

- 来源：PR #10 `aae03ca` 重构卡片设置浮层智能停靠并统一齿轮设置图标
- 范围：`CardSettingsModal`、卡片头部设置入口、插件配置即时生效、浮层定位与关闭行为

## 1. 形态

- 卡片设置不再是居中全屏暗遮罩模态框，而是固定 `z-[82]` 的贴边浮层，通过 `ModalPortal` 挂载，保留 `data-hit-region="modal"`（避免桌面点击穿透）。
- 视觉分区：顶部固定页眉（齿轮徽标、卡片标题、即时生效提示、关闭按钮）+ 可滚动内容体（`td-settings-section` 区块）。
- 统一使用 `lucide-react` 的 `Settings` 齿轮图标替换旧 `⚙` 字符；插件配置、容器、文件夹镜像、提醒面板、整理卡标题栏齿轮一致。

## 2. 智能停靠

- `computeCardSettingsPlacement(cardRect, panelSize, viewport)` 纯函数：
  1. 优先停靠目标卡片右侧外沿（间距 12px）；
  2. 右侧空间不足则翻转至左侧；
  3. 左右均不足或窄屏（`vpW < 620`）或无卡片矩形时安全居中对齐，保留 14px 视口边距。
- 不传 `anchorRect` 时通过 `document.querySelectorAll("[data-card-id]")` 匹配 `dataset.cardId` 查找卡片（兼容无 `CSS.escape` 的环境）。
- 监听 `resize` 与面板 `ResizeObserver` 重算位置。

## 3. 关闭与生效

- 通过 `useDesktopOutsideDismiss` 监听外部点击、穿透桌面空白点击、窗口失焦与 Esc：自动 `flush()` 待写补丁并关闭。
- 配置/尺寸变更采用 150ms 防抖即时写回，**无保存/取消按钮**；内置卡与第三方插件卡统一为即时生效（`PluginCardHost` 原「保存配置/取消」弹窗已替换为 `CardSettingsModal`）。
- 卡片内嵌于机械卡栈 hover 放大预览时，设置浮层打开会通过 `onModalOpenChange` 让放大预览保持；浮层自身在窗口失焦时会按上述规则关闭。

## 4. 验证与注意

- `floatingStackDismiss.test.tsx` 覆盖 `computeCardSettingsPlacement` 的右/左/居中分支。
- `mechanicalReelStage.test.tsx` 覆盖放大预览内打开设置浮层；`CardSettingsModal` 不再依赖 `CSS.escape`。
- 设置浮层挂载在 `ModalPortal` 内，不改变桌面窗体命中区语义；`useDesktopOutsideDismiss` 的快捷键隔离避免编辑时误关。
