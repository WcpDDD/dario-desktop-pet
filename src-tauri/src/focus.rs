use crate::models::TaskItem;
#[cfg(target_os = "macos")]
use crate::models::FocusTarget;
#[cfg(target_os = "macos")]
use std::io::Write;
#[cfg(target_os = "macos")]
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;

#[cfg(target_os = "macos")]
pub fn is_accessibility_trusted() -> bool {
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }
    unsafe { AXIsProcessTrusted() }
}

#[cfg(not(target_os = "macos"))]
pub fn is_accessibility_trusted() -> bool {
    true
}

#[cfg(target_os = "macos")]
pub fn open_accessibility_settings() {
    let _ = Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .spawn();
}

#[cfg(not(target_os = "macos"))]
pub fn open_accessibility_settings() {}

#[cfg(target_os = "macos")]
fn is_real_session_id(sid: &str) -> bool {
    let s = sid.trim();
    s.len() >= 8
        && !s.starts_with("sess_")
        && !s.starts_with("test_")
        && !s.starts_with("smoke-")
        && !s.starts_with("tour_")
}

#[cfg(target_os = "macos")]
fn app_bundle_exists(app_name: &str) -> bool {
    Path::new("/Applications").join(app_name).exists()
        || dirs::home_dir()
            .map(|h| h.join("Applications").join(app_name).exists())
            .unwrap_or(false)
}

/// 根据任务捕获到的宿主指纹，精准前置对应 Agent 的对应窗口 / 终端标签页 / 会话
#[cfg(target_os = "linux")]
pub fn focus_task_session(task: &TaskItem) -> Result<String, String> {
    crate::focus_linux::focus_task_session(task)
}

#[cfg(target_os = "windows")]
pub fn focus_task_session(task: &TaskItem) -> Result<String, String> {
    crate::focus_windows::focus_task_session(task)
}

