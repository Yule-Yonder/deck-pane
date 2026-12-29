use super::*;

/// 本地 DETAIL.md 最大读取体积（与远端拉取上限保持一致）
const MAX_LOCAL_DETAIL_BYTES: u64 = 256 * 1024;

/// 简易 UTF-8 百分号解码（用于解析 `tdplugin://` URL 路径中的插件 ID 与文件名）
fn percent_decode_utf8(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok()?;
            let val = u8::from_str_radix(hex, 16).ok()?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// 解析 `tdplugin://localhost/<plugin_id>/<relative_path>` 请求路径
///
/// 严格只接受 `<plugin_id>/icon.png` 或 `<plugin_id>/screenshots/<raster>`；
/// 任何空段、`..`、反斜杠、非位图扩展名在读盘前即被拦截。
pub fn parse_tdplugin_request_path(raw_path: &str) -> Option<(String, String)> {
    let trimmed = raw_path.trim_start_matches('/');
    let (raw_id, raw_rel) = trimmed.split_once('/')?;
    let plugin_id = percent_decode_utf8(raw_id)?;
    let relative = percent_decode_utf8(raw_rel)?;
    crate::plugins::market::validate_plugin_id(&plugin_id).ok()?;
    if relative.contains('\\') || relative.contains("..") {
        return None;
    }
    if !crate::plugins::loader::is_allowed_plugin_asset_relpath(&relative) {
        return None;
    }
    Some((plugin_id, relative))
}

/// `tdplugin` 自定义只读协议：从已加载插件目录安全返回 `icon.png` 或 `screenshots/*` 位图
///
/// 安全边界：仅按 `plugin_id` 在 `AppState.plugins` 中反查真实目录，绝不接受客户端传入任意磁盘路径；
/// 再经 `loader::resolve_plugin_asset` 做规范路径与符号链接防逃逸校验。
pub fn respond_plugin_asset_protocol<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{Response, StatusCode};

    let plain = |status: StatusCode, body: &'static [u8]| {
        Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8")
            .body(body.to_vec())
            .unwrap_or_else(|_| Response::new(Vec::new()))
    };

    let Some((plugin_id, relative)) = parse_tdplugin_request_path(request.uri().path()) else {
        return plain(StatusCode::BAD_REQUEST, b"invalid plugin asset path");
    };
    let Some(state) = app.try_state::<AppState>() else {
        return plain(StatusCode::NOT_FOUND, b"state unavailable");
    };
    let plugin_dir = match state.plugins.lock() {
        Ok(guard) => guard
            .iter()
            .find(|item| item.manifest.id == plugin_id)
            .map(|item| PathBuf::from(&item.plugin_dir)),
        Err(_) => return plain(StatusCode::INTERNAL_SERVER_ERROR, b"state lock error"),
    };
    let Some(plugin_dir) = plugin_dir else {
        return plain(StatusCode::NOT_FOUND, b"plugin not found");
    };
    let Some(asset_path) = crate::plugins::loader::resolve_plugin_asset(&plugin_dir, &relative)
    else {
        return plain(StatusCode::FORBIDDEN, b"asset path rejected");
    };
    let Ok(bytes) = fs::read(&asset_path) else {
        return plain(StatusCode::NOT_FOUND, b"asset not found");
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(
            "Content-Type",
            crate::plugins::loader::plugin_asset_content_type(&relative),
        )
        .header("Cache-Control", "public, max-age=3600")
        .header("Cross-Origin-Resource-Policy", "cross-origin")
        .body(bytes)
        .unwrap_or_else(|_| plain(StatusCode::NOT_FOUND, b"asset not found"))
}

