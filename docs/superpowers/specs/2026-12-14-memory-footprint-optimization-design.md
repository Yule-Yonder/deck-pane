# Deck Pane 内存占用四项专项优化设计方案

- 日期：2026-12-14
- 状态：待开发实施（Ready for Implementation）
- 来源分析：`docs/handoffs/memory-footprint-analysis.md`
- 关联交接：`docs/handoffs/memory-optimization.md`

---

## 1. 优化目标与范围

围绕现场取证与代码核查结果，实施 4 项**低风险、高确定性、零功能折损**的内存与磁盘清理优化：

1. **桌面图标本地文件缓存替代 base64 IPC 传递**：消除 `icon_data_url`（最多 512 份 PNG base64）在 Rust `HashMap`、IPC JSON、JS 字符串堆、Chromium 图片缓存及 GPU 纹理之间的多份重复驻留。
2. **桌面多页翻页静止休眠与冷页淘汰**：非当前页在动画结束后切换 `visibility: hidden` 释放合成层绘制开销，并淘汰久未访问/超出热缓存数量上限的离屏页。
3. **桌面卡片外阴影改为单层轻量样式**：收敛 `CardShell` 的 `30px` 双层大扩散阴影为紧致单层阴影，减小全屏透明窗口下各卡片离屏 RenderSurface 的像素扩张体积。
4. **SQLite 定时 `wal_checkpoint(TRUNCATE)`**：抑制多连接共库（`deck-pane.db`）场景下的 `-wal` 文件长期膨胀。

**明确不纳入范围（红线）**：
- 禁止把桌面主窗口改为 opaque（会遮死 Windows 壁纸与原生桌面图标）；
- 禁止启用 `--disable-gpu` 或限制 V8 堆大小。

---

## 2. 分模块详细设计

### 2.1 桌面图标本地文件缓存替代 base64 IPC 传递

#### 现状问题
- `src-tauri/src/win32/shell_ops.rs` 中 `extract_path_icon_data_url` 提取 RGBA 并调用 `encode_rgba_png` 后，拼接 `data:image/png;base64,...` 缓存在进程内 `Mutex<HashMap<String, Option<String>>>`（上限 `MAX_ICON_CACHE_ENTRIES = 512`），并通过 `list_desktop_shortcuts`（`src-tauri/src/commands.rs`）整包序列化给前端 React 状态。

#### 目标架构
1. **缓存目录（`src-tauri/src/storage/paths.rs`）**：
   - 在 `DataPaths` 新增 `pub icon_cache_dir: PathBuf`（位于 `root.join("icon-cache")`），并在 `ensure_dirs()` 中自动创建。
2. **文件级图标缓存（`src-tauri/src/win32/shell_ops.rs`）**：
   - 复用 `Cargo.toml` 已有依赖 `sha2`，按规范化路径 + 修改时间 + 文件大小计算 SHA-256 摘要前 32 位 hex 作为文件名 `<hash>.png`（如 `a1b2...png`）。
   - 新增 `extract_path_icon_cache_file(path: &Path, cache_dir: &Path) -> Option<String>`：
     - 若 `<cache_dir>/<hash>.png` 已存在，直接返回文件名 `<hash>.png`（零 GDI 调用、零 PNG 编码、零 base64 分配）；
     - 否则走现有 GDI 图标提取 + `encode_rgba_png`，写出到临时文件后原子重命名为 `<cache_dir>/<hash>.png`；
     - 进程内内存索引仅缓存轻量的 `path_key -> Option<String>`（保存 `<hash>.png` 文件名而非 base64 载荷），并将 `icon_cache_dir` 内超出容量上限（如 512 个文件）的最旧 `.png` 按 mtime 做轻量修剪，避免目录无限增长。
   - 对非快捷方式调用或单元测试保留兼容性；`DesktopShortcut` 新增：
     - `pub icon_cache_key: Option<String>`（文件名，例如 `a1b2c3...png`）
     - 扫描流程 `list_desktop_shortcuts(state)` 不再向 `icon_data_url` 填充 base64 字符串（设为 `None`，避免 IPC 传输大字符串；保留字段声明仅作类型向后兼容，或待无下游消费后再清理）。
