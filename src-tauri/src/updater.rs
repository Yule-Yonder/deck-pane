//! 应用在线更新引擎（基于 tauri-plugin-updater + 安装包/便携版边界保护）
//!
//! 职责划分：
//! - 通过运行目录特征区分 NSIS 安装版（支持静默下载校验并拉起安装包原地更新）
//!   与绿色便携版/开发构建（仅检查更新并引导至 GitHub Releases，禁止原地覆写）；
//! - 缓存最近一次检查结果与时间戳到 `cache_dir/app_update_state.json`，实现启动后低频
//!   24 小时冷却期静默检查，并通过 Tauri 事件同步给全部前端窗口。

use crate::commands::load_settings_from_paths;
use crate::commands::AppState;
use crate::plugins::version::is_update;
use crate::storage::atomic_json::atomic_write_with_snapshots;
use serde::Deserialize;
use serde::Serialize;
use std::fs;
use std::path::Path;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;
use tauri::AppHandle;
use tauri::Emitter;
use tauri::Manager;
use tauri_plugin_updater::UpdaterExt;

/// GitHub Releases 主页地址
pub const APP_RELEASES_URL: &str = "https://github.com/lylyuanliang/deck-pane/releases";

/// 更新状态缓存文件名（位于 cache_dir 下）
const APP_UPDATE_STATE_FILE: &str = "app_update_state.json";

/// 自动静默检查冷却周期（24 小时）
pub const APP_UPDATE_CHECK_TTL_SECS: i64 = 24 * 60 * 60;

/// 后台周期轮询唤醒间隔（1 小时）；每次唤醒仍受 24 小时冷却期与开关控制
pub const AUTO_UPDATE_POLL_INTERVAL_SECS: u64 = 60 * 60;

/// 静默检查失败后的退避重试间隔（秒）：先 2 分钟、再 10 分钟，之后回到 1 小时常规轮询
pub const AUTO_UPDATE_RETRY_BACKOFF_SECS: &[u64] = &[2 * 60, 10 * 60];

/// 下载进度事件节流间隔（毫秒）
const PROGRESS_EMIT_INTERVAL_MS: u128 = 80;

/// 启动延迟后再执行静默检查（秒），避免抢占窗口首屏初始化资源
pub const STARTUP_UPDATE_DELAY_SECS: u64 = 10;

/// 后台自动检查单轮结果（供退避重试调度决策）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoCheckOutcome {
    /// 检查成功（无更新或发现新版本）
    Success,
    /// 本轮未发请求（开关关闭、冷却期内或已有任务进行中）
    Skipped,
    /// 网络/代理/客户端初始化失败
    Failed,
}

/// 计算下一轮后台检查等待秒数与新的连续失败计数
pub fn next_auto_check_delay_secs(
    outcome: AutoCheckOutcome,
    consecutive_failures: u32,
) -> (u64, u32) {
    match outcome {
        AutoCheckOutcome::Success | AutoCheckOutcome::Skipped => {
            (AUTO_UPDATE_POLL_INTERVAL_SECS, 0)
        }
        AutoCheckOutcome::Failed => {
            let delay = AUTO_UPDATE_RETRY_BACKOFF_SECS
                .get(consecutive_failures as usize)
                .copied()
                .unwrap_or(AUTO_UPDATE_POLL_INTERVAL_SECS);
            (delay, consecutive_failures.saturating_add(1))
        }
    }
}

/// 生成托盘菜单顶部动态更新项文案；无可用更新或已被用户跳过时返回 None
pub fn resolve_tray_update_label(
    snapshot: &AppUpdateSnapshot,
    ignored_version: Option<&str>,
) -> Option<String> {
    if snapshot.status != AppUpdateStatus::Available {
        return None;
    }
    let raw = snapshot.latest_version.as_deref()?.trim();
    if raw.is_empty() {
        return None;
    }
    if ignored_version
        .map(str::trim)
        .is_some_and(|ignored| !ignored.is_empty() && ignored == raw)
    {
        return None;
    }
    let ver = raw.trim_start_matches('v');
    Some(format!("发现新版本 v{ver}…"))
}

