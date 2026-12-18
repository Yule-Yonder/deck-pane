# Deck Pane 通信总线优化与外部应用接入网关设计方案

- 日期：2026-12-16
- 状态：Ready for Implementation
- 关联交接：`docs/handoffs/card-communication-upgrade.md`

---

## 1. 背景与目标

基于当前卡片通信机制评估，工程存在两项演进诉求：
1. **内部通信减负（Phase 1）**：清理历史跨卡 Prop 残余、消除桌面/抽屉双窗体对 `reminder:acted` 的并发回写竞争，并用「单卡级增量补丁事件」取代常规单卡修改时的整表 `cards.json` 全量广播。
2. **第三方 App / Agent 无感接入（Phase 2）**：允许外部脚本/Agent 在**不知道提醒卡或胶囊存在**的前提下，向 Deck Pane 通信总线投递标准化领域事件（如 `reminder.notify` / `reminder.schedule`），由现有提醒调度中心与提醒卡/胶囊统一消费展示。

---

## 2. Phase 1：内部卡片通信优化设计

### 2.1 清理历史残留回调
- 移除 [CardContent.tsx](../../src/components/CardContent.tsx)、[DesktopApp.tsx](../../src/windows/DesktopApp.tsx)、[DrawerApp.tsx](../../src/windows/DrawerApp.tsx) 与 [BuiltinPluginCards.tsx](../../src/components/BuiltinPluginCards.tsx) 中已弃用的 `onPatchCard` / `handlePatchCard` / `_onPatchCard`。

### 2.2 消除 `reminder:acted` 双窗体重复写回
- **问题**：`DesktopApp` 与 `DrawerApp` 共用 `useCardWorkspace`，同时订阅 `reminder:acted` 并各自调用 `saveCards`。
- **方案**：在 `UseCardWorkspaceOptions`（[useCardWorkspace.ts](../../src/shared/useCardWorkspace.ts)）新增：
  - `enableReminderWriteBack?: boolean`（缺省 `true`）；
  - `DesktopApp` 作为唯一开机即创建、常驻不销毁的主工作区保持 `true`；
  - `DrawerApp` 显式传入 `false`，仅通过 `state:cards-updated` / `state:card-patched` 接收同步结果。

### 2.3 单卡增量同步通道（`patch_card` + `state:card-patched`）
- **Rust 后端**（[commands.rs](../../src-tauri/src/commands.rs) & [lib.rs](../../src-tauri/src/lib.rs)）：
  - `AppState` 新增 `cards_rev: AtomicU64`（初始 `1`，每次全量 `save_cards` 或增量 `patch_card` 递增）；
  - 新增命令 `patch_card(card: serde_json::Value, app: AppHandle, state: State<'_, AppState>)`：
    1. 获取 `state.cards_write_lock`；
    2. 读取当前 `cards.json` 数组，按 `card["id"]` 精确定位并原位替换该项（未找到则报错，避免误覆写）；
    3. 原子写盘并推进 `rev = state.cards_rev.fetch_add(1, Ordering::Relaxed) + 1`；
    4. 广播轻量事件 `state:card-patched`：`{ card, rev }`（不再序列化推送其余未改动卡片）。
  - 全量 `save_cards` 同样递增 `cards_rev` 并保持广播 `state:cards-updated`。
- **前端**（[ipc.ts](../../src/shared/ipc.ts) & [useCardWorkspace.ts](../../src/shared/useCardWorkspace.ts)）：
  - 新增 `patchCard(card: CardInstance)` 与 `listenCardPatched(handler)`；
  - `useCardWorkspace` 同时监听 `state:card-patched`，收到后校验递增序号并按 `card.id` 原位替换数组对应元素（其余卡片引用不变，降低 React diff 与重绘成本）；
  - 当处于真实 Tauri 运行时（`isTauriRuntime()`）且操作属于**单卡内容/单卡布局更新**时优先调用 `patchCard`（若意外命中未入盘新卡再降级全量 `saveCards`）；批量排布/建删卡/快照恢复仍走 `saveCards`。兼容非 Tauri 预览及既有测试的 `saveCards` mock。

---

## 3. Phase 2：外部应用接入网关（External Ingress Hub）

### 3.1 总体分层与解耦边界

