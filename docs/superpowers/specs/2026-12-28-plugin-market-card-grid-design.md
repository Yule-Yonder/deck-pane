# 插件市场卡片化与详情弹窗设计规范

- 日期：2026-12-28
- 状态：待用户评审（评审通过后进入实施计划）
- 关联范围：「发现」页、「已安装」页、Rust 市场索引与安装器、`tdplugin://` 本地静态资源协议、独立详情弹窗与截图灯箱

## 1. 背景与目标

当前插件管理页（「插件管理 → 发现 / 已安装」）均为单列横向行列表：

1. **看不到图**：索引 `deck-pane-plugins/index/index.json` 中已有 6 个以上插件提供 `screenshots/card.png`（实测尺寸跨度 `576×600` 至 `1136×492`），但前端默认隐藏在点击标题才展开的折叠区里，且高度仅 `96px`。
2. **信息不全**：`index.json` 已提供 `repository`、`license`、`maintainer`、`keywords`、`contributes` 等字段，但 Rust `MarketPlugin` 反序列化时丢弃了这些字段。
3. **两个既有缺陷**：
   - `IndexPayload` 缺少 `#[serde(rename_all = "camelCase")]`，导致前端读取 `payload.fetchedAt` 恒为 `undefined`，右上角一直显示「`索引 · -`」；
   - 标签筛选栏直接铺出词表全集（13 个标签），包含 4 个当前 0 插件使用的空标签（`notify`、`docs`、`light`、`chinese`），且卡片内直接显示英文 ID，与筛选栏中文名不一致。
4. **权限确认隐藏缺陷**：`pendingPermission` 弹窗点击「确认并安装」时未把 `pendingPermission.version` 传回 `handleInstall`，后续支持指定历史版本安装时会出现确认后安装回默认版本的问题。

**目标**：参考 DSH 插件市场体验，将「发现」页和「已安装」页统一升级为**卡片网格 + 独立详情弹窗**，支持大图预览、多图切换与灯箱、本地优先的离线图片与说明读取、动态有效标签筛选、以及指定历史版本安装，并修复上述缺陷。

## 2. 总体架构与模块拆分

遵循仓库单文件体积规范（`PluginMarketPanel.tsx` 当前 869 行，禁止继续膨胀），前端拆分为独立职责组件：

### 2.1 前端新增/调整文件

| 文件 | 职责 |
| --- | --- |
| `src/shared/pluginAssets.ts` | 扩展 `localPluginAssetUrl(pluginId, path)` 与多源候选构建工具 `buildAssetCandidates()`（本地 `tdplugin://` 优先，CDN jsDelivr → npmmirror 回退） |
| `src/components/PluginCardCover.tsx` | **新建**：`aspect-[16/10]` 封面组件；柔和衬底 + `object-contain` 完整展示不裁切；支持多候选 URL 失败自动顺延；全部失败或无图时渲染按能力类型配色的占位封面（大号图标或首字）；支持右下角多图数量角标 |
| `src/components/PluginMarketCard.tsx` | **新建**：发现页与已安装页共用的统一卡片壳；包含封面区、图标、标题、`BusBadge`、版本号、能力徽标、2 行简介、最多 3 个中文化标签（超出 `+N`）及底部操作栏插槽；点击封面/标题触发详情弹窗，操作区统一 `stopPropagation` |
| `src/components/PluginMarketDetailModal.tsx` | **新建**：独立居中详情弹窗（`ModalPortal` + `data-hit-region="modal"`）；含头部信息与主操作区、主预览图与缩略图切换、点击主图打开 `PluginImagePreviewModal` 灯箱、元数据信息栏、版本列表（发现页可点「安装此版本」）、按需加载的 `DETAIL.md` 正文（`parseMarkdownLite` 纯文本块渲染） |
| `src/components/PluginMarketPanel.tsx` | **重构瘦身**：改为响应式卡片网格、接入详情弹窗、动态标签筛选栏（仅展示有条目的标签 + 计数 + 中文显示名）、修复 `pendingPermission.version` 透传、接入指定版本安装 |
| `src/components/PluginInstalledList.tsx` | **重构瘦身**：改为响应式卡片网格、接入详情弹窗、只读缓存 `pluginMarketIndex(false)` 按 `pluginId` 匹配回退图与元数据；折叠区「应用自带」展开后内置插件用同款卡片，`CORE_CARD_TEMPLATES` 用紧凑小卡片网格 |
| `src/shared/ipc.ts` | 同步 `MarketPlugin` 新字段（`repository`、`license`、`maintainer`、`keywords`、`contributes`）、`LoadedPlugin` 新字段（`icon`、`screenshots`）、新增 `pluginLocalDetail(pluginId)` 封装 |
| `src/__tests__/themeTokens.test.ts` | 将 `PluginCardCover.tsx`、`PluginMarketCard.tsx`、`PluginMarketDetailModal.tsx` 纳入 `MARKET_COMPONENTS` 守卫扫描 |