/// 根据任务捕获到的 macOS 宿主指纹，精准前置对应 Agent 的对应窗口 / 终端标签页 / 会话
#[cfg(target_os = "macos")]
pub fn focus_task_session(task: &TaskItem) -> Result<String, String> {
    let target = &task.focus_target;
    let workspace = target.workspace.as_deref().or(task.cwd.as_deref());
    let project_name = workspace
        .and_then(|p| Path::new(p).file_name())
        .and_then(|s| s.to_str())
        .map(str::to_string);

    let agent_low = task.agent.to_lowercase();

    // =========================================================================
    // 1. 专属桌面 Agent 协议路由（Antigravity / Cursor / Codex App / OpenCode App / Windsurf）
    // =========================================================================

    // 1a. Antigravity（单窗口多会话：激活 Antigravity → ⌘K 搜索精准标题 → 回车直达）
    if agent_low == "antigravity"
        || target
            .app_name
            .as_deref()
            .map(|a| a.eq_ignore_ascii_case("Antigravity"))
            .unwrap_or(false)
    {
        return focus_antigravity_conversation(task);
    }

    // 1b. Cursor / Grok Build（官方深度链接 `cursor://anysphere.cursor-deeplink/agent?id=<id>` + Bundle ID 兜底）
    if agent_low == "cursor" {
        return focus_cursor_or_grok_build(task, project_name.as_deref());
    }

    // 1c. Codex Desktop App（Codex.app / 合并后的 ChatGPT.app，Bundle ID 均为 `com.openai.codex`）
    //     非终端会话或明确来自 `com.openai.codex` 时，优先通过官方 `codex://threads/<thread-id>` 直达线程，
    //     兜底按 Bundle ID `com.openai.codex` 激活桌面窗口（绝不误跳 Terminal.app！）
    let is_codex_desktop = target.bundle_id.as_deref() == Some("com.openai.codex")
        || (agent_low == "codex"
            && target.term_program.is_none()
            && target.tty.is_none()
            && target.tmux_pane.is_none());

    if is_codex_desktop {
        if is_real_session_id(&task.session_id) {
            let url = format!("codex://threads/{}", task.session_id.trim());
            if Command::new("open")
                .arg(&url)
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
            {
                return Ok(format!("已精准打开 Codex 线程 · {}", task.title));
            }
        }
        return focus_ide_by_bundle_and_project(
            "com.openai.codex",
            "Codex",
            project_name.as_deref(),
            None,
            &task.title,
        );
    }

    // 1d. OpenCode Desktop App（非终端运行且安装了 OpenCode.app 时，用官方 `opencode://session/<id>` 直达！）
    if agent_low == "opencode"
        && target.term_program.is_none()
        && target.tty.is_none()
        && is_real_session_id(&task.session_id)
        && app_bundle_exists("OpenCode.app")
    {
        let url = format!("opencode://session/{}", task.session_id.trim());
        if Command::new("open")
            .arg(&url)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return Ok(format!("已精准打开 OpenCode 会话 · {}", task.title));
        }
    }

    // 1e. DeepSeek Harness (dsh web): 优先在已打开的浏览器中切回 127.0.0.1:3080 / localhost:3080 标签页，
    //     不重复开一堆新 Tab；若未打开则用默认浏览器直接打开 Web UI！
    if agent_low == "dsh" {
        return focus_dsh_web_session(task);
    }

    // 1f. WorkBuddy 腾讯桌面智能体：优先用官方原生深链 `workbuddy://chat/<session_id>` 直达精确会话，
    //     若无有效 session_id 再兜底按 Bundle ID（国内版 `com.tencent.workbuddy.mac` / 国际版 `com.workbuddy.workbuddy`）激活窗口！
    if agent_low == "workbuddy" {
        if is_real_session_id(&task.session_id) {
            let url = format!("workbuddy://chat/{}", task.session_id.trim());
            if Command::new("open")
                .arg(&url)
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
            {
                return Ok(format!("已精准切入 WorkBuddy 会话 · {}", task.title));
            }
        }
        let bundle_id = match target.bundle_id.as_deref() {
            Some(b) if b.eq_ignore_ascii_case("com.workbuddy.workbuddy") => "com.workbuddy.workbuddy",
            _ => "com.tencent.workbuddy.mac",
        };
        return focus_ide_by_bundle_and_project(
            bundle_id,
            "WorkBuddy",
            project_name.as_deref(),
            workspace,
            &task.title,
        );
    }

    // 1e. Windsurf Cascade（注意：windsurf://cascade/newChat 会新建对话，严禁调用！应按 Bundle ID 精准抬起对应工作区窗口）
    if agent_low == "windsurf" {
        return focus_ide_by_bundle_and_project(
            "com.exafunction.windsurf",
            "Windsurf",
            project_name.as_deref(),
            workspace,
            &task.title,
        );
    }

    // 1f. 统一 Agent 扩展包声明的自定义深度链接模板（~/.dario-pet/agents/<id>/agent.json -> focus.urlTemplate）
    if is_real_session_id(&task.session_id) {
        if let Some((app_label, tpl)) = crate::agent_contract::lookup_custom_focus_url_template(&agent_low) {
            let sid = task.session_id.trim();
            if sid.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                let url = tpl.replace("{sessionId}", sid);
                if Command::new("open")
                    .arg(&url)
                    .output()
                    .map(|o| o.status.success())
                    .unwrap_or(false)
                {
                    let label = app_label.unwrap_or_else(|| task.visual.name.clone());
                    return Ok(format!("已通过扩展深度链接直达 {} 会话 · {}", label, task.title));
                }
            }
        }
    }

    // =========================================================================
    // 2. 终端复用器与终端标签页级精准聚焦（Claude Code / Codex CLI / Gemini CLI / OpenCode TUI）
    // =========================================================================

    // 2a. tmux 精确切到对应 Window & Pane（支持自定义 socket `-S`），并反查宿主终端的真实 client_tty
    let mut tmux_outer_tty: Option<String> = None;
    if let Some(pane) = target.tmux_pane.as_deref().filter(|s| !s.is_empty()) {
        let sock = target.tmux_socket.as_deref().filter(|s| !s.is_empty());
        let mut sel_win = Command::new("tmux");
        let mut sel_pane = Command::new("tmux");
        if let Some(s) = sock {
            sel_win.args(["-S", s]);
            sel_pane.args(["-S", s]);
        }
        let _ = sel_win.args(["select-window", "-t", pane]).output();
        let _ = sel_pane.args(["select-pane", "-t", pane]).output();
        tmux_outer_tty = resolve_tmux_client_tty(pane, sock);
    }
    let effective_tty = tmux_outer_tty
        .as_deref()
        .or_else(|| target.tty.as_deref().filter(|s| !s.is_empty()));

    // 2b. iTerm2 精准定位到具体 Tab / Split Pane（优先 ITERM_SESSION_ID，兜底 TTY 精确匹配！）
    let is_iterm = target.iterm_session_id.is_some()
        || target
            .bundle_id
            .as_deref()
            .map(|b| b == "com.googlecode.iterm2")
            .unwrap_or(false)
        || target
            .term_program
            .as_deref()
            .map(|t| t.to_lowercase().contains("iterm"))
            .unwrap_or(false);

    if is_iterm {
        if let Some(iterm_id) = target.iterm_session_id.as_deref().filter(|s| !s.is_empty()) {
            let unique_id = iterm_id.split(':').last().unwrap_or(iterm_id);
            let script = format!(
                r#"tell application id "com.googlecode.iterm2"
                    activate
                    repeat with w in windows
                        repeat with t in tabs of w
                            repeat with s in sessions of t
                                if unique ID of s is "{}" then
                                    select t
                                    select s
                                    set index of w to 1
                                    return "ok"
                                end if
                            end repeat
                        end repeat
                    end repeat
                end tell
                error "not_found""#,
                escape_applescript(unique_id)
            );
            if run_osascript(&script).is_ok() {
                return Ok(format!(
                    "已切回 iTerm2 精确会话 ({})",
                    project_name.as_deref().unwrap_or(&task.title)
                ));
            }
        }
        if let Some(tty) = effective_tty {
            let script = format!(
                r#"tell application id "com.googlecode.iterm2"
                    activate
                    repeat with w in windows
                        repeat with t in tabs of w
                            repeat with s in sessions of t
                                if tty of s is "{}" then
                                    select t
                                    select s
                                    set index of w to 1
                                    return "ok"
                                end if
                            end repeat
                        end repeat
                    end repeat
                end tell
                error "not_found""#,
                escape_applescript(tty)
            );
            if run_osascript(&script).is_ok() {
                return Ok(format!("已切回 iTerm2 精确标签页 ({})", tty));
            }
        }
        let _ = Command::new("open")
            .args(["-b", "com.googlecode.iterm2"])
            .output();
        return Ok(format!(
            "已激活 iTerm2 ({})",
            project_name.as_deref().unwrap_or(&task.title)
        ));
    }

    // 2c. macOS 自带 Terminal.app：用 TTY 设备名精准定位到具体标签页（无需辅助功能权限！）
    let is_apple_terminal = target
        .bundle_id
        .as_deref()
        .map(|b| b == "com.apple.Terminal")
        .unwrap_or(false)
        || target
            .term_program
            .as_deref()
            .map(|t| t.eq_ignore_ascii_case("Apple_Terminal"))
            .unwrap_or(false);

    if is_apple_terminal {
        if let Some(tty) = effective_tty {
            let script = format!(
                r#"tell application id "com.apple.Terminal"
                    activate
                    repeat with w in windows
                        repeat with t in tabs of w
                            if tty of t is "{}" then
                                set selected of t to true
                                set index of w to 1
                                return "ok"
                            end if
                        end repeat
                    end repeat
                end tell
                error "not_found""#,
                escape_applescript(tty)
            );
            if run_osascript(&script).is_ok() {
                return Ok(format!(
                    "已切回 Terminal.app 精确标签页 ({})",
                    project_name.as_deref().unwrap_or(tty)
                ));
            }
        }
        let _ = Command::new("open")
            .args(["-b", "com.apple.Terminal"])
            .output();
        return Ok(format!(
            "已激活 Terminal.app ({})",
            project_name.as_deref().unwrap_or(&task.title)
        ));
    }

    // 2d. Ghostty：使用官方 AppleScript 字典按工作目录精准定位到对应窗口与 Tab！
    let is_ghostty = target
        .bundle_id
        .as_deref()
        .map(|b| b == "com.mitchellh.ghostty")
        .unwrap_or(false)
        || target
            .term_program
            .as_deref()
            .map(|t| t.to_lowercase().contains("ghostty"))
            .unwrap_or(false);

    if is_ghostty {
        if let Some(ws) = workspace {
            let script = format!(
                r#"tell application id "com.mitchellh.ghostty"
                    activate
                    repeat with w in windows
                        repeat with t in tabs of w
                            repeat with term in terminals of t
                                try
                                    if working directory of term contains "{}" then
                                        set selected tab of w to t
                                        set frontmost of w to true
                                        return "ok"
                                    end if
                                end try
                            end repeat
                        end repeat
                    end repeat
                end tell
                error "not_found""#,
                escape_applescript(ws)
            );
            if run_osascript(&script).is_ok() {
                return Ok(format!(
                    "已切回 Ghostty 精确标签页 · {}",
                    project_name.as_deref().unwrap_or(&task.title)
                ));
            }
        }
        let _ = Command::new("open")
            .args(["-b", "com.mitchellh.ghostty"])
            .output();
        return Ok(format!(
            "已激活 Ghostty ({})",
            project_name.as_deref().unwrap_or(&task.title)
        ));
    }

    // 2e. Kitty / WezTerm 精确窗格聚焦
    if let Some(kitty_id) = target.kitty_window_id.as_deref().filter(|s| !s.is_empty()) {
        let _ = Command::new("kitty")
            .args(["@", "focus-window", "--match", &format!("id:{}", kitty_id)])
            .output();
        let _ = open_app("kitty", None);
        return Ok(format!("已切回 Kitty 窗口 #{}", kitty_id));
    }
    if let Some(wez_pane) = target.wezterm_pane.as_deref().filter(|s| !s.is_empty()) {
        let _ = Command::new("wezterm")
            .args(["cli", "activate-pane", "--pane-id", wez_pane])
            .output();
        let _ = open_app("WezTerm", None);
        return Ok(format!("已切回 WezTerm 窗格 #{}", wez_pane));
    }

    // 2f. 如果 CLI Agent 运行在 IDE 内置终端（通过 $__CFBundleIdentifier 精确识别，避免误跳 VS Code）
    if let Some(bid) = target.bundle_id.as_deref().filter(|s| !s.is_empty()) {
        let app_label = resolve_macos_app_name(&task.agent, target);
        return focus_ide_by_bundle_and_project(
            bid,
            &app_label,
            project_name.as_deref(),
            workspace,
            &task.title,
        );
    }

    // =========================================================================
    // 3. 通用兜底（Warp / Alacritty / 其他终端与 IDE）
    // =========================================================================
    let app_name = resolve_macos_app_name(&task.agent, target);
    if let Some(proj) = project_name.as_deref() {
        if is_accessibility_trusted() && raise_window_by_title(&app_name, proj).is_ok() {
            return Ok(format!("已聚焦 {} · {}", app_name, proj));
        }
    }
    if open_app(&app_name, None).is_ok() {
        return Ok(format!(
            "已激活 {} ({})",
            app_name,
            project_name.as_deref().unwrap_or(&task.title)
        ));
    }

    Err(format!("未能找到可聚焦的应用: {}", app_name))
}

