# 全局字体设置设计方案（Global Font Settings）

- 日期：2026-12-14
- 状态：待用户审阅（Spec Review）
- 关联交接记录：`docs/handoffs/global-font-settings.md`

---

## 1. 目标与边界

为 Deck Pane 增加全局统一的「字体样式（Font Family）+ 字号缩放（Font Scale）」配置能力，并保证在四窗口与全量卡片中表现一致：

1. **实时同步四窗口**：桌面端（`DesktopApp`）、边缘抽屉（`DrawerApp`）、设置中心（`SettingsApp`）、提醒胶囊（`CapsuleApp`）。
2. **覆盖全部卡片类型**：5 类原生卡片（`container` / `folder_mirror` / `notes` / `vault` / `mail`）、7 类内置官方插件卡片（`desktop-organizer` / `todo-list` / `reminder-board` / `clipboard-history` / `quick-commands` / `system-monitor` / `pomodoro-timer`），以及沙箱插件 `iframe` 上下文。
3. **100% 缩放零回归**：默认缩放 `1.0` 时所有文字像素高度与现有界面保持一致，不改动卡片宽高、`DesktopRect` 的 16px 网格坐标与 Win32 命中区（不使用 CSS `zoom`）。
4. **防溢出与外发隔离**：固定尺寸容器（提醒胶囊 `220×44`、磁贴流/方格墙格子）对缩放做安全封顶；外发邮件及签名 HTML 不注入本地缩放或强覆盖默认字体。
5. **字体版权零风险**：不随安装包分发或打包任何第三方商业 `.ttf/.otf/.woff2` 字体文件，仅读取并引用用户 Windows 本机已安装字体与系统安全字体栈。

---

## 2. 数据模型与跨窗口通信

### 2.1 设置模型扩展
- **前端**（`src/shared/types.ts` `DockSettings`、`src/shared/themeEngine.ts` `DEFAULT_DOCK_SETTINGS`）：
  - `fontFamily?: string`（运行时规范化为 `string`，默认 `""`，表示跟随系统默认栈）
  - `fontScale?: number`（运行时规范化为 `number`，默认 `1`，合法范围 `0.85 ~ 1.30`，步进 `0.05`）
- **Rust 后端**（`src-tauri/src/commands.rs` `DockSettingsData`）：
  - `#[serde(default)] pub font_family: String`（默认 `""`）
  - `#[serde(default = "default_font_scale")] pub font_scale: f64`（默认 `1.0`）
  - 在配置读取/保存入口对 `font_scale` 执行范围钳位（`0.85..=1.30`，非法或 `NaN` 回退 `1.0`），对 `font_family` 去首尾空白并限制合理长度，过滤 `;`、`{`、`}`、`"` 之外的危险 CSS 字符防止样式注入。

### 2.2 跨窗口同步链路
复用既有的 `saveSettings` → `state:settings-updated` 广播链路：
- `DesktopApp`、`DrawerApp` 通过 `useCardWorkspace.ts` 订阅设置变化并驱动 `applyThemeTokens`；
- `SettingsApp`、`CapsuleApp` 各自订阅 `listenSettingsUpdated` 并驱动 `applyThemeTokens`。

---

## 3. Rust 本机系统字体枚举

- 复用 `src-tauri/Cargo.toml` 中已启用的 `windows` feature `Win32_Graphics_Gdi`，新增命令：
  - `list_system_fonts() -> Result<Vec<String>, String>`（注册到 `src-tauri/src/lib.rs` `invoke_handler`）
- 实现方式：
  - 通过 `GetDC(None)` + `EnumFontFamiliesExW`（字符集 `DEFAULT_CHARSET`）遍历系统已安装字体家族名称；
  - 过滤 `@` 开头的竖排字体与空白名，去重后返回完整系统字体列表（非 Windows 平台返回常见安全字体回退列表用于单测/交叉检查）。
  - 注意：`list_system_fonts` 返回完整本机字体名列表（不截断中文字体），前端在打开「主题与外观」页签时按需加载一次并缓存，再在前端完成中文优先排序与分类过滤。

---

## 4. 设置菜单信息架构与交互优化（`SettingsApp.tsx` + `FontSettingsSection.tsx`）

### 4.1 左侧一级导航与「主题与外观」信息架构重组
- **将「桌面布局」提升为一级导航项**：
  - 在 `SettingsApp.tsx` 的 `SettingsTabId` 与 `NAV_TABS` 中新增 `layout`（「桌面布局」），紧邻 `themes`（「主题与外观」）下方，并可显示布局快照数角标（如 `history.length`）；
  - 点击「桌面布局」直接渲染 `LayoutHistoryPanel`（快照列表 + 比例微缩图预览 + 保存/恢复/清空），`themes` 页签右上角提供「查看桌面布局快照 →」快捷跳转按钮，同时从 `themes` 页签底部移除 `LayoutHistoryPanel`；
  - 这样既让所有用户一打开设置就能发现「桌面布局记录」功能，又让「主题与外观」压缩至一屏可览，无需长距离滚动。