### 2.2 后端调整文件（Rust）

| 文件 | 职责 |
| --- | --- |
| `src-tauri/src/plugins/market.rs` | 1) `IndexPayload` 补 `#[serde(rename_all = "camelCase")]` 修复 `fetchedAt` / `schemaVersion`；2) `MarketPlugin` 补 `repository`、`license`、`maintainer`、`keywords`、`contributes`（均 `#[serde(default)]` 向后兼容旧缓存）；3) 同步 `Serialize` 实现 |
| `src-tauri/src/plugins/installer.rs` | 白名单放行 `screenshots/` 目录，**仅允许位图后缀**（`.png` / `.jpg` / `.jpeg` / `.webp` / `.gif`，大小写不敏感），沿用 `MAX_FILE_BYTES`（5MB）、`MAX_TOTAL_BYTES`（20MB）、`MAX_DEPTH`（8）上限 |
| `src-tauri/src/plugins/loader.rs` | `LoadedPlugin` 新增可选字段 `icon: Option<String>` 与 `screenshots: Vec<String>`（`#[serde(default)]`）；扫描插件时探测本地 `icon.png` 及 `screenshots/` 下位图文件（按文件名排序，最多 8 张） |
| `src-tauri/src/commands/plugins_market.rs` | 1) 新增 `plugin_local_detail(plugin_id)` 命令（经 `AppState.plugins` 反查 + `resolve_plugin_asset` 安全读取 `DETAIL.md`，上限 256KB，UTF-8）；2) 新增 `respond_plugin_asset_protocol` 处理 `tdplugin://` 请求 |
| `src-tauri/src/lib.rs` | 注册只读协议 `tdplugin`（对齐 `tdicon` / `tdclip` 注册方式）并在 `invoke_handler!` 中登记 `plugin_local_detail` |

## 3. 视觉与交互设计细节

### 3.1 响应式网格与封面比例

- 主卡片网格：`grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3.5`
  - 设置窗默认尺寸 `980×680`（内容区约 `740px`）→ 默认 **2 列**；
  - 拉宽或最大化 → 自动扩展为 **3～4 列**；
  - 窄窗口 → 自动降级为 **1 列**。
- 封面容器：`aspect-[16/10]`，使用 `td-surface-item` 柔和衬底与适度内边距（`p-2`），图片使用 `object-contain`：
  - 现有插件截图比例跨度大（近正方形 `576×600` ～ 超宽 `1136×492`），`object-contain` 可确保主题全貌与卡片顶栏/底栏不被裁切。
- 无图占位封面：使用 `--td-item-bg` / `--td-accent-rgb` 极轻渐变底（严禁硬编码颜色），居中显示大号 `PluginIcon` 或能力文字标识，保持卡片视觉高度完全对齐。
- 核心基础卡片（「应用自带」展开区）：使用 `grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2.5`，紧凑展示 emoji 图标、标题、`kind`、简介与「始终启用 / 基础卡片」标签。

### 3.2 发现页与已安装页的卡片差异

- **发现页卡片操作区**：
  - 安装中：进度阶段、百分比进度条与「取消」按钮；
  - 已下架：置灰显示「不可安装」；
  - 宿主版本不兼容：显示「版本不兼容」及「需要 `<hostRequires>`」；
  - 可安装 / 可更新 / 已安装：按钮分别为「安装」/「更新」/「重新安装」。
- **已安装页卡片操作区**：
  - 启用/禁用拨动开关；
  - 可卸载插件（`source === "user"`）：「卸载」按钮；
  - `source === "dev"` / `"builtin"`：「本地调试」/「随应用分发」徽标（附悬停说明）；
  - 若从缓存索引检测到更高版本，在卡片右上/元数据区展示「可更新」徽标。

### 3.3 独立详情弹窗（`PluginMarketDetailModal`）

