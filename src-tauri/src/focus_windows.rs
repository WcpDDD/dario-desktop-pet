//! Windows 专属窗口 / 会话 / 终端 / 浏览器标签页精准聚焦路由（与 macOS focus.rs 完全隔离）
//!
//! 覆盖能力：
//! - Antigravity：rusqlite 只读查侧边栏标题 → 激活窗口 → 等待物理修饰键释放 → Win32 剪贴板 + SendInput `Ctrl+K → Ctrl+A → Ctrl+V → Enter`
//! - Cursor / Grok Build：优先 `cursor://` Deep Link，兜底 EnumWindows 抬起 Grok Build / 项目窗口
//! - Codex Desktop & OpenCode Desktop：优先 `codex://` / `opencode://` Deep Link，兜底进程窗口激活
//! - DeepSeek Harness (dsh web)：Windows UI Automation (`IUIAutomation`) 遍历 Edge/Chrome/Brave/Vivaldi 标签页与地址栏原地切 Tab，绝不重复开新窗
//! - Windsurf / VS Code / IDE 内置终端：按父进程可执行文件 + 工作区项目标题精准前置
//! - Windows Terminal / WezTerm / WSL tmux / PowerShell / Git Bash：窗格/标签页/窗口级精准聚焦

use crate::models::{FocusTarget, TaskItem};
use crate::platform_win::{
    force_foreground_hwnd, is_url_protocol_registered, read_antigravity_title_sqlite, shell_open,
    CREATE_NO_WINDOW,
};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use windows::core::{Interface, PWSTR, VARIANT};
use windows::Win32::Foundation::{BOOL, CloseHandle, GlobalFree, HANDLE, HWND, LPARAM};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED,
};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationInvokePattern, IUIAutomationSelectionItemPattern,
    IUIAutomationValuePattern, TreeScope_Descendants, UIA_ControlTypePropertyId,
    UIA_EditControlTypeId, UIA_InvokePatternId, UIA_SelectionItemPatternId,
    UIA_TabItemControlTypeId, UIA_ValuePatternId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_A, VK_CONTROL, VK_K, VK_LWIN, VK_MENU, VK_RETURN, VK_RWIN,
    VK_SHIFT, VK_V,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
    IsWindowVisible,
};

const CF_UNICODETEXT_FMT: u32 = 13;

struct ComGuard(bool);

impl ComGuard {
    fn init() -> Self {
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        Self(hr.is_ok())
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

#[derive(Debug, Clone)]
struct WinInfo {
    hwnd: HWND,
    pid: u32,
    exe_name: String, // lowercase basename, e.g. "cursor.exe"
    class_name: String,
    title: String,
}

fn is_real_session_id(sid: &str) -> bool {
    let s = sid.trim();
    s.len() >= 8
        && !s.starts_with("sess_")
        && !s.starts_with("test_")
        && !s.starts_with("smoke-")
        && !s.starts_with("tour_")
}

fn query_process_exe_basename(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut size,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if !ok || size == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..size as usize]);
        Path::new(&full)
            .file_name()
            .and_then(|n| n.to_str())
            .map(|s| s.to_ascii_lowercase())
    }
}

fn enum_visible_windows() -> Vec<WinInfo> {
    unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let title_len = GetWindowTextLengthW(hwnd);
        let mut class_buf = [0u16; 256];
        let class_len = GetClassNameW(hwnd, &mut class_buf) as usize;
        let class_name = String::from_utf16_lossy(&class_buf[..class_len]);

        if title_len <= 0 && class_name != "CASCADIA_HOSTING_WINDOW_CLASS" {
            return BOOL(1);
        }

        let mut title_buf = vec![0u16; (title_len.max(0) as usize) + 2];
        let actual_len = if title_len > 0 {
            GetWindowTextW(hwnd, &mut title_buf) as usize
        } else {
            0
        };
        let title = String::from_utf16_lossy(&title_buf[..actual_len]);

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let exe_name = query_process_exe_basename(pid).unwrap_or_default();

        let list = &mut *(lparam.0 as *mut Vec<WinInfo>);
        list.push(WinInfo {
            hwnd,
            pid,
            exe_name,
            class_name,
            title,
        });
        BOOL(1)
    }

    let mut list: Vec<WinInfo> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(callback), LPARAM(&mut list as *mut _ as isize));
    }
    list
}