#[cfg(target_os = "macos")]
/// 按 macOS Bundle ID 激活应用并优先抬起包含项目名的窗口（绝不盲目 open <workspace> 弹新窗口）
fn focus_ide_by_bundle_and_project(
    bundle_id: &str,
    display_name: &str,
    project_name: Option<&str>,
    workspace: Option<&str>,
    fallback_title: &str,
) -> Result<String, String> {
    let activated = Command::new("open")
        .args(["-b", bundle_id])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);

    if is_accessibility_trusted() {
        if let Some(proj) = project_name {
            let script = format!(
                r#"tell application "System Events"
                    set matches to (every process whose bundle identifier is "{bid}")
                    if (count of matches) > 0 then
                        set p to item 1 of matches
                        set frontmost of p to true
                        repeat with w in windows of p
                            try
                                if name of w contains "{kw}" then
                                    perform action "AXRaise" of w
                                    return "raised"
                                end if
                            end try
                        end repeat
                    end if
                end tell
                error "not_found""#,
                bid = escape_applescript(bundle_id),
                kw = escape_applescript(proj),
            );
            if run_osascript(&script).is_ok() {
                return Ok(format!("已精准聚焦 {} · {}", display_name, proj));
            }
        }
    }

    if activated {
        return Ok(format!(
            "已激活 {} · {}",
            display_name,
            project_name.unwrap_or(fallback_title)
        ));
    }
    if let Some(ws) = workspace {
        if open_app(display_name, Some(ws)).is_ok() {
            return Ok(format!(
                "已打开 {} · {}",
                display_name,
                project_name.unwrap_or(ws)
            ));
        }
    }
    let _ = open_app(display_name, None);
    Ok(format!("已激活 {}", display_name))
}