- 根节点使用 `ModalPortal` 渲染，声明 `role="dialog"`、`aria-modal="true"`、`data-hit-region="modal"`；支持 `Esc` 键与点击遮罩关闭。
- **头部**：`PluginIcon` + 标题 + 插件 ID / 包名 + 当前版本 + 能力徽标 + `BusBadge` + 主操作按钮（发现页：安装/更新/重新安装；已安装页：启用开关 + 卸载/来源徽标）。
- **大图画廊**：上方主预览图（`aspect-[16/10]`、`object-contain`）；存在 ≥ 2 张图时下方显示横向缩略图条用于切换；点击主图复用既有 `PluginImagePreviewModal` 弹窗展示全屏大图（支持 `Esc` 关闭，动作区留空）。
- **信息栏**：作者、维护者、许可证、贡献统计（如 `1 卡片`、`4 主题`、`1 悬浮球`）、最近发布时间、宿主要求、权限清单、仓库外链（仅在校验协议为 `http:` 或 `https:` 后渲染可点击外链）。
- **版本列表（发现页）**：按版本倒序展示 `plugin.versions[]`，每行含版本号、发布时间、权限摘要、`默认` / `当前版本` / `已弃用` 标记，以及「安装此版本」按钮。
  - 点击「安装此版本」调用 `handleInstall(plugin, false, version.version)`；
  - 若触发 `E_PERMISSIONS`，权限确认框完整保留 `pendingPermission.version`，用户确认后携带该 `version` 与 `acceptPermissions = true` 重试。
- **说明正文**：打开弹窗时按需加载 `DETAIL.md`：
  - 已安装页优先调用 `pluginLocalDetail(pluginId)`，缺失时若匹配到市场索引则回退 `pluginMarketDetail(name, version)`；
  - 发现页调用 `pluginMarketDetail(name, version)` 并按 `name@version` 缓存；
  - 统一使用 `parseMarkdownLite` 渲染纯文本块，禁止 HTML 注入。

### 3.4 动态标签筛选栏

- 词表 `payload.index.tags` 仅用于将标签 ID 映射为中文显示名（词表外标签原样显示）。
- 筛选栏仅展示**当前索引中至少有 1 个插件使用的标签**，并展示计数（如 `工具 4`），按使用数量降序排列（同数量按显示名排序）。
- 若用户已选中某个标签，即使切换能力筛选后计数为 0，也保留该标签处于栏内以便点击取消。
- 卡片和详情弹窗上的标签统一渲染中文显示名，与筛选栏一致。

## 4. 已安装页图片与资源优先级

1. **本地 `tdplugin://`（最高优先级）**：读取 `LoadedPlugin.icon` / `LoadedPlugin.screenshots`，离线可用、支持 `dev` 本地调试插件与未上架插件。
2. **索引缓存回退**：`PluginInstalledList` 在挂载时调用 `pluginMarketIndex(false)`（仅读缓存，若无缓存或过期也不阻塞界面；若未来后端 `load_index` 在缓存过期时会发起网络请求，须保证失败静默降级、不弹错误条），按 `pluginId` 匹配对应 `MarketPlugin`，补齐旧版安装缺失的 `screenshots`、`repository`、`license`、`contributes` 等信息。
3. **占位兜底**：上述候选均不可用时，使用能力类型柔和占位封面。

> [!NOTE]
> `pluginMarketIndex(false)` 在「缓存未超过 24 小时 TTL」时直接返回本地缓存；在无缓存或超过 TTL 时可能触发一次后台拉取。为确保「已安装」页始终秒开且不产生额外噪音，`PluginInstalledList` 中对该调用做静默 `catch`，仅作为增强信息回退源，不阻塞已安装卡片的本地渲染。

## 5. 安全与合规约束

1. **`screenshots/` 安装白名单**：
   - `installer::is_whitelisted` 仅放行 `screenshots/<file>` 且扩展名命中 `["png", "jpg", "jpeg", "webp", "gif"]`（忽略大小写），拒绝 `.svg`、`.html`、`.js`、可执行文件及子目录嵌套路径，继续受既有 `MAX_FILE_BYTES`（5MB）、`MAX_TOTAL_BYTES`（20MB）、`MAX_FILES`（500）、`MAX_DEPTH`（8）约束。
2. **`tdplugin://` 只读协议**：
   - 支持 `tdplugin://localhost/<plugin_id>/<relative_path>` 与 WebView2 规范的 `http(s)://tdplugin.localhost/<plugin_id>/<relative_path>`（对齐 `tdicon` / `tdclip`）；
   - 先对 `<plugin_id>` 做 URL 解码，并在 `AppState.plugins` 中精确查找对应 `LoadedPlugin`（绝不接受客户端传入任意磁盘绝对路径）；
   - 对 `<relative_path>` 做严格校验：仅允许 `icon.png` 或 `screenshots/<filename>`（位图后缀），拒绝 `..`、反斜杠、隐藏文件、盘符；
   - 经 `loader::resolve_plugin_asset(plugin_dir, relative)` 二次校验规范路径与符号链接防逃逸；
   - 返回正确的 `Content-Type` 与合理的缓存头，非法请求返回 `400` / `403` / `404`。