/// 从指定插件目录安全读取 `DETAIL.md`（带体积上限与 UTF-8 校验）
pub fn read_local_detail_from_dir(
    plugin_dir: &Path,
) -> Result<String, crate::plugins::market::MarketError> {
    use crate::plugins::market::MarketError;
    let Some(detail_path) = crate::plugins::loader::resolve_plugin_asset(plugin_dir, "DETAIL.md")
    else {
        return Err(MarketError::new_public(
            "E_NOT_FOUND",
            "该插件没有提供说明文件",
            None,
        ));
    };
    let meta = fs::metadata(&detail_path).map_err(|err| {
        MarketError::new_public(
            "E_NOT_FOUND",
            "该插件没有提供说明文件",
            Some(err.to_string()),
        )
    })?;
    if !meta.is_file() {
        return Err(MarketError::new_public(
            "E_NOT_FOUND",
            "该插件没有提供说明文件",
            None,
        ));
    }
    if meta.len() > MAX_LOCAL_DETAIL_BYTES {
        return Err(MarketError::new_public(
            "E_IO",
            "本地说明文件过大",
            Some(format!("{} 字节", meta.len())),
        ));
    }
    fs::read_to_string(&detail_path).map_err(|err| {
        MarketError::new_public("E_IO", "读取本地说明文件失败", Some(err.to_string()))
    })
}

/// 读取已安装或本地调试插件目录内的 `DETAIL.md`（离线可用）
#[tauri::command]
pub fn plugin_local_detail(
    state: State<'_, AppState>,
    plugin_id: String,
) -> Result<String, crate::plugins::market::MarketError> {
    use crate::plugins::market::{validate_plugin_id, MarketError};
    validate_plugin_id(&plugin_id)?;
    let plugin_dir = match state.plugins.lock() {
        Ok(guard) => guard
            .iter()
            .find(|item| item.manifest.id == plugin_id)
            .map(|item| PathBuf::from(&item.plugin_dir)),
        Err(_) => return Err(MarketError::internal("插件状态锁已损坏".into())),
    };
    let Some(plugin_dir) = plugin_dir else {
        return Err(MarketError::new_public(
            "E_NOT_FOUND",
            "未找到对应已安装插件",
            Some(plugin_id),
        ));
    };
    read_local_detail_from_dir(&plugin_dir)
}

/// 拉取插件包内的 DETAIL.md（走 CDN，失败自动回退镜像）
#[tauri::command]
pub async fn plugin_market_detail(
    name: String,
    version: String,
) -> Result<String, crate::plugins::market::MarketError> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugins::market::fetch_detail(&name, &version)
    })
    .await
    .map_err(|err| {
        crate::plugins::market::MarketError::new_public(
            "E_IO",
            "读取插件说明失败",
            Some(err.to_string()),
        )
    })?
}
/// 当前应用版本（供前端判断插件兼容性与显示）
#[tauri::command]
pub fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// 获取应用更新当前状态快照（读取内存态或 24 小时磁盘缓存，不发网络请求）
#[tauri::command]
pub fn get_app_update_snapshot(app: AppHandle) -> crate::updater::AppUpdateSnapshot {
    crate::updater::get_app_update_snapshot(&app)
}

/// 主动检查应用更新（`force=true` 绕过 24 小时冷却直接请求 GitHub Releases `latest.json`）
#[tauri::command]
pub async fn check_app_update(
    app: AppHandle,
    force: Option<bool>,
) -> Result<crate::updater::AppUpdateSnapshot, String> {
    crate::updater::check_app_update(&app, force.unwrap_or(true)).await
}

/// 下载并校验签名后执行原地更新（仅限 NSIS 安装版；便携版直接拒绝并引导前往下载页）
#[tauri::command]
pub async fn download_and_install_app_update(app: AppHandle) -> Result<(), String> {
    crate::updater::download_and_install_app_update(&app).await
}
/// 拉取插件市场索引（24 小时缓存 + 网络失败降级到旧缓存）
///
/// 设计见 docs/superpowers/specs/2026-12-10-plugin-market-design.md §12 / §13
#[tauri::command]
pub async fn plugin_market_index(
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<crate::plugins::market::IndexPayload, crate::plugins::market::MarketError> {
    let cache_dir = state.paths.cache_dir.clone();
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        crate::plugins::market::load_index(
            &cache_dir,
            crate::plugins::market::DEFAULT_INDEX_URL,
            force,
        )
    })
    .await
    .map_err(|err| crate::plugins::market::MarketError::internal(err.to_string()))?
}