- **「主题与外观」页签紧凑排布顺序**：
  1. 字体与字号（`FontSettingsSection` 组件，常态紧凑）
  2. 主题风格与卡片透明度（紧凑双栏或上下紧邻）
  3. 桌面悬浮球样式

### 4.2 「字体与字号」高级交互设计（`src/components/FontSettingsSection.tsx`）
从 `SettingsApp.tsx` 拆出独立组件及字体排序/分类纯函数，替代原有的“常驻裸露长列表”：

1. **智能排序与自动分类（告别 `Bahnschrift*` 刷屏 & 解决中文字体被截断问题）**：
   - 将本机字体自动归为 3 类并确定展示优先级：
     - `cjk`（中文推荐）：包含中文字符的名称，以及常见中文家族（`Microsoft YaHei*`、`SimSun`、`NSimSun`、`SimHei`、`KaiTi`、`FangSong`、`PingFang*`、`Source Han*`、`Noto Sans CJK*`、`Noto Serif CJK*`、`LXGW*`、`HarmonyOS*`、`Sarasa*` 等）置顶；
     - `mono`（等宽编程）：`Cascadia*`、`Consolas`、`JetBrains Mono`、`Fira Code`、`Source Code Pro`、`Courier New`、名称含 `Mono`/`Code` 等排中段；
     - `latin`（西文 / 其它）：其余英文字体（如 `Segoe UI`、`Arial`、`Bahnschrift` 等）放后段，且不因默认截断丢掉中文字体。
2. **常态极简触发器（不常驻大列表）**：
   - 标题「字体与字号」+ 右上角「恢复默认」按钮（仅当 `fontFamily !== ""` 或 `fontScale !== 1` 时显示）。
   - 快捷预设芯片：「系统默认」（`""`）、「微软雅黑 UI」（`"Microsoft YaHei UI"`）及本机检测到已安装的精选候选（如思源黑体、`Segoe UI`、霞鹜文楷）。
   - **当前字体触发器卡片**：展示当前生效字体名 + 分类标签 + 该字体的实时对比句（`你好世界 · Deck Pane 桌面工作台 · AaBb 1234`），右侧为「选择本机字体 ▾」按钮。
3. **浮层选字器（Popover，点击展开、Esc/点击外部关闭）**：
   - 顶部为实时搜索框 + 收起按钮；
   - 智能分类切换胶囊：`全部` / `中文推荐` / `等宽编程` / `西文 / 其它`；
   - 双栏候选项行：左侧展示字体名与分类标签，右侧以该字体渲染对照样字 **`你好世界 · AaBb 123`**；
   - **悬停即时预览**：鼠标悬停候选项时，实时卡片预览区临时按悬停字体渲染；移开还原，点击即调用 `updateAndSaveSettings` 落盘并自动关闭浮层。
4. **字号缩放与并排预览**：
   - 左侧：4 档一体化分段胶囊（`紧凑 90%` / `标准 100%` / `舒适 115%` / `大字 125%`）+ `85% ~ 130%` 滑杆（复用 `scheduleSliderSettingsSave` 防抖写盘）；
   - 右侧并排：**迷你实时卡片预览**（卡片标题、时间戳、正文及操作芯片），实时响应选中/悬停字体与当前缩放比例；所有样式严格遵循 `--td-*` 令牌。

---

## 5. 主题令牌与全局排版改造

### 5.1 令牌定义与白名单（`themeEngine.ts` + `themeTokens.test.ts`）
- 新增纯函数：
  - `clampFontScale(value: unknown): number`（钳位 `0.85 ~ 1.30`，保留两位小数，非法值回退 `1`）
  - `clampCapsuleFontScale(scale: number): number`（封顶在 `0.95 ~ 1.08`）
  - `resolveFontFamilyStack(fontFamily?: string): string`（先清洗危险字符；非空时拼接 `"<fontFamily>", <SYSTEM_DEFAULT_FONT_STACK>`，保证缺字形字符与 emoji 自动回退）
- `applyThemeTokens(doc, tokens, cssText, options)` 扩展 `options`: `{ alpha?: number; fontFamily?: string; fontScale?: number }`，向 `doc.documentElement.style` 注入：
  - `--td-font-family`
  - `--td-font-scale`
  - `--td-capsule-font-scale`
  - `--td-font-mono`（等宽字体栈，默认 `'Cascadia Mono', Consolas, 'Courier New', var(--td-font-family)`）
- 上述新令牌同步列入 `themeEngine.ts` 的 `THEME_TOKEN_NAMES` 与 `themeTokens.test.ts` 的 `computedAtRuntime`（或基线表），确保令牌门禁测试 100% 通过。

### 5.2 `px → rem` 字号基准化（核心技术方案）
- 在 `src/index.css` 建立根基准：
  - `html { font-size: calc(16px * var(--td-font-scale, 1)); }`
  - `body { font-family: var(--td-font-family); }`
  - 移除 `capsule.html` 内联硬编码的 `body { font-family: ... }`，统一继承 `--td-font-family`。