fn find_best_window<'a>(
    windows: &'a [WinInfo],
    exe_names: &[&str],
    preferred_keywords: &[&str],
    preferred_pid: Option<u32>,
) -> Option<&'a WinInfo> {
    let candidates: Vec<&WinInfo> = windows
        .iter()
        .filter(|w| exe_names.iter().any(|e| w.exe_name.eq_ignore_ascii_case(e)))
        .collect();
    if candidates.is_empty() {
        return None;
    }

    // 1. 优先匹配关键词（如项目名 / "Grok Build" / "Agents"）
    for kw in preferred_keywords {
        let kw_low = kw.trim().to_ascii_lowercase();
        if kw_low.is_empty() {
            continue;
        }
        if let Some(hit) = candidates
            .iter()
            .find(|w| w.title.to_ascii_lowercase().contains(&kw_low))
        {
            return Some(*hit);
        }
    }

    // 2. 匹配捕获到的父进程 PID
    if let Some(pid) = preferred_pid {
        if let Some(hit) = candidates.iter().find(|w| w.pid == pid) {
            return Some(*hit);
        }
    }

    // 3. 兜底返回第一个有标题的可见主窗口
    candidates
        .iter()
        .find(|w| !w.title.trim().is_empty())
        .or_else(|| candidates.first())
        .copied()
}

