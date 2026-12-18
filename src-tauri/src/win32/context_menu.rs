// Windows 原生 Shell 文件/目录右键菜单模块（双层极速架构：<5ms 原生精简菜单 + 按需展开完整 IContextMenu 经典扩展菜单）
use serde::Deserialize;
use serde::Serialize;
use std::path::Path;
use std::path::PathBuf;

/// 原生右键菜单调用结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeContextMenuResult {
    /// 用户是否点击并执行了菜单中的某项命令（false 表示取消关闭）
    pub invoked: bool,
}

/// 本地文件/目录重命名结果
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameLocalPathResult {
    pub old_path: String,
    pub new_path: String,
    pub new_name: String,
}

/// 主题化极速右键菜单支持的原生系统动作
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ContextMenuAction {
    Open,
    OpenWith,
    RunAsAdmin,
    OpenTerminal,
    RevealInExplorer,
    Cut,
    Copy,
    CopyPath,
    CopyName,
    Duplicate,
    CompressZip,
    Delete,
    Properties,
}

/// 校验并规范化用于弹出原生右键菜单的本地文件、目录或 Windows Shell 系统应用路径
pub fn normalize_context_menu_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("目标路径不能为空".to_string());
    }

    // 放行严格校验通过的 Windows Shell 系统虚拟项（如回收站 shell:::{645FF040-...}），归一化为 SHParseDisplayName 原生格式 ::{CLSID}
    if let Some(clsid) = crate::win32::shell_ops::extract_shell_clsid(trimmed) {
        return Ok(PathBuf::from(format!("::{clsid}")));
    }

    let lower = trimmed.to_ascii_lowercase();
    for scheme in ["http://", "https://", "mailto:", "file://", "ms-"] {
        if lower.starts_with(scheme) {
            return Err("仅支持本地文件或目录弹出系统右键菜单".to_string());
        }
    }

    // 去除部分旧版 Shell 扩展不识别的 \\?\ 盘符前缀，并统一反斜杠分隔符（SHParseDisplayName 要求）
    let stripped = trimmed
        .strip_prefix(r"\\?\")
        .filter(|rest| {
            let bytes = rest.as_bytes();
            bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
        })
        .unwrap_or(trimmed);

    #[cfg(windows)]
    let normalized = stripped.replace('/', "\\");
    #[cfg(not(windows))]
    let normalized = stripped.to_string();

    let path = PathBuf::from(&normalized);
    // 使用 symlink_metadata 仅查询节点本身元数据，避免对符号链接/云盘占位符穿透解析造成卡顿
    if std::fs::symlink_metadata(&path).is_err() {
        return Err(format!("目标文件或目录不存在: {normalized}"));
    }
    Ok(path)
}

/// 构造 QueryContextMenu 的查询标志（按住 Shift 时附加扩展动词）
pub fn build_query_context_menu_flags(extended: bool) -> u32 {
    // CMF_NORMAL = 0x0000_0000, CMF_EXPLORE = 0x0000_0004, CMF_EXTENDEDVERBS = 0x0000_0100
    const CMF_NORMAL_VAL: u32 = 0x0000_0000;
    const CMF_EXPLORE_VAL: u32 = 0x0000_0004;
    const CMF_EXTENDEDVERBS_VAL: u32 = 0x0000_0100;

    let mut flags = CMF_NORMAL_VAL | CMF_EXPLORE_VAL;
    if extended {
        flags |= CMF_EXTENDEDVERBS_VAL;
    }
    flags
}

/// 判断目标文件是否支持「以管理员身份运行」菜单项
pub fn supports_run_as_admin(path: &Path, is_dir: bool) -> bool {
    if is_dir {
        return false;
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase());
    matches!(
        ext.as_deref(),
        Some("exe" | "bat" | "cmd" | "ps1" | "msi" | "lnk")
    )
}

/// 在应用启动阶段后台预热常驻 STA 线程与 Shell COM 基础设施，消除首次右键冷启动延迟
#[cfg(windows)]
pub fn warmup_context_menu_worker() {
    win_impl::warmup();
}

/// 非 Windows 平台预热占位实现
#[cfg(not(windows))]
pub fn warmup_context_menu_worker() {}

/// 在当前光标位置弹出指定本地文件或目录的 Windows 原生 Shell 右键菜单（默认 <5ms 精简原生菜单，Shift+右键或点「显示更多选项」展开完整经典菜单）
#[cfg(windows)]
pub async fn show_native_context_menu_async(
    raw_path: &str,
    extended: bool,
) -> Result<NativeContextMenuResult, String> {
    let path = normalize_context_menu_path(raw_path)?;
    win_impl::dispatch_menu_request_async(path, extended).await
}

/// 非 Windows 平台异步占位实现
#[cfg(not(windows))]
pub async fn show_native_context_menu_async(
    raw_path: &str,
    _extended: bool,
) -> Result<NativeContextMenuResult, String> {
    let _ = normalize_context_menu_path(raw_path)?;
    Ok(NativeContextMenuResult { invoked: false })
}

/// 校验 Windows 合法单级文件名（拒绝空名、非法字符、末尾点/空格与系统保留设备名）
pub fn validate_windows_file_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("名称不能为空".to_string());
    }
    if trimmed == "." || trimmed == ".." {
        return Err("名称不能为 . 或 ..".to_string());
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        return Err("名称末尾不能包含点号或空格".to_string());
    }
    for ch in trimmed.chars() {
        if matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || (ch as u32) < 0x20
        {
            return Err("名称不能包含 \\ / : * ? \" < > | 等非法字符".to_string());
        }
    }
    let stem = trimmed
        .split('.')
        .next()
        .unwrap_or(trimmed)
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    ) {
        return Err(format!("「{trimmed}」属于系统保留名称，请换一个名称"));
    }
    Ok(trimmed.to_string())
}

/// 拆分文件名主体与扩展名（目录或点开头无后缀文件名整体作为主体）
fn split_name_stem_ext(file_name: &str, is_dir: bool) -> (&str, &str) {
    if is_dir {
        return (file_name, "");
    }
    match file_name.rfind('.') {
        Some(idx) if idx > 0 && idx + 1 < file_name.len() => (&file_name[..idx], &file_name[idx..]),
        _ => (file_name, ""),
    }
}

/// 判断目标路径是否指向目录（穿透符号链接以准确识别目录符号链接/联接点，断链时回退节点自身元数据）
fn is_directory_target(path: &Path) -> bool {
    std::fs::metadata(path)
        .map(|m| m.is_dir())
        .or_else(|_| std::fs::symlink_metadata(path).map(|m| m.is_dir()))
        .unwrap_or(false)
}

/// 按序号构造「创建副本」候选路径（idx == 1 为 `名称 - 副本`，idx >= 2 为 `名称 - 副本 (idx)`）
fn duplicate_candidate_path(parent: &Path, stem: &str, ext: &str, idx: usize) -> PathBuf {
    if idx <= 1 {
        parent.join(format!("{stem} - 副本{ext}"))
    } else {
        parent.join(format!("{stem} - 副本 ({idx}){ext}"))
    }
}

/// 为「创建副本」解析同目录下不冲突的目标路径（如 `报告 - 副本.docx` / `报告 - 副本 (2).docx`）
pub fn resolve_duplicate_target_path(source: &Path) -> Result<PathBuf, String> {
    let parent = source
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "无法对磁盘根目录创建副本".to_string())?;
    let file_name = source
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "无法解析目标文件名".to_string())?;
    let is_dir = is_directory_target(source);
    let (stem, ext) = split_name_stem_ext(file_name, is_dir);

    for idx in 1..=999 {
        let candidate = duplicate_candidate_path(parent, stem, ext, idx);
        if std::fs::symlink_metadata(&candidate).is_err() {
            return Ok(candidate);
        }
    }
    Err("同目录下副本数量过多，无法自动分配新名称".to_string())
}

/// 为「压缩为 ZIP」解析同目录下不冲突的 `.zip` 目标路径
pub fn resolve_zip_target_path(source: &Path) -> Result<PathBuf, String> {
    let parent = source
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "无法压缩磁盘根目录".to_string())?;
    let file_name = source
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "无法解析目标文件名".to_string())?;
    let is_dir = is_directory_target(source);
    let (stem, _) = split_name_stem_ext(file_name, is_dir);

    let first = parent.join(format!("{stem}.zip"));
    if std::fs::symlink_metadata(&first).is_err() {
        return Ok(first);
    }
    for idx in 2..=999 {
        let candidate = parent.join(format!("{stem} ({idx}).zip"));
        if std::fs::symlink_metadata(&candidate).is_err() {
            return Ok(candidate);
        }
    }
    Err("同目录下同名压缩包过多，无法自动分配新名称".to_string())
}