#[cfg(target_os = "macos")]
/// Cursor / Grok Build 专属精准会话跳转：
/// 1) 若拥有真实 conversation_id，直接调用官方深度链接：`cursor://anysphere.cursor-deeplink/agent?id=<id>`
/// 2) 兜底按 Bundle ID `com.todesktop.230313mzl4w4u92` 精准前置已有 Grok Build 窗口（绝不新开 VS Code 目录窗口）。
fn focus_cursor_or_grok_build(task: &TaskItem, project_name: Option<&str>) -> Result<String, String> {
    const CURSOR_BUNDLE_ID: &str = "com.todesktop.230313mzl4w4u92";

    let sid = task.session_id.trim();
    if is_real_session_id(sid) {
        let deeplink = format!("cursor://anysphere.cursor-deeplink/agent?id={}", sid);
        if Command::new("open")
            .arg(&deeplink)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return Ok(format!(
                "已精准打开 Cursor / Grok Build 会话 · {}",
                task.title
            ));
        }
    }

    let _ = Command::new("open").args(["-b", CURSOR_BUNDLE_ID]).output();

    if is_accessibility_trusted() {
        let proj = project_name.unwrap_or("");
        let script = format!(
            r#"tell application "System Events"
                set matches to (every process whose bundle identifier is "{bid}")
                if (count of matches) > 0 then
                    set p to item 1 of matches
                    set frontmost of p to true
                    repeat with w in windows of p
                        try
                            set wname to name of w
                            if wname contains "Grok Build" or wname contains "Agents" then
                                perform action "AXRaise" of w
                                return "grok_build"
                            end if
                        end try
                    end repeat
                    if "{kw}" is not "" then
                        repeat with w in windows of p
                            try
                                if name of w contains "{kw}" then
                                    perform action "AXRaise" of w
                                    return "project"
                                end if
                            end try
                        end repeat
                    end if
                    if (count of windows of p) > 0 then
                        try
                            perform action "AXRaise" of window 1 of p
                        end try
                    end if
                    return "activated"
                end if
            end tell"#,
            bid = CURSOR_BUNDLE_ID,
            kw = escape_applescript(proj),
        );
        if run_osascript(&script).is_ok() {
            return Ok(format!(
                "已切回 Grok Build · {}",
                project_name.unwrap_or(&task.title)
            ));
        }
    }

    Ok(format!(
        "已聚焦 Grok Build / Cursor · {}",
        project_name.unwrap_or(&task.title)
    ))
}

