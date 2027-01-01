//! Windows 专属平台适配层（与 macOS 实现完全隔离）
//!
//! 职责：
//! - 透明置顶无焦点窗口样式（WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | HWND_TOPMOST）
//! - Win32 光标位置采集（GetCursorPos，供 30Hz 智能鼠标穿透与全局视线追踪使用）
//! - 突破 Windows 前台激活锁的窗口前置（AttachThreadInput + SetForegroundWindow）
//! - 资源管理器打开目录 / 选中文件（explorer.exe，免黑框闪烁）
//! - 进程存活探测（OpenProcess + GetExitCodeProcess，僵尸 PID 自动回收）
//! - 托盘图标动态数字角标渲染（替代 macOS 菜单栏 title）
//! - Antigravity SQLite 只读标题查询（rusqlite bundled，零外部依赖）

pub use crate::tray_badge::render_tray_badge_icon;

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicIsize, Ordering};

use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, HWND, POINT};
use windows::Win32::System::Registry::{RegCloseKey, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ};
use windows::Win32::System::Threading::{
    AttachThreadInput, GetCurrentThreadId, GetExitCodeProcess, OpenProcess,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetCursorPos, GetForegroundWindow, GetWindowLongPtrW,
    GetWindowThreadProcessId, IsIconic, IsWindow, SetForegroundWindow, SetWindowLongPtrW,
    SetWindowPos, ShowWindow, GWL_EXSTYLE, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE, SW_RESTORE, SW_SHOW, SW_SHOWNOACTIVATE, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW,
};

pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const STILL_ACTIVE_CODE: u32 = 259;

/// 进入太鼓键盘模式前记录用户原有的前台窗口（IDE/浏览器），按 Esc 老板键退出时 0.01 秒还原焦点！
static PREV_FOREGROUND_HWND: AtomicIsize = AtomicIsize::new(0);

pub fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

/// 为桌宠窗口应用 Windows 透明置顶 + 不抢焦点（WS_EX_NOACTIVATE）+ 隐藏任务栏/Alt-Tab（WS_EX_TOOLWINDOW）
pub fn setup_pet_window(win: &tauri::WebviewWindow) {
    let _ = win.set_always_on_top(true);
    if let Ok(raw_hwnd) = win.hwnd() {
        let hwnd = HWND(raw_hwnd.0 as *mut _);
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let next = ex | (WS_EX_NOACTIVATE.0 as isize) | (WS_EX_TOOLWINDOW.0 as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        }
    }
    let _ = win.show();
}

/// 太鼓摸鱼模式开关时，在 Windows 下临时移除/恢复 WS_EX_NOACTIVATE，确保 D/F/J/K/Space/Esc 键盘直达 WebView2：
/// - 幂等防抖：若已在太鼓前台聚焦态则跳过 SetWindowPos，杜绝高频鼠标敲鼓时的 DWM 抖动；
/// - 老板键还原：进入前记录原 IDE 前台 HWND，按 Esc 退出时自动交还焦点回 IDE！
pub fn set_pet_keyboard_focus(win: &tauri::WebviewWindow, enabled: bool) {
    let Ok(raw_hwnd) = win.hwnd() else {
        return;
    };
    let hwnd = HWND(raw_hwnd.0 as *mut _);
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let has_noactivate = (ex & (WS_EX_NOACTIVATE.0 as isize)) != 0;

        if enabled {
            let fg = GetForegroundWindow();
            if !has_noactivate && fg == hwnd {
                // 已经处于无 NOACTIVATE 且位于前台，无需重复触发 SetWindowPos / AttachThreadInput
                return;
            }
            if !fg.0.is_null() && fg != hwnd {
                PREV_FOREGROUND_HWND.store(fg.0 as isize, Ordering::Relaxed);
            }
            if has_noactivate {
                let next = ex & !(WS_EX_NOACTIVATE.0 as isize);
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
            let _ = win.set_ignore_cursor_events(false);
            force_foreground_hwnd(hwnd);
            let _ = win.set_focus();
        } else {
            if !has_noactivate {
                let next = ex | (WS_EX_NOACTIVATE.0 as isize);
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
            let prev_raw = PREV_FOREGROUND_HWND.swap(0, Ordering::Relaxed);
            if prev_raw != 0 {
                let prev = HWND(prev_raw as *mut _);
                if prev != hwnd && IsWindow(prev).as_bool() {
                    let _ = force_foreground_hwnd(prev);
                }
            }
        }
    }
}

/// 强制将指定 HWND 前置（自动还原最小化并通过 AttachThreadInput 绕过 Windows 前台焦点锁）
pub fn force_foreground_hwnd(hwnd: HWND) -> bool {
    if hwnd.0.is_null() {
        return false;
    }
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }

        let fg = GetForegroundWindow();
        let cur_tid = GetCurrentThreadId();
        let fg_tid = if !fg.0.is_null() {
            GetWindowThreadProcessId(fg, None)
        } else {
            0
        };
        let target_tid = GetWindowThreadProcessId(hwnd, None);

        let attached_fg = fg_tid != 0 && fg_tid != cur_tid
            && AttachThreadInput(cur_tid, fg_tid, true).as_bool();
        let attached_target = target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid
            && AttachThreadInput(cur_tid, target_tid, true).as_bool();

        let _ = BringWindowToTop(hwnd);
        let ok = SetForegroundWindow(hwnd).as_bool();

        if attached_target {
            let _ = AttachThreadInput(cur_tid, target_tid, false);
        }
        if attached_fg {
            let _ = AttachThreadInput(cur_tid, fg_tid, false);
        }

        ok
    }
}