/// 递归复制已创建目标根目录内的子项（跳过符号链接防死循环，不跨越目标自身）
fn copy_dir_contents_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    let entries = std::fs::read_dir(src).map_err(|e| format!("读取源目录失败: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取目录项失败: {e}"))?;
        let entry_path = entry.path();
        let meta = std::fs::symlink_metadata(&entry_path)
            .map_err(|e| format!("读取文件元数据失败: {e}"))?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let target_path = dst.join(entry.file_name());
        if meta.is_dir() {
            std::fs::create_dir(&target_path).map_err(|e| format!("创建副本子目录失败: {e}"))?;
            copy_dir_contents_recursive(&entry_path, &target_path)?;
        } else if meta.is_file() {
            std::fs::copy(&entry_path, &target_path).map_err(|e| format!("复制文件失败: {e}"))?;
        }
    }
    Ok(())
}

/// 在同目录下安全创建本地文件或目录副本（原子占位防双击并发覆盖，失败自动清理半成品）
pub fn duplicate_local_path_sync(source: &Path) -> Result<PathBuf, String> {
    let parent = source
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "无法对磁盘根目录创建副本".to_string())?;
    let file_name = source
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "无法解析目标文件名".to_string())?;
    let _ = std::fs::symlink_metadata(source).map_err(|e| format!("读取源目标失败: {e}"))?;
    let is_dir = is_directory_target(source);
    let (stem, ext) = split_name_stem_ext(file_name, is_dir);

    if is_dir {
        for idx in 1..=999 {
            let candidate = duplicate_candidate_path(parent, stem, ext, idx);
            match std::fs::create_dir(&candidate) {
                Ok(()) => {
                    if let Err(err) = copy_dir_contents_recursive(source, &candidate) {
                        let _ = std::fs::remove_dir_all(&candidate);
                        return Err(err);
                    }
                    return Ok(candidate);
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(format!("创建副本目录失败: {err}")),
            }
        }
        return Err("同目录下副本数量过多，无法自动分配新名称".to_string());
    }

    for idx in 1..=999 {
        let candidate = duplicate_candidate_path(parent, stem, ext, idx);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(mut writer) => {
                let copy_res = std::fs::File::open(source)
                    .map_err(|e| format!("打开源文件失败: {e}"))
                    .and_then(|mut reader| {
                        std::io::copy(&mut reader, &mut writer)
                            .map_err(|e| format!("创建文件副本失败: {e}"))
                    });
                drop(writer);
                if let Err(err) = copy_res {
                    let _ = std::fs::remove_file(&candidate);
                    return Err(err);
                }
                return Ok(candidate);
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(format!("创建文件副本失败: {err}")),
        }
    }
    Err("同目录下副本数量过多，无法自动分配新名称".to_string())
}

/// 非覆盖式原子重命名（Windows 下使用 MoveFileExW 且不设置 MOVEFILE_REPLACE_EXISTING，彻底消除 TOCTOU 静默覆盖）
#[cfg(windows)]
fn rename_without_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};

    let wide_src: Vec<u16> = src
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let wide_dst: Vec<u16> = dst
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        MoveFileExW(
            PCWSTR(wide_src.as_ptr()),
            PCWSTR(wide_dst.as_ptr()),
            MOVE_FILE_FLAGS(0),
        )
    }
    .map_err(|err| {
        let hr = err.code().0 as u32;
        // 0x8007_xxxx 为标准 HRESULT_FROM_WIN32，提取低 16 位保留原生 io::ErrorKind 分类
        if (hr >> 16) == 0x8007 {
            std::io::Error::from_raw_os_error((hr & 0xFFFF) as i32)
        } else {
            std::io::Error::other(err.to_string())
        }
    })
}

/// 非 Windows 平台非覆盖式重命名占位实现
#[cfg(not(windows))]
fn rename_without_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::rename(src, dst)
}

/// 临时文件自动清理守卫（重命名落盘成功后置空 disarm，失败/异常自动删除半成品）
#[cfg(windows)]
struct TempFileCleanupGuard(Option<PathBuf>);

#[cfg(windows)]
impl Drop for TempFileCleanupGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// 在同目录下将本地文件或目录压缩为 ZIP（使用 .NET ZipFile 纯字面路径免疫 [ ] 通配符、UTF-8 报错输出并原子落盘防残留）
#[cfg(windows)]
fn compress_local_path_to_zip_sync(source: &Path) -> Result<PathBuf, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use std::time::{SystemTime, UNIX_EPOCH};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let initial_target = resolve_zip_target_path(source)?;
    let parent = initial_target
        .parent()
        .ok_or_else(|| "无法解析压缩包输出目录".to_string())?;
    let target_stem = initial_target
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("archive");
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let tmp_path = parent.join(format!(
        ".{target_stem}.dp-tmp-{}-{nonce}.zip",
        std::process::id()
    ));
    let mut tmp_guard = TempFileCleanupGuard(Some(tmp_path.clone()));

    // 显式强制 UTF-8 控制台编码，并通过 .NET System.IO.Compression.ZipFile 纯字面路径 API 压缩（支持空目录且免疫 [] 通配符）
    let script = concat!(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ",
        "$OutputEncoding = [System.Text.Encoding]::UTF8; ",
        "try { ",
        "Add-Type -AssemblyName System.IO.Compression; ",
        "Add-Type -AssemblyName System.IO.Compression.FileSystem; ",
        "$src = $env:DP_ZIP_SRC; ",
        "$tmp = $env:DP_ZIP_TMP; ",
        "if ([System.IO.Directory]::Exists($src)) { ",
        "[System.IO.Compression.ZipFile]::CreateFromDirectory($src, $tmp, [System.IO.Compression.CompressionLevel]::Optimal, $true); ",
        "} elseif ([System.IO.File]::Exists($src)) { ",
        "$zip = [System.IO.Compression.ZipFile]::Open($tmp, [System.IO.Compression.ZipArchiveMode]::Create); ",
        "try { ",
        "$entryName = [System.IO.Path]::GetFileName($src); ",
        "[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $src, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null; ",
        "} finally { $zip.Dispose(); } ",
        "} else { throw '源路径不存在或无法访问'; } ",
        "} catch { ",
        "[Console]::Error.WriteLine($_.Exception.Message); ",
        "exit 1; ",
        "}"
    );

    let output = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-Command",
            script,
        ])
        .env("DP_ZIP_SRC", source.as_os_str())
        .env("DP_ZIP_TMP", tmp_path.as_os_str())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("启动系统压缩进程失败: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "压缩为 ZIP 失败".to_string()
        } else {
            format!("压缩为 ZIP 失败: {stderr}")
        });
    }

    let mut final_target = initial_target;
    for attempt in 0..8 {
        match rename_without_replace(&tmp_path, &final_target) {
            Ok(()) => {
                tmp_guard.0 = None;
                return Ok(final_target);
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists && attempt < 7 => {
                final_target = resolve_zip_target_path(source)?;
            }
            Err(err) => return Err(format!("写入最终 ZIP 文件失败: {err}")),
        }
    }

    Err("同目录下同名压缩包并发冲突，无法完成写入".to_string())
}

/// 安全重命名本地文件或目录（支持 Unicode 仅改大小写，内核级防覆盖同目录已有同名项）
pub fn rename_local_path_sync(
    raw_path: &str,
    raw_new_name: &str,
) -> Result<RenameLocalPathResult, String> {
    let old_path = normalize_context_menu_path(raw_path)?;
    if crate::win32::shell_ops::is_shell_namespace_path(&old_path.to_string_lossy()) {
        return Err("系统应用不支持重命名".to_string());
    }
    let new_name = validate_windows_file_name(raw_new_name)?;
    let parent = old_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "无法重命名磁盘根目录".to_string())?;
    let old_name = old_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "无法解析原文件名称".to_string())?;

    let new_path = parent.join(&new_name);
    if old_name == new_name {
        return Ok(RenameLocalPathResult {
            old_path: old_path.to_string_lossy().to_string(),
            new_path: new_path.to_string_lossy().to_string(),
            new_name,
        });
    }

    // Windows 文件系统默认大小写不敏感（含 Unicode 大小写映射）：仅改大小写直接 rename；其余场景禁止覆盖
    let case_only_change = old_name.to_lowercase() == new_name.to_lowercase();
    if !case_only_change && std::fs::symlink_metadata(&new_path).is_ok() {
        return Err(format!("同目录下已存在「{new_name}」，请换一个名称"));
    }

    let rename_res = if case_only_change {
        std::fs::rename(&old_path, &new_path)
    } else {
        rename_without_replace(&old_path, &new_path)
    };

    rename_res.map_err(|err| match err.kind() {
        std::io::ErrorKind::PermissionDenied => {
            "重命名失败：没有权限，或文件正在被其他程序占用".to_string()
        }
        std::io::ErrorKind::AlreadyExists => {
            format!("同目录下已存在「{new_name}」")
        }
        _ => format!("重命名失败: {err}"),
    })?;

    Ok(RenameLocalPathResult {
        old_path: old_path.to_string_lossy().to_string(),
        new_path: new_path.to_string_lossy().to_string(),
        new_name,
    })
}