/// Windows 平台任务会话精准聚焦总入口
pub fn focus_task_session(task: &TaskItem) -> Result<String, String> {
    let target = &task.focus_target;
    let workspace = target.workspace.as_deref().or(task.cwd.as_deref());
    let project_name = workspace
        .and_then(|p| Path::new(p).file_name())
        .and_then(|s| s.to_str())
        .map(str::to_string);

    let agent_low = task.agent.to_ascii_lowercase();

    // =========================================================================
    // 1. 专属桌面 Agent 协议路由（Antigravity / Cursor / Codex / OpenCode / DSH / Windsurf）
    // =========================================================================

    // 1a. Antigravity（单窗口多会话：激活窗口 → Ctrl+K → Ctrl+A → Ctrl+V → Enter）
    //     注意：仅在任务本身是 Antigravity 或属于终端 CLI Agent（非 WorkBuddy/Cursor/Windsurf/DSH 等独立 GUI 应用）
    //     时才按 parent_exe == "antigravity.exe" 路由，避免在 Antigravity 内拉起其它独立 GUI Agent 时被误劫持！
    let is_dedicated_other_gui = matches!(
        agent_low.as_str(),
        "cursor" | "workbuddy" | "windsurf" | "dsh" | "deepseek-harness" | "deepseek"
    ) || crate::agent_contract::lookup_custom_focus_url_template(&agent_low).is_some();
    if agent_low == "antigravity"
        || (!is_dedicated_other_gui
            && (target
                .app_name
                .as_deref()
                .map(|a| a.eq_ignore_ascii_case("Antigravity"))
                .unwrap_or(false)
                || target
                    .parent_exe
                    .as_deref()
                    .map(|e| e.eq_ignore_ascii_case("antigravity.exe"))
                    .unwrap_or(false)))
    {
        return focus_antigravity_conversation(task, project_name.as_deref());
    }

    // 1b. Cursor / Grok Build
    if agent_low == "cursor" {
        return focus_cursor_or_grok_build(task, project_name.as_deref());
    }

    // 1b-2. WorkBuddy Desktop App（Windows 实机主进程为 `versions/<ver>/WorkBuddy-app.exe`，启动器为 `WorkBuddy.exe`）：
    //       先校验协议注册（国区 `workbuddy://` / 海外 `workbuddy-ai://`）避免弹出 Store 提示框，
    //       触发深链切会话后同步强制前置 `WorkBuddy-app.exe` 主窗绕过 Windows 前台锁；无有效 session_id 时直接按进程前置！
    if agent_low == "workbuddy" {
        const WORKBUDDY_EXES: &[&str] = &[
            "workbuddy-app.exe",
            "workbuddy.exe",
            "workbuddy-ai-app.exe",
            "workbuddy-ai.exe",
        ];
        let wins = enum_visible_windows();
        let mut kws: Vec<&str> = Vec::new();
        if let Some(p) = project_name.as_deref() {
            kws.push(p);
        }
        if !task.title.trim().is_empty() {
            kws.push(task.title.trim());
        }
        if is_real_session_id(&task.session_id) {
            let scheme = if is_url_protocol_registered("workbuddy") {
                Some("workbuddy")
            } else if is_url_protocol_registered("workbuddy-ai") {
                Some("workbuddy-ai")
            } else {
                None
            };
            if let Some(proto) = scheme {
                let url = format!("{}://chat/{}", proto, task.session_id.trim());
                if shell_open(&url).is_ok() {
                    // 给单实例转发 IPC 留出极短窗口后主动拉起主窗，避免任务栏仅橙色闪烁不置顶
                    thread::sleep(Duration::from_millis(120));
                    let fresh_wins = enum_visible_windows();
                    if let Some(w) = find_best_window(&fresh_wins, WORKBUDDY_EXES, &kws, target.parent_pid) {
                        force_foreground_hwnd(w.hwnd);
                    }
                    return Ok(format!("已精准切入 WorkBuddy 会话 · {}", task.title));
                }
            }
        }
        if let Some(w) = find_best_window(&wins, WORKBUDDY_EXES, &kws, target.parent_pid) {
            force_foreground_hwnd(w.hwnd);
            return Ok(format!(
                "已聚焦 WorkBuddy · {}",
                project_name.as_deref().unwrap_or(&task.title)
            ));
        }
    }

    // 1c. Codex Desktop App
    let is_codex_desktop = target
        .parent_exe
        .as_deref()
        .map(|e| e.eq_ignore_ascii_case("codex.exe") || e.eq_ignore_ascii_case("chatgpt.exe"))
        .unwrap_or(false)
        || (agent_low == "codex"
            && target.wt_session.is_none()
            && target.term_program.is_none()
            && target.tmux_pane.is_none()
            && target.wezterm_pane.is_none());

    if is_codex_desktop {
        if is_real_session_id(&task.session_id) {
            let url = format!("codex://threads/{}", task.session_id.trim());
            if shell_open(&url).is_ok() {
                return Ok(format!("已精准打开 Codex 线程 · {}", task.title));
            }
        }
        let wins = enum_visible_windows();
        let kws: Vec<&str> = project_name.as_deref().into_iter().collect();
        if let Some(w) = find_best_window(&wins, &["codex.exe", "chatgpt.exe"], &kws, target.parent_pid) {
            force_foreground_hwnd(w.hwnd);
            return Ok(format!(
                "已聚焦 Codex · {}",
                project_name.as_deref().unwrap_or(&task.title)
            ));
        }
    }

    // 1d. OpenCode Desktop App
    if agent_low == "opencode"
        && target.wt_session.is_none()
        && target.term_program.is_none()
        && target.tmux_pane.is_none()
        && target.wezterm_pane.is_none()
    {
        let wins = enum_visible_windows();
        let has_desktop = wins.iter().any(|w| w.exe_name == "opencode.exe");
        if has_desktop && is_real_session_id(&task.session_id) {
            let url = format!("opencode://session/{}", task.session_id.trim());
            if shell_open(&url).is_ok() {
                return Ok(format!("已精准打开 OpenCode 会话 · {}", task.title));
            }
        }
        let kws: Vec<&str> = project_name.as_deref().into_iter().collect();
        if let Some(w) = find_best_window(&wins, &["opencode.exe"], &kws, target.parent_pid) {
            force_foreground_hwnd(w.hwnd);
            return Ok(format!(
                "已聚焦 OpenCode · {}",
                project_name.as_deref().unwrap_or(&task.title)
            ));
        }
    }

    // 1e. DeepSeek Harness (dsh web)：UI Automation 原地切回已有浏览器标签页，不重复弹新窗！
    if agent_low == "dsh" {
        return focus_dsh_web_session(task);
    }

    // 1f. Windsurf Cascade
    if agent_low == "windsurf" {
        return focus_by_exes(
            &["windsurf.exe"],
            "Windsurf",
            project_name.as_deref(),
            target.parent_pid,
            &task.title,
        );
    }

    // 1g. 统一 Agent 扩展包声明的自定义深度链接模板（~/.dario-pet/agents/<id>/agent.json -> focus.urlTemplate）
    //     在 Windows 上先校验协议注册（http/https 或已注册的自定义协议），避免未安装客户端时触发 Microsoft Store 弹窗。
    if is_real_session_id(&task.session_id) {
        if let Some((app_label, tpl)) =
            crate::agent_contract::lookup_custom_focus_url_template(&agent_low)
        {
            let sid = task.session_id.trim();
            if sid
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                let url = tpl.replace("{sessionId}", sid);
                let scheme_ok = url
                    .split_once("://")
                    .map(|(s, _)| {
                        s.eq_ignore_ascii_case("http")
                            || s.eq_ignore_ascii_case("https")
                            || is_url_protocol_registered(s)
                    })
                    .unwrap_or(false);
                if scheme_ok && shell_open(&url).is_ok() {
                    let label = app_label.unwrap_or_else(|| task.visual.name.clone());
                    return Ok(format!(
                        "已通过扩展深度链接直达 {} 会话 · {}",
                        label, task.title
                    ));
                }
            }
        }
    }

    // =========================================================================
    // 2. 终端复用器与 Windows 终端 / IDE 内置终端精准路由
    // =========================================================================

    // 2a. tmux（本机 MSYS2/Cygwin 或 WSL 内 tmux 精确切回 Window/Pane）
    if let Some(pane) = target.tmux_pane.as_deref().filter(|s| !s.is_empty()) {
        let sock = target.tmux_socket.as_deref().filter(|s| !s.is_empty());
        let mut tried_native = false;
        {
            let mut sel_win = Command::new("tmux");
            let mut sel_pane = Command::new("tmux");
            sel_win.creation_flags(CREATE_NO_WINDOW);
            sel_pane.creation_flags(CREATE_NO_WINDOW);
            if let Some(s) = sock {
                sel_win.args(["-S", s]);
                sel_pane.args(["-S", s]);
            }
            if sel_win.args(["select-window", "-t", pane]).output().map(|o| o.status.success()).unwrap_or(false) {
                let _ = sel_pane.args(["select-pane", "-t", pane]).output();
                tried_native = true;
            }
        }
        if !tried_native {
            let mut wsl_win = Command::new("wsl.exe");
            wsl_win.creation_flags(CREATE_NO_WINDOW).arg("tmux");
            if let Some(s) = sock {
                wsl_win.args(["-S", s]);
            }
            let _ = wsl_win.args(["select-window", "-t", pane]).output();
            let mut wsl_pane = Command::new("wsl.exe");
            wsl_pane.creation_flags(CREATE_NO_WINDOW).arg("tmux");
            if let Some(s) = sock {
                wsl_pane.args(["-S", s]);
            }
            let _ = wsl_pane.args(["select-pane", "-t", pane]).output();
        }
    }

    // 2b. WezTerm 原生窗格聚焦
    if let Some(wez_pane) = target.wezterm_pane.as_deref().filter(|s| !s.is_empty()) {
        let _ = Command::new("wezterm")
            .args(["cli", "activate-pane", "--pane-id", wez_pane])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        let _ = focus_by_exes(
            &["wezterm-gui.exe"],
            "WezTerm",
            project_name.as_deref(),
            target.parent_pid,
            &task.title,
        );
        return Ok(format!("已切回 WezTerm 窗格 #{}", wez_pane));
    }

    // 2c. Windows Terminal（CASCADIA_HOSTING_WINDOW_CLASS + UIA 标签页匹配）
    let is_wt = target.wt_session.is_some()
        || target
            .parent_exe
            .as_deref()
            .map(|e| e.eq_ignore_ascii_case("windowsterminal.exe"))
            .unwrap_or(false)
        || target
            .app_name
            .as_deref()
            .map(|a| a.eq_ignore_ascii_case("Windows Terminal"))
            .unwrap_or(false);

    if is_wt {
        if let Ok(msg) = focus_windows_terminal(project_name.as_deref(), &task.title, target.parent_pid) {
            return Ok(msg);
        }
    }

    // 2d. 按捕获到的 Windows 父进程可执行文件精准前置（支持 Cursor / Windsurf / VS Code 内置终端 & 各类终端）
    if let Some(pexe) = target.parent_exe.as_deref().filter(|s| !s.trim().is_empty()) {
        let label = resolve_windows_display_name(&task.agent, target);
        if let Ok(msg) = focus_by_exes(&[pexe], &label, project_name.as_deref(), target.parent_pid, &task.title) {
            return Ok(msg);
        }
    }

    // 2e. 按 app_name / term_program 推导目标可执行文件兜底
    let (fallback_exes, label) = infer_fallback_exes(&task.agent, target);
    focus_by_exes(
        &fallback_exes,
        &label,
        project_name.as_deref(),
        target.parent_pid,
        &task.title,
    )
}