/// 应用安装形态
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AppInstallMode {
    /// NSIS 安装版（安装目录含 uninstall.exe 且非便携布局）
    Installed,
    /// 绿色便携版或本地开发二进制（不支持原地在线安装）
    Portable,
}

/// 更新状态枚举
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AppUpdateStatus {
    #[default]
    Idle,
    UpToDate,
    Available,
    Downloading,
    Installing,
    Error,
}

/// 暴露给前端设置中心的状态快照
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateSnapshot {
    pub current_version: String,
    pub install_mode: AppInstallMode,
    pub status: AppUpdateStatus,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub release_url: String,
    pub checked_at: Option<i64>,
    pub error: Option<String>,
}

/// 下载进度载荷
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<u8>,
}

/// 持久化到 cache_dir 的最近一次检查缓存
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedUpdateCache {
    pub checked_at: i64,
    pub status: AppUpdateStatus,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub error: Option<String>,
}

/// 进程内更新状态互斥锁（防止并发检查/重复触发下载，并保留瞬时下载进度态）
#[derive(Default)]
pub struct AppUpdateRuntime {
    inner: Mutex<AppUpdateRuntimeInner>,
}

#[derive(Default)]
struct AppUpdateRuntimeInner {
    checking: bool,
    installing: bool,
    snapshot: Option<AppUpdateSnapshot>,
}

/// 当前构建版本号（取自 Cargo.toml）
pub fn current_app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

/// 获取当前 Unix 时间戳（秒）
fn unix_now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 根据执行目录特征识别安装形态
///
/// 判定规则：
/// - 安装目录存在 `uninstall.exe`；
/// - 同时不存在便携标记文件 `PORTABLE-README.txt` 与便携数据目录 `data/`；
///
/// 满足以上条件视为 NSIS 安装版，否则视为便携版或开发运行环境。
pub fn detect_install_mode(exe_dir: &Path) -> AppInstallMode {
    let has_uninstaller = exe_dir.join("uninstall.exe").exists();
    let has_portable_marker = exe_dir.join("PORTABLE-README.txt").exists();
    let has_portable_data_dir = exe_dir.join("data").exists();
    if has_uninstaller && !has_portable_marker && !has_portable_data_dir {
        AppInstallMode::Installed
    } else {
        AppInstallMode::Portable
    }
}

/// 识别当前运行进程的安装形态
pub fn detect_current_install_mode() -> AppInstallMode {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|dir| dir.to_path_buf()))
        .map(|dir| detect_install_mode(&dir))
        .unwrap_or(AppInstallMode::Portable)
}

/// 生成对应版本的 GitHub Releases 跳转地址
pub fn release_url_for(version: Option<&str>) -> String {
    match version.map(str::trim).filter(|v| !v.is_empty()) {
        Some(ver) => format!("{APP_RELEASES_URL}/tag/v{}", ver.trim_start_matches('v')),
        None => format!("{APP_RELEASES_URL}/latest"),
    }
}

/// 计算下载百分比（未知总大小或总量为 0 时返回 None）
pub fn compute_percent(downloaded: u64, total: Option<u64>) -> Option<u8> {
    let total = total.filter(|t| *t > 0)?;
    let pct = ((downloaded.saturating_mul(100)) / total).min(100);
    Some(pct as u8)
}

/// 判断启动时是否已超过静默检查冷却周期
pub fn should_auto_check_with_ttl(
    cache: Option<&PersistedUpdateCache>,
    now_unix: i64,
    ttl_secs: i64,
) -> bool {
    let Some(cached) = cache else {
        return true;
    };
    if cached.checked_at <= 0 || now_unix < cached.checked_at {
        return true;
    }
    now_unix - cached.checked_at >= ttl_secs
}

fn cache_file_path(cache_dir: &Path) -> PathBuf {
    cache_dir.join(APP_UPDATE_STATE_FILE)
}

/// 从缓存目录加载上次检查记录
pub fn load_persisted_cache(cache_dir: &Path) -> Option<PersistedUpdateCache> {
    let path = cache_file_path(cache_dir);
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str::<PersistedUpdateCache>(&raw).ok()
}