/// 安装插件（下载 → 校验 → 解包 → 原子落地），带进度事件与取消
///
/// `accept_permissions = true` 表示用户已确认新增权限，允许继续安装；
/// 否则新版本申请的权限超出已装版本时会以 `E_PERMISSIONS` 中止。
#[tauri::command]
pub async fn install_plugin(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    version: Option<String>,
    accept_permissions: Option<bool>,
) -> Result<crate::plugins::installer::InstallOutcome, crate::plugins::market::MarketError> {
    use crate::plugins::installer;
    use crate::plugins::market::{self, MarketError};

    let cache_dir = state.paths.cache_dir.clone();
    let install_dir = state.paths.plugin_install_dir();

    // 1) 拿索引（缓存优先）：不跟随 dist-tags，只用索引里钉死的版本
    let payload = {
        let cache_dir = cache_dir.clone();
        tauri::async_runtime::spawn_blocking(move || {
            market::load_index(&cache_dir, market::DEFAULT_INDEX_URL, false)
        })
        .await
        .map_err(|err| MarketError::internal(err.to_string()))??
    };

    let plugin = payload.index.find(&name).cloned().ok_or_else(|| {
        MarketError::new_public("E_NOT_FOUND", "索引里没有该插件", Some(name.clone()))
    })?;
    if plugin.yanked {
        return Err(MarketError::new_public(
            "E_NOT_FOUND",
            "该插件已下架",
            plugin.yanked_reason.clone(),
        ));
    }
    let chosen = plugin.resolve_version(version.as_deref())?.clone();

    // 权限升级守卫：新版本多要权限时必须先让用户确认（否则等于静默提权）
    if accept_permissions != Some(true) {
        let desired: Vec<String> = chosen.permissions.clone();
        let current: Vec<String> = match state.plugins.lock() {
            Ok(guard) => guard
                .iter()
                .find(|item| {
                    plugin
                        .plugin_id
                        .as_deref()
                        .map(|id| id == item.manifest.id)
                        .unwrap_or(false)
                })
                .map(|item| item.manifest.permissions.clone())
                .unwrap_or_default(),
            Err(_) => Vec::new(),
        };
        // 只在"已装过该插件"时才拦（首次安装由市场页展示权限清单）
        let installed = match state.plugins.lock() {
            Ok(guard) => guard.iter().any(|item| {
                plugin
                    .plugin_id
                    .as_deref()
                    .map(|id| id == item.manifest.id)
                    .unwrap_or(false)
            }),
            Err(_) => false,
        };
        if installed {
            let added = market::permission_escalation(&current, &desired);
            if !added.is_empty() {
                return Err(MarketError::new_public(
                    "E_PERMISSIONS",
                    "新版本申请了额外权限，需要你确认后才会安装",
                    Some(format!("新增权限：{}", added.join("、"))),
                ));
            }
        }
    }

    // 2) 登记取消标志（同一包并发安装直接拒绝）
    let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let mut guard = state
            .plugin_installs
            .lock()
            .map_err(|_| MarketError::internal("安装状态锁已损坏".into()))?;
        if guard.contains_key(&name) {
            return Err(MarketError::new_public(
                "E_LOCKED",
                "已有安装任务在进行",
                Some(name.clone()),
            ));
        }
        guard.insert(name.clone(), flag.clone());
    }

    // 3) 下载 + 落地（阻塞任务）
    let progress_app = app.clone();
    let progress_name = name.clone();
    let install_target = install_dir.clone();
    let install_result = tauri::async_runtime::spawn_blocking(move || {
        installer::install(
            &install_target,
            &cache_dir,
            &plugin,
            &chosen,
            Some(&flag),
            move |stage, received, total| {
                let percent = total
                    .map(|value| {
                        if value == 0 {
                            0.0
                        } else {
                            (received as f64 / value as f64 * 100.0).round()
                        }
                    })
                    .unwrap_or(0.0);
                let _ = progress_app.emit(
                    "plugin:install-progress",
                    serde_json::json!({
                        "name": progress_name,
                        "stage": stage,
                        "received": received,
                        "total": total,
                        "percent": percent,
                    }),
                );
            },
        )
    })
    .await
    .map_err(|err| MarketError::internal(err.to_string()))?;

    if let Ok(mut guard) = state.plugin_installs.lock() {
        guard.remove(&name);
    }

    let outcome = install_result?;

    // 4) typeId 全局唯一：装完立刻复查，冲突就回滚（两张卡抢同一个入口比装不上更糟）
    let reloaded = reload_plugins_state(&app, &state).unwrap_or_default();
    let mut conflicts: Vec<(String, String)> = Vec::new();
    if let Some(new_plugin) = reloaded
        .iter()
        .find(|item| item.manifest.id == outcome.plugin_id)
    {
        let others: Vec<(String, Vec<String>)> = reloaded
            .iter()
            .filter(|item| item.manifest.id != outcome.plugin_id)
            .map(|item| {
                (
                    item.manifest.id.clone(),
                    item.manifest
                        .contributes
                        .card_types
                        .iter()
                        .map(|card| card.type_id.clone())
                        .collect(),
                )
            })
            .collect();
        conflicts = installer::find_type_id_conflicts(&new_plugin.manifest, &others);
    }
    if !conflicts.is_empty() {
        let target = install_dir.join(&outcome.plugin_id);
        let _ = fs::remove_dir_all(&target);
        let _ = reload_plugins_state(&app, &state);
        let detail = conflicts
            .iter()
            .map(|(type_id, owner)| format!("{type_id} 已被 {owner} 占用"))
            .collect::<Vec<_>>()
            .join("；");
        return Err(MarketError::new_public(
            "E_MANIFEST",
            "插件声明的卡片类型与已安装插件冲突，已回滚",
            Some(detail),
        ));
    }

    // 5) 装完即启用（否则用户装完什么都没发生），并清掉"忽略此版本"记录，最后广播刷新
    if let Ok(mut settings) = load_settings_from_paths(&state.paths) {
        let mut dirty = settings
            .ignored_plugin_versions
            .remove(&outcome.plugin_id)
            .is_some();
        if !settings
            .enabled_plugins
            .iter()
            .any(|id| id == &outcome.plugin_id)
        {
            settings.enabled_plugins.push(outcome.plugin_id.clone());
            dirty = true;
        }
        if dirty && save_settings_to_paths(&state.paths, &settings).is_ok() {
            let _ = app.emit("state:settings-updated", &settings);
        }
    }
    let _ = app.emit(
        "plugin:plugins-changed",
        serde_json::json!({ "reason": "installed", "pluginId": outcome.plugin_id }),
    );
    Ok(outcome)
}