fn focus_by_exes(
    exes: &[&str],
    display_name: &str,
    project_name: Option<&str>,
    parent_pid: Option<u32>,
    fallback_title: &str,
) -> Result<String, String> {
    let wins = enum_visible_windows();
    let mut kws: Vec<&str> = Vec::new();
    if let Some(p) = project_name {
        kws.push(p);
    }
    if let Some(w) = find_best_window(&wins, exes, &kws, parent_pid) {
        force_foreground_hwnd(w.hwnd);
        return Ok(format!(
            "已精准聚焦 {} · {}",
            display_name,
            project_name.unwrap_or(fallback_title)
        ));
    }
    Err(format!("未找到正在运行的 {} 窗口", display_name))
}

fn focus_cursor_or_grok_build(task: &TaskItem, project_name: Option<&str>) -> Result<String, String> {
    let sid = task.session_id.trim();
    if is_real_session_id(sid) {
        let deeplink = format!("cursor://anysphere.cursor-deeplink/agent?id={}", sid);
        if shell_open(&deeplink).is_ok() {
            return Ok(format!(
                "已精准打开 Cursor / Grok Build 会话 · {}",
                task.title
            ));
        }
    }

    let wins = enum_visible_windows();
    let mut kws = vec!["Grok Build", "Agents"];
    if let Some(p) = project_name {
        kws.push(p);
    }
    if let Some(w) = find_best_window(&wins, &["cursor.exe"], &kws, task.focus_target.parent_pid) {
        force_foreground_hwnd(w.hwnd);
        return Ok(format!(
            "已聚焦 Cursor · {}",
            project_name.unwrap_or(&task.title)
        ));
    }
    Err("未找到正在运行的 Cursor 窗口".into())
}