#[cfg(target_os = "macos")]
/// 从 Antigravity 本地只读索引 `~/.gemini/antigravity/conversation_summaries.db` 读取侧边栏真实会话标题
/// 使用内嵌 rusqlite 只读参数化查询 + 120ms busy_timeout，零进程派生且不阻塞写锁
fn lookup_antigravity_title_from_sqlite(conversation_id: &str) -> Option<String> {
    let cid = conversation_id.trim();
    if cid.is_empty()
        || !cid
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    let db_path = dirs::home_dir()?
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
    let _ = conn.busy_timeout(Duration::from_millis(120));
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

#[cfg(target_os = "macos")]
/// Antigravity 精准切会话：
/// 1) 实时从 `conversation_summaries.db` 读取该 `session_id` 最新的侧边栏真实标题（避免用单条发言搜不到）；
/// 2) 等待用户物理松开 `⌘⇧J` 的修饰键（防止在 Antigravity 窗口内按快捷键时残留 Shift 把 `⌘K` 变成 `⌘⇧K`）；
/// 3) 使用独立私有 `CGEventSource` 模拟真实键盘按下序列：`⌘K → ⌘A → ⌘V → Return` 直达目标会话！
fn focus_antigravity_conversation(task: &TaskItem) -> Result<String, String> {
    let query = lookup_antigravity_title_from_sqlite(&task.session_id)
        .or_else(|| {
            task.focus_target
                .window_title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| task.title.trim().to_string());

    // 按 Bundle ID 激活 Antigravity（比 `open -a` 更稳更快，且窗口已在前台时不会产生异常焦点抖动）
    let ok = Command::new("open")
        .args(["-b", "com.google.antigravity"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !ok {
        let _ = open_app("Antigravity", None);
    }

    if query.is_empty() || query == "AGY 会话" {
        return Ok("已激活 Antigravity".into());
    }

    #[cfg(target_os = "macos")]
    {
        if is_accessibility_trusted() {
            let prev_clip = read_clipboard();
            let _ = write_clipboard(&query);

            // 关键修复：当用户在 Antigravity 窗口内按 ⌘⇧J 时，手指此时往往还按着 ⌘/⇧！
            // 必须等物理修饰键全部松开，再发送 ⌘K，否则会被 macOS 合并成 ⌘⇧K 导致搜索框打不开！
            wait_for_modifiers_released(Duration::from_millis(900));
            thread::sleep(Duration::from_millis(60));

            post_key_combo(0x28, true); // ⌘K: 打开 Antigravity 会话搜索框
            thread::sleep(Duration::from_millis(240));
            post_key_combo(0x00, true); // ⌘A: 清空搜索框内可能残留的旧搜索词
            thread::sleep(Duration::from_millis(40));
            post_key_combo(0x09, true); // ⌘V: 粘贴精准的侧边栏会话标题
            thread::sleep(Duration::from_millis(340));
            post_key_combo(0x24, false); // Return: 回车切入命中会话

            if let Some(old) = prev_clip {
                thread::spawn(move || {
                    thread::sleep(Duration::from_millis(260));
                    let _ = write_clipboard(&old);
                });
            }
            return Ok(format!("已精准切入 Antigravity · {}", query));
        } else {
            let _ = write_clipboard(&query);
            return Ok(format!(
                "已复制标题「{}」— 请在系统设置→辅助功能重新勾选 DarioPet 以启用全自动 ⌘K 切会话",
                query
            ));
        }
    }

    #[cfg(not(target_os = "macos"))]
    Ok(format!("已激活 Antigravity · {}", query))
}

#[cfg(target_os = "macos")]
fn wait_for_modifiers_released(max_wait: Duration) {
    const K_CG_EVENT_SOURCE_STATE_HID_SYSTEM_STATE: i32 = 1;
    const MOD_MASK: u64 = (1 << 17) | (1 << 18) | (1 << 19) | (1 << 20); // Shift | Ctrl | Alt | Cmd

    extern "C" {
        fn CGEventSourceFlagsState(state_id: i32) -> u64;
    }

    let start = std::time::Instant::now();
    while start.elapsed() < max_wait {
        let flags = unsafe { CGEventSourceFlagsState(K_CG_EVENT_SOURCE_STATE_HID_SYSTEM_STATE) };
        if (flags & MOD_MASK) == 0 {
            return;
        }
        thread::sleep(Duration::from_millis(15));
    }
}

#[cfg(target_os = "macos")]
fn post_key_combo(keycode: u16, with_cmd: bool) {
    const K_CG_HID_EVENT_TAP: u32 = 0;
    const K_CG_EVENT_SOURCE_STATE_PRIVATE: i32 = -1;
    const K_CG_EVENT_FLAG_MASK_COMMAND: u64 = 1 << 20;
    const K_VK_COMMAND: u16 = 0x37;

    extern "C" {
        fn CGEventSourceCreate(state_id: i32) -> *mut std::ffi::c_void;
        fn CGEventCreateKeyboardEvent(
            source: *const std::ffi::c_void,
            virtual_key: u16,
            key_down: bool,
        ) -> *mut std::ffi::c_void;
        fn CGEventSetFlags(event: *mut std::ffi::c_void, flags: u64);
        fn CGEventPost(tap: u32, event: *mut std::ffi::c_void);
        fn CFRelease(cf: *const std::ffi::c_void);
    }

    unsafe {
        // 使用独立 Private EventSource，彻底隔离外部物理键盘修饰键残留状态
        let src = CGEventSourceCreate(K_CG_EVENT_SOURCE_STATE_PRIVATE);
        let flags = if with_cmd {
            K_CG_EVENT_FLAG_MASK_COMMAND
        } else {
            0
        };

        if with_cmd {
            let cmd_down = CGEventCreateKeyboardEvent(src, K_VK_COMMAND, true);
            if !cmd_down.is_null() {
                CGEventSetFlags(cmd_down, flags);
                CGEventPost(K_CG_HID_EVENT_TAP, cmd_down);
                CFRelease(cmd_down);
            }
            thread::sleep(Duration::from_millis(18));
        }

        let down = CGEventCreateKeyboardEvent(src, keycode, true);
        if !down.is_null() {
            CGEventSetFlags(down, flags);
            CGEventPost(K_CG_HID_EVENT_TAP, down);
            CFRelease(down);
        }
        thread::sleep(Duration::from_millis(28));

        let up = CGEventCreateKeyboardEvent(src, keycode, false);
        if !up.is_null() {
            CGEventSetFlags(up, flags);
            CGEventPost(K_CG_HID_EVENT_TAP, up);
            CFRelease(up);
        }

        if with_cmd {
            thread::sleep(Duration::from_millis(18));
            let cmd_up = CGEventCreateKeyboardEvent(src, K_VK_COMMAND, false);
            if !cmd_up.is_null() {
                CGEventSetFlags(cmd_up, 0);
                CGEventPost(K_CG_HID_EVENT_TAP, cmd_up);
                CFRelease(cmd_up);
            }
        }

        if !src.is_null() {
            CFRelease(src);
        }
    }
}

#[cfg(target_os = "macos")]
fn read_clipboard() -> Option<String> {
    let cmd = Command::new("pbpaste");
    let out = run_cmd_timeout(cmd, Duration::from_millis(1500)).ok()?;
    if out.status.success() {
        Some(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
fn write_clipboard(text: &str) -> Result<(), String> {
    let mut child = Command::new("pbcopy")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(text.as_bytes());
    }
    let start = std::time::Instant::now();
    while start.elapsed() < Duration::from_millis(1500) {
        match child.try_wait() {
            Ok(Some(_)) => return Ok(()),
            Ok(None) => thread::sleep(Duration::from_millis(15)),
            Err(e) => return Err(e.to_string()),
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("pbcopy 超时".into())
}

#[cfg(target_os = "macos")]
fn resolve_macos_app_name(agent: &str, target: &FocusTarget) -> String {
    if let Some(app) = target.app_name.as_deref().filter(|s| !s.trim().is_empty()) {
        return app.to_string();
    }
    if let Some(bid) = target.bundle_id.as_deref() {
        match bid {
            "com.todesktop.230313mzl4w4u92" => return "Cursor".into(),
            "com.exafunction.windsurf" => return "Windsurf".into(),
            "com.openai.codex" => return "Codex".into(),
            "com.microsoft.VSCode" => return "Visual Studio Code".into(),
            "com.googlecode.iterm2" => return "iTerm".into(),
            "com.apple.Terminal" => return "Terminal".into(),
            "com.mitchellh.ghostty" => return "Ghostty".into(),
            "dev.warp.Warp-Stable" | "dev.warp.Warp" => return "Warp".into(),
            "com.github.wez.wezterm" => return "WezTerm".into(),
            "net.kovidgoyal.kitty" => return "kitty".into(),
            _ => {}
        }
    }
    if let Some(tp) = target.term_program.as_deref() {
        let low = tp.to_lowercase();
        if low.contains("iterm") {
            return "iTerm".into();
        }
        if low.contains("ghostty") {
            return "Ghostty".into();
        }
        if low.contains("warp") {
            return "Warp".into();
        }
        if low.contains("wezterm") {
            return "WezTerm".into();
        }
        if low.contains("apple_terminal") {
            return "Terminal".into();
        }
        if low.contains("cursor") {
            return "Cursor".into();
        }
        if low.contains("windsurf") {
            return "Windsurf".into();
        }
        if low.contains("vscode") {
            return "Visual Studio Code".into();
        }
    }
    match agent.to_lowercase().as_str() {
        "cursor" => "Cursor".into(),
        "windsurf" => "Windsurf".into(),
        "antigravity" => "Antigravity".into(),
        "zcode" => "ZCode".into(),
        _ => "Terminal".into(),
    }
}

/// 带硬超时熔断 + 异步排空管道的外部子进程执行器
/// （必须先在独立线程中并发读取 stdout/stderr，防止 `lsappinfo list` 等 >64KB 输出写满 macOS 管道缓冲区导致死锁超时！）
#[allow(dead_code)]
pub(crate) fn run_cmd_timeout(mut cmd: Command, timeout: Duration) -> Result<std::process::Output, String> {
    use std::io::Read;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();

    let out_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut p) = stdout_pipe {
            let _ = p.read_to_end(&mut buf);
        }
        buf
    });
    let err_handle = thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut p) = stderr_pipe {
            let _ = p.read_to_end(&mut buf);
        }
        buf
    });

    let start = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = out_handle.join();
                    let _ = err_handle.join();
                    return Err("子进程执行超时已自动熔断".into());
                }
                thread::sleep(Duration::from_millis(12));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = out_handle.join();
                let _ = err_handle.join();
                return Err(e.to_string());
            }
        }
    };

    let stdout = out_handle.join().unwrap_or_default();
    let stderr = err_handle.join().unwrap_or_default();
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

