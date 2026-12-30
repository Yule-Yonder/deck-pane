// 胶囊窗口防夺焦：显示时不激活、不进 Alt+Tab、不占任务栏
#[cfg(windows)]
pub fn mark_clickable_overlay(hwnd: isize) -> bool {
    // 复用公共隐藏工具：去掉 APPWINDOW、补上 TOOLWINDOW 并移除任务栏项；
    // 不加 WS_EX_NOACTIVATE，避免胶囊列表点击与滚轮失效
    crate::win32::window_visibility::hide_from_taskbar_and_switchers(hwnd)
}

/// 不激活地显示窗口（SW_SHOWNOACTIVATE），并重申置顶层级避免被其它窗口遮挡
#[cfg(windows)]
pub fn show_without_activate(hwnd: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, ShowWindow, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SW_SHOWNOACTIVATE,
    };
    let handle = HWND(hwnd as *mut core::ffi::c_void);
    // SAFETY: hwnd 来自 Tauri WebviewWindow::hwnd() 返回的当前进程有效窗口句柄；
    // SetWindowPos 与 ShowWindow 均为 Win32 同步窗口状态调用，不夺取焦点且不接管所有权。
    unsafe {
        let _ = SetWindowPos(
            handle,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
        ShowWindow(handle, SW_SHOWNOACTIVATE).as_bool()
    }
}

#[cfg(not(windows))]
pub fn mark_clickable_overlay(_hwnd: isize) -> bool {
    false
}

#[cfg(not(windows))]
pub fn show_without_activate(_hwnd: isize) -> bool {
    false
}