/// Antigravity Windows 精准切会话：
/// 1) 只读查询 `~/.gemini/antigravity/conversation_summaries.db` 获取最新侧边栏真实标题；
/// 2) 激活 `Antigravity.exe` 主窗口；
/// 3) 等待物理修饰键全部松开后，通过 Win32 剪贴板 + `SendInput` 发送 `Ctrl+K → Ctrl+A → Ctrl+V → Enter`；
/// 4) 延迟 260ms 恢复原剪贴板内容。
fn focus_antigravity_conversation(task: &TaskItem, project_name: Option<&str>) -> Result<String, String> {
    let query = read_antigravity_title_sqlite(&task.session_id)
        .or_else(|| {
            task.focus_target
                .window_title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| task.title.trim().to_string());

    let wins = enum_visible_windows();
    let kws: Vec<&str> = project_name.into_iter().collect();
    let Some(win) = find_best_window(&wins, &["antigravity.exe"], &kws, task.focus_target.parent_pid) else {
        return Err("未找到正在运行的 Antigravity 窗口".into());
    };
    force_foreground_hwnd(win.hwnd);

    if query.is_empty() || query == "AGY 会话" {
        return Ok("已激活 Antigravity".into());
    }

    let prev_clip = read_clipboard();
    if write_clipboard(&query).is_err() {
        return Ok(format!("已激活 Antigravity · {}", query));
    }

    wait_for_modifiers_released(Duration::from_millis(900));
    thread::sleep(Duration::from_millis(80));

    post_key_combo(VK_K, true); // Ctrl+K: 打开 Antigravity 会话搜索框
    thread::sleep(Duration::from_millis(240));
    post_key_combo(VK_A, true); // Ctrl+A: 选中残留搜索词
    thread::sleep(Duration::from_millis(40));
    post_key_combo(VK_V, true); // Ctrl+V: 粘贴精准会话标题
    thread::sleep(Duration::from_millis(340));
    post_key_combo(VK_RETURN, false); // Enter: 回车切入会话

    if let Some(old) = prev_clip {
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(260));
            let _ = write_clipboard(&old);
        });
    }

    Ok(format!("已精准切入 Antigravity · {}", query))
}

/// Windows Terminal 精准定位窗口并通过 UI Automation 切换对应标签页
fn focus_windows_terminal(
    project_name: Option<&str>,
    fallback_title: &str,
    parent_pid: Option<u32>,
) -> Result<String, String> {
    let wins = enum_visible_windows();
    let wt_wins: Vec<&WinInfo> = wins
        .iter()
        .filter(|w| {
            w.exe_name == "windowsterminal.exe" || w.class_name == "CASCADIA_HOSTING_WINDOW_CLASS"
        })
        .collect();
    if wt_wins.is_empty() {
        return Err("未找到正在运行的 Windows Terminal 窗口".into());
    }

    let needle = project_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());

    // 先尝试通过 UIA 在所有 Windows Terminal 窗口中搜索匹配的标签页并直接选中
    if let Some(ref kw) = needle {
        let _com = ComGuard::init();
        if let Ok(uia) = unsafe { CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER) } {
            for w in &wt_wins {
                if try_select_uia_tab(&uia, w.hwnd, &[kw.as_str()]) {
                    force_foreground_hwnd(w.hwnd);
                    return Ok(format!("已切回 Windows Terminal 标签页 · {}", project_name.unwrap_or(fallback_title)));
                }
            }
        }
    }

    let kws: Vec<&str> = project_name.into_iter().collect();
    if let Some(w) = find_best_window(&wins, &["windowsterminal.exe"], &kws, parent_pid) {
        force_foreground_hwnd(w.hwnd);
        return Ok(format!(
            "已激活 Windows Terminal · {}",
            project_name.unwrap_or(fallback_title)
        ));
    }

    force_foreground_hwnd(wt_wins[0].hwnd);
    Ok(format!("已激活 Windows Terminal · {}", fallback_title))
}