#[cfg(target_os = "macos")]
fn open_app(app_name: &str, path: Option<&str>) -> Result<(), String> {
    let mut cmd = Command::new("open");
    cmd.args(["-a", app_name]);
    if let Some(p) = path {
        cmd.arg(p);
    }
    let out = run_cmd_timeout(cmd, Duration::from_secs(3))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).to_string())
    }
}

#[cfg(target_os = "macos")]
fn raise_window_by_title(app_name: &str, keyword: &str) -> Result<(), String> {
    let script = format!(
        r#"tell application "{app}" to activate
        tell application "System Events"
            if exists process "{app}" then
                tell process "{app}"
                    set frontmost to true
                    repeat with w in windows
                        try
                            if name of w contains "{kw}" then
                                perform action "AXRaise" of w
                                return "raised"
                            end if
                        end try
                    end repeat
                end tell
            end if
        end tell
        error "not_found""#,
        app = escape_applescript(app_name),
        kw = escape_applescript(keyword),
    );
    run_osascript(&script)
}

#[cfg(target_os = "macos")]
fn run_osascript(script: &str) -> Result<(), String> {
    let mut cmd = Command::new("osascript");
    cmd.args(["-e", script]);
    let out = run_cmd_timeout(cmd, Duration::from_secs(3))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).to_string())
    }
}

