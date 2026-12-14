//! 分区壁纸按内容单独保存，布局历史只引用摘要。同一张图用于多个分区时只存一份。
use crate::commands::AppState;
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::Path;
use tauri::State;

const MAX_BYTES: usize = 256 * 1024;

fn check_image(data: &[u8]) -> Result<(), String> {
    if data.len() > MAX_BYTES
        || data.len() < 20
        || !data.starts_with(b"RIFF")
        || &data[8..12] != b"WEBP"
        || !matches!(&data[12..16], b"VP8 " | b"VP8L" | b"VP8X")
    {
        return Err("分区壁纸必须为不超过 256 KB 的 WebP 缩略图".into());
    }
    Ok(())
}

fn store(dir: &Path, bytes: &[u8]) -> Result<String, String> {
    check_image(bytes)?;
    let id = format!("{:x}", Sha256::digest(bytes));
    fs::create_dir_all(dir).map_err(|e| format!("创建壁纸目录失败：{e}"))?;
    let target = dir.join(format!("{id}.webp"));
    if target.is_file() && read(dir, &id).is_ok() {
        return Ok(id);
    }
    let tmp = dir.join(format!("{id}-{}.tmp", rand::random::<u64>()));
    let result = fs::write(&tmp, bytes).and_then(|_| fs::rename(&tmp, target));
    if let Err(e) = result {
        let _ = fs::remove_file(tmp);
        return Err(format!("保存分区壁纸失败：{e}"));
    }
    Ok(id)
}

fn read(dir: &Path, id: &str) -> Result<Vec<u8>, String> {
    if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("无效的分区壁纸编号".into());
    }
    let file = dir.join(format!("{id}.webp"));
    if fs::metadata(&file).map_err(|_| "分区壁纸不存在")?.len() > MAX_BYTES as u64 {
        return Err("分区壁纸超出大小限制".into());
    }
    let bytes = fs::read(file).map_err(|e| format!("读取分区壁纸失败：{e}"))?;
    check_image(&bytes)?;
    if format!("{:x}", Sha256::digest(&bytes)) != id {
        return Err("分区壁纸校验失败".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub fn save_organizer_wallpaper(
    state: State<'_, AppState>,
    data: String,
) -> Result<String, String> {
    if data.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err("分区壁纸过大".into());
    }
    let bytes = STANDARD.decode(data).map_err(|_| "壁纸编码无效")?;
    store(&state.paths.config_dir.join("organizer-wallpapers"), &bytes)
}

#[tauri::command]
pub fn load_organizer_wallpaper(state: State<'_, AppState>, id: String) -> Result<String, String> {
    let bytes = read(&state.paths.config_dir.join("organizer-wallpapers"), &id)?;
    Ok(format!("data:image/webp;base64,{}", STANDARD.encode(bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wallpaper_round_trip_and_dedup() {
        let dir = std::env::temp_dir().join(format!("deck-organizer-{}", rand::random::<u64>()));
        let bytes = STANDARD
            .decode("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA")
            .unwrap();
        let id = store(&dir, &bytes).unwrap();
        assert_eq!(store(&dir, &bytes).unwrap(), id);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        assert_eq!(read(&dir, &id).unwrap(), bytes);
        let file = dir.join(format!("{id}.webp"));
        fs::write(&file, b"broken").unwrap();
        assert!(read(&dir, &id).is_err());
        fs::remove_file(file).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn rejects_invalid_images_and_ids() {
        let dir = Path::new(".");
        assert!(read(dir, "../config/cards.json").is_err());
        assert!(read(dir, &".".repeat(64)).is_err());
        assert!(check_image(&[]).is_err());
        assert!(check_image(&vec![0; MAX_BYTES + 1]).is_err());
    }
}