/// 原子写盘更新缓存，瞬态（Downloading / Installing）不落盘
pub fn save_persisted_cache(cache_dir: &Path, snapshot: &AppUpdateSnapshot) -> Result<(), String> {
    let persisted_status = match snapshot.status {
        AppUpdateStatus::Downloading | AppUpdateStatus::Installing => AppUpdateStatus::Available,
        other => other,
    };
    let payload = PersistedUpdateCache {
        checked_at: snapshot.checked_at.unwrap_or_else(unix_now_secs),
        status: persisted_status,
        latest_version: snapshot.latest_version.clone(),
        notes: snapshot.notes.clone(),
        pub_date: snapshot.pub_date.clone(),
        error: snapshot.error.clone(),
    };
    let encoded = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    atomic_write_with_snapshots(&cache_file_path(cache_dir), cache_dir, &encoded, 0)
        .map_err(|e| format!("保存更新状态缓存失败: {e}"))
}

/// 根据当前版本与磁盘缓存构造规范化的快照（若当前版本已追平或高于缓存版本，则自动转回 UpToDate）
pub fn snapshot_from_cache(
    current_version: &str,
    install_mode: AppInstallMode,
    cache: Option<PersistedUpdateCache>,
) -> AppUpdateSnapshot {
    let Some(cached) = cache else {
        return AppUpdateSnapshot {
            current_version: current_version.to_string(),
            install_mode,
            status: AppUpdateStatus::Idle,
            latest_version: None,
            notes: None,
            pub_date: None,
            release_url: release_url_for(None),
            checked_at: None,
            error: None,
        };
    };

    if cached.status == AppUpdateStatus::Available {
        let still_newer = cached
            .latest_version
            .as_deref()
            .is_some_and(|latest| is_update(current_version, latest));
        if !still_newer {
            return AppUpdateSnapshot {
                current_version: current_version.to_string(),
                install_mode,
                status: AppUpdateStatus::UpToDate,
                latest_version: None,
                notes: None,
                pub_date: None,
                release_url: release_url_for(None),
                checked_at: Some(cached.checked_at),
                error: None,
            };
        }
    }

    AppUpdateSnapshot {
        current_version: current_version.to_string(),
        install_mode,
        status: cached.status,
        release_url: release_url_for(cached.latest_version.as_deref()),
        latest_version: cached.latest_version,
        notes: cached.notes,
        pub_date: cached.pub_date,
        checked_at: Some(cached.checked_at),
        error: cached.error,
    }
}

/// 更新内存快照、同步托盘菜单提示并向所有窗口广播 `app:update-state`
fn publish_snapshot(app: &AppHandle, snapshot: AppUpdateSnapshot) {
    if let Some(runtime) = app.try_state::<AppUpdateRuntime>() {
        if let Ok(mut guard) = runtime.inner.lock() {
            guard.snapshot = Some(snapshot.clone());
        }
    }
    crate::sync_tray_update_item(app, &snapshot);
    let _ = app.emit("app:update-state", &snapshot);
}

/// 读取当前更新状态快照（优先内存态，其次缓存文件）
pub fn get_app_update_snapshot(app: &AppHandle) -> AppUpdateSnapshot {
    if let Some(runtime) = app.try_state::<AppUpdateRuntime>() {
        if let Ok(guard) = runtime.inner.lock() {
            if let Some(existing) = guard.snapshot.as_ref() {
                return existing.clone();
            }
        }
    }

    let cache = app
        .try_state::<AppState>()
        .and_then(|state| load_persisted_cache(&state.paths.cache_dir));

    snapshot_from_cache(current_app_version(), detect_current_install_mode(), cache)
}

/// RAII 守卫：确保检查标志在提前返回时自动复位
struct CheckingGuard<'a> {
    runtime: &'a AppUpdateRuntime,
}

impl Drop for CheckingGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.runtime.inner.lock() {
            guard.checking = false;
        }
    }
}

/// RAII 守卫：确保安装标志在下载或校验异常退出时自动复位
struct InstallingGuard<'a> {
    runtime: &'a AppUpdateRuntime,
}