/// 取消进行中的安装
#[tauri::command]
pub fn cancel_plugin_install(
    state: State<'_, AppState>,
    name: String,
) -> Result<bool, crate::plugins::market::MarketError> {
    use crate::plugins::market::MarketError;
    let guard = state
        .plugin_installs
        .lock()
        .map_err(|_| MarketError::internal("安装状态锁已损坏".into()))?;
    match guard.get(&name) {
        Some(flag) => {
            flag.store(true, std::sync::atomic::Ordering::Relaxed);
            Ok(true)
        }
        None => Ok(false),
    }
}

/// 卸载结果：区分"真的删掉了"和"删不掉但原因不同"
///
/// - `removed`：用户目录里的副本已删除
/// - `bundled`：插件在**程序安装目录**里（随应用分发；老版本残留也会落到这里），只能禁用
/// - `core`：找不到目录，按内置核心插件处理
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallOutcome {
    pub removed: bool,
    pub kind: String,
    pub plugin_id: String,
    /// bundled 时给出实际路径，前端可以提示用户手动清理
    pub path: Option<String>,
}

/// 旧插件目录迁移结果
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginMigrationReport {
    pub moved: Vec<String>,
    pub skipped: Vec<String>,
    /// 顺带清理掉的旧内置插件残留（移到 plugin-backups，可手工恢复）
    pub pruned: Vec<String>,
    pub target_dir: String,
}