```text
  [外部 Agent / CLI / Webhook / 未来内部生产者]
        │  POST http://127.0.0.1:<port>/v1/events  (Authorization: Bearer <token>)
        ▼
  [Rust Ingress Gateway]  (tokio::net::TcpListener，可开关/可热重启/无重框架)
        │  鉴权 + 16KB 包体限制 + 速率限流 + CORS 拒绝 + Topic Router
        ├──────────────────────────────────────────────────────┐
        ▼ (已知内置领域 Topic：如 reminder.*)                   ▼ (通用 Topic：agent.* / build.* / custom.*)
  [ReminderStore + Notify]                             [ingress_events 环形存储 + bus:event]
        │  (data.db 已有表 + 毫秒级唤醒)                       │  (上限 500 条自动淘汰，离线防丢)
        ├──► state:reminders-updated ──► 提醒管理卡             ├──► busQueryEvents / bus:event ──► 任意原生卡 / React 组件
        └──► reminder:due ─────────────► 胶囊 / 系统通知       └──► PluginBridgeHost 过滤转发 ────► 任意沙箱插件卡 (iframe)
```

- **解耦原则**：第三方只能向总线投递标准领域事件信封（Topic Envelope），禁止直接指定卡片 ID 或渲染方式；**不仅提醒卡，未来任何内置卡片、桌面微件或第三方沙箱插件卡片，都可以作为消费者通过 Topic 订阅与历史拉取消费同一条消息流**。双方互不知道彼此存在。

### 3.2 本地接入网关细节（`src-tauri/src/ingress.rs`）
1. **依赖零膨胀**：[Cargo.toml](../../src-tauri/Cargo.toml) 为已有 `tokio` 增开 `"net"` 特性，实现极简回环 HTTP/1.1 服务端（不引入 `axum`/`hyper` 新生态，不启动 TLS）。
2. **端点设计**：
   - `GET /v1/health`：仅返回 `{ "ok": true, "version": "..." }`（需鉴权或仅返回健康布尔值，不暴露敏感配置）；
   - `POST /v1/events`：校验 `Authorization: Bearer <token>`（使用常量时间比对，缺失或错误返回 `401`），读取最大 `16 * 1024` 字节请求体。
3. **自动发现文件与密钥保存**：
   - Token 持久化在数据目录 `config_dir/ingress_token.txt`（仅本机随机 32 字节 hex 生成），运行时监听状态 `{ "enabled": true, "port": <u16>, "url": "http://127.0.0.1:<port>/v1/events", "tokenPath": "..." }` 或按开关写入 `<dataRoot>/runtime/ingress.json`；
   - 设置中心提供一键启用/停用开关（默认 `false` 安全关闭，或开启后即时起停监听任务，关闭后严格 0 端口 0 内存），以及「轮换 Token」和「复制本地接入地址/示例」按钮（UI 默认掩码隐藏 Token 明文，支持安全复制）。
4. **安全与资源防刷屏护栏**：
   - **严格仅绑 `127.0.0.1`**：拒绝局域网/公网流量；
   - **拒绝浏览器跨站伪造**：不返回任何 CORS 放行头，若检测到浏览器敏感源头/预检直接拒绝；
   - **单来源速率限流**：按 `(source.id)` 滑动窗口限流（如每分钟最多 30 条，超限返回 `429`）；
   - **外置历史自动清理**：`source_kind = 'external'` 的已完成/过期记录保留最近上限（如 200 条）或超出 7 天自动裁剪，防止失控脚本长期写爆 SQLite。

### 3.3 统一事件信封契约
```json
{
  "topic": "reminder.notify",
  "idempotencyKey": "agent-task-1234",
  "source": {
    "id": "coding-agent",
    "name": "AI Coding Agent"
  },
  "payload": {
    "title": "自动化任务已完成",
    "body": "构建与回归测试全部通过",
    "timing": {
      "mode": "immediate"
    },
    "delivery": "auto",
    "openTarget": "https://example.com/report"
  }
}
```
- `topic` 首批支持：
  - `"reminder.notify"`（默认）：`timing.mode = "immediate"` 时以当前时刻 `Local::now()` 立即写入并发出 `Notify` 唤醒；
  - `"reminder.schedule"`：按传入 `fireAt`（RFC3339）或 `recurrence` 写入定时/周期提醒。
- 未携带 `idempotencyKey` 时自动生成唯一键；携带同一 `idempotencyKey` 且同 `source.id` 时幂等覆盖同条任务状态（适合长任务阶段进度更新，不刷多条弹窗）。

### 3.4 `ReminderStore` 与 `scheduler` 演进
1. **SQLite 兼容迁移（`reminders` 表）**：
   - 新增列：`source_kind TEXT NOT NULL DEFAULT 'card'`、`source_name TEXT`、`open_target TEXT`；
   - 外部记录规范化 `producer_card_id = format!("ext:{}", sanitize_source_id(&source.id))`，避免与内部卡片 UUID 碰撞；
   - `ReminderView` 同步透出 `sourceKind`、`sourceName`、`openTarget`。