impl Drop for InstallingGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.runtime.inner.lock() {
            guard.installing = false;
        }
    }
}

/// 对底层更新错误做友好的中文说明
fn format_update_error(err: &tauri_plugin_updater::Error) -> String {
    let raw = err.to_string();
    let lower = raw.to_ascii_lowercase();
    if lower.contains("signature") || lower.contains("minisign") || lower.contains("pubkey") {
        format!("安装包签名校验失败，已终止更新：{raw}")
    } else if lower.contains("timed out") || lower.contains("connect") || lower.contains("dns") {
        format!("无法连接 GitHub 更新服务，请检查网络或系统代理：{raw}")
    } else {
        format!("检查或拉取更新失败：{raw}")
    }
}

/// 执行一次更新元数据检查，并更新内存及磁盘缓存
async fn run_check(
    app: &AppHandle,
    silent_on_error: bool,
) -> Result<(AppUpdateSnapshot, AutoCheckOutcome), String> {
    let runtime = app.state::<AppUpdateRuntime>();
    {
        let mut guard = runtime
            .inner
            .lock()
            .map_err(|_| "更新状态锁已损坏".to_string())?;
        if guard.installing || guard.checking {
            let snap = guard
                .snapshot
                .clone()
                .unwrap_or_else(|| get_app_update_snapshot(app));
            return Ok((snap, AutoCheckOutcome::Skipped));
        }
        guard.checking = true;
    }
    let _guard = CheckingGuard {
        runtime: runtime.inner(),
    };

    let current = current_app_version().to_string();
    let mode = detect_current_install_mode();
    let cache_dir = app
        .try_state::<AppState>()
        .map(|s| s.paths.cache_dir.clone());

    let updater = match app.updater() {
        Ok(u) => u,
        Err(err) => {
            let msg = format_update_error(&err);
            if silent_on_error {
                eprintln!("[updater] 初始化更新客户端失败: {msg}");
                return Ok((get_app_update_snapshot(app), AutoCheckOutcome::Failed));
            }
            let snap = AppUpdateSnapshot {
                current_version: current,
                install_mode: mode,
                status: AppUpdateStatus::Error,
                latest_version: None,
                notes: None,
                pub_date: None,
                release_url: release_url_for(None),
                checked_at: Some(unix_now_secs()),
                error: Some(msg),
            };
            publish_snapshot(app, snap.clone());
            return Ok((snap, AutoCheckOutcome::Failed));
        }
    };

    match updater.check().await {
        Ok(Some(update)) => {
            let snap = AppUpdateSnapshot {
                current_version: current,
                install_mode: mode,
                status: AppUpdateStatus::Available,
                latest_version: Some(update.version.clone()),
                notes: update.body.clone(),
                pub_date: update.date.map(|d| d.to_string()),
                release_url: release_url_for(Some(&update.version)),
                checked_at: Some(unix_now_secs()),
                error: None,
            };
            if let Some(dir) = cache_dir.as_deref() {
                let _ = save_persisted_cache(dir, &snap);
            }
            publish_snapshot(app, snap.clone());
            Ok((snap, AutoCheckOutcome::Success))
        }
        Ok(None) => {
            let snap = AppUpdateSnapshot {
                current_version: current,
                install_mode: mode,
                status: AppUpdateStatus::UpToDate,
                latest_version: None,
                notes: None,
                pub_date: None,
                release_url: release_url_for(None),
                checked_at: Some(unix_now_secs()),
                error: None,
            };
            if let Some(dir) = cache_dir.as_deref() {
                let _ = save_persisted_cache(dir, &snap);
            }
            publish_snapshot(app, snap.clone());
            Ok((snap, AutoCheckOutcome::Success))
        }
        Err(err) => {
            let msg = format_update_error(&err);
            if silent_on_error {
                eprintln!("[updater] 后台静默检查失败（将按退避策略重试）: {msg}");
                return Ok((get_app_update_snapshot(app), AutoCheckOutcome::Failed));
            }
            let snap = AppUpdateSnapshot {
                current_version: current,
                install_mode: mode,
                status: AppUpdateStatus::Error,
                latest_version: None,
                notes: None,
                pub_date: None,
                release_url: release_url_for(None),
                checked_at: Some(unix_now_secs()),
                error: Some(msg),
            };
            if let Some(dir) = cache_dir.as_deref() {
                let _ = save_persisted_cache(dir, &snap);
            }
            publish_snapshot(app, snap.clone());
            Ok((snap, AutoCheckOutcome::Failed))
        }
    }
}

