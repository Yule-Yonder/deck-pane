//! 工作区是独立的插件贡献。沙箱入口不依赖卡片类型，也不允许借用别的插件的声明。
use super::installer::MAX_FILE_BYTES;
use super::loader::{resolve_plugin_asset, LoadedPlugin};
use super::manifest::{validate_asset_path, PluginManifest};
use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::path::Path;

pub(super) fn has_native_layout(manifest: &PluginManifest) -> bool {
    manifest
        .contributes
        .workspace_layouts
        .iter()
        .any(|layout| layout.rendering == "native")
}

/// 允许工作区布局或插件接管的既有非敏感卡片类型白名单（严禁接管 vault / mail 等安全/私密核心卡）
const ALLOWED_REPLACES: &[&str] = &["desktop-organizer"];

pub(super) fn validate_layouts(manifest: &PluginManifest) -> Result<(), String> {
    let mut ids = HashSet::new();
    for layout in &manifest.contributes.workspace_layouts {
        let id = layout.layout_id.as_str();
        if id.is_empty() || id.trim() != id || id.chars().any(char::is_control) || !ids.insert(id) {
            return Err(format!("工作区 layoutId 为空、非法或重复: {id}"));
        }
        if layout.api_version != 1 {
            return Err(format!("布局 {id} 仅支持 apiVersion 1"));
        }
        match layout.rendering.as_str() {
            "native" if manifest.id.starts_with("builtin.") && id.starts_with("builtin.") => {}
            "native" => return Err(format!("第三方插件不能声明 native 工作区布局 {id}")),
            "sandbox" => {
                if manifest.id.trim().is_empty()
                    || manifest.id.chars().any(char::is_control)
                    || id.starts_with("builtin.")
                    || manifest.id.starts_with("builtin.")
                {
                    return Err(format!("沙箱布局 {id} 的插件或布局标识非法或使用内置前缀"));
                }
                let entry = layout.entry.as_deref().unwrap_or_default();
                validate_asset_path("entry", entry)?;
                if entry.trim() != entry
                    || entry.contains(':')
                    || entry.chars().any(char::is_control)
                    || entry
                        .split(['/', '\\'])
                        .any(|part| part.is_empty() || part == ".")
                    || !matches!(
                        Path::new(entry).extension().and_then(|e| e.to_str()),
                        Some("html" | "htm")
                    )
                {
                    return Err(format!("布局 {id} 的 entry 必须是插件内的相对 HTML 路径"));
                }
                if manifest.contributes.card_types.iter().any(|card| {
                    card.entry == entry && card.rendering.as_deref() == Some("declarative")
                }) {
                    return Err(format!("布局 {id} 不能复用声明式卡片入口"));
                }
            }
            _ => return Err(format!("布局 {id} 的 rendering 非法: {}", layout.rendering)),
        }
        if let Some(default_variant) = &layout.default_variant {
            if !layout.variants.is_empty()
                && !layout.variants.iter().any(|v| v.id == *default_variant)
            {
                return Err(format!(
                    "布局 {id} 的 defaultVariant 不在 variants 中: {default_variant}"
                ));
            }
        }
        let mut seen_replaces = HashSet::new();
        for target in &layout.replaces {
            if target.is_empty()
                || target.trim() != target
                || !seen_replaces.insert(target.as_str())
                || !ALLOWED_REPLACES.contains(&target.as_str())
            {
                return Err(format!("布局 {id} 不允许取代卡片类型: {target}"));
            }
        }
    }
    for theme in &manifest.contributes.themes {
        if let Some(layout) = theme.workspace.as_ref().and_then(|w| w.layout.as_ref()) {
            if !ids.contains(layout.layout_id.as_str()) {
                return Err(format!(
                    "主题 {} 引用了本插件未声明的工作区布局 {}",
                    theme.id, layout.layout_id
                ));
            }
        }
    }
    Ok(())
}

pub(super) fn read_entry(plugin: &LoadedPlugin, entry: &str) -> Result<String, String> {
    if !plugin
        .manifest
        .contributes
        .workspace_layouts
        .iter()
        .any(|layout| {
            layout.rendering == "sandbox"
                && layout.api_version == 1
                && layout.entry.as_deref() == Some(entry)
        })
    {
        return Err(format!(
            "插件 {} 未声明入口文件: {entry}",
            plugin.manifest.id
        ));
    }
    let path = resolve_plugin_asset(Path::new(&plugin.plugin_dir), entry)
        .filter(|path| path.is_file())
        .ok_or("非法工作区入口路径")?;
    // 手工安装的插件未经过市场解包，读取时执行同样的单文件上限。
    let mut html = String::new();
    File::open(path)
        .map(|file| file.take(MAX_FILE_BYTES + 1))
        .and_then(|mut file| file.read_to_string(&mut html))
        .map_err(|err| format!("读取工作区入口失败: {err}"))?;
    if html.len() as u64 > MAX_FILE_BYTES || html.trim().is_empty() {
        return Err("工作区入口为空或超过单文件大小上限".into());
    }
    Ok(html)
}