#[cfg(target_os = "macos")]
/// 当任务运行在 tmux 内时，反查附加到该 pane 所属 session 的外部宿主终端 client TTY，
/// 从而让 iTerm2 / Terminal.app 可以精准切回承载 tmux 的真实标签页！
fn resolve_tmux_client_tty(pane: &str, socket: Option<&str>) -> Option<String> {
    let mut sess_cmd = Command::new("tmux");
    if let Some(s) = socket {
        sess_cmd.args(["-S", s]);
    }
    sess_cmd.args(["display-message", "-p", "-t", pane, "#{session_name}"]);
    let sess_out = run_cmd_timeout(sess_cmd, Duration::from_millis(1500)).ok()?;
    if !sess_out.status.success() {
        return None;
    }
    let session_name = String::from_utf8_lossy(&sess_out.stdout).trim().to_string();
    if session_name.is_empty() {
        return None;
    }
    let mut cli_cmd = Command::new("tmux");
    if let Some(s) = socket {
        cli_cmd.args(["-S", s]);
    }
    cli_cmd.args(["list-clients", "-t", &session_name, "-F", "#{client_tty}"]);
    let cli_out = run_cmd_timeout(cli_cmd, Duration::from_millis(1500)).ok()?;
    if !cli_out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&cli_out.stdout)
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with("/dev/tty"))
        .map(str::to_string)
}

#[cfg(target_os = "macos")]
fn escape_applescript(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

/// 检测当前正在运行的常见 macOS 浏览器（纯 `lsappinfo` 只读检测，无需自动化权限、绝不触发"找不到 App"弹窗）
#[cfg(target_os = "macos")]
fn detect_running_browsers() -> Vec<(&'static str, &'static str, &'static str)> {
    // (app_name, bundle_id, kind: "chromium" | "arc" | "safari")
    const CANDIDATES: &[(&str, &str, &str)] = &[
        ("Microsoft Edge", "com.microsoft.edgemac", "chromium"),
        ("Google Chrome", "com.google.Chrome", "chromium"),
        ("Arc", "company.thebrowser.Browser", "arc"),
        ("Brave Browser", "com.brave.Browser", "chromium"),
        ("Chromium", "org.chromium.Chromium", "chromium"),
        ("Vivaldi", "com.vivaldi.Vivaldi", "chromium"),
        ("Safari", "com.apple.Safari", "safari"),
    ];
    let mut cmd = Command::new("/usr/bin/lsappinfo");
    cmd.arg("list");
    let Ok(out) = run_cmd_timeout(cmd, Duration::from_secs(2)) else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&out.stdout);
    CANDIDATES
        .iter()
        .copied()
        .filter(|(_, bid, _)| text.contains(&format!("bundleID=\"{}\"", bid)))
        .collect()
}