/// 异步重命名本地文件或目录（脱离 UI 线程执行）
pub async fn rename_local_path_async(
    raw_path: String,
    raw_new_name: String,
) -> Result<RenameLocalPathResult, String> {
    tokio::task::spawn_blocking(move || rename_local_path_sync(&raw_path, &raw_new_name))
        .await
        .map_err(|e| format!("重命名任务线程异常: {e}"))?
}

/// 在常驻 STA 线程或异步工作池中直接执行指定的 Windows 原生系统级文件/目录动作
#[cfg(windows)]
pub async fn execute_context_menu_action_async(
    raw_path: &str,
    action: ContextMenuAction,
) -> Result<NativeContextMenuResult, String> {
    let path = normalize_context_menu_path(raw_path)?;
    match action {
        ContextMenuAction::Duplicate => {
            tokio::task::spawn_blocking(move || duplicate_local_path_sync(&path))
                .await
                .map_err(|e| format!("创建副本线程异常: {e}"))??;
            Ok(NativeContextMenuResult { invoked: true })
        }
        ContextMenuAction::CompressZip => {
            tokio::task::spawn_blocking(move || compress_local_path_to_zip_sync(&path))
                .await
                .map_err(|e| format!("压缩任务线程异常: {e}"))??;
            Ok(NativeContextMenuResult { invoked: true })
        }
        _ => win_impl::dispatch_action_request_async(path, action).await,
    }
}

/// 非 Windows 平台动作执行占位实现
#[cfg(not(windows))]
pub async fn execute_context_menu_action_async(
    raw_path: &str,
    _action: ContextMenuAction,
) -> Result<NativeContextMenuResult, String> {
    let _ = normalize_context_menu_path(raw_path)?;
    Ok(NativeContextMenuResult { invoked: false })
}

#[cfg(windows)]
mod win_impl {
    use super::build_query_context_menu_flags;
    use super::is_directory_target;
    use super::supports_run_as_admin;
    use super::ContextMenuAction;
    use super::NativeContextMenuResult;
    use crate::win32::shell_ops;
    use std::cell::RefCell;
    use std::collections::VecDeque;
    use std::ffi::c_void;
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::path::PathBuf;
    use std::process::Command;
    use std::ptr::null_mut;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::Ordering;
    use std::sync::mpsc;
    use std::sync::Arc;
    use std::sync::Mutex;
    use std::sync::OnceLock;
    use tokio::sync::oneshot;
    use windows::core::Interface;
    use windows::core::PCSTR;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::GlobalFree;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Foundation::WPARAM;
    use windows::Win32::System::Com::CoInitializeEx;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::Com::CoUninitialize;
    use windows::Win32::System::Com::COINIT_APARTMENTTHREADED;
    use windows::Win32::System::DataExchange::CloseClipboard;
    use windows::Win32::System::DataExchange::EmptyClipboard;
    use windows::Win32::System::DataExchange::OpenClipboard;
    use windows::Win32::System::DataExchange::RegisterClipboardFormatW;
    use windows::Win32::System::DataExchange::SetClipboardData;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Memory::GlobalAlloc;
    use windows::Win32::System::Memory::GlobalLock;
    use windows::Win32::System::Memory::GlobalUnlock;
    use windows::Win32::System::Memory::GMEM_MOVEABLE;
    use windows::Win32::System::Memory::GMEM_ZEROINIT;
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    use windows::Win32::UI::Input::KeyboardAndMouse::VK_SHIFT;
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::IContextMenu;
    use windows::Win32::UI::Shell::IContextMenu2;
    use windows::Win32::UI::Shell::IContextMenu3;
    use windows::Win32::UI::Shell::ILCreateFromPathW;
    use windows::Win32::UI::Shell::ILFree;
    use windows::Win32::UI::Shell::IShellFolder;
    use windows::Win32::UI::Shell::SHBindToParent;
    use windows::Win32::UI::Shell::SHFileOperationW;
    use windows::Win32::UI::Shell::SHGetDesktopFolder;
    use windows::Win32::UI::Shell::SHOpenFolderAndSelectItems;
    use windows::Win32::UI::Shell::SHOpenWithDialog;
    use windows::Win32::UI::Shell::SHParseDisplayName;
    use windows::Win32::UI::Shell::ShellExecuteExW;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::Shell::CMIC_MASK_PTINVOKE;
    use windows::Win32::UI::Shell::CMINVOKECOMMANDINFO;
    use windows::Win32::UI::Shell::CMINVOKECOMMANDINFOEX;
    use windows::Win32::UI::Shell::DROPFILES;
    use windows::Win32::UI::Shell::FOF_ALLOWUNDO;
    use windows::Win32::UI::Shell::FO_DELETE;
    use windows::Win32::UI::Shell::OAIF_ALLOW_REGISTRATION;
    use windows::Win32::UI::Shell::OAIF_EXEC;
    use windows::Win32::UI::Shell::OPENASINFO;
    use windows::Win32::UI::Shell::OPEN_AS_INFO_FLAGS;
    use windows::Win32::UI::Shell::SEE_MASK_INVOKEIDLIST;
    use windows::Win32::UI::Shell::SEE_MASK_UNICODE;
    use windows::Win32::UI::Shell::SHELLEXECUTEINFOW;
    use windows::Win32::UI::Shell::SHFILEOPSTRUCTW;
    use windows::Win32::UI::WindowsAndMessaging::AppendMenuW;
    use windows::Win32::UI::WindowsAndMessaging::CreatePopupMenu;
    use windows::Win32::UI::WindowsAndMessaging::CreateWindowExW;
    use windows::Win32::UI::WindowsAndMessaging::DefWindowProcW;
    use windows::Win32::UI::WindowsAndMessaging::DestroyMenu;
    use windows::Win32::UI::WindowsAndMessaging::DestroyWindow;
    use windows::Win32::UI::WindowsAndMessaging::DispatchMessageW;
    use windows::Win32::UI::WindowsAndMessaging::EndMenu;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    use windows::Win32::UI::WindowsAndMessaging::GetMessageW;
    use windows::Win32::UI::WindowsAndMessaging::GetWindowLongPtrW;
    use windows::Win32::UI::WindowsAndMessaging::PostMessageW;
    use windows::Win32::UI::WindowsAndMessaging::RegisterClassW;
    use windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
    use windows::Win32::UI::WindowsAndMessaging::SetMenuDefaultItem;
    use windows::Win32::UI::WindowsAndMessaging::SetWindowLongPtrW;
    use windows::Win32::UI::WindowsAndMessaging::TrackPopupMenuEx;
    use windows::Win32::UI::WindowsAndMessaging::TranslateMessage;
    use windows::Win32::UI::WindowsAndMessaging::GWLP_USERDATA;
    use windows::Win32::UI::WindowsAndMessaging::HMENU;
    use windows::Win32::UI::WindowsAndMessaging::MF_SEPARATOR;
    use windows::Win32::UI::WindowsAndMessaging::MF_STRING;
    use windows::Win32::UI::WindowsAndMessaging::MSG;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    use windows::Win32::UI::WindowsAndMessaging::TPM_LEFTALIGN;
    use windows::Win32::UI::WindowsAndMessaging::TPM_RETURNCMD;
    use windows::Win32::UI::WindowsAndMessaging::TPM_RIGHTBUTTON;
    use windows::Win32::UI::WindowsAndMessaging::WM_APP;
    use windows::Win32::UI::WindowsAndMessaging::WM_CANCELMODE;
    use windows::Win32::UI::WindowsAndMessaging::WM_DRAWITEM;
    use windows::Win32::UI::WindowsAndMessaging::WM_INITMENUPOPUP;
    use windows::Win32::UI::WindowsAndMessaging::WM_MEASUREITEM;
    use windows::Win32::UI::WindowsAndMessaging::WM_MENUCHAR;
    use windows::Win32::UI::WindowsAndMessaging::WM_NULL;
    use windows::Win32::UI::WindowsAndMessaging::WNDCLASSW;
    use windows::Win32::UI::WindowsAndMessaging::WS_EX_TOOLWINDOW;
    use windows::Win32::UI::WindowsAndMessaging::WS_POPUP;

