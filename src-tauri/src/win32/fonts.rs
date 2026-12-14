// 本机已安装字体家族枚举：只读取系统字体名，不加载、不分发任何字体文件
//
// 版权边界：本模块只返回字体的「家族名字符串」，前端用 CSS `font-family` 引用系统已装字体，
// 因此安装包里不会出现任何 .ttf/.otf/.woff2 文件，零字体分发风险。

/// 非 Windows 平台的安全回退字体名（仅用于交叉编译与单测，不参与打包分发）
pub const FALLBACK_FONT_NAMES: &[&str] = &[
    "Arial",
    "Consolas",
    "Courier New",
    "Microsoft YaHei UI",
    "Segoe UI",
    "Segoe UI Symbol",
    "SimSun",
];

/// 过滤 `@` 开头的竖排字体与空白名，按名称去重并排序
///
/// Windows 会为少数亚洲字体额外注册一个 `@字体名` 的竖排变体，
/// 这类名字在 CSS 里没有意义，反而会让用户在下拉框里看到一堆重复项。
pub fn normalize_font_names(names: Vec<String>) -> Vec<String> {
    let mut cleaned: Vec<String> = names
        .into_iter()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty() && !name.starts_with('@'))
        .collect();
    // 先按小写排序（稳定排序保留原始出现顺序），保证大小写不同的同名项相邻再去重，
    // 这样「Segoe UI」与「SEGOE UI」只会留下一项，且保留系统给出的原始大小写写法。
    cleaned.sort_by_key(|name| name.to_lowercase());
    cleaned.dedup_by(|current, previous| current.eq_ignore_ascii_case(previous));
    cleaned
}

/// 枚举本机已安装字体家族名（Windows：GDI `EnumFontFamiliesExW`）
#[cfg(windows)]
pub fn list_system_fonts() -> Result<Vec<String>, String> {
    windows_impl::enum_installed_fonts()
}

/// 非 Windows 平台安全回退：返回常见安全字体名，保证前端列表与单测不会拿到空数组
#[cfg(not(windows))]
pub fn list_system_fonts() -> Result<Vec<String>, String> {
    Ok(normalize_font_names(
        FALLBACK_FONT_NAMES
            .iter()
            .map(|name| name.to_string())
            .collect(),
    ))
}

#[cfg(windows)]
mod windows_impl {
    use super::normalize_font_names;
    use std::cell::RefCell;
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::Graphics::Gdi::EnumFontFamiliesExW;
    use windows::Win32::Graphics::Gdi::GetDC;
    use windows::Win32::Graphics::Gdi::ReleaseDC;
    use windows::Win32::Graphics::Gdi::DEFAULT_CHARSET;
    use windows::Win32::Graphics::Gdi::LOGFONTW;
    use windows::Win32::Graphics::Gdi::TEXTMETRICW;

    thread_local! {
        /// 枚举回调期间的字体名收集槽：回调由 GDI 同步调用，线程局部量比裸指针更安全
        static FONT_NAMES: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    }

    /// `EnumFontFamiliesExW` 回调：把当前字体家族名塞进收集槽，返回 1 表示继续枚举
    unsafe extern "system" fn collect_font_family(
        logfont: *const LOGFONTW,
        _text_metric: *const TEXTMETRICW,
        _font_type: u32,
        _param: LPARAM,
    ) -> i32 {
        if !logfont.is_null() {
            let face = (*logfont).lfFaceName;
            let end = face
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(face.len());
            if end > 0 {
                if let Some(slice) = face.get(..end) {
                    if let Ok(name) = String::from_utf16(slice) {
                        FONT_NAMES.with(|slot| slot.borrow_mut().push(name));
                    }
                }
            }
        }
        // 返回非 0 继续枚举下一个字体
        1
    }

    /// 通过屏幕 DC 枚举全部字体家族（字符集取 DEFAULT_CHARSET，覆盖中西文字体）
    pub fn enum_installed_fonts() -> Result<Vec<String>, String> {
        FONT_NAMES.with(|slot| slot.borrow_mut().clear());
        // 安全说明：GetDC/ReleaseDC 成对出现，枚举在同一个线程内同步完成，
        // 回调只读 logfont 且不外传指针，因此整段 unsafe 的边界是自洽的。
        unsafe {
            let hdc = GetDC(None);
            if hdc.is_invalid() {
                return Err("获取屏幕设备上下文失败，无法枚举本机字体".to_string());
            }
            // 字符集取 DEFAULT_CHARSET 才能同时枚举中西文字体家族
            let logfont = LOGFONTW {
                lfCharSet: DEFAULT_CHARSET,
                ..Default::default()
            };
            EnumFontFamiliesExW(hdc, &logfont, Some(collect_font_family), LPARAM(0), 0);
            let _ = ReleaseDC(None, hdc);
        }
        let collected = FONT_NAMES.with(|slot| {
            let mut guard = slot.borrow_mut();
            std::mem::take(&mut *guard)
        });
        Ok(normalize_font_names(collected))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_filters_vertical_faces_and_blank_names() {
        let normalized = normalize_font_names(vec![
            "@Microsoft YaHei".to_string(),
            "  Arial  ".to_string(),
            "".to_string(),
            "   ".to_string(),
            "Arial".to_string(),
            "segoe ui".to_string(),
        ]);
        assert_eq!(
            normalized,
            vec!["Arial".to_string(), "segoe ui".to_string()]
        );
    }

    #[test]
    fn normalize_sorts_alphabetically_and_dedups_case_insensitively() {
        let normalized = normalize_font_names(vec![
            "Segoe UI".to_string(),
            "Arial".to_string(),
            "SEGOE UI".to_string(),
            "Consolas".to_string(),
        ]);
        assert_eq!(
            normalized,
            vec![
                "Arial".to_string(),
                "Consolas".to_string(),
                "Segoe UI".to_string()
            ]
        );
    }

    #[test]
    fn list_system_fonts_returns_unique_non_vertical_names() {
        let fonts = list_system_fonts().expect("枚举本机字体不应失败");
        assert!(!fonts.is_empty(), "本机字体列表不应为空");
        let mut seen = std::collections::BTreeSet::new();
        for name in &fonts {
            assert!(!name.trim().is_empty(), "字体名不应为空白");
            assert!(!name.starts_with('@'), "竖排字体 {} 应被过滤", name);
            assert!(
                seen.insert(name.to_lowercase()),
                "字体名 {} 出现了重复项",
                name
            );
        }
    }
}
