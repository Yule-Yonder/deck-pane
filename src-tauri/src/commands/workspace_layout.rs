//! 沙箱布局配置按插件和布局隔离，独立于卡片、布局历史和云同步。
use super::{AppState, State};
use crate::plugins::loader::LoadedPlugin;
use crate::storage::{atomic_json::atomic_write_with_snapshots, paths::DataPaths};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_CONFIG_BYTES: usize = 1024 * 1024;
// 原子写盘使用同名临时文件，检查旧值和替换必须在同一临界区完成。
static CONFIG_LOCK: Mutex<()> = Mutex::new(());

fn config_path(
    paths: &DataPaths,
    plugins: &[LoadedPlugin],
    plugin_id: &str,
    layout_id: &str,
) -> Result<PathBuf, String> {
    let declared = plugins.iter().any(|plugin| {
        plugin.manifest.id == plugin_id
            && plugin
                .manifest
                .contributes
                .workspace_layouts
                .iter()
                .any(|layout| {
                    layout.layout_id == layout_id
                        && layout.rendering == "sandbox"
                        && layout.api_version == 1
                })
    });
    if !declared {
        return Err("插件未声明该沙箱工作区布局".into());
    }
    // 清单禁止标识中包含控制字符。文件名只使用摘要，避免拼接外部路径和大小写冲突。
    let digest = Sha256::digest(format!("{plugin_id}\0{layout_id}").as_bytes());
    Ok(paths.config_dir.join(format!("workspace-{digest:x}.json")))
}

fn validate_config(config: &Value) -> Result<(), String> {
    if !config.is_object() {
        return Err("工作区配置必须为 JSON 对象".into());
    }
    Ok(())
}

fn is_regular_file(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => Ok(true),
        Ok(_) => Err("工作区配置路径不是普通文件".into()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(false),
        Err(err) => Err(format!("检查工作区配置失败: {err}")),
    }
}

fn read_config(path: &Path) -> Result<Value, String> {
    if !is_regular_file(path)? {
        return Ok(serde_json::json!({}));
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map(|file| file.take(MAX_CONFIG_BYTES as u64 + 1))
        .and_then(|mut file| file.read_to_end(&mut bytes))
        .map_err(|err| format!("读取工作区配置失败: {err}"))?;
    if bytes.len() > MAX_CONFIG_BYTES {
        return Err("工作区配置超过 1 MiB".into());
    }
    let config = serde_json::from_slice(&bytes).map_err(|err| format!("工作区配置损坏: {err}"))?;
    validate_config(&config)?;
    Ok(config)
}

fn save_config(paths: &DataPaths, path: &Path, config: &Value) -> Result<(), String> {
    validate_config(config)?;
    let encoded =
        serde_json::to_string(config).map_err(|err| format!("工作区配置序列化失败: {err}"))?;
    if encoded.len() > MAX_CONFIG_BYTES {
        return Err("工作区配置超过 1 MiB".into());
    }
    // 旧值损坏、超限或不可读时保留原文件，避免用空白默认值覆盖用户数据。
    read_config(path)?;
    is_regular_file(&path.with_extension("json.tmp"))?;
    atomic_write_with_snapshots(path, &paths.snapshots_dir, &encoded, 5)
        .map_err(|err| format!("保存工作区配置失败: {err}"))
}

fn layout_path(state: &AppState, plugin_id: &str, layout_id: &str) -> Result<PathBuf, String> {
    let plugins = state.plugins.lock().map_err(|_| "插件状态锁已损坏")?;
    config_path(&state.paths, &plugins, plugin_id, layout_id)
}

#[tauri::command]
pub fn read_workspace_layout_config(
    plugin_id: String,
    layout_id: String,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let path = layout_path(&state, &plugin_id, &layout_id)?;
    let _guard = CONFIG_LOCK.lock().map_err(|_| "工作区配置锁已损坏")?;
    read_config(&path)
}

#[tauri::command]
pub fn save_workspace_layout_config(
    plugin_id: String,
    layout_id: String,
    config: Value,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let path = layout_path(&state, &plugin_id, &layout_id)?;
    let _guard = CONFIG_LOCK.lock().map_err(|_| "工作区配置锁已损坏")?;
    save_config(&state.paths, &path, &config)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugins::loader::scan_plugins;
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn isolates_layouts_and_preserves_invalid_files() {
        let id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("deckpane-config-{id}"));
        fs::create_dir_all(&root).unwrap();
        let paths = DataPaths::resolve(Some(&root), &root);
        for name in ["sample.one", "sample.two"] {
            let dir = paths.plugins_dir.join(name);
            fs::create_dir_all(&dir).unwrap();
            let layout = |id| json!({"name":"测试", "layoutId":id, "rendering":"sandbox","entry":"stage.html"});
            let manifest = json!({"apiVersion":"1.0","id":name,"name":"示例","version":"1.0.0",
                "contributes":{"workspaceLayouts":[layout("stage"),layout("extra")]}});
            fs::write(dir.join("manifest.json"), manifest.to_string()).unwrap();
        }
        let plugins = scan_plugins(&paths.plugins_dir);
        let locate = |plugin, layout| config_path(&paths, &plugins, plugin, layout);
        let path = locate("sample.one", "stage").unwrap();
        assert!(locate("invalid", "stage").is_err());
        assert!(locate("sample.one", "../../cards").is_err());
        let data = json!({"orbit":{"pins":["a","b"],"active":4}});
        assert_eq!(read_config(&path).unwrap(), json!({}));
        save_config(&paths, &path, &data).unwrap();
        assert_eq!(read_config(&path).unwrap(), data);
        for other in [locate("sample.two", "stage"), locate("sample.one", "extra")] {
            assert_eq!(read_config(&other.unwrap()).unwrap(), json!({}));
        }
        for bad in [
            json!([]),
            Value::Null,
            json!({"x":"a".repeat(MAX_CONFIG_BYTES)}),
        ] {
            assert!(save_config(&paths, &path, &bad).is_err());
            assert_eq!(read_config(&path).unwrap(), data);
        }
        save_config(&paths, &path, &json!({"new":true})).unwrap();
        assert_eq!(read_config(&path).unwrap(), json!({"new":true}));
        assert_eq!(fs::read_dir(&paths.snapshots_dir).unwrap().count(), 1);
        for raw in [
            "{".to_string(),
            "[]".to_string(),
            " ".repeat(MAX_CONFIG_BYTES + 1),
        ] {
            fs::write(&path, &raw).unwrap();
            assert!(read_config(&path).is_err());
            assert!(save_config(&paths, &path, &data).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), raw);
        }
        fs::remove_dir_all(root).unwrap();
    }
}