#[cfg(test)]
mod tests {
    use crate::plugins::loader::{read_plugin_entry_from_plugins, scan_plugin_dirs_with_sources};
    use crate::plugins::manifest::parse_and_validate_manifest;
    use serde_json::{json, Value};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn sample() -> Value {
        json!({
            "apiVersion":"1.0", "id":"sample.layout", "name":"测试", "version":"1.0.0",
            "permissions":["workspace.read"],
            "contributes": {
                "workspaceLayouts":[{"layoutId":"sample.stage", "name":"舞台",
                    "apiVersion":1, "rendering":"sandbox", "entry":"views/stage.html"}],
                "themes":[{"id":"sample", "name":"主题","tokens":"themes/a.json","css":"themes/a.css",
                    "workspace":{"layout":{"layoutId":"sample.stage"}}}]
            }
        })
    }

    #[test]
    fn validates_layout_api_identity_and_entry() {
        let mut data = sample();
        parse_and_validate_manifest(&data.to_string()).unwrap();
        let invalid = [
            ("apiVersion", json!(0)),
            ("apiVersion", json!(2)),
            ("rendering", json!("native")),
            ("layoutId", json!("builtin.fake")),
            ("entry", Value::Null),
            ("entry", json!("")),
            ("entry", json!("../x.html")),
            ("entry", json!("d:\\entry.html")),
            ("entry", json!("\\abs.html")),
            ("entry", json!("folder\\..\\x.html")),
            ("entry", json!("script.js")),
            ("entry", json!("https://example.com/layout.html")),
        ];
        for (field, value) in invalid {
            let mut item = sample();
            item["contributes"]["workspaceLayouts"][0][field] = value;
            assert!(
                parse_and_validate_manifest(&item.to_string()).is_err(),
                "{item}"
            );
        }
        data["contributes"]["themes"][0]["workspace"]["layout"]["layoutId"] =
            json!("foreign.layout");
        assert!(parse_and_validate_manifest(&data.to_string()).is_err());
        let mut ok_replaces = sample();
        ok_replaces["contributes"]["workspaceLayouts"][0]["replaces"] =
            json!(["desktop-organizer"]);
        parse_and_validate_manifest(&ok_replaces.to_string()).unwrap();
        for bad in [
            json!(["vault"]),
            json!(["mail"]),
            json!(["unknown"]),
            json!(["desktop-organizer", "desktop-organizer"]),
            json!([""]),
        ] {
            let mut item = sample();
            item["contributes"]["workspaceLayouts"][0]["replaces"] = bad;
            assert!(
                parse_and_validate_manifest(&item.to_string()).is_err(),
                "{item}"
            );
        }
        let mut data = sample();
        let layouts = data["contributes"]["workspaceLayouts"]
            .as_array_mut()
            .unwrap();
        layouts.push(layouts[0].clone());
        assert!(parse_and_validate_manifest(&data.to_string()).is_err());
    }

    #[test]
    fn sandbox_entry_needs_no_card_and_native_requires_builtin_source() {
        let id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("deck-pane-layout-{id}"));
        let dir = root.join("sample");
        fs::create_dir_all(dir.join("views")).unwrap();
        fs::write(dir.join("manifest.json"), sample().to_string()).unwrap();
        fs::write(dir.join("views/stage.html"), "<script>1</script>").unwrap();
        let plugins = scan_plugin_dirs_with_sources(&[(root.clone(), "user")]);
        let read = |entry| read_plugin_entry_from_plugins(&plugins, "sample.layout", entry);
        assert_eq!(read("views/stage.html").unwrap(), "<script>1</script>");
        assert!(read("manifest.json").is_err());
        assert!(read("../views/stage.html").is_err());
        fs::remove_file(dir.join("views/stage.html")).unwrap();
        assert!(read("views/stage.html").is_err());
        let mut data = sample();
        data["id"] = json!("builtin.fake");
        data["contributes"]["workspaceLayouts"][0] =
            json!({"name":"伪装","layoutId":"builtin.fake","rendering":"native"});
        data["contributes"]["themes"] = json!([]);
        fs::write(dir.join("manifest.json"), data.to_string()).unwrap();
        assert!(scan_plugin_dirs_with_sources(&[(root.clone(), "user")]).is_empty());
        assert_eq!(
            scan_plugin_dirs_with_sources(&[(root.clone(), "builtin")]).len(),
            1
        );
        fs::remove_dir_all(root).unwrap();
    }
}