3. **`plugin_local_detail(plugin_id)`**：
   - 通过 `AppState.plugins` 查找插件，经 `resolve_plugin_asset` 解析 `DETAIL.md`，检查文件大小不超过 `256KB`，以 UTF-8 读取；不存在返回 `E_NOT_FOUND`。
4. **外链协议校验**：
   - `repository` 链接仅在 `try { new URL(url) }` 解析后协议为 `http:` 或 `https:` 时渲染为可点击链接，否则仅作纯文本或忽略。
5. **主题令牌与样式红线**：
   - 所有新增组件严格遵守 `themeTokens.test.ts` 与 `styleGuard.test.ts`：禁止十六进制色、`white`/`black`、`var(--td-x, 兜底)`、`bg-white/*`、`bg-black/*`、`backdrop-blur-xl/2xl`；统一使用 `td-surface`、`td-surface-item`、`td-border-soft`、`td-backdrop`、`td-modal-surface` 及 `--td-*` 变量。

## 6. 错误处理与降级

- 单张截图加载失败 → 自动切换下一个候选 URL（主 CDN → npmmirror）→ 全部失败后隐藏该缩略图或降级为占位封面，不出现破图图标。
- `DETAIL.md` 拉取失败 → 详情弹窗正文区显示清晰提示（「作者没有提供说明」及简短原因），不影响查看截图、元数据与安装/开关操作。
- 历史版本 `hostRequires` 不满足或插件 `yanked` → 禁用安装按钮并明确标注原因。
- `plugin_market_index` 离线/失败 → 「已安装」页静默忽略，本地卡片与本地 `tdplugin://` 图片照常工作；「发现」页保留既有错误提示与重试按钮。

## 7. 测试与验收计划

### 7.1 Rust 单元测试

- `market.rs`：`IndexPayload` 序列化键名断言包含 `fetchedAt`、`schemaVersion`；`MarketPlugin` 解析新字段（`repository`、`license`、`maintainer`、`keywords`、`contributes`）；旧格式索引缺上述字段仍可正常解析。
- `installer.rs`：`screenshots/card.png`、`screenshots/a.webp` 放行；`screenshots/evil.svg`、`screenshots/x.html`、`screenshots/sub/a.png`、`screenshots/../a.png` 拒绝。
- `loader.rs`：扫描插件正确收集本地 `icon` 与 `screenshots`，忽略非位图文件。
- `plugins_market.rs`：`tdplugin://` 协议路径解析（含 `localhost` 与 `http://tdplugin.localhost/` 格式）、非法路径与非位图拦截、符号链接/穿越拦截；`plugin_local_detail` 正常读取、超限拒绝与缺失返回 `E_NOT_FOUND`。

### 7.2 前端单元测试（Vitest）

- `pluginAssets.test.ts`：`localPluginAssetUrl` 与多源候选顺序与路径清洗。
- `pluginMarketPanel.test.tsx`：卡片网格渲染、动态标签筛选栏（不显示 0 计数空标签、计数与中文显示名一致）、详情弹窗打开/关闭（`Esc` 与遮罩）、图集切换与灯箱、指定历史版本安装、权限确认透传目标 `version`。
- `pluginInstalledList.test.tsx`：卡片网格渲染、本地 `tdplugin://` 优先与索引缓存回退、详情弹窗本地说明加载、展开「应用自带」显示紧凑基础卡片网格。
- `themeTokens.test.ts` & `styleGuard.test.ts`：覆盖全部新增市场组件并通过。

### 7.3 工程门禁命令

- Rust：`cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`、`cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`、`cargo test --manifest-path src-tauri/Cargo.toml`
- 前端：`npx tsc --noEmit`、`npx vitest run`、`npm run build`
- 视觉自测（实施完成后）：使用 `playwright-local-testing` / 预览页验证浅色与深色主题下的卡片网格、无图占位、详情弹窗与灯箱。

## 8. 不在本次范围（后续可选）

- 为 `deck-pane-plugins` 中的 `orb-radial` 补拍截图、为 `demo-card` 替换白方块占位图标与占位截图、补全 `commands`/`monitor-pomodoro` 的 `DETAIL.md` 正文（插件仓数据优化，独立处理）。
- 多列网格下用户手动切换「列表 / 卡片」视图（当前按约定统一卡片网格，不增加额外视图切换复杂度）。