/// 检查应用更新（`force=true` 直接发请求，`force=false` 命中 24 小时缓存时直接复用）
pub async fn check_app_update(app: &AppHandle, force: bool) -> Result<AppUpdateSnapshot, String> {
    if !force {
        if let Some(state) = app.try_state::<AppState>() {
            let cache = load_persisted_cache(&state.paths.cache_dir);
            if !should_auto_check_with_ttl(
                cache.as_ref(),
                unix_now_secs(),
                APP_UPDATE_CHECK_TTL_SECS,
            ) {
                let snap = snapshot_from_cache(
                    current_app_version(),
                    detect_current_install_mode(),
                    cache,
                );
                publish_snapshot(app, snap.clone());
                return Ok(snap);
            }
        }
    }
    let (snap, _) = run_check(app, false).await?;
    Ok(snap)
}

/// 启动后及常驻期间低频静默检查：受 `auto_check_updates` 开关、24 小时冷却期与失败退避重试控制
pub async fn maybe_check_on_startup(app: &AppHandle) {
    tokio::time::sleep(Duration::from_secs(STARTUP_UPDATE_DELAY_SECS)).await;

    let mut consecutive_failures = 0u32;
    loop {
        let outcome = run_auto_check_once(app).await;
        let (wait_secs, next_failures) = next_auto_check_delay_secs(outcome, consecutive_failures);
        consecutive_failures = next_failures;
        tokio::time::sleep(Duration::from_secs(wait_secs)).await;
    }
}

async fn run_auto_check_once(app: &AppHandle) -> AutoCheckOutcome {
    let Some(state) = app.try_state::<AppState>() else {
        return AutoCheckOutcome::Skipped;
    };
    let auto_check = load_settings_from_paths(&state.paths)
        .map(|s| s.auto_check_updates)
        .unwrap_or(true);
    let cache = load_persisted_cache(&state.paths.cache_dir);
    let cached_snap = snapshot_from_cache(
        current_app_version(),
        detect_current_install_mode(),
        cache.clone(),
    );

    if !auto_check {
        publish_snapshot(app, cached_snap);
        return AutoCheckOutcome::Skipped;
    }

    if !should_auto_check_with_ttl(cache.as_ref(), unix_now_secs(), APP_UPDATE_CHECK_TTL_SECS) {
        publish_snapshot(app, cached_snap);
        return AutoCheckOutcome::Skipped;
    }

    match run_check(app, true).await {
        Ok((_, outcome)) => outcome,
        Err(_) => AutoCheckOutcome::Failed,
    }
}