#[cfg(target_os = "macos")]
/// 精准聚焦 DeepSeek Harness (dsh web) 会话（绝不重复打开新窗口 / 新标签页！）：
/// 1) 通过 `lsappinfo` 零权限探测当前运行中的浏览器；
/// 2) 使用 JXA (`osascript -l JavaScript`) 动态绑定对应浏览器字典：
///    - Pass 1：精确命中包含 `session=<session_id>` 的已有标签页，直接激活该 Tab + 窗口前置；
///    - Pass 2：命中任意同源 `127.0.0.1:3080` / `localhost:3080` 已有标签页，原地切换/更新该 Tab 的 `?session=`，绝不新建标签页或窗口！
/// 3) 若浏览器拒绝自动化权限 (-1743)，仅前置浏览器并提示授权，绝不盲目 `open <url>` 狂弹新标签；
/// 4) 仅当所有运行中的浏览器里确实都没有打开 DSH 页面时，才用默认浏览器打开一次。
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
        .unwrap_or("127.0.0.1:3080");

    let session_param = if is_real_session_id(&task.session_id) {
        format!("session={}", task.session_id.trim())
    } else {
        String::new()
    };

    #[cfg(target_os = "macos")]
    {
        let running = detect_running_browsers();
        let mut denied_browser: Option<(&'static str, &'static str)> = None;

        for (app_name, bundle_id, kind) in running {
            let jxa = format!(
                r#"
const appName = {app_name_json};
const kind = {kind_json};
const hostNeedle = {host_json};
const sessionNeedle = {session_json};
const targetUrl = {url_json};

(() => {{
  const isAuthErr = (e) => {{
    if (!e) return false;
    if (e.errorNumber === -1743) return true;
    const msg = String(e || "");
    return /(-1743|Not authorized|not permitted|Privilege violation|无权|不允许)/i.test(msg);
  }};
  try {{
    const app = Application(appName);
    const wins = app.windows();
    let exactMatch = null;
    let hostMatch = null;

    for (let wi = 0; wi < wins.length; wi++) {{
      const w = wins[wi];
      let tabs;
      try {{
        tabs = w.tabs();
      }} catch (e) {{
        if (isAuthErr(e)) return "DENIED:" + appName;
        continue;
      }}
      for (let ti = 0; ti < tabs.length; ti++) {{
        const t = tabs[ti];
        let u = "";
        try {{
          u = String(t.url() || "");
        }} catch (e) {{
          if (isAuthErr(e)) return "DENIED:" + appName;
          continue;
        }}
        const isDsh = u.includes(hostNeedle) || u.includes("localhost:3080") || u.includes("127.0.0.1:3080");
        if (!isDsh) continue;
        if (sessionNeedle && u.includes(sessionNeedle)) {{
          exactMatch = {{ w, t, ti }};
          break;
        }}
        if (!hostMatch) {{
          hostMatch = {{ w, t, ti, u }};
        }}
      }}
      if (exactMatch) break;
    }}

    const pick = exactMatch || hostMatch;
    if (!pick) return "NOT_FOUND";

    if (!exactMatch && sessionNeedle && targetUrl.includes(sessionNeedle)) {{
      try {{ pick.t.url = targetUrl; }} catch (e) {{ if (isAuthErr(e)) return "DENIED:" + appName; }}
    }}
    if (kind === "safari") {{
      pick.w.currentTab = pick.t;
    }} else if (kind === "arc") {{
      pick.t.select();
    }} else {{
      pick.w.activeTabIndex = pick.ti + 1;
    }}
    try {{ pick.w.index = 1; }} catch (e) {{}}
    app.activate();
    return (exactMatch ? "FOUND_EXACT:" : "FOUND_REUSE:") + appName;
  }} catch (e) {{
    if (isAuthErr(e)) return "DENIED:" + appName;
    return "ERR:" + String(e || "");
  }}
}})();
"#,
                app_name_json = serde_json::to_string(app_name).unwrap_or_else(|_| "\"\"".into()),
                kind_json = serde_json::to_string(kind).unwrap_or_else(|_| "\"chromium\"".into()),
                host_json = serde_json::to_string(host_needle).unwrap_or_else(|_| "\"127.0.0.1:3080\"".into()),
                session_json = serde_json::to_string(&session_param).unwrap_or_else(|_| "\"\"".into()),
                url_json = serde_json::to_string(url).unwrap_or_else(|_| "\"http://127.0.0.1:3080/\"".into()),
            );

            let mut cmd = Command::new("/usr/bin/osascript");
            cmd.args(["-l", "JavaScript", "-e", &jxa]);
            // 首次触发 macOS 自动化弹窗时给足 15 秒让用户点「允许」，授权后每次仅 ~100ms
            if let Ok(out) = run_cmd_timeout(cmd, Duration::from_secs(15)) {
                let res = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                if let Some(browser) = res.strip_prefix("FOUND_EXACT:") {
                    return Ok(format!("已原地切回 {} 对应 DSH 会话 · {}", browser, task.title));
                }
                if let Some(browser) = res.strip_prefix("FOUND_REUSE:") {
                    return Ok(format!("已复用 {} 的 DSH 标签页 · {}", browser, task.title));
                }
                if res.starts_with("DENIED:")
                    || err_txt.contains("-1743")
                    || err_txt.contains("Not authorized")
                    || err_txt.contains("无权")
                {
                    denied_browser = Some((app_name, bundle_id));
                }
            }
        }

        if let Some((app_name, bundle_id)) = denied_browser {
            let _ = Command::new("open").args(["-b", bundle_id]).output();
            let _ = Command::new("open")
                .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Automation")
                .spawn();
            return Ok(format!(
                "请在「自动化」勾选允许 DarioPet 控制 {}，即可原地切标签不弹新窗",
                app_name
            ));
        }
    }

    if Command::new("open")
        .arg(url)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
    {
        Ok(format!("已打开 DeepSeek Harness Web UI · {}", task.title))
    } else {
        Err(format!("无法打开 DSH 地址 {}", url))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_cmd_timeout_drains_large_stdout_without_pipe_deadlock() {
        #[cfg(windows)]
        let cmd = {
            let mut c = Command::new("powershell.exe");
            c.args(["-NoProfile", "-Command", "Write-Output ('A' * 150000)"]);
            c
        };
        #[cfg(not(windows))]
        let cmd = {
            let mut c = Command::new("/usr/bin/python3");
            c.args(["-c", "print('A' * 150000)"]);
            c
        };
        let out = run_cmd_timeout(cmd, Duration::from_secs(5)).expect("must not deadlock on >64KB stdout");
        assert!(out.status.success());
        assert!(out.stdout.len() >= 150_000);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn detect_running_browsers_completes_quickly() {
        let start = std::time::Instant::now();
        let _browsers = detect_running_browsers();
        assert!(start.elapsed() < Duration::from_secs(1), "lsappinfo list must not block");
    }
}