/// 把旧数据目录（%APPDATA%\deck-pane\plugins）里的插件搬到程序目录的 plugins。
///
/// 为什么需要：1.0.0 及以前市场装到数据目录，改成程序目录后老用户会"看不到插件"。
/// 幂等：目标已存在就跳过（不覆盖用户后来装的版本），源目录为空时直接返回。
#[tauri::command]
pub fn migrate_legacy_plugins(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<PluginMigrationReport, String> {
    let source = state.paths.legacy_plugins_dir.clone();
    let target_root = state.paths.plugins_dir.clone();

    if !source.exists() {
        return Ok(PluginMigrationReport {
            moved: Vec::new(),
            skipped: Vec::new(),
            pruned: Vec::new(),
            target_dir: target_root.to_string_lossy().to_string(),
        });
    }
    if !crate::storage::paths::DataPaths::dir_is_writable(&target_root) {
        return Err("程序目录不可写，插件仍保留在数据目录（功能不受影响）".to_string());
    }

    let outcome = crate::plugins::migration::migrate_plugin_dirs(&source, &target_root)?;
    // 顺手清一次旧内置插件残留（幂等；版本不同会保留）
    let pruned = crate::plugins::migration::prune_stale_bundled_copies(
        &target_root,
        &state.paths.bundled_plugins_dir,
        &state.paths.root.join("plugin-backups").join("stale-manual"),
    )
    .map(|outcome| outcome.moved)
    .unwrap_or_default();

    let _ = reload_plugins_state(&app, &state);
    let _ = app.emit("plugin:plugins-changed", ());
    Ok(PluginMigrationReport {
        moved: outcome.moved,
        skipped: outcome.skipped,
        pruned,
        target_dir: target_root.to_string_lossy().to_string(),
    })
}
/// 卸载插件：只删用户目录下的插件目录，不动卡片数据
#[tauri::command]
pub fn uninstall_plugin(
    app: AppHandle,
    state: State<'_, AppState>,
    plugin_id: String,
) -> Result<UninstallOutcome, crate::plugins::market::MarketError> {
    use crate::plugins::market::MarketError;

    crate::plugins::market::validate_plugin_id(&plugin_id)?;

    let bundled_target = state.paths.bundled_plugins_dir.join(&plugin_id);
    let program_target = state.paths.plugins_dir.join(&plugin_id);
    let legacy_target = state.paths.legacy_plugins_dir.join(&plugin_id);

    if bundled_target.exists() {
        // 随应用分发：安装包会重新铺，删了只能重装应用恢复
        return Ok(UninstallOutcome {
            removed: false,
            kind: "bundled".to_string(),
            plugin_id,
            path: Some(bundled_target.to_string_lossy().to_string()),
        });
    }

    // 用户装的可能在新位置（程序目录）或旧位置（数据目录），两处都认
    let target = if program_target.exists() {
        program_target
    } else if legacy_target.exists() {
        legacy_target
    } else {
        return Ok(UninstallOutcome {
            removed: false,
            kind: "core".to_string(),
            plugin_id,
            path: None,
        });
    };

    fs::remove_dir_all(&target).map_err(|err| {
        MarketError::new_public("E_IO", "删除插件目录失败", Some(err.to_string()))
    })?;

    if let Ok(mut settings) = load_settings_from_paths(&state.paths) {
        settings.enabled_plugins.retain(|id| id != &plugin_id);
        let _ = save_settings_to_paths(&state.paths, &settings);
    }
    let _ = reload_plugins_state(&app, &state);
    let _ = app.emit(
        "plugin:plugins-changed",
        serde_json::json!({ "reason": "uninstalled", "pluginId": plugin_id }),
    );

    Ok(UninstallOutcome {
        removed: true,
        kind: "removed".to_string(),
        plugin_id,
        path: None,
    })
}

/// 检查插件更新：只对比不安装
#[tauri::command]
pub async fn check_plugin_updates(
    state: State<'_, AppState>,
) -> Result<Vec<serde_json::Value>, crate::plugins::market::MarketError> {
    use crate::plugins::market::{self, MarketError};

    let cache_dir = state.paths.cache_dir.clone();
    let payload = tauri::async_runtime::spawn_blocking(move || {
        market::load_index(&cache_dir, market::DEFAULT_INDEX_URL, false)
    })
    .await
    .map_err(|err| MarketError::internal(err.to_string()))??;

    let installed: Vec<(String, String)> = match state.plugins.lock() {
        Ok(guard) => guard
            .iter()
            .map(|plugin| (plugin.manifest.id.clone(), plugin.manifest.version.clone()))
            .collect(),
        Err(_) => return Err(MarketError::internal("插件状态锁已损坏".into())),
    };

    // 用户点过"忽略此版本"的，不再提示（精确到版本号）
    let ignored = load_settings_from_paths(&state.paths)
        .map(|settings| settings.ignored_plugin_versions)
        .unwrap_or_default();

    let mut updates = Vec::new();
    for (plugin_id, current) in installed {
        let Some(entry) = payload
            .index
            .plugins
            .iter()
            .find(|item| item.plugin_id.as_deref() == Some(plugin_id.as_str()))
        else {
            continue;
        };
        let Some(latest) = entry.default_version.as_deref() else {
            continue;
        };
        // 只有索引里严格更新的版本才算更新（避免把"侧载了更高版本"误报成可更新）
        if crate::plugins::version::is_update(&current, latest)
            && !market::is_update_ignored(&ignored, &plugin_id, latest)
        {
            updates.push(serde_json::json!({
                "name": entry.name,
                "pluginId": plugin_id,
                "current": current,
                "latest": latest,
            }));
        }
    }
    Ok(updates)
}

#[cfg(test)]
mod plugin_asset_tests {
    use super::*;

    #[test]
    fn parses_valid_tdplugin_paths_and_rejects_traversal() {
        assert_eq!(
            parse_tdplugin_request_path("/builtin.clipboard/icon.png"),
            Some(("builtin.clipboard".to_string(), "icon.png".to_string()))
        );
        assert_eq!(
            parse_tdplugin_request_path("/custom.demo_card/screenshots/card.png"),
            Some((
                "custom.demo_card".to_string(),
                "screenshots/card.png".to_string()
            ))
        );
        assert_eq!(
            parse_tdplugin_request_path("/custom.demo/screenshots/a%20b.webp"),
            Some((
                "custom.demo".to_string(),
                "screenshots/a b.webp".to_string()
            ))
        );
        for bad in [
            "/",
            "/../etc/icon.png",
            "/demo/manifest.json",
            "/demo/screenshots/evil.svg",
            "/demo/screenshots/sub/a.png",
            "/demo/screenshots/%2e%2e/secret.png",
            "/demo/screenshots\\a.png",
        ] {
            assert!(parse_tdplugin_request_path(bad).is_none(), "{bad} 应被拒绝");
        }
    }

    #[test]
    fn reads_local_detail_with_missing_and_size_guards() {
        let dir = std::env::temp_dir().join(format!(
            "td-local-detail-{}",
            std::process::id() as u64 * 3571
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let missing = read_local_detail_from_dir(&dir).expect_err("缺失应报错");
        assert_eq!(missing.code, "E_NOT_FOUND");

        fs::write(dir.join("DETAIL.md"), "# 标题\n\n内容").unwrap();
        let text = read_local_detail_from_dir(&dir).expect("应能读取");
        assert_eq!(text, "# 标题\n\n内容");

        let oversized = vec![b'a'; (MAX_LOCAL_DETAIL_BYTES as usize) + 1];
        fs::write(dir.join("DETAIL.md"), oversized).unwrap();
        let err = read_local_detail_from_dir(&dir).expect_err("超限应拒绝");
        assert_eq!(err.code, "E_IO");

        fs::remove_dir_all(&dir).ok();
    }
}