/// 下载并校验 NSIS 安装包，在清理 Win32 运行时句柄后拉起原地更新并退出当前进程
pub async fn download_and_install_app_update(app: &AppHandle) -> Result<(), String> {
    let mode = detect_current_install_mode();
    if mode != AppInstallMode::Installed {
        return Err(
            "当前为绿色便携版，不支持原地在线更新，请前往 GitHub Releases 下载最新压缩包"
                .to_string(),
        );
    }

    let runtime = app.state::<AppUpdateRuntime>();
    let prev_snapshot = get_app_update_snapshot(app);
    {
        let mut guard = runtime
            .inner
            .lock()
            .map_err(|_| "更新状态锁已损坏".to_string())?;
        if guard.installing {
            return Err("正在下载或安装更新，请勿重复操作".to_string());
        }
        guard.installing = true;
    }
    let _guard = InstallingGuard {
        runtime: runtime.inner(),
    };

    let updater = app.updater().map_err(|e| format_update_error(&e))?;
    let update = updater
        .check()
        .await
        .map_err(|e| format_update_error(&e))?
        .ok_or_else(|| "当前已是最新版本，无需更新".to_string())?;

    let target_version = update.version.clone();
    let target_notes = update.body.clone();
    let target_date = update.date.map(|d| d.to_string());

    publish_snapshot(
        app,
        AppUpdateSnapshot {
            current_version: current_app_version().to_string(),
            install_mode: mode,
            status: AppUpdateStatus::Downloading,
            latest_version: Some(target_version.clone()),
            notes: target_notes.clone(),
            pub_date: target_date.clone(),
            release_url: release_url_for(Some(&target_version)),
            checked_at: prev_snapshot.checked_at,
            error: None,
        },
    );
    let _ = app.emit(
        "app:update-progress",
        AppUpdateProgress {
            downloaded: 0,
            total: None,
            percent: Some(0),
        },
    );

    let downloaded = AtomicU64::new(0);
    let last_emit = Mutex::new(Instant::now() - Duration::from_secs(1));
    let app_for_chunk = app.clone();
    let app_for_finish = app.clone();

    let download_res = update
        .download(
            move |chunk_len, content_len| {
                let total_now =
                    downloaded.fetch_add(chunk_len as u64, Ordering::Relaxed) + chunk_len as u64;
                let should_emit = if let Ok(mut ts) = last_emit.lock() {
                    if ts.elapsed().as_millis() >= PROGRESS_EMIT_INTERVAL_MS {
                        *ts = Instant::now();
                        true
                    } else {
                        false
                    }
                } else {
                    false
                };
                if should_emit {
                    let _ = app_for_chunk.emit(
                        "app:update-progress",
                        AppUpdateProgress {
                            downloaded: total_now,
                            total: content_len,
                            percent: compute_percent(total_now, content_len),
                        },
                    );
                }
            },
            move || {
                let _ = app_for_finish.emit(
                    "app:update-progress",
                    AppUpdateProgress {
                        downloaded: 100,
                        total: Some(100),
                        percent: Some(100),
                    },
                );
            },
        )
        .await;

    let bytes = match download_res {
        Ok(b) => b,
        Err(err) => {
            let msg = format_update_error(&err);
            publish_snapshot(
                app,
                AppUpdateSnapshot {
                    current_version: current_app_version().to_string(),
                    install_mode: mode,
                    status: AppUpdateStatus::Error,
                    latest_version: Some(target_version.clone()),
                    notes: target_notes,
                    pub_date: target_date,
                    release_url: release_url_for(Some(&target_version)),
                    checked_at: prev_snapshot.checked_at,
                    error: Some(msg.clone()),
                },
            );
            return Err(msg);
        }
    };

    // 先做离线签名二次确认：通过后才清理桌面图标、SQLite WAL 和 Win32 钩子，避免签名异常时误关运行时状态
    if let Err(err) = update.verify(&bytes) {
        let msg = format_update_error(&err);
        publish_snapshot(
            app,
            AppUpdateSnapshot {
                current_version: current_app_version().to_string(),
                install_mode: mode,
                status: AppUpdateStatus::Error,
                latest_version: Some(target_version.clone()),
                notes: target_notes,
                pub_date: target_date,
                release_url: release_url_for(Some(&target_version)),
                checked_at: prev_snapshot.checked_at,
                error: Some(msg.clone()),
            },
        );
        return Err(msg);
    }

    publish_snapshot(
        app,
        AppUpdateSnapshot {
            current_version: current_app_version().to_string(),
            install_mode: mode,
            status: AppUpdateStatus::Installing,
            latest_version: Some(target_version.clone()),
            notes: target_notes.clone(),
            pub_date: target_date.clone(),
            release_url: release_url_for(Some(&target_version)),
            checked_at: prev_snapshot.checked_at,
            error: None,
        },
    );

    crate::cleanup_on_exit(app);

    if let Err(err) = update.install(&bytes) {
        let msg = format_update_error(&err);
        publish_snapshot(
            app,
            AppUpdateSnapshot {
                current_version: current_app_version().to_string(),
                install_mode: mode,
                status: AppUpdateStatus::Error,
                latest_version: Some(target_version.clone()),
                notes: target_notes,
                pub_date: target_date,
                release_url: release_url_for(Some(&target_version)),
                checked_at: prev_snapshot.checked_at,
                error: Some(msg.clone()),
            },
        );
        return Err(msg);
    }

    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(name: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("deck-pane-updater-{name}-{unique}"));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn detect_install_mode_distinguishes_installed_from_portable() {
        let installed_dir = make_temp_dir("installed");
        fs::write(installed_dir.join("uninstall.exe"), b"stub").expect("write uninstaller");
        assert_eq!(
            detect_install_mode(&installed_dir),
            AppInstallMode::Installed
        );
        let _ = fs::remove_dir_all(&installed_dir);

        let portable_readme_dir = make_temp_dir("portable-readme");
        fs::write(portable_readme_dir.join("uninstall.exe"), b"stub").expect("write stub");
        fs::write(portable_readme_dir.join("PORTABLE-README.txt"), b"portable")
            .expect("write portable marker");
        assert_eq!(
            detect_install_mode(&portable_readme_dir),
            AppInstallMode::Portable
        );
        let _ = fs::remove_dir_all(&portable_readme_dir);

        let portable_data_dir = make_temp_dir("portable-data");
        fs::write(portable_data_dir.join("uninstall.exe"), b"stub").expect("write stub");
        fs::create_dir_all(portable_data_dir.join("data")).expect("mkdir data");
        assert_eq!(
            detect_install_mode(&portable_data_dir),
            AppInstallMode::Portable
        );
        let _ = fs::remove_dir_all(&portable_data_dir);

        let dev_dir = make_temp_dir("dev-empty");
        assert_eq!(detect_install_mode(&dev_dir), AppInstallMode::Portable);
        let _ = fs::remove_dir_all(&dev_dir);
    }

    #[test]
    fn ttl_cooldown_respects_24_hour_window() {
        let now = 1_700_000_000_i64;
        assert!(should_auto_check_with_ttl(
            None,
            now,
            APP_UPDATE_CHECK_TTL_SECS
        ));

        let fresh = PersistedUpdateCache {
            checked_at: now - 3600,
            status: AppUpdateStatus::UpToDate,
            latest_version: None,
            notes: None,
            pub_date: None,
            error: None,
        };
        assert!(!should_auto_check_with_ttl(
            Some(&fresh),
            now,
            APP_UPDATE_CHECK_TTL_SECS
        ));

        let expired = PersistedUpdateCache {
            checked_at: now - APP_UPDATE_CHECK_TTL_SECS,
            status: AppUpdateStatus::UpToDate,
            latest_version: None,
            notes: None,
            pub_date: None,
            error: None,
        };
        assert!(should_auto_check_with_ttl(
            Some(&expired),
            now,
            APP_UPDATE_CHECK_TTL_SECS
        ));

        let clock_skew = PersistedUpdateCache {
            checked_at: now + 600,
            status: AppUpdateStatus::UpToDate,
            latest_version: None,
            notes: None,
            pub_date: None,
            error: None,
        };
        assert!(should_auto_check_with_ttl(
            Some(&clock_skew),
            now,
            APP_UPDATE_CHECK_TTL_SECS
        ));
    }

    #[test]
    fn persisted_cache_roundtrip_and_clears_stale_available_version() {
        let cache_dir = make_temp_dir("cache-roundtrip");
        let snapshot = AppUpdateSnapshot {
            current_version: "1.2.0".to_string(),
            install_mode: AppInstallMode::Installed,
            status: AppUpdateStatus::Available,
            latest_version: Some("1.3.0".to_string()),
            notes: Some("- 修复若干稳定性问题".to_string()),
            pub_date: Some("2026-12-16T00:00:00Z".to_string()),
            release_url: release_url_for(Some("1.3.0")),
            checked_at: Some(1_700_000_123),
            error: None,
        };
        save_persisted_cache(&cache_dir, &snapshot).expect("save cache");
        let loaded = load_persisted_cache(&cache_dir).expect("load cache");
        assert_eq!(loaded.latest_version.as_deref(), Some("1.3.0"));
        assert_eq!(loaded.status, AppUpdateStatus::Available);

        // 旧版本下缓存保持 Available
        let older = snapshot_from_cache("1.2.0", AppInstallMode::Installed, Some(loaded.clone()));
        assert_eq!(older.status, AppUpdateStatus::Available);
        assert_eq!(older.latest_version.as_deref(), Some("1.3.0"));
        assert_eq!(
            older.release_url,
            "https://github.com/lylyuanliang/deck-pane/releases/tag/v1.3.0"
        );

        // 当用户已完成更新到 1.3.0 时，缓存的 Available("1.3.0") 自动降级为 UpToDate
        let upgraded = snapshot_from_cache("1.3.0", AppInstallMode::Installed, Some(loaded));
        assert_eq!(upgraded.status, AppUpdateStatus::UpToDate);
        assert_eq!(upgraded.latest_version, None);
        assert_eq!(
            upgraded.release_url,
            "https://github.com/lylyuanliang/deck-pane/releases/latest"
        );

        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[test]
    fn compute_percent_handles_bounds_and_unknown_total() {
        assert_eq!(compute_percent(100, None), None);
        assert_eq!(compute_percent(100, Some(0)), None);
        assert_eq!(compute_percent(50, Some(200)), Some(25));
        assert_eq!(compute_percent(250, Some(200)), Some(100));
    }

    #[test]
    fn dock_settings_defaults_updater_fields_when_absent_from_json() {
        let parsed: crate::commands::DockSettingsData =
            serde_json::from_str("{}").expect("deserialize legacy empty settings");
        assert!(parsed.auto_check_updates);
        assert_eq!(parsed.ignored_app_version, None);
    }

    #[test]
    fn auto_check_backoff_retries_then_returns_to_hourly_poll() {
        let (delay1, f1) = next_auto_check_delay_secs(AutoCheckOutcome::Failed, 0);
        assert_eq!(delay1, 120);
        assert_eq!(f1, 1);

        let (delay2, f2) = next_auto_check_delay_secs(AutoCheckOutcome::Failed, f1);
        assert_eq!(delay2, 600);
        assert_eq!(f2, 2);

        let (delay3, f3) = next_auto_check_delay_secs(AutoCheckOutcome::Failed, f2);
        assert_eq!(delay3, AUTO_UPDATE_POLL_INTERVAL_SECS);
        assert_eq!(f3, 3);

        let (ok_delay, ok_f) = next_auto_check_delay_secs(AutoCheckOutcome::Success, f3);
        assert_eq!(ok_delay, AUTO_UPDATE_POLL_INTERVAL_SECS);
        assert_eq!(ok_f, 0);

        let (skip_delay, skip_f) = next_auto_check_delay_secs(AutoCheckOutcome::Skipped, 2);
        assert_eq!(skip_delay, AUTO_UPDATE_POLL_INTERVAL_SECS);
        assert_eq!(skip_f, 0);
    }

    #[test]
    fn resolve_tray_update_label_respects_status_and_ignored_version() {
        let available = AppUpdateSnapshot {
            current_version: "2.3.0".to_string(),
            install_mode: AppInstallMode::Installed,
            status: AppUpdateStatus::Available,
            latest_version: Some("2.4.0".to_string()),
            notes: None,
            pub_date: None,
            release_url: release_url_for(Some("2.4.0")),
            checked_at: Some(1_700_000_000),
            error: None,
        };
        assert_eq!(
            resolve_tray_update_label(&available, None).as_deref(),
            Some("发现新版本 v2.4.0…")
        );
        assert_eq!(resolve_tray_update_label(&available, Some("2.4.0")), None);
        assert_eq!(
            resolve_tray_update_label(&available, Some("2.3.9")).as_deref(),
            Some("发现新版本 v2.4.0…")
        );

        let mut up_to_date = available.clone();
        up_to_date.status = AppUpdateStatus::UpToDate;
        up_to_date.latest_version = None;
        assert_eq!(resolve_tray_update_label(&up_to_date, None), None);
    }
}