/// 置顶并激活控制中心 Dashboard 窗口
pub fn bring_window_front(win: &tauri::WebviewWindow) {
    let _ = win.show();
    let _ = win.unminimize();
    if let Ok(raw_hwnd) = win.hwnd() {
        let hwnd = HWND(raw_hwnd.0 as *mut _);
        force_foreground_hwnd(hwnd);
    }
    let _ = win.set_focus();
}

/// 获取当前物理屏幕坐标下的系统鼠标位置（零权限、不阻塞 UI 线程）
pub fn current_cursor_pos() -> Option<(f64, f64)> {
    let mut pt = POINT::default();
    unsafe {
        GetCursorPos(&mut pt).ok()?;
    }
    Some((pt.x as f64, pt.y as f64))
}

/// 检查指定 URL 协议（如 `workbuddy` / `workbuddy-ai`）是否已在 Windows 注册表注册，
/// 避免未安装对应客户端时触发系统「在 Microsoft Store 中查找应用」弹窗，同时支持自动识别国区/海外版协议。
pub fn is_url_protocol_registered(scheme: &str) -> bool {
    let trimmed = scheme.trim().trim_end_matches(':');
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '+' || c == '.')
    {
        return false;
    }
    let subkey = to_wide_null(&format!("Software\\Classes\\{}", trimmed));
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let mut hkey = HKEY::default();
        let status = unsafe {
            RegOpenKeyExW(
                root,
                PCWSTR(subkey.as_ptr()),
                0,
                KEY_READ,
                &mut hkey,
            )
        };
        if status.is_ok() {
            unsafe {
                let _ = RegCloseKey(hkey);
            }
            return true;
        }
    }
    false
}

/// 使用 ShellExecuteW 安全打开 URL / Deep Link（cursor://、codex://、opencode://、workbuddy://、http(s)://）
pub fn shell_open(target: &str) -> Result<(), String> {
    let verb = to_wide_null("open");
    let file = to_wide_null(target);
    let ret = unsafe {
        ShellExecuteW(
            HWND::default(),
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOW,
        )
    };
    // ShellExecuteW 返回值 > 32 表示成功
    if (ret.0 as isize) > 32 {
        Ok(())
    } else {
        Err(format!("ShellExecuteW 打开 {} 失败 (code={})", target, ret.0 as isize))
    }
}

/// 在 Windows 资源管理器中打开指定目录
pub fn open_dir_in_explorer(dir: &Path) {
    let _ = Command::new("explorer.exe")
        .arg(dir)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

/// 在 Windows 资源管理器中定位并高亮选中文件
pub fn reveal_file_in_explorer(path: &Path) {
    let arg = format!("/select,\"{}\"", path.display());
    let _ = Command::new("explorer.exe")
        .raw_arg(arg)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

/// 检测指定 PID 进程是否仍在运行（用于自动清理已异常退出的僵尸运行任务）
pub fn is_pid_alive(pid: u32) -> bool {
    if pid <= 1 {
        return false;
    }
    unsafe {
        match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            Ok(handle) => {
                let mut exit_code: u32 = 0;
                let ok = GetExitCodeProcess(handle, &mut exit_code).is_ok();
                let _ = CloseHandle(handle);
                ok && exit_code == STILL_ACTIVE_CODE
            }
            Err(err) => err.code() == ERROR_ACCESS_DENIED.to_hresult(),
        }
    }
}

/// 通过内嵌 rusqlite 只读查询 Antigravity 会话侧边栏标题（零外部 sqlite3.exe 依赖）
pub fn read_antigravity_title_sqlite(conversation_id: &str) -> Option<String> {
    let cid = conversation_id.trim();
    if cid.is_empty()
        || !cid
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    let db_path = crate::models::resolve_home_dir()
        .join(".gemini")
        .join("antigravity")
        .join("conversation_summaries.db");
    if !db_path.is_file() {
        return None;
    }
    let conn = rusqlite::Connection::open_with_flags(
        &db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(120));
    let mut stmt = conn
        .prepare("SELECT title FROM conversation_summaries WHERE conversation_id = ?1 LIMIT 1")
        .ok()?;
    let title: String = stmt.query_row([cid], |row| row.get(0)).ok()?;
    let trimmed = title.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_process_is_alive_and_exited_child_is_dead() {
        assert!(is_pid_alive(std::process::id()));

        let mut child = Command::new("cmd")
            .args(["/C", "exit 0"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .unwrap();
        let pid = child.id();
        let _ = child.wait();
        assert!(!is_pid_alive(pid));
    }

    #[test]
    fn cursor_pos_returns_some_on_windows() {
        let pos = current_cursor_pos();
        assert!(pos.is_some());
    }

    #[test]
    fn url_protocol_registry_probe_works() {
        assert!(is_url_protocol_registered("http"));
        assert!(!is_url_protocol_registered("dario-definitely-nonexistent-scheme-xyz"));
        assert!(!is_url_protocol_registered("bad scheme/../../"));
    }
}