/// DeepSeek Harness (dsh web) Windows 精准聚焦（UI Automation 原地切 Tab，不重复弹新窗口！）：
/// 1) 遍历运行中的 Edge / Chrome / Brave / Vivaldi / Arc / Chromium 窗口；
/// 2) 检查当前地址栏 URL 与全部 `TabItem` 标题，命中已有 `127.0.0.1:3080` / `localhost:3080` / `DeepSeek` 标签页时直接原地选中并置顶；
/// 3) Firefox 走窗口标题匹配兜底；
/// 4) 仅当所有浏览器均未打开 DSH 页面时，通过 `ShellExecuteW` 打开一次。
fn focus_dsh_web_session(task: &TaskItem) -> Result<String, String> {
    let url = task
        .focus_target
        .url
        .as_deref()
        .map(str::trim)
        .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
        .unwrap_or("http://127.0.0.1:3080/");

    let host_needle = url
        .split("://")
        .nth(1)
        .and_then(|rest| rest.split('/').next())
        .unwrap_or("127.0.0.1:3080")
        .to_ascii_lowercase();

    let session_param = if is_real_session_id(&task.session_id) {
        format!("session={}", task.session_id.trim()).to_ascii_lowercase()
    } else {
        String::new()
    };

    const CHROMIUM_BROWSERS: &[(&str, &str)] = &[
        ("msedge.exe", "Microsoft Edge"),
        ("chrome.exe", "Google Chrome"),
        ("brave.exe", "Brave Browser"),
        ("vivaldi.exe", "Vivaldi"),
        ("arc.exe", "Arc"),
        ("chromium.exe", "Chromium"),
    ];

    let wins = enum_visible_windows();
    {
        let _com = ComGuard::init();
        if let Ok(uia) = unsafe { CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER) } {
            let mut host_match: Option<(HWND, &'static str)> = None;

            for w in &wins {
                let Some(&(_, browser_label)) = CHROMIUM_BROWSERS
                    .iter()
                    .find(|(exe, _)| w.exe_name.eq_ignore_ascii_case(exe))
                else {
                    continue;
                };

                // 1) 检查该浏览器当前激活标签的地址栏是否已是目标 DSH 页面
                if let Some(addr_url) = read_chromium_address_bar(&uia, w.hwnd) {
                    let low = addr_url.to_ascii_lowercase();
                    let is_dsh = low.contains(&host_needle)
                        || low.contains("127.0.0.1:3080")
                        || low.contains("localhost:3080");
                    if is_dsh {
                        if !session_param.is_empty() && low.contains(&session_param) {
                            force_foreground_hwnd(w.hwnd);
                            return Ok(format!("已原地切回 {} 对应 DSH 会话 · {}", browser_label, task.title));
                        }
                        if host_match.is_none() {
                            host_match = Some((w.hwnd, browser_label));
                        }
                    }
                }

                // 2) 遍历该窗口的 UIA TabItem 列表，优先精准命中标题或 DeepSeek/DSH/3080 标签页并原地 Select
                let exact_needles: Vec<String> = [
                    if !session_param.is_empty() { Some(task.session_id.trim().to_ascii_lowercase()) } else { None },
                    {
                        let t = task.title.trim().to_ascii_lowercase();
                        if t.len() >= 3 && !t.starts_with("dsh ") { Some(t) } else { None }
                    },
                ]
                .into_iter()
                .flatten()
                .collect();
                let exact_refs: Vec<&str> = exact_needles.iter().map(String::as_str).collect();

                if !exact_refs.is_empty() && try_select_uia_tab(&uia, w.hwnd, &exact_refs) {
                    force_foreground_hwnd(w.hwnd);
                    return Ok(format!("已原地切回 {} 对应 DSH 标签页 · {}", browser_label, task.title));
                }

                let generic_needles = [host_needle.as_str(), "127.0.0.1:3080", "localhost:3080", "deepseek", "dsh"];
                if try_select_uia_tab(&uia, w.hwnd, &generic_needles) {
                    force_foreground_hwnd(w.hwnd);
                    return Ok(format!("已复用 {} 的 DSH 标签页 · {}", browser_label, task.title));
                }
            }

            if let Some((hwnd, browser_label)) = host_match {
                force_foreground_hwnd(hwnd);
                return Ok(format!("已复用 {} 的 DSH 标签页 · {}", browser_label, task.title));
            }
        }
    }

    // Firefox 窗口标题兜底
    for w in &wins {
        if w.exe_name == "firefox.exe" {
            let low = w.title.to_ascii_lowercase();
            if low.contains("deepseek") || low.contains("3080") || low.contains(&host_needle) {
                force_foreground_hwnd(w.hwnd);
                return Ok(format!("已切回 Firefox DSH 窗口 · {}", task.title));
            }
        }
    }

    shell_open(url)?;
    Ok(format!("已打开 DeepSeek Harness Web UI · {}", task.title))
}

fn read_chromium_address_bar(uia: &IUIAutomation, hwnd: HWND) -> Option<String> {
    unsafe {
        let root = uia.ElementFromHandle(hwnd).ok()?;
        let cond = uia
            .CreatePropertyCondition(
                UIA_ControlTypePropertyId,
                &VARIANT::from(UIA_EditControlTypeId.0 as i32),
            )
            .ok()?;
        let edits = root.FindAll(TreeScope_Descendants, &cond).ok()?;
        let count = edits.Length().ok()?;
        for i in 0..count.min(12) {
            let Ok(el) = edits.GetElement(i) else {
                continue;
            };
            let Ok(pat_unk) = el.GetCurrentPattern(UIA_ValuePatternId) else {
                continue;
            };
            let Ok(val_pat) = pat_unk.cast::<IUIAutomationValuePattern>() else {
                continue;
            };
            if let Ok(bstr) = val_pat.CurrentValue() {
                let s = bstr.to_string();
                if s.contains("127.0.0.1") || s.contains("localhost") || s.contains("http://") || s.contains("https://") {
                    return Some(s);
                }
            }
        }
    }
    None
}