    /// 触发原生右键菜单显示的自定义窗口消息
    const WM_APP_SHOW_MENU: u32 = WM_APP + 42;
    /// Shell 菜单命令 ID 起始值（0 保留为未选中）
    const ID_CMD_FIRST: u32 = 1;
    /// Shell 菜单命令 ID 上限
    const ID_CMD_LAST: u32 = 0x7FFF;

    /// 极速原生菜单内置动作 ID
    const FAST_CMD_OPEN: usize = 1001;
    const FAST_CMD_RUNAS: usize = 1002;
    const FAST_CMD_TERMINAL: usize = 1003;
    const FAST_CMD_REVEAL: usize = 1004;
    const FAST_CMD_CUT: usize = 1005;
    const FAST_CMD_COPY: usize = 1006;
    const FAST_CMD_COPY_PATH: usize = 1007;
    const FAST_CMD_DELETE: usize = 1008;
    const FAST_CMD_PROPERTIES: usize = 1009;
    const FAST_CMD_MORE_OPTIONS: usize = 1010;
    const FAST_CMD_OPEN_WITH: usize = 1011;
    const FAST_CMD_COPY_NAME: usize = 1012;

    /// 剪贴板标准格式常量
    const CF_UNICODETEXT_FMT: u32 = 13;
    const CF_HDROP_FMT: u32 = 15;
    const DROPEFFECT_COPY: u32 = 1;
    const DROPEFFECT_MOVE: u32 = 2;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    enum WorkerRequest {
        ShowMenu {
            path: PathBuf,
            extended: bool,
            reply: oneshot::Sender<Result<NativeContextMenuResult, String>>,
        },
        ExecuteAction {
            path: PathBuf,
            action: ContextMenuAction,
            reply: oneshot::Sender<Result<NativeContextMenuResult, String>>,
        },
    }

    struct MenuWorker {
        hwnd_raw: isize,
        queue: Arc<Mutex<VecDeque<WorkerRequest>>>,
        menu_active: Arc<AtomicBool>,
    }

    /// 宿主窗口 GWLP_USERDATA 挂载的上下文（仅在 STA 线程通过共享引用 &HostWindowData 访问，避免重入 &mut 别名 UB）
    struct HostWindowData {
        queue: Arc<Mutex<VecDeque<WorkerRequest>>>,
        menu_active: Arc<AtomicBool>,
        active_cm2: RefCell<Option<IContextMenu2>>,
        active_cm3: RefCell<Option<IContextMenu3>>,
    }

    /// 独立工作线程 COM STA 初始化守卫（仅在本次 CoInitializeEx 成功时配对调用 CoUninitialize）
    struct ComStaGuard {
        initialized: bool,
    }

    impl ComStaGuard {
        fn init() -> Self {
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            Self {
                initialized: hr.is_ok(),
            }
        }
    }

    impl Drop for ComStaGuard {
        fn drop(&mut self) {
            if self.initialized {
                unsafe {
                    CoUninitialize();
                }
            }
        }
    }

    /// PIDL 内存自动释放守卫（用于 SHParseDisplayName 等 CoTaskMem 分配的 PIDL）
    struct PidlGuard(*mut ITEMIDLIST);