3. **自定义只读图标协议 `tdicon`（`src-tauri/src/lib.rs`）**：
   - 在 `tauri::Builder` 注册 `register_uri_scheme_protocol("tdicon", ...)`：
     - 仅允许从 `AppState.paths.icon_cache_dir` 读取（不依赖 `tauri.conf.json` 放开宽泛 `assetProtocol` 目录权限，且天然兼容用户自定义 `customDataDir`）；
     - **安全校验**：严格提取请求路径末段，仅放行匹配 `^[0-9a-f]{16,64}\.png$` 的文件名，任何 `..`、`/`、`\` 或非 `.png` 请求直接返回 `400/404`；
     - 读取对应 PNG 字节并返回 `200 OK`、`Content-Type: image/png` 与 `Cache-Control: public, max-age=86400`，让 WebView2 走原生 HTTP 图片缓存解码。
4. **前端接入（`src/shared/ipc.ts`、`src/components/BuiltinPluginCards.tsx`、`src/components/DeckContextMenuHost.tsx`）**：
   - `DesktopShortcut`（`src/shared/ipc.ts`）新增 `iconCacheKey?: string | null`；
   - 新增辅助函数 `resolveShortcutIconSrc(item: { iconCacheKey?: string | null; iconDataUrl?: string | null }): string | undefined`：
     - 若存在合法 `iconCacheKey`，通过 `@tauri-apps/api/core` 的 `convertFileSrc(iconCacheKey, "tdicon")` 生成图标 URL（非 Tauri 测试环境下若无 `iconDataUrl` 可回退 `undefined` 或由 test mock 处理）；
     - 否则兼容旧测试/旧数据里的 `iconDataUrl`（`data:image/png;base64,...`）。
   - `BuiltinPluginCards.tsx`（桌面快捷整理磁贴流 & 方格墙）与 `DeckContextMenuHost.tsx`（右键菜单头部图标）统一调用 `resolveShortcutIconSrc`，不再依赖传递大段 base64。

---

### 2.2 桌面多页翻页静止 `visibility: hidden` 与冷页淘汰

#### 现状问题
- `src/windows/DesktopApp.tsx` 的 `mountedPages` 对访问过的页码只增不减；`renderPageSlot` 中非激活页仅设置 `pointerEvents: "none"` 与 `contain: "layout style"`，静止后仍处于 `visibility: visible`，且即使长期不看也不会从 DOM 中卸载。

#### 目标方案（`src/windows/DesktopApp.tsx`）
1. **非激活页静止隐藏**：
   - 在 `renderPageSlot(slotPage)` 的容器 `style` 中，当 `!isActive && !isSliding` 时设置 `visibility: "hidden"`，同时扩展 `contain: "layout style paint"`；
   - `goToPage` 触发滑动、`isSliding === true` 的 220ms 期间所有已挂载槽位自动恢复 `visibility: "visible"`，保证 `translate3d` 滑动进场完全不闪烁；动画结束（`finishSlide`）置回 `isSliding = false` 后非当前页恢复 `visibility: "hidden"`。
2. **热缓存上限 + 超时回收冷页**：
   - 定义常量：`MAX_WARM_DESKTOP_PAGES = 2`（最多同时保活当前页 + 1 个最近访问页，既满足快速来回切两页零重建，又限制极端 4 页全部常驻）、`IDLE_PAGE_EVICT_MS = 60_000`（非当前页闲置 60 秒后自动卸载）；
   - 在 `goToPage` 更新 `mountedPages` 时，按最近访问序仅保留最多 `MAX_WARM_DESKTOP_PAGES` 个页码（必须包含 `currentPage` 和刚离开的上一页，确保 `pageDots.test.tsx` 等现有“切页刚结束两页均保活”用例稳定通过）；
   - 同时为当前仍保活的非当前页启动一个 `IDLE_PAGE_EVICT_MS` 定时器（切换页面或窗口卸载时 `clearTimeout`）：若用户停留在当前页超过 60 秒未切页，自动将 `mountedPages` 收敛为仅 `[currentPage]`，彻底释放离屏页卡片 DOM、插件 `iframe` 与组件定时器。

---

### 2.3 桌面卡片外阴影改为单层轻量样式

#### 现状问题
- `src/components/CardShell.tsx:348` 中每张桌面卡片外壳固定附加：
  `shadow-[0_12px_30px_rgba(15,23,42,0.14),inset_0_1px_0_rgba(255,255,255,0.42)]`
  大半径（30px）扩散阴影叠加内阴影，导致透明窗口下每个独立圆角卡片的 GPU RenderSurface 边界框向外多出大量离屏模糊采样区域。

#### 目标方案
- 将 `CardShell.tsx` 桌面态默认阴影收口为**单层紧致轻阴影**，例如：
  `shadow-[0_4px_12px_rgb(15_23_42/0.09)]`（去掉 `inset 0 1px 0` 内阴影，将 blur 半径从 `30px` 降至 `12px`）；
- 保持原有 1px 玻璃亮边 `border td-border-soft` 与圆角 `rounded-[var(--td-card-radius)]` 不变，视觉上保持通透立体感的同时减小每卡合成层扩散像素面积，且不违反 `styleGuard.test.ts`。

---

### 2.4 SQLite 定时 `wal_checkpoint(TRUNCATE)`

#### 现状问题
- `NotesStore`、`ClipboardDb`、`MailDb`、`ReminderStore` 四个存储模块共同打开 `paths.db_file`（`deck-pane.db`），均开启 `PRAGMA journal_mode = WAL`。长期运行后 `-wal` 文件容易累积超出主库大小（实测 `deck-pane.db 6.2MB + db-wal 7.1MB`）。

#### 目标方案
1. **公共整理函数（`src-tauri/src/storage/mod.rs`）**：
   - 新增辅助函数 `pub fn checkpoint_wal_truncate(conn: &rusqlite::Connection) -> Result<(i32, i32, i32), String>`，执行 `PRAGMA wal_checkpoint(TRUNCATE);` 并读取返回三元组 `(busy, log_frames, checkpointed_frames)`（若此时恰好被短事务占用返回 `busy == 1`，不视为致命错误）。
   - 新增体积阈值判断辅助函数 `pub fn wal_exceeds_threshold(db_path: &Path, min_bytes: u64) -> bool`：拼接 `<db_path>-wal`（例如 `deck-pane.db-wal`），仅当存在且文件字节数 `>= min_bytes`（例如 `1024 * 1024`，即 `1 MB`）时返回 `true`，无谓空跑零 I/O。
2. **三处执行时机（`src-tauri/src/lib.rs` & 后台线程）**：
   - **启动整理**：在 `setup` 打开全部 DB 并初始化完成 `AppState` 后，投递后台轻量任务检查若 `-wal >= 512 KB` 则执行一次 `wal_checkpoint(TRUNCATE)`；
   - **定时后台检查**：每 `10 分钟`（`600 秒`）检查一次 `paths.db_file` 对应的 `-wal` 文件体积，超过 `1 MB` 时借用 `AppState.mail_db`（或专用短连接 / `notes` 锁，尝试 `try_lock` 避免阻塞前端用户操作，锁繁忙则跳过等下周期）执行 `wal_checkpoint(TRUNCATE)`；
   - **优雅退出整理**：在 `cleanup_on_exit` 中非阻塞尝试一次 `wal_checkpoint(TRUNCATE)`，保证退出后 WAL 文件回零。

---

## 3. 验证与测试计划

1. **Rust 单元测试**：
   - `win32::shell_ops`：验证相同 `(path, size, mtime)` 生成稳定 SHA-256 缓存文件名、复用已存在 PNG 文件、超上限 LRU 清理旧文件，且路径穿越文件名校验拦截非法 `tdicon` 请求。
   - `storage::mod`：验证 WAL 写入产生 `-wal` 后调用 `checkpoint_wal_truncate` 可成功把 `-wal` 截断回 `0` 字节，并测试 `wal_exceeds_threshold`。
2. **前端单元测试**：
   - `ipc` / `BuiltinPluginCards` / `metroTile.test.tsx`：验证 `resolveShortcutIconSrc` 优先把 `iconCacheKey` 转为 `tdicon` 协议 URL，并向后兼容旧版 `iconDataUrl`。
   - `pageDots.test.tsx`：
     - 验证切页后静止期非当前页（`data-page-active="false"`）具备 `visibility: hidden`；
     - 验证超出 `MAX_WARM_DESKTOP_PAGES = 2`（例如访问 0 -> 1 -> 2）或触发 `60s` 闲置定时器后，最冷页面被正确卸载（不在 DOM 中），而当前页与最近页保留。
   - `CardShell` / `styleGuard.test.ts`：验证桌面卡片外壳阴影收敛且继续通过全仓样式守卫测试。
3. **全量命令验证**：
   - `npx tsc --noEmit`
   - `$env:TZ="UTC"; npx vitest run`
   - `npm run build`
   - `cargo fmt --manifest-path src-tauri/Cargo.toml -- --check`
   - `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
   - `cargo test --manifest-path src-tauri/Cargo.toml`
   - `git diff --check`