2. **`scheduler.rs` 即时唤醒**：
   - 将原单一 30 秒 `interval` 替换为 `tokio::select! { _ = ticker.tick() => {}, _ = notify.notified() => {} }`；
   - 网关或命令写入即时提醒后触发 `notify.notify_one()`，实现亚秒级调度派发，同时完整复用 `reminder_events` 去重、全屏静默与勿扰时段策略。
3. **前端无感适配**：
   - `ReminderManagerPanel`：优先渲染 `view.sourceName`，若 `view.openTarget` 存在提供直达按钮；
   - `CapsuleApp`：点击来源时若存在 `openTarget` 调用后端安全校验命令 `open_reminder_target(target)`（仅放行 `http/https` URL 或存在的本地文件路径）；否则仅 `sourceKind === "card"` 时才调用 `revealCard(producerCardId)`。

### 3.5 通用多消费者总线扩展（支持任意卡片 / 插件成为消费者）

为确保第三方事件**不仅限于服务提醒卡片**，系统将「事件网关 + Topic 路由 + 持久化收件箱 + 实时广播」设计为统一基础设施，覆盖任何原生卡与第三方沙箱插件卡：

1. **Topic 双路分发模型（`TopicRouter`）**：
   - **强类型领域适配器（Domain Adapters）**：对于核心内置领域（如 `reminder.notify` / `reminder.schedule`；后续可扩展 `notes.append`、`clipboard.push`），路由器直接写入对应专业表（如 `ReminderStore`）并触发专属唤醒/状态广播，确保即使**提醒卡未开启或抽屉已挂起**，调度与胶囊弹出依然独立工作。
   - **通用事件收件箱与总线（`ingress_events` + `bus:event`）**：所有发往任意合法 Topic（如 `agent.task.finished`、`ci.build`、`feed.item`）都会：
     1. 写入 `data.db` 的轻量级 **`ingress_events`** 环形表（字段：`id`, `topic`, `source_id`, `source_name`, `idempotency_key`, `payload_json`, `open_target`, `created_at`；唯一索引 `(source_id, idempotency_key)` 支持幂等覆盖；总条数超过 `MAX_INGRESS_EVENTS = 500` 或超 7 天自动裁剪最旧记录）；
     2. 立即向前端发射细粒度 Tauri 事件 **`bus:event`**（携带标准 `BusEvent` 记录）。
2. **「实时推送 + 休眠回放」两栖消费机制**：
   - 因 Deck Pane 的 `drawer` 窗体会 `TrySuspend`、`desktop` 翻页冷页会卸载、未来新卡片可能稍后才添加到桌面，仅靠内存推送必定丢消息；
   - **所有消费端统一采用**：挂载 / 窗口恢复时调用 `bus_query_events({ topicPrefix, afterCreatedAt, limit })` 补齐离线期间错过的历史消息，运行期间订阅 `bus:event`（按 `topicPrefix` 过滤）实时增量更新。
3. **沙箱插件安全订阅桥接（[pluginBridge.ts](../../src/shared/pluginBridge.ts) & [PluginCardHost.tsx](../../src/components/PluginCardHost.tsx)）**：
   - 第三方插件在 `manifest.json` 声明 `permissions: ["bus.subscribe"]` 后，无需了解 HTTP 端口或 Token：
     - `PluginBridgeHost` 自动开放 `bus.query` RPC（受 `topicPrefix` 与 `limit <= 50` 限制）；
     - `PluginCardHost` 收到宿主 `bus:event` 时自动通过 `postMessage({ type: "td-bus-event", event })` 推入沙箱 `iframe`；
     - **最小权限边界**：插件只能订阅外部/总线事件，禁止触碰 `vault.*` 或获取接入密钥。
4. **未来内部卡片间联动复用**：
   - 同一套总线同时兼容内部生产者，从而让「内部跨卡协作」与「外部第三方接入」收敛到同一套轻量总线底座。

---

## 4. 验证策略

- **Rust**：`cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`（含 `patch_card`、存储迁移与幂等裁剪、`Notify` 唤醒、`ingress_events` 环形淘汰与主题查询、`ingress` HTTP 鉴权/限流/协议解析/安全拒绝单测）。
- **Frontend**：`npx tsc --noEmit`、`npm run build`、`npx vitest run`（含 `enableReminderWriteBack` 防重复回写、`state:card-patched` 增量更新、`bus:event` / `PluginBridgeHost` 订阅、`ReminderManagerPanel` / `CapsuleApp` 外部来源展现与 `SettingsApp` 网关设置测试）。