    impl Drop for PidlGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CoTaskMemFree(Some(self.0 as *const c_void));
                }
            }
        }
    }

    /// PIDL 内存自动释放守卫（用于 ILCreateFromPathW 分配的 PIDL，配对 ILFree）
    struct IlPidlGuard(*mut ITEMIDLIST);

    impl Drop for IlPidlGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    ILFree(Some(self.0 as *const ITEMIDLIST));
                }
            }
        }
    }

    /// HMENU 句柄自动销毁守卫
    struct HmenuGuard(HMENU);

    impl Drop for HmenuGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DestroyMenu(self.0);
                }
            }
        }
    }

    /// 菜单活跃标记守卫，确保异常返回时也归零
    struct ActiveMenuGuard<'a>(&'a AtomicBool);

    impl Drop for ActiveMenuGuard<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }

    /// 经典 Shell 扩展 COM 接口转发守卫，确保离开菜单展示阶段（含异常返回/panic）必定清空
    struct ActiveContextMenuGuard<'a> {
        active_cm2: &'a RefCell<Option<IContextMenu2>>,
        active_cm3: &'a RefCell<Option<IContextMenu3>>,
    }

    impl Drop for ActiveContextMenuGuard<'_> {
        fn drop(&mut self) {
            // 先取出并立刻释放 RefMut 借用，再在借用外 drop COM 对象，防止 Release() 触发重入借用冲突
            let _cm3 = self.active_cm3.borrow_mut().take();
            let _cm2 = self.active_cm2.borrow_mut().take();
        }
    }

    /// 菜单展示结果：即时完成，或将可能弹窗阻塞的回收站删除延迟移交独立 STA 线程执行
    enum MenuOutcome {
        Done(NativeContextMenuResult),
        DeferDelete(PathBuf),
    }

    /// 将字符串转为 NUL 结尾 UTF-16 切片
    fn to_wide_null(text: &str) -> Vec<u16> {
        let mut wide: Vec<u16> = text.encode_utf16().collect();
        wide.push(0);
        wide
    }

    /// 将字符串转为双 NUL 结尾 UTF-16 切片（SHFileOperationW / CF_HDROP 要求）
    fn to_wide_double_null(text: &str) -> Vec<u16> {
        let mut wide: Vec<u16> = text.encode_utf16().collect();
        wide.push(0);
        wide.push(0);
        wide
    }

    /// 对外暴露的无返回预热入口，避免泄露私有 MenuWorker 类型
    pub fn warmup() {
        let _ = ensure_worker_ready();
    }

    /// 懒启动常驻 STA 菜单宿主线程（支持启动阶段提前预热，消除首次右键冷启动）
    fn ensure_worker_ready() -> Result<&'static MenuWorker, String> {
        static WORKER: OnceLock<Result<MenuWorker, String>> = OnceLock::new();
        let entry = WORKER.get_or_init(|| {
            let queue: Arc<Mutex<VecDeque<WorkerRequest>>> = Arc::new(Mutex::new(VecDeque::new()));
            let menu_active = Arc::new(AtomicBool::new(false));
            let worker_queue = Arc::clone(&queue);
            let worker_active = Arc::clone(&menu_active);
            let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<isize, String>>(1);

            std::thread::Builder::new()
                .name("deck-pane-shell-context-menu".to_string())
                .spawn(move || {
                    run_sta_menu_loop(worker_queue, worker_active, ready_tx);
                })
                .map_err(|e| format!("启动原生右键菜单线程失败: {e}"))?;

            let hwnd_raw = ready_rx
                .recv()
                .map_err(|_| "原生右键菜单线程初始化中断".to_string())??;
            Ok(MenuWorker {
                hwnd_raw,
                queue,
                menu_active,
            })
        });
        entry.as_ref().map_err(Clone::clone)
    }

    /// 将任务投递到常驻 STA 线程，仅在弹出新菜单时关闭已有原生菜单
    async fn send_worker_request<F>(
        close_active_menu: bool,
        build: F,
    ) -> Result<NativeContextMenuResult, String>
    where
        F: FnOnce(oneshot::Sender<Result<NativeContextMenuResult, String>>) -> WorkerRequest,
    {
        let worker = ensure_worker_ready()?;
        let (reply_tx, reply_rx) = oneshot::channel();
        {
            let mut guard = worker
                .queue
                .lock()
                .map_err(|_| "原生右键菜单队列锁已损坏".to_string())?;
            guard.push_back(build(reply_tx));
        }

        let hwnd = HWND(worker.hwnd_raw as _);
        unsafe {
            if close_active_menu && worker.menu_active.load(Ordering::Acquire) {
                // EndMenu() 仅对调用线程有效；跨线程关闭旧菜单必须向 STA 宿主窗口投递 WM_CANCELMODE
                let _ = PostMessageW(hwnd, WM_CANCELMODE, WPARAM(0), LPARAM(0));
            }
            PostMessageW(hwnd, WM_APP_SHOW_MENU, WPARAM(0), LPARAM(0))
                .map_err(|e| format!("派发原生右键菜单消息失败: {e}"))?;
        }

        reply_rx
            .await
            .map_err(|_| "原生右键菜单执行意外中断".to_string())?
    }

    /// 向常驻 STA 线程投递右键菜单请求并异步等待菜单结束
    pub async fn dispatch_menu_request_async(
        path: PathBuf,
        extended: bool,
    ) -> Result<NativeContextMenuResult, String> {
        send_worker_request(true, |reply| WorkerRequest::ShowMenu {
            path,
            extended,
            reply,
        })
        .await
    }

    /// 在独立 COM STA 阻塞线程中执行回收站删除，避免确认弹窗或大目录删除阻塞常驻右键菜单线程
    async fn delete_to_recycle_bin_async(path: PathBuf) -> Result<NativeContextMenuResult, String> {
        tokio::task::spawn_blocking(move || {
            let _com = ComStaGuard::init();
            let path_str = path.to_string_lossy().to_string();
            let invoked = move_path_to_recycle_bin(HWND::default(), &path_str)?;
            Ok(NativeContextMenuResult { invoked })
        })
        .await
        .map_err(|e| format!("回收站删除线程异常: {e}"))?
    }

    /// 将回收站删除移交独立后台 STA 线程执行并异步回填菜单结果（不阻塞常驻菜单消息循环）
    fn spawn_recycle_bin_delete_with_reply(
        path: PathBuf,
        reply: oneshot::Sender<Result<NativeContextMenuResult, String>>,
    ) {
        let reply_slot = Arc::new(Mutex::new(Some(reply)));
        let reply_for_thread = Arc::clone(&reply_slot);
        let spawn_res = std::thread::Builder::new()
            .name("deck-pane-recycle-bin".to_string())
            .spawn(move || {
                let _com = ComStaGuard::init();
                let path_str = path.to_string_lossy().to_string();
                let res = move_path_to_recycle_bin(HWND::default(), &path_str)
                    .map(|invoked| NativeContextMenuResult { invoked });
                if let Ok(mut guard) = reply_for_thread.lock() {
                    if let Some(tx) = guard.take() {
                        let _ = tx.send(res);
                    }
                }
            });
        if let Err(err) = spawn_res {
            if let Ok(mut guard) = reply_slot.lock() {
                if let Some(tx) = guard.take() {
                    let _ = tx.send(Err(format!("启动回收站删除线程失败: {err}")));
                }
            }
        }
    }

    /// 向常驻 STA 线程或独立 STA 线程派发系统动作执行请求并异步等待结果
    pub async fn dispatch_action_request_async(
        path: PathBuf,
        action: ContextMenuAction,
    ) -> Result<NativeContextMenuResult, String> {
        if matches!(action, ContextMenuAction::Delete) {
            return delete_to_recycle_bin_async(path).await;
        }
        send_worker_request(false, |reply| WorkerRequest::ExecuteAction {
            path,
            action,
            reply,
        })
        .await
    }

    /// 常驻 STA 线程入口：初始化 COM、预热 Shell 桌面文件夹接口、创建隐藏宿主窗口并泵送 Win32 消息
    fn run_sta_menu_loop(
        queue: Arc<Mutex<VecDeque<WorkerRequest>>>,
        menu_active: Arc<AtomicBool>,
        ready_tx: mpsc::SyncSender<Result<isize, String>>,
    ) {
        let com_hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if com_hr.is_err() {
            let _ = ready_tx.send(Err(format!("初始化 COM STA 失败: {com_hr:?}")));
            return;
        }

        let _ = unsafe { SHGetDesktopFolder() };

        let class_name = to_wide_null("DeckPaneShellContextMenuHost");
        let hwnd = unsafe {
            let hinstance = match GetModuleHandleW(PCWSTR::null()) {
                Ok(h) => h,
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("获取模块句柄失败: {e}")));
                    CoUninitialize();
                    return;
                }
            };
            let wc = WNDCLASSW {
                lpfnWndProc: Some(host_wnd_proc),
                hInstance: hinstance.into(),
                lpszClassName: PCWSTR(class_name.as_ptr()),
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);

            match CreateWindowExW(
                WS_EX_TOOLWINDOW,
                PCWSTR(class_name.as_ptr()),
                PCWSTR::null(),
                WS_POPUP,
                0,
                0,
                0,
                0,
                HWND::default(),
                None,
                hinstance,
                None,
            ) {
                Ok(h) if !h.0.is_null() => h,
                Ok(_) => {
                    let _ = ready_tx.send(Err("创建原生菜单宿主窗口返回空句柄".to_string()));
                    CoUninitialize();
                    return;
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(format!("创建原生菜单宿主窗口失败: {e}")));
                    CoUninitialize();
                    return;
                }
            }
        };

        let host_data = Box::new(HostWindowData {
            queue,
            menu_active,
            active_cm2: RefCell::new(None),
            active_cm3: RefCell::new(None),
        });
        let host_data_ptr = Box::into_raw(host_data);
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, host_data_ptr as isize);
        }

        let _ = ready_tx.send(Ok(hwnd.0 as isize));

        let mut msg = MSG::default();
        unsafe {
            // GetMessageW 返回 > 0 表示有效消息，0 表示 WM_QUIT，-1 表示错误（避免 .as_bool() 对 -1 死循环）
            while GetMessageW(&mut msg, HWND::default(), 0, 0).0 > 0 {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            let _ = DestroyWindow(hwnd);
            drop(Box::from_raw(host_data_ptr));
            CoUninitialize();
        }
    }

    /// 隐藏宿主窗口过程：转发 Shell 菜单子菜单与自绘消息，并消费菜单展示请求
    unsafe extern "system" fn host_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let data_ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const HostWindowData;
        if !data_ptr.is_null() {
            // 始终使用共享引用 &HostWindowData，避免 TrackPopupMenuEx 同步重入产生双 &mut 别名 UB
            let data = &*data_ptr;

            if msg == WM_APP_SHOW_MENU {
                // 模态菜单仍在运行（说明在 TrackPopupMenuEx 内部消息循环重入）：
                // 仅在 STA 线程内调 EndMenu() 退出旧菜单并立即返回，严禁嵌套出队；
                // 待外层 TrackPopupMenuEx 返回后，外层 loop 会顺序继续消费队列中的下一条请求。
                if data.menu_active.load(Ordering::Acquire) {
                    let _ = EndMenu();
                    return LRESULT(0);
                }

                loop {
                    let next_req = data.queue.lock().ok().and_then(|mut q| q.pop_front());
                    let Some(req) = next_req else {
                        break;
                    };
                    match req {
                        WorkerRequest::ShowMenu {
                            path,
                            extended,
                            reply,
                        } => match handle_menu_request(hwnd, data, &path, extended) {
                            Ok(MenuOutcome::Done(res)) => {
                                let _ = reply.send(Ok(res));
                            }
                            Ok(MenuOutcome::DeferDelete(target_path)) => {
                                spawn_recycle_bin_delete_with_reply(target_path, reply);
                            }
                            Err(err) => {
                                let _ = reply.send(Err(err));
                            }
                        },
                        WorkerRequest::ExecuteAction {
                            path,
                            action,
                            reply,
                        } => {
                            let cmd = map_action_to_fast_cmd(action);
                            let res = execute_fast_menu_command(hwnd, &path, cmd)
                                .map(|invoked| NativeContextMenuResult { invoked });
                            let _ = reply.send(res);
                        }
                    }
                }
                return LRESULT(0);
            }

            if matches!(
                msg,
                WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR
            ) {
                // 克隆 COM 接口并立刻释放 RefCell 借用，再调用可能重入 WndProc 的 HandleMenuMsg2/HandleMenuMsg
                let active_cm3 = data.active_cm3.borrow().clone();
                if let Some(cm3) = active_cm3 {
                    let mut out = LRESULT(0);
                    if cm3
                        .HandleMenuMsg2(msg, wparam, lparam, Some(&mut out))
                        .is_ok()
                    {
                        return out;
                    }
                } else {
                    let active_cm2 = data.active_cm2.borrow().clone();
                    if let Some(cm2) = active_cm2 {
                        if cm2.HandleMenuMsg(msg, wparam, lparam).is_ok() {
                            return LRESULT(0);
                        }
                    }
                }
            }
        }

        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    /// 双层菜单路由：默认 <5ms 弹出原生精简菜单；Shift+右键或点「显示更多选项」展开完整经典 Shell 扩展菜单
    fn handle_menu_request(
        hwnd: HWND,
        host_data: &HostWindowData,
        path: &Path,
        extended: bool,
    ) -> Result<MenuOutcome, String> {
        let shift_down = unsafe { (GetAsyncKeyState(VK_SHIFT.0 as i32) as u16 & 0x8000) != 0 };
        let mut pt = POINT::default();
        unsafe {
            let _ = GetCursorPos(&mut pt);
        }

        if extended || shift_down || shell_ops::is_shell_namespace_path(&path.to_string_lossy()) {
            return show_classic_shell_menu_at(hwnd, host_data, path, extended || shift_down, pt)
                .map(MenuOutcome::Done);
        }

        show_fast_native_menu_at(hwnd, host_data, path, pt)
    }

    /// 向弹出菜单追加文本项
    unsafe fn append_text_item(hmenu: HMENU, id: usize, label: &str) {
        let wide = to_wide_null(label);
        let _ = AppendMenuW(hmenu, MF_STRING, id, PCWSTR(wide.as_ptr()));
    }

    /// 向弹出菜单追加分隔线
    unsafe fn append_separator(hmenu: HMENU) {
        let _ = AppendMenuW(hmenu, MF_SEPARATOR, 0, PCWSTR::null());
    }

    /// 极速（<5ms）Win32 原生精简菜单，覆盖 Windows 11 原生核心动作并支持按需展开经典完整菜单
    fn show_fast_native_menu_at(
        hwnd: HWND,
        host_data: &HostWindowData,
        path: &Path,
        pt: POINT,
    ) -> Result<MenuOutcome, String> {
        let is_dir = is_directory_target(path);
        let can_runas = supports_run_as_admin(path, is_dir);

        let selected = unsafe {
            let hmenu = CreatePopupMenu().map_err(|e| format!("创建弹出菜单失败: {e}"))?;
            let _hmenu_guard = HmenuGuard(hmenu);

            append_text_item(hmenu, FAST_CMD_OPEN, "打开(&O)");
            let _ = SetMenuDefaultItem(hmenu, FAST_CMD_OPEN as u32, 0);

            if can_runas {
                append_text_item(hmenu, FAST_CMD_RUNAS, "以管理员身份运行(&A)");
            }
            if is_dir {
                append_text_item(hmenu, FAST_CMD_TERMINAL, "在终端中打开(&T)");
            } else {
                append_text_item(hmenu, FAST_CMD_REVEAL, "打开文件所在位置(&I)");
            }

            append_separator(hmenu);
            append_text_item(hmenu, FAST_CMD_CUT, "剪切(&X)");
            append_text_item(hmenu, FAST_CMD_COPY, "复制(&C)");
            append_text_item(hmenu, FAST_CMD_COPY_PATH, "复制文件地址(&P)");

            append_separator(hmenu);
            append_text_item(hmenu, FAST_CMD_DELETE, "删除(&D)");
            append_text_item(hmenu, FAST_CMD_PROPERTIES, "属性(&R)");

            append_separator(hmenu);
            append_text_item(hmenu, FAST_CMD_MORE_OPTIONS, "显示更多选项(&M)...");

            host_data.menu_active.store(true, Ordering::Release);
            let _active_guard = ActiveMenuGuard(&host_data.menu_active);

            let _ = SetForegroundWindow(hwnd);
            let tpm_flags = (TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_LEFTALIGN).0;
            let cmd = TrackPopupMenuEx(hmenu, tpm_flags, pt.x, pt.y, hwnd, None);
            let _ = PostMessageW(hwnd, WM_NULL, WPARAM(0), LPARAM(0));
            cmd.0 as usize
        };

        if selected == 0 {
            return Ok(MenuOutcome::Done(NativeContextMenuResult {
                invoked: false,
            }));
        }

        if selected == FAST_CMD_MORE_OPTIONS {
            return show_classic_shell_menu_at(hwnd, host_data, path, false, pt)
                .map(MenuOutcome::Done);
        }

        if selected == FAST_CMD_DELETE {
            return Ok(MenuOutcome::DeferDelete(path.to_path_buf()));
        }

        let invoked = execute_fast_menu_command(hwnd, path, selected)?;
        Ok(MenuOutcome::Done(NativeContextMenuResult { invoked }))
    }

    /// 将前端动作枚举映射到 Win32 原生极速菜单命令 ID
    fn map_action_to_fast_cmd(action: ContextMenuAction) -> usize {
        match action {
            ContextMenuAction::Open => FAST_CMD_OPEN,
            ContextMenuAction::OpenWith => FAST_CMD_OPEN_WITH,
            ContextMenuAction::RunAsAdmin => FAST_CMD_RUNAS,
            ContextMenuAction::OpenTerminal => FAST_CMD_TERMINAL,
            ContextMenuAction::RevealInExplorer => FAST_CMD_REVEAL,
            ContextMenuAction::Cut => FAST_CMD_CUT,
            ContextMenuAction::Copy => FAST_CMD_COPY,
            ContextMenuAction::CopyPath => FAST_CMD_COPY_PATH,
            ContextMenuAction::CopyName => FAST_CMD_COPY_NAME,
            ContextMenuAction::Delete => FAST_CMD_DELETE,
            ContextMenuAction::Properties => FAST_CMD_PROPERTIES,
            ContextMenuAction::Duplicate | ContextMenuAction::CompressZip => 0,
        }
    }

    /// 通过 Win32 原生 SHOpenFolderAndSelectItems 打开资源管理器并选中目标（彻底免疫空格/逗号/引号等字符）
    fn reveal_path_in_explorer(path: &Path) -> Result<(), String> {
        let path_str = path.to_string_lossy();
        let wide_path = to_wide_null(&path_str);
        unsafe {
            let pidl = ILCreateFromPathW(PCWSTR(wide_path.as_ptr()));
            if !pidl.is_null() {
                let _guard = IlPidlGuard(pidl);
                if SHOpenFolderAndSelectItems(pidl as *const ITEMIDLIST, None, 0).is_ok() {
                    return Ok(());
                }
            }
        }
        // 极少数虚拟/特殊路径解析失败时安全降级为 explorer.exe raw_arg，避免 Command::arg 转义双引号破坏语法
        let raw_select = format!("/select,\"{}\"", path_str.replace('"', ""));
        Command::new("explorer.exe")
            .raw_arg(&raw_select)
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("打开文件所在位置失败: {e}"))?;
        Ok(())
    }

    /// 调起系统「打开方式」对话框（优先非阻塞 ShellExecuteW("openas")，失败回退独立 STA 线程 SHOpenWithDialog）
    fn open_with_dialog(path: &Path) -> Result<(), String> {
        let path_str = path.to_string_lossy().to_string();
        let wide_path = to_wide_null(&path_str);
        let verb = to_wide_null("openas");
        let res = unsafe {
            ShellExecuteW(
                HWND::default(),
                PCWSTR(verb.as_ptr()),
                PCWSTR(wide_path.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) > 32 {
            return Ok(());
        }

        // 部分无关联后缀或策略配置下 "openas" verb 返回失败时，在独立 COM STA 线程调用原生 SHOpenWithDialog
        std::thread::Builder::new()
            .name("deck-pane-open-with".to_string())
            .spawn(move || {
                let _com = ComStaGuard::init();
                let wide_file = to_wide_null(&path_str);
                let info = OPENASINFO {
                    pcszFile: PCWSTR(wide_file.as_ptr()),
                    pcszClass: PCWSTR::null(),
                    oaifInFlags: OPEN_AS_INFO_FLAGS(OAIF_ALLOW_REGISTRATION.0 | OAIF_EXEC.0),
                };
                unsafe {
                    let _ = SHOpenWithDialog(HWND::default(), &info);
                }
            })
            .map_err(|e| format!("调起系统「打开方式」失败: {e}"))?;
        Ok(())
    }

    /// 执行极速原生菜单选中的系统级动作（返回值表示是否实际执行，false 代表用户取消）
    fn execute_fast_menu_command(hwnd: HWND, path: &Path, cmd: usize) -> Result<bool, String> {
        let path_str = path.to_string_lossy().to_string();
        match cmd {
            FAST_CMD_OPEN => {
                let wide_path = to_wide_null(&path_str);
                let verb = to_wide_null("open");
                let res = unsafe {
                    ShellExecuteW(
                        HWND::default(),
                        PCWSTR(verb.as_ptr()),
                        PCWSTR(wide_path.as_ptr()),
                        PCWSTR::null(),
                        PCWSTR::null(),
                        SW_SHOWNORMAL,
                    )
                };
                if (res.0 as isize) <= 32 {
                    return Err(format!("打开目标失败: {path_str}"));
                }
                Ok(true)
            }
            FAST_CMD_OPEN_WITH => {
                open_with_dialog(path)?;
                Ok(true)
            }
            FAST_CMD_RUNAS => {
                let wide_path = to_wide_null(&path_str);
                let verb = to_wide_null("runas");
                let res = unsafe {
                    ShellExecuteW(
                        HWND::default(),
                        PCWSTR(verb.as_ptr()),
                        PCWSTR(wide_path.as_ptr()),
                        PCWSTR::null(),
                        PCWSTR::null(),
                        SW_SHOWNORMAL,
                    )
                };
                if (res.0 as isize) <= 32 {
                    return Err(format!("以管理员身份运行失败: {path_str}"));
                }
                Ok(true)
            }
            FAST_CMD_TERMINAL => {
                let target_dir = if is_directory_target(path) {
                    path_str
                } else {
                    path.parent()
                        .filter(|p| !p.as_os_str().is_empty())
                        .map(|p| p.to_string_lossy().to_string())
                        .unwrap_or(path_str)
                };
                shell_ops::open_folder_or_terminal(&target_dir, true)?;
                Ok(true)
            }
            FAST_CMD_REVEAL => {
                reveal_path_in_explorer(path)?;
                Ok(true)
            }
            FAST_CMD_CUT => {
                copy_path_to_shell_clipboard(hwnd, &path_str, true)?;
                Ok(true)
            }
            FAST_CMD_COPY => {
                copy_path_to_shell_clipboard(hwnd, &path_str, false)?;
                Ok(true)
            }
            FAST_CMD_COPY_PATH => {
                copy_unicode_text_to_clipboard(hwnd, &format!("\"{path_str}\""))?;
                Ok(true)
            }
            FAST_CMD_COPY_NAME => {
                let name = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(&path_str);
                copy_unicode_text_to_clipboard(hwnd, name)?;
                Ok(true)
            }
            FAST_CMD_DELETE => move_path_to_recycle_bin(hwnd, &path_str),
            FAST_CMD_PROPERTIES => {
                open_shell_properties_dialog(hwnd, &path_str)?;
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    /// 剪贴板会话自动关闭守卫（配合进程级剪贴板互斥锁使用）
    struct ClipboardCloseGuard;

    impl Drop for ClipboardCloseGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseClipboard();
            }
        }
    }

    /// 将文件路径按标准 Windows CF_HDROP + Preferred DropEffect 写入系统剪贴板（支持在资源管理器直接粘贴/剪切）
    fn copy_path_to_shell_clipboard(
        hwnd: HWND,
        path_str: &str,
        is_cut: bool,
    ) -> Result<(), String> {
        let wide_double = to_wide_double_null(path_str);
        let header_size = std::mem::size_of::<DROPFILES>();
        let total_bytes = header_size + wide_double.len() * std::mem::size_of::<u16>();

        let _clip_lock = shell_ops::lock_process_clipboard();
        unsafe {
            OpenClipboard(hwnd).map_err(|e| format!("打开系统剪贴板失败: {e}"))?;
            let _close_guard = ClipboardCloseGuard;
            let _ = EmptyClipboard();

            let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_bytes)
                .map_err(|e| format!("分配剪贴板内存失败: {e}"))?;
            let ptr = GlobalLock(hglobal) as *mut u8;
            if ptr.is_null() {
                let _ = GlobalFree(hglobal);
                return Err("锁定剪贴板内存失败".to_string());
            }

            let drop_files = ptr as *mut DROPFILES;
            (*drop_files).pFiles = header_size as u32;
            (*drop_files).fWide = true.into();
            std::ptr::copy_nonoverlapping(
                wide_double.as_ptr() as *const u8,
                ptr.add(header_size),
                wide_double.len() * std::mem::size_of::<u16>(),
            );
            let _ = GlobalUnlock(hglobal);

            if SetClipboardData(CF_HDROP_FMT, HANDLE(hglobal.0)).is_err() {
                let _ = GlobalFree(hglobal);
                return Err("写入剪贴板文件列表失败".to_string());
            }

            // 写入 Preferred DropEffect 标记区分复制与剪切
            let fmt_name = to_wide_null("Preferred DropEffect");
            let drop_effect_fmt = RegisterClipboardFormatW(PCWSTR(fmt_name.as_ptr()));
            if drop_effect_fmt != 0 {
                if let Ok(heffect) =
                    GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, std::mem::size_of::<u32>())
                {
                    let eptr = GlobalLock(heffect) as *mut u32;
                    if !eptr.is_null() {
                        *eptr = if is_cut {
                            DROPEFFECT_MOVE
                        } else {
                            DROPEFFECT_COPY
                        };
                        let _ = GlobalUnlock(heffect);
                        if SetClipboardData(drop_effect_fmt, HANDLE(heffect.0)).is_err() {
                            let _ = GlobalFree(heffect);
                        }
                    } else {
                        let _ = GlobalFree(heffect);
                    }
                }
            }
        }
        Ok(())
    }

    /// 将纯文本写入系统剪贴板（CF_UNICODETEXT）
    fn copy_unicode_text_to_clipboard(hwnd: HWND, text: &str) -> Result<(), String> {
        let wide = to_wide_null(text);
        let bytes = wide.len() * std::mem::size_of::<u16>();
        let _clip_lock = shell_ops::lock_process_clipboard();
        unsafe {
            OpenClipboard(hwnd).map_err(|e| format!("打开系统剪贴板失败: {e}"))?;
            let _close_guard = ClipboardCloseGuard;
            let _ = EmptyClipboard();
            let hglobal = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes)
                .map_err(|e| format!("分配剪贴板文本内存失败: {e}"))?;
            let ptr = GlobalLock(hglobal) as *mut u16;
            if ptr.is_null() {
                let _ = GlobalFree(hglobal);
                return Err("锁定剪贴板文本内存失败".to_string());
            }
            std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
            let _ = GlobalUnlock(hglobal);
            if SetClipboardData(CF_UNICODETEXT_FMT, HANDLE(hglobal.0)).is_err() {
                let _ = GlobalFree(hglobal);
                return Err("写入剪贴板文本失败".to_string());
            }
        }
        Ok(())
    }

    /// 通过 SHFileOperationW 将目标安全移入系统回收站（支持撤销）；返回 Ok(false) 表示用户取消操作
    fn move_path_to_recycle_bin(hwnd: HWND, path_str: &str) -> Result<bool, String> {
        let wide_from = to_wide_double_null(path_str);
        let mut op = SHFILEOPSTRUCTW {
            hwnd,
            wFunc: FO_DELETE,
            pFrom: PCWSTR(wide_from.as_ptr()),
            pTo: PCWSTR::null(),
            fFlags: FOF_ALLOWUNDO.0 as u16,
            ..Default::default()
        };
        let code = unsafe { SHFileOperationW(&mut op) };
        if op.fAnyOperationsAborted.as_bool() {
            return Ok(false);
        }
        if code != 0 {
            return Err(format!("删除到回收站失败 (code={code})"));
        }
        Ok(true)
    }

    /// 弹出 100% 原生 Windows 文件/目录「属性」对话框（无需 QueryContextMenu，毫秒级弹出）
    fn open_shell_properties_dialog(hwnd: HWND, path_str: &str) -> Result<(), String> {
        let verb = to_wide_null("properties");
        let wide_path = to_wide_null(path_str);
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_INVOKEIDLIST,
            hwnd,
            lpVerb: PCWSTR(verb.as_ptr()),
            lpFile: PCWSTR(wide_path.as_ptr()),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        unsafe {
            ShellExecuteExW(&mut info).map_err(|e| format!("打开系统属性对话框失败: {e}"))?;
        }
        Ok(())
    }

    /// 展开完整 Windows 经典 Shell 右键菜单（含全部第三方 COM Shell 扩展）
    fn show_classic_shell_menu_at(
        hwnd: HWND,
        host_data: &HostWindowData,
        path: &Path,
        extended: bool,
        pt: POINT,
    ) -> Result<NativeContextMenuResult, String> {
        let path_str = path.to_string_lossy();
        let wide_path = to_wide_null(&path_str);

        unsafe {
            let mut full_pidl: *mut ITEMIDLIST = null_mut();
            SHParseDisplayName(PCWSTR(wide_path.as_ptr()), None, &mut full_pidl, 0, None)
                .map_err(|e| format!("解析 Shell 路径失败: {e}"))?;
            let _pidl_guard = PidlGuard(full_pidl);

            let mut child_pidl: *mut ITEMIDLIST = null_mut();
            let parent_folder: IShellFolder = SHBindToParent(full_pidl, Some(&mut child_pidl))
                .map_err(|e| format!("绑定父级 Shell 目录失败: {e}"))?;
            if child_pidl.is_null() {
                return Err("获取目标子项 PIDL 失败".to_string());
            }

            let pidls = [child_pidl as *const ITEMIDLIST];
            let cm: IContextMenu = parent_folder
                .GetUIObjectOf(hwnd, &pidls, None)
                .map_err(|e| format!("获取系统右键菜单接口失败: {e}"))?;

            let hmenu = CreatePopupMenu().map_err(|e| format!("创建弹出菜单失败: {e}"))?;
            let _hmenu_guard = HmenuGuard(hmenu);

            // 将 active_cm2/active_cm3 与 menu_active 生命周期严格限定在 TrackPopupMenuEx 返回前，
            // 无论 QueryContextMenu 失败、用户取消还是异常退出，Drop Guard 均必然清空转发目标
            let selected = {
                let _prev_cm3 = host_data
                    .active_cm3
                    .replace(cm.cast::<IContextMenu3>().ok());
                let _prev_cm2 = host_data
                    .active_cm2
                    .replace(cm.cast::<IContextMenu2>().ok());
                let _cm_guard = ActiveContextMenuGuard {
                    active_cm2: &host_data.active_cm2,
                    active_cm3: &host_data.active_cm3,
                };

                let flags = build_query_context_menu_flags(extended);
                cm.QueryContextMenu(hmenu, 0, ID_CMD_FIRST, ID_CMD_LAST, flags)
                    .map_err(|err| format!("填充系统右键菜单失败: {err}"))?;

                host_data.menu_active.store(true, Ordering::Release);
                let _active_guard = ActiveMenuGuard(&host_data.menu_active);

                let _ = SetForegroundWindow(hwnd);
                let tpm_flags = (TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_LEFTALIGN).0;
                let selected = TrackPopupMenuEx(hmenu, tpm_flags, pt.x, pt.y, hwnd, None);
                let _ = PostMessageW(hwnd, WM_NULL, WPARAM(0), LPARAM(0));
                selected
            };

            let invoked = if selected.0 > 0 && (selected.0 as u32) >= ID_CMD_FIRST {
                let verb_offset = (selected.0 as u32) - ID_CMD_FIRST;
                let info = CMINVOKECOMMANDINFOEX {
                    cbSize: std::mem::size_of::<CMINVOKECOMMANDINFOEX>() as u32,
                    fMask: SEE_MASK_UNICODE | CMIC_MASK_PTINVOKE,
                    hwnd,
                    lpVerb: PCSTR(verb_offset as usize as *const u8),
                    lpVerbW: PCWSTR(verb_offset as usize as *const u16),
                    nShow: SW_SHOWNORMAL.0,
                    ptInvoke: pt,
                    ..Default::default()
                };
                cm.InvokeCommand(
                    &info as *const CMINVOKECOMMANDINFOEX as *const CMINVOKECOMMANDINFO,
                )
                .map_err(|e| format!("执行系统右键菜单命令失败: {e}"))?;
                true
            } else {
                false
            };

            Ok(NativeContextMenuResult { invoked })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn rejects_empty_and_url_paths() {
        assert!(normalize_context_menu_path("").is_err());
        assert!(normalize_context_menu_path("   ").is_err());
        assert!(normalize_context_menu_path("https://example.com").is_err());
        assert!(normalize_context_menu_path("http://localhost:8080").is_err());
        assert!(normalize_context_menu_path("mailto:test@example.com").is_err());
    }

    #[test]
    fn rejects_nonexistent_local_path() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let missing = std::env::temp_dir().join(format!("deck-pane-missing-{nonce}"));
        assert!(normalize_context_menu_path(&missing.to_string_lossy()).is_err());
    }

    #[test]
    fn normalizes_existing_temp_dir_and_strips_extended_prefix() {
        let dir = std::env::temp_dir();
        let raw = dir.to_string_lossy().to_string();
        let normalized = normalize_context_menu_path(&raw).expect("临时目录应校验通过");
        assert!(normalized.exists());

        #[cfg(windows)]
        {
            let prefixed = format!(r"\\?\{}", normalized.to_string_lossy());
            let stripped =
                normalize_context_menu_path(&prefixed).expect("应能剥离盘符前的 \\\\?\\ 前缀");
            assert!(!stripped.to_string_lossy().starts_with(r"\\?\"));
        }
    }

    #[test]
    fn builds_query_flags_with_optional_extended_verbs() {
        let base = build_query_context_menu_flags(false);
        let ext = build_query_context_menu_flags(true);
        assert_eq!(base, 0x0004);
        assert_eq!(ext, 0x0104);
    }

    #[test]
    fn detects_run_as_admin_candidates() {
        assert!(supports_run_as_admin(Path::new("C:\\app\\tool.exe"), false));
        assert!(supports_run_as_admin(Path::new("C:\\app\\run.BAT"), false));
        assert!(supports_run_as_admin(Path::new("C:\\app\\app.lnk"), false));
        assert!(!supports_run_as_admin(Path::new("C:\\app\\doc.txt"), false));
        assert!(!supports_run_as_admin(Path::new("C:\\app\\tool.exe"), true));
    }

    #[test]
    fn serializes_context_menu_action_as_camel_case() {
        let serialized =
            serde_json::to_string(&ContextMenuAction::RevealInExplorer).expect("动作应可序列化");
        assert_eq!(serialized, "\"revealInExplorer\"");

        let parsed: ContextMenuAction =
            serde_json::from_str("\"runAsAdmin\"").expect("应能反序列化 camelCase 动作");
        assert_eq!(parsed, ContextMenuAction::RunAsAdmin);
    }

    #[test]
    fn rejects_invalid_paths_before_executing_action() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("应能创建测试 runtime");
        let url_res = rt.block_on(execute_context_menu_action_async(
            "https://example.com",
            ContextMenuAction::Open,
        ));
        assert!(url_res.is_err());

        let empty_res = rt.block_on(execute_context_menu_action_async(
            "   ",
            ContextMenuAction::CopyPath,
        ));
        assert!(empty_res.is_err());
    }

    #[test]
    fn validates_windows_file_names_strictly() {
        assert_eq!(
            validate_windows_file_name(" 笔记本性能修复 ").unwrap(),
            "笔记本性能修复"
        );
        assert_eq!(
            validate_windows_file_name("report_v2.docx").unwrap(),
            "report_v2.docx"
        );
        assert!(validate_windows_file_name("").is_err());
        assert!(validate_windows_file_name("   ").is_err());
        assert!(validate_windows_file_name(".").is_err());
        assert!(validate_windows_file_name("..").is_err());
        assert!(validate_windows_file_name("bad:name").is_err());
        assert!(validate_windows_file_name("a/b").is_err());
        assert!(validate_windows_file_name("tail.").is_err());
        assert!(validate_windows_file_name("CON").is_err());
        assert!(validate_windows_file_name("nul.txt").is_err());
        assert!(validate_windows_file_name("CON .txt").is_err());
        assert!(validate_windows_file_name("nul  .log").is_err());
        assert!(validate_windows_file_name("LPT1 .docx").is_err());
    }

    #[test]
    fn renames_and_duplicates_local_files_and_dirs_safely() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("deck-pane-ctx-test-{nonce}"));
        std::fs::create_dir_all(&root).expect("应能创建测试目录");

        let file_a = root.join("hello.txt");
        let file_b = root.join("exist.txt");
        std::fs::write(&file_a, "abc").expect("应能写入测试文件");
        std::fs::write(&file_b, "xyz").expect("应能写入对比文件");

        // 防止覆盖同目录已有文件
        assert!(rename_local_path_sync(&file_a.to_string_lossy(), "exist.txt").is_err());

        // 正常重命名
        let renamed =
            rename_local_path_sync(&file_a.to_string_lossy(), "world.txt").expect("重命名应成功");
        assert_eq!(renamed.new_name, "world.txt");
        assert!(Path::new(&renamed.new_path).exists());
        assert!(!file_a.exists());

        // 创建连续副本不覆盖
        let dup1 =
            duplicate_local_path_sync(Path::new(&renamed.new_path)).expect("首次创建副本应成功");
        assert_eq!(
            dup1.file_name().and_then(|s| s.to_str()),
            Some("world - 副本.txt")
        );
        let dup2 = duplicate_local_path_sync(Path::new(&renamed.new_path))
            .expect("二次创建副本应递增编号");
        assert_eq!(
            dup2.file_name().and_then(|s| s.to_str()),
            Some("world - 副本 (2).txt")
        );

        // ZIP 路径避让
        let zip1 =
            resolve_zip_target_path(Path::new(&renamed.new_path)).expect("应能解析 ZIP 路径");
        assert_eq!(zip1.file_name().and_then(|s| s.to_str()), Some("world.zip"));
        std::fs::write(&zip1, "zip").expect("应能占位 ZIP");
        let zip2 =
            resolve_zip_target_path(Path::new(&renamed.new_path)).expect("应能递增 ZIP 编号");
        assert_eq!(
            zip2.file_name().and_then(|s| s.to_str()),
            Some("world (2).zip")
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