fn try_select_uia_tab(uia: &IUIAutomation, hwnd: HWND, needles_lower: &[&str]) -> bool {
    unsafe {
        let Ok(root) = uia.ElementFromHandle(hwnd) else {
            return false;
        };
        let Ok(cond) = uia.CreatePropertyCondition(
            UIA_ControlTypePropertyId,
            &VARIANT::from(UIA_TabItemControlTypeId.0 as i32),
        ) else {
            return false;
        };
        let Ok(tabs) = root.FindAll(TreeScope_Descendants, &cond) else {
            return false;
        };
        let Ok(count) = tabs.Length() else {
            return false;
        };
        for i in 0..count.min(64) {
            let Ok(tab) = tabs.GetElement(i) else {
                continue;
            };
            let Ok(name_bstr) = tab.CurrentName() else {
                continue;
            };
            let name_low = name_bstr.to_string().to_ascii_lowercase();
            if needles_lower.iter().any(|n| !n.is_empty() && name_low.contains(n)) {
                if let Ok(pat_unk) = tab.GetCurrentPattern(UIA_SelectionItemPatternId) {
                    if let Ok(sel) = pat_unk.cast::<IUIAutomationSelectionItemPattern>() {
                        if sel.Select().is_ok() {
                            return true;
                        }
                    }
                }
                if let Ok(pat_unk) = tab.GetCurrentPattern(UIA_InvokePatternId) {
                    if let Ok(inv) = pat_unk.cast::<IUIAutomationInvokePattern>() {
                        if inv.Invoke().is_ok() {
                            return true;
                        }
                    }
                }
                let _ = tab.SetFocus();
                return true;
            }
        }
    }
    false
}

fn wait_for_modifiers_released(max_wait: Duration) {
    const MODS: &[VIRTUAL_KEY] = &[VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN];
    let start = Instant::now();
    while start.elapsed() < max_wait {
        let any_down = MODS.iter().any(|&vk| unsafe {
            (GetAsyncKeyState(vk.0 as i32) as u16 & 0x8000) != 0
        });
        if !any_down {
            return;
        }
        thread::sleep(Duration::from_millis(15));
    }
}