- 将 `src/` 中组件内表达**文字大小**的 `text-[Npx]`（约 408 处）统一替换为精确等价的 `rem` 写法（例如 `text-[10px] → text-[0.625rem]`、`text-[11px] → text-[0.6875rem]`、`text-[12px] → text-[0.75rem]`、`text-[13px] → text-[0.8125rem]`、`text-[14px] → text-[0.875rem]`），**严格保留**所有 `w-[...px]`、`h-[...px]`、`p/m/gap` 布局像素值不动。
- **兼容性**：当 `fontScale === 1` 时，`1rem === 16px`，`0.6875rem === 11px`，页面排版与旧版像素零差异。

---

## 6. 全卡片与特殊场景适配明细

1. **通用卡片壳与常规原生卡**（`CardShell`、`NotesCard`、`VaultCard`、`ContainerCard`、`FolderMirrorCard`、`CardGalleryModal`、`CardSettingsModal`、`AddEntryPopover`、`LayoutHistoryPanel`、`PluginMarketPanel`、`PluginInstalledList`、`PrivacyLockOverlay`）：
   - 全部继承 `--td-font-family` 并随 `rem` 一致缩放；标题栏维持单行 `truncate`，操作按钮尺寸保持 `px` 固定不变形。
2. **官方内置插件卡片**（`BuiltinPluginCards.tsx`、`TodoCalendar.tsx`、`TodoCardParts.tsx`、`ReminderManagerPanel.tsx`）：
   - 正文与表单随 `--td-font-family` 与 `rem` 缩放；
   - `quick-commands` 命令输出、`clipboard-history` 文本预览及 `pomodoro-timer` 倒计时保留等宽 `font-mono` 族以防数字与字符列宽抖动，仅跟随字号缩放。
3. **磁贴尺寸计算**（`metroTileStyle.ts`、`EntryRow.tsx`、`BuiltinPluginCards.tsx` 的 `desktop-organizer`）：
   - 磁贴宽高仍由卡片自身的 `tileSize` 决定；
   - `resolveFlowTileMetrics` / `resolveGridTileMetrics` 接收全局 `fontScale` 并对其做 `clamp(0.92, fontScale, 1.12)` 封顶后乘算 `titleSize` / `metaSize` / `badgeSize`，防止在紧凑磁贴格下大字号把标题截断。
4. **提醒胶囊窗口**（`CapsuleApp.tsx`、`CapsuleCard.tsx`）：
   - `CapsuleCard` 根容器应用局部 `fontSize` / `--td-capsule-font-scale`（上限 `1.08`、下限 `0.95`），且折叠态仍严格维持 `220×44`、展开态宽度 `380px`，防止动作按钮被挤出边界。
5. **邮箱卡片与编辑器**（`MailCard.tsx`、`mailHtml.ts`、`ComposeModal.tsx`、`RichTextEditor.tsx`、`SignaturePanel.tsx`）：
   - 卡片主体、工具栏、草稿/通讯录/设置随全局字体与 `rem` 缩放；
   - `buildMailFrameDocument(html, { fontFamily, fontScale })` 为邮件阅读预览 `iframe` 注入当前全局字体族与按缩放调整的基础阅读字号（仅影响预览 `iframe` 的 `MAIL_FRAME_STYLE`）；
   - 写信发件正文清理与签名存盘 HTML **保持标准独立输出**，不注入用户本地字体设置与缩放倍率。
6. **第三方沙箱插件**（`PluginCardHost.tsx`、`pluginBridge.ts`）：
   - 通过 `buildPluginContextPayload` 将 `--td-font-family`、`--td-font-scale`、`--td-font-mono` 一并随 `td-plugin-context` 发送至沙箱 `iframe`。

---

## 7. 验证计划

1. **Rust 单元测试**：
   - `DockSettingsData` 缺省 `font_family`/`font_scale` 的旧 JSON 兼容加载与越界缩放钳位；
   - `list_system_fonts` 返回非空列表、无重复项且过滤 `@` 开头竖排字体。
2. **前端单元测试**：
   - `themeEngine.test.ts`：覆盖 `clampFontScale`、`resolveFontFamilyStack` 注入清洗与默认回退、`applyThemeTokens` 正确写入 `--td-font-*` 变量；
   - `themeTokens.test.ts`：确保新增令牌通过全量正则扫库门禁；
   - `metroTileStyle` 测试：验证不同 `fontScale` 下磁贴字号按 `0.92 ~ 1.12` 封顶保护；
   - `SettingsApp` 字体设置测试：验证快捷预设切换、滑杆与档位更新设置并实时写入 `:root` 变量。
3. **全量检查与本地实机联调**：
   - `npx tsc --noEmit`、`npx vitest run`、`npm run build`、`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`；
   - 通过 `npm run tauri dev` 在本机直接启动窗口实机验证四窗口与各卡片缩放切换效果。