fn make_key_input(vk: VIRTUAL_KEY, key_up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if key_up {
                    KEYEVENTF_KEYUP
                } else {
                    KEYBD_EVENT_FLAGS(0)
                },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn post_key_combo(vk: VIRTUAL_KEY, with_ctrl: bool) {
    unsafe {
        if with_ctrl {
            let down = [make_key_input(VK_CONTROL, false)];
            SendInput(&down, std::mem::size_of::<INPUT>() as i32);
            thread::sleep(Duration::from_millis(18));
        }

        let k_down = [make_key_input(vk, false)];
        SendInput(&k_down, std::mem::size_of::<INPUT>() as i32);
        thread::sleep(Duration::from_millis(28));

        let k_up = [make_key_input(vk, true)];
        SendInput(&k_up, std::mem::size_of::<INPUT>() as i32);

        if with_ctrl {
            thread::sleep(Duration::from_millis(18));
            let c_up = [make_key_input(VK_CONTROL, true)];
            SendInput(&c_up, std::mem::size_of::<INPUT>() as i32);
        }
    }
}

fn open_clipboard_retry() -> Result<(), String> {
    for _ in 0..8 {
        if unsafe { OpenClipboard(HWND::default()).is_ok() } {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(15));
    }
    Err("无法打开 Windows 剪贴板".into())
}

fn read_clipboard() -> Option<String> {
    open_clipboard_retry().ok()?;
    let res = unsafe {
        let handle = GetClipboardData(CF_UNICODETEXT_FMT).ok();
        let out = handle.and_then(|h| {
            let ptr = GlobalLock(windows::Win32::Foundation::HGLOBAL(h.0)) as *const u16;
            if ptr.is_null() {
                return None;
            }
            let mut len = 0usize;
            while *ptr.add(len) != 0 && len < 65_536 {
                len += 1;
            }
            let slice = std::slice::from_raw_parts(ptr, len);
            let s = String::from_utf16_lossy(slice);
            let _ = GlobalUnlock(windows::Win32::Foundation::HGLOBAL(h.0));
            Some(s)
        });
        let _ = CloseClipboard();
        out
    };
    res
}

fn write_clipboard(text: &str) -> Result<(), String> {
    open_clipboard_retry()?;
    let wide: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = wide.len() * std::mem::size_of::<u16>();

    let result = unsafe {
        if let Err(e) = EmptyClipboard() {
            let _ = CloseClipboard();
            return Err(format!("清空剪贴板失败: {}", e));
        }
        let Ok(hmem) = GlobalAlloc(GMEM_MOVEABLE, bytes) else {
            let _ = CloseClipboard();
            return Err("分配剪贴板内存失败".into());
        };
        let ptr = GlobalLock(hmem) as *mut u16;
        if ptr.is_null() {
            let _ = GlobalFree(hmem);
            let _ = CloseClipboard();
            return Err("锁定剪贴板内存失败".into());
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr, wide.len());
        let _ = GlobalUnlock(hmem);

        let set_res = SetClipboardData(CF_UNICODETEXT_FMT, HANDLE(hmem.0));
        let _ = CloseClipboard();
        if set_res.is_err() {
            let _ = GlobalFree(hmem);
            Err("写入剪贴板失败".into())
        } else {
            Ok(())
        }
    };
    result
}

fn resolve_windows_display_name(agent: &str, target: &FocusTarget) -> String {
    if let Some(app) = target.app_name.as_deref().filter(|s| !s.trim().is_empty()) {
        return app.to_string();
    }
    if let Some(exe) = target.parent_exe.as_deref() {
        match exe.to_ascii_lowercase().as_str() {
            "cursor.exe" => return "Cursor".into(),
            "windsurf.exe" => return "Windsurf".into(),
            "antigravity.exe" => return "Antigravity".into(),
            "workbuddy-app.exe" | "workbuddy.exe" | "workbuddy-ai-app.exe" | "workbuddy-ai.exe" => {
                return "WorkBuddy".into();
            }
            "code.exe" | "code - insiders.exe" => return "Visual Studio Code".into(),
            "codex.exe" | "chatgpt.exe" => return "Codex".into(),
            "opencode.exe" => return "OpenCode".into(),
            "windowsterminal.exe" => return "Windows Terminal".into(),
            "wezterm-gui.exe" => return "WezTerm".into(),
            "alacritty.exe" => return "Alacritty".into(),
            "pwsh.exe" | "powershell.exe" => return "PowerShell".into(),
            "cmd.exe" => return "Command Prompt".into(),
            "mintty.exe" => return "Git Bash".into(),
            _ => {}
        }
    }
    match agent.to_ascii_lowercase().as_str() {
        "cursor" => "Cursor".into(),
        "windsurf" => "Windsurf".into(),
        "antigravity" => "Antigravity".into(),
        "workbuddy" => "WorkBuddy".into(),
        "codex" => "Codex".into(),
        "opencode" => "OpenCode".into(),
        _ => "Windows Terminal".into(),
    }
}

fn infer_fallback_exes(agent: &str, target: &FocusTarget) -> (Vec<&'static str>, String) {
    let label = resolve_windows_display_name(agent, target);
    let low_app = label.to_ascii_lowercase();
    if low_app.contains("cursor") {
        return (vec!["cursor.exe"], label);
    }
    if low_app.contains("windsurf") {
        return (vec!["windsurf.exe"], label);
    }
    if low_app.contains("antigravity") {
        return (vec!["antigravity.exe"], label);
    }
    if low_app.contains("workbuddy") {
        return (
            vec![
                "workbuddy-app.exe",
                "workbuddy.exe",
                "workbuddy-ai-app.exe",
                "workbuddy-ai.exe",
            ],
            label,
        );
    }
    if low_app.contains("visual studio code") || low_app.contains("vscode") {
        return (vec!["code.exe", "code - insiders.exe"], label);
    }
    if low_app.contains("wezterm") {
        return (vec!["wezterm-gui.exe"], label);
    }
    if low_app.contains("alacritty") {
        return (vec!["alacritty.exe"], label);
    }
    if low_app.contains("warp") {
        return (vec!["warp.exe"], label);
    }
    if low_app.contains("powershell") {
        return (vec!["windowsterminal.exe", "pwsh.exe", "powershell.exe"], label);
    }
    (
        vec!["windowsterminal.exe", "wezterm-gui.exe", "pwsh.exe", "powershell.exe", "cmd.exe", "code.exe"],
        label,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enum_visible_windows_succeeds() {
        let wins = enum_visible_windows();
        // 桌面环境至少应能枚举而不崩溃
        let _ = wins.len();
    }

    #[test]
    fn clipboard_roundtrip_preserves_unicode() {
        let prev = read_clipboard();
        let sample = "达里奥 Windows 剪贴板测试 🍊";
        if write_clipboard(sample).is_ok() {
            assert_eq!(read_clipboard().as_deref(), Some(sample));
        }
        if let Some(old) = prev {
            let _ = write_clipboard(&old);
        }
    }
}
