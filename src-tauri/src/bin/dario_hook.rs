//! 极薄原生 Rust Hook 上报 CLI (`dario-hook` / `dario-hook.exe`)
//!
//! 特点：
//! - 零重型依赖，冷启动 <5ms，发送 200ms 超时即退出
//! - 原生兼容 Claude Code / Cursor / Codex / Gemini CLI / Windsurf / OpenCode / Antigravity 各种 stdin / argv JSON 协议
//! - 自动采集 macOS / Windows 宿主终端与 IDE 聚焦指纹（iTerm2 / tmux / Kitty / WezTerm / Windows Terminal / 父进程树 / Workspace）
//! - 无论桌宠是否启动，永远静默 exit 0（--json-ack 时输出 `{}`），绝对不阻塞或破坏任何 Agent

#[cfg(target_os = "linux")]
#[path = "../linux_process.rs"]
mod linux_process;

use serde_json::{json, Value};
use std::env;
use std::io::{IsTerminal, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut agent = String::from("custom");
    let mut event = String::from("start");
    let mut session_id: Option<String> = None;
    let mut child_id: Option<String> = None;
    let mut turn_id: Option<String> = None;
    let mut title: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut pid: Option<u32> = None;
    let mut json_ack = false;
    let mut port: u16 = env::var("DARIO_PET_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .or_else(read_runtime_port)
        .unwrap_or(47821);
    let mut positional_json: Option<String> = None;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--agent" | "-a" if i + 1 < args.len() => {
                agent = args[i + 1].clone();
                i += 2;
            }
            "--event" | "-e" if i + 1 < args.len() => {
                event = args[i + 1].clone();
                i += 2;
            }
            "--session" | "-s" if i + 1 < args.len() => {
                session_id = Some(args[i + 1].clone());
                i += 2;
            }
            "--child-id" if i + 1 < args.len() => {
                child_id = Some(args[i + 1].clone());
                i += 2;
            }
            "--turn-id" if i + 1 < args.len() => {
                turn_id = Some(args[i + 1].clone());
                i += 2;
            }
            "--title" | "-t" if i + 1 < args.len() => {
                title = Some(args[i + 1].clone());
                i += 2;
            }
            "--cwd" if i + 1 < args.len() => {
                cwd = Some(args[i + 1].clone());
                i += 2;
            }
            "--pid" if i + 1 < args.len() => {
                pid = args[i + 1].parse().ok();
                i += 2;
            }
            "--port" if i + 1 < args.len() => {
                if let Ok(p) = args[i + 1].parse() {
                    port = p;
                }
                i += 2;
            }
            "--json-ack" => {
                json_ack = true;
                i += 1;
            }
            "start" | "end" if i == 1 => {
                event = args[i].clone();
                i += 1;
            }
            other => {
                // Codex notify 会把 JSON payload 作为最后一个位置参数传入
                if other.trim_start().starts_with('{') {
                    positional_json = Some(other.to_string());
                }
                i += 1;
            }
        }
    }

    // 读取 stdin（Claude Code / Cursor / Codex / WorkBuddy / Gemini CLI / Windsurf 均通过 stdin 传入 JSON）
    // 带硬超时保护（180ms），防止某些脚本/Shell 保持 stdin 管道打开不关闭时永久阻塞！
    // 长提示词和 Stop 的最终回复可能超过 64 KiB，主流会话型 Agent 放宽到 4 MiB。
    let is_codex = matches!(agent.as_str(), "codex" | "codex-cli");
    let is_nested_subagent_host = is_codex || matches!(agent.as_str(), "claude-code" | "workbuddy");
    let is_cursor = agent == "cursor";
    let limit = if is_nested_subagent_host || is_cursor {
        4 * 1024 * 1024
    } else {
        65536
    };
    let mut raw_json = positional_json.unwrap_or_default();
    if raw_json.is_empty() && !std::io::stdin().is_terminal() {
        if let Some(buf) = read_stdin_with_timeout(Duration::from_millis(180), limit) {
            if buf.trim_start().starts_with('{') {
                raw_json = buf;
            }
        }
    }

    let parsed: Value = serde_json::from_str(&raw_json).unwrap_or(Value::Null);

    // 1. Claude Code / Codex / WorkBuddy：原生子代理（SubagentStart/SubagentStop）、中断与 StopFailure
    if is_nested_subagent_host {
        let hook = first_str(&parsed, &["hook_event_name", "hookEventName"]);
        match hook.as_deref() {
            Some("SubagentStart") => event = "childstart".into(),
            Some("SubagentStop") => event = "childend".into(),
            Some("Interrupt") => event = "interrupt".into(),
            Some("StopFailure") if agent == "claude-code" => {
                // 仅识别官方错误类型，不透传原始错误详情。
                event = match parsed["error"].as_str() {
                    Some("rate_limit") => "ratelimit",
                    Some("account_on_hold") => "accounthold",
                    _ => "failure",
                }
                .into();
            }
            _ => {}
        }
        let parsed_child = child_id
            .clone()
            .or_else(|| first_str(&parsed, &["agent_id", "agentId", "subagent_id", "subagentId"]));
        if turn_id.is_none() {
            turn_id = first_str(&parsed, &["turn_id", "turn-id", "turnId", "prompt_id"]);
        }
        if matches!(event.as_str(), "childstart" | "childend") {
            // 子代理不能单独跳转，只上报归属、角色与生命周期。
            if (event == "childend" && is_codex) || json_ack {
                println!("{{}}");
            }
            let parent = session_id
                .clone()
                .or_else(|| first_str(&parsed, &["session_id", "sessionId", "thread_id", "thread-id", "threadId"]));
            if let (Some(cid), Some(parent)) = (parsed_child, parent) {
                let role = title
                    .clone()
                    .or_else(|| first_str(&parsed, &["agent_type", "agentType", "subagent_type"]))
                    .unwrap_or_else(|| "助手".into());
                let payload = json!({
                    "agent": agent,
                    "event": event,
                    "sessionId": parent,
                    "childId": cid,
                    "turnId": turn_id,
                    "title": role.chars().take(28).collect::<String>(),
                });
                let _ = post_event(port, &payload.to_string());
            }
            return;
        } else if session_id.is_none() {
            // 普通 Stop 上带 agent_id 时来自子代理自身，绝不能误结束主会话。
            if parsed_child.is_some() {
                if json_ack {
                    println!("{{}}");
                }
                return;
            }
            session_id = first_str(&parsed, &["thread-id", "thread_id", "threadId", "session_id", "sessionId"]);
            if session_id.is_none() {
                if json_ack {
                    println!("{{}}");
                }
                return;
            }
        }
    }

    // 2. Cursor：官方 subagentStart / subagentStop（注意 subagentStart 必须应答 {"permission":"allow"}）
    //    以及 stop.status = "aborted" / "error" 映射到 interrupt / failure
    if is_cursor {
        let hook = first_str(&parsed, &["hook_event_name", "hookEventName"]);
        match hook.as_deref() {
            Some("subagentStart") => event = "childstart".into(),
            Some("subagentStop") => event = "childend".into(),
            Some("stop") => {
                if let Some(st) = parsed.get("status").and_then(Value::as_str) {
                    match st {
                        "aborted" => event = "interrupt".into(),
                        "error" => event = "failure".into(),
                        _ => {}
                    }
                }
            }
            _ => {
                if event == "end" {
                    if let Some(st) = parsed.get("status").and_then(Value::as_str) {
                        match st {
                            "aborted" => event = "interrupt".into(),
                            "error" => event = "failure".into(),
                            _ => {}
                        }
                    }
                }
            }
        }
        if turn_id.is_none() {
            turn_id = first_str(&parsed, &["generation_id", "generationId", "turn_id"]);
        }
        if matches!(event.as_str(), "childstart" | "childend") {
            let parent = session_id.clone().or_else(|| {
                first_str(
                    &parsed,
                    &[
                        "conversation_id",
                        "conversationId",
                        "composer_id",
                        "composerId",
                        "session_id",
                        "sessionId",
                    ],
                )
            });
            let role = title
                .clone()
                .or_else(|| first_str(&parsed, &["subagent_type", "subagentType", "agent_type", "agentType"]))
                .unwrap_or_else(|| "助手".into());
            let parsed_child = child_id
                .clone()
                .or_else(|| {
                    first_str(
                        &parsed,
                        &["subagent_id", "subagentId", "agent_id", "agentId", "task_id", "taskId"],
                    )
                })
                .or_else(|| turn_id.as_ref().map(|gid| format!("{}#{}", role, gid)));
            if let (Some(cid), Some(parent)) = (parsed_child, parent) {
                let payload = json!({
                    "agent": agent,
                    "event": event,
                    "sessionId": parent,
                    "childId": cid,
                    "turnId": turn_id,
                    "title": role.chars().take(28).collect::<String>(),
                });
                let _ = post_event(port, &payload.to_string());
            }
            if json_ack {
                if event == "childstart" {
                    println!(r#"{{"permission":"allow"}}"#);
                } else {
                    println!("{{}}");
                }
            }
            return;
        }
    }

    // 3. Gemini CLI：BeforeTool / AfterTool 子代理工具拦截（BeforeTool 必须回 {"decision":"allow"} 绝不阻塞）
    if agent == "gemini-cli" && matches!(event.as_str(), "childstart" | "childend") {
        let parent = session_id
            .clone()
            .or_else(|| first_str(&parsed, &["session_id", "sessionId"]));
        let tool_name = first_str(&parsed, &["tool_name", "toolName", "agent_name", "agentName"])
            .or_else(|| {
                parsed
                    .get("tool")
                    .and_then(|t| first_str(t, &["name"]))
            });
        let parsed_child = child_id
            .clone()
            .or_else(|| first_str(&parsed, &["tool_call_id", "toolCallId", "call_id", "callId"]))
            .or_else(|| tool_name.clone());
        if let (Some(cid), Some(parent)) = (parsed_child, parent) {
            let role = title
                .clone()
                .or(tool_name)
                .map(|s| clean_title(&s));
            let payload = json!({
                "agent": "gemini-cli",
                "event": event,
                "sessionId": parent,
                "childId": cid,
                "title": role,
            });
            let _ = post_event(port, &payload.to_string());
        }
        if event == "childstart" {
            println!(r#"{{"decision":"allow"}}"#);
        } else if json_ack {
            println!("{{}}");
        }
        return;
    }

    // 从各主流 Agent 的真实 JSON 字段提取 session_id / cwd / title（同时兼容 camelCase 与 snake_case）
    if session_id.is_none() {
        session_id = first_str(
            &parsed,
            &[
                "conversationId",
                "conversation_id",
                "agent_id",
                "agentId",
                "composer_id",
                "composerId",
                "session_id",
                "sessionId",
                "thread-id",
                "thread_id",
                "trajectory_id",
                "execution_id",
            ],
        );
    }

    if cwd.is_none() {
        cwd = first_str(&parsed, &["cwd", "working_directory", "directory"])
            .or_else(|| {
                parsed
                    .get("workspacePaths")
                    .or_else(|| parsed.get("workspace_roots"))
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.first())
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .or_else(|| env::current_dir().ok().map(|p| p.to_string_lossy().to_string()));
    }

    if title.is_none() && !matches!(event.as_str(), "failure" | "accounthold" | "ratelimit" | "interrupt") {
        title = first_str(
            &parsed,
            &[
                "lastUserInput",
                "prompt",
                "user_prompt",
                "title",
                "summary",
                "last_assistant_message",
                "last-assistant-message",
            ],
        )
        .or_else(|| {
            parsed
                .get("input-messages")
                .and_then(Value::as_array)
                .and_then(|a| a.last())
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .map(|s| clean_title(&s));
    }

    // Antigravity 专属增强：
    // 1) 同库只读查询 conversation_summaries.db（SQLITE_OPEN_READ_ONLY + 120ms busy_timeout）
    //    同时拿到精准侧边栏 title（⌘K 精准跳转）和 parent_conversation_id / agent_name（零 Hack 原生识别子代理！）
    // 2) 解析 Stop.terminationReason（USER_CANCELED -> interrupt, ERROR -> failure）
    let mut exact_conv_title: Option<String> = None;
    if agent.eq_ignore_ascii_case("antigravity") {
        let cid_val = session_id
            .clone()
            .or_else(|| env::var("ANTIGRAVITY_CONVERSATION_ID").ok())
            .filter(|s| !s.trim().is_empty());
        if let Some(real_cid) = cid_val {
            if session_id.is_none() {
                session_id = Some(real_cid.clone());
            }
            let meta = lookup_antigravity_meta_from_sqlite(&real_cid);
            if let Some(parent_id) = meta
                .as_ref()
                .and_then(|m| m.parent_id.clone())
                .filter(|p| !p.is_empty() && p != &real_cid)
            {
                let child_ev = if event == "end" {
                    "childend"
                } else {
                    "childstart"
                };
                let role = meta
                    .as_ref()
                    .and_then(|m| m.agent_name.clone().or_else(|| m.title.clone()))
                    .or_else(|| title.clone())
                    .map(|s| clean_title(&s));
                let payload = json!({
                    "agent": "antigravity",
                    "event": child_ev,
                    "sessionId": parent_id,
                    "childId": real_cid,
                    "title": role,
                });
                let _ = post_event(port, &payload.to_string());
                if json_ack {
                    println!("{{}}");
                }
                return;
            }
            if let Some(t) = meta
                .and_then(|m| m.title)
                .or_else(|| fetch_antigravity_conversation_title(&real_cid))
            {
                exact_conv_title = Some(t.clone());
                title = Some(clean_title(&t));
            }
        }
        if event == "end" {
            let term = first_str(&parsed, &["terminationReason", "termination_reason"]);
            let is_abnormal = matches!(term.as_deref(), Some("USER_CANCELED") | Some("ERROR"));
            // 关键：当主会话发出 invoke_subagent / 后台任务后暂停等唤醒时，Antigravity 会发 Stop 且 fullyIdle=false。
            // 此时任务并未真正完成——忽略这次中途 Stop，让主会话继续留在西瓜肚里承接所有子代理事件，直到全部完成后 fullyIdle=true 再吐出！
            if !is_abnormal && parsed.get("fullyIdle").and_then(Value::as_bool) == Some(false) {
                if json_ack {
                    println!("{{}}");
                }
                return;
            }
            if let Some(t) = term {
                match t.as_str() {
                    "USER_CANCELED" => event = "interrupt".into(),
                    "ERROR" => event = "failure".into(),
                    _ => {}
                }
            }
        }
    }

    // 根据 Agent 协议校正事件名（若传入 auto）
    if event == "auto" {
        if let Some(ev_name) = first_str(&parsed, &["hook_event_name", "event", "type"]) {
            let low = ev_name.to_lowercase();
            if low.contains("stop")
                || (is_codex && low == "interrupt")
                || low.contains("after")
                || low.contains("post")
                || low.contains("complete")
                || low.contains("idle")
                || low.contains("end")
            {
                event = "end".into();
            } else {
                event = "start".into();
            }
        } else {
            event = "start".into();
        }
    }

    // 仅在显式传入 --pid 时才做进程存活追踪（避免把 sh -c 临时子壳 PID 误判为已退出导致任务被提前清理！）
    let effective_pid = pid;

    // 采集宿主窗口 / 终端会话定位指纹（macOS: __CFBundleIdentifier / TTY / tmux；Windows: WT_SESSION / 父进程树）
    let term_program = env::var("TERM_PROGRAM").ok();
    let bundle_id = if agent == "codex"
        && env::var("CODEX_INTERNAL_ORIGINATOR_OVERRIDE").as_deref() == Ok("Codex Desktop")
    {
        Some("com.openai.codex".into())
    } else {
        env::var("__CFBundleIdentifier").ok()
    };
    let wt_session = env::var("WT_SESSION").ok().filter(|s| !s.trim().is_empty());
    #[cfg(target_os = "linux")]
    let (parent_exe, parent_pid) = linux_process::find_host(
        std::path::Path::new("/proc"), std::process::id(),
    ).map(|(exe, pid)| (Some(exe), Some(pid))).unwrap_or((None, None));
    #[cfg(not(target_os = "linux"))]
    let (parent_exe, parent_pid) = detect_windows_parent_host();
    let tty_dev = detect_controlling_tty();
    let tmux_socket = env::var("TMUX")
        .ok()
        .and_then(|v| v.split(',').next().map(str::to_string))
        .filter(|s| !s.is_empty());
    let app_name = infer_app_name(
        &agent,
        term_program.as_deref(),
        bundle_id.as_deref(),
        parent_exe.as_deref(),
        wt_session.as_deref(),
    );
    let payload = json!({
        "agent": agent,
        "event": event,
        "sessionId": session_id,
        "childId": child_id,
        "turnId": turn_id,
        "title": title,
        "cwd": cwd,
        "pid": effective_pid,
        "focusTarget": {
            "appName": app_name,
            "bundleId": bundle_id,
            "termProgram": term_program,
            "tty": tty_dev,
            "itermSessionId": env::var("ITERM_SESSION_ID").ok(),
            "tmuxPane": env::var("TMUX_PANE").ok(),
            "tmuxSocket": tmux_socket,
            "kittyWindowId": env::var("KITTY_WINDOW_ID").ok(),
            "weztermPane": env::var("WEZTERM_PANE").ok(),
            "workspace": cwd,
            "windowTitle": exact_conv_title.or_else(|| title.clone()),
            "wtSession": wt_session,
            "parentExe": parent_exe,
            "parentPid": parent_pid,
        }
    });

    let _ = post_event(port, &payload.to_string());

    if json_ack {
        println!("{{}}");
    }
}

fn read_runtime_port() -> Option<u16> {
    let home = env::var("DARIO_HOME_OVERRIDE")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(std::path::PathBuf::from)
        .or_else(dirs::home_dir)?;
    let raw = std::fs::read_to_string(home.join(".dario-pet").join("runtime-port")).ok()?;
    let port: u16 = raw.trim().parse().ok()?;
    if port > 0 {
        Some(port)
    } else {
        None
    }
}

fn read_stdin_with_timeout(timeout: Duration, limit: u64) -> Option<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = String::new();
        let _ = std::io::stdin().take(limit).read_to_string(&mut buf);
        let _ = tx.send(buf);
    });
    rx.recv_timeout(timeout).ok()
}

fn first_str(val: &Value, keys: &[&str]) -> Option<String> {
    let obj = val.as_object()?;
    for k in keys {
        if let Some(s) = obj.get(*k).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn clean_title(raw: &str) -> String {
    let first_line = raw.lines().next().unwrap_or(raw).trim();
    first_line.chars().take(28).collect()
}

fn infer_app_name(
    agent: &str,
    term_program: Option<&str>,
    bundle_id: Option<&str>,
    parent_exe: Option<&str>,
    wt_session: Option<&str>,
) -> Option<String> {
    // 1. 专属 GUI IDE Agent 永远归属自身应用（避免在外部 shell 或跨 IDE 触发时被父进程覆盖）
    match agent.to_lowercase().as_str() {
        "cursor" => return Some("Cursor".into()),
        "windsurf" => return Some("Windsurf".into()),
        "antigravity" => return Some("Antigravity".into()),
        "workbuddy" => return Some("WorkBuddy".into()),
        _ => {}
    }
    // 2. macOS CLI Agent 优先用原生 $__CFBundleIdentifier（避免 Cursor/Windsurf 内置终端里 TERM_PROGRAM=vscode 误判成 VS Code！）
    if let Some(bid) = bundle_id {
        match bid {
            "com.todesktop.230313mzl4w4u92" => return Some("Cursor".into()),
            "com.exafunction.windsurf" => return Some("Windsurf".into()),
            "com.openai.codex" => return Some("Codex".into()),
            "com.tencent.workbuddy.mac" | "com.workbuddy.workbuddy" => return Some("WorkBuddy".into()),
            "com.microsoft.VSCode" => return Some("Visual Studio Code".into()),
            "com.googlecode.iterm2" => return Some("iTerm".into()),
            "com.apple.Terminal" => return Some("Terminal".into()),
            "com.mitchellh.ghostty" => return Some("Ghostty".into()),
            "dev.warp.Warp-Stable" | "dev.warp.Warp" => return Some("Warp".into()),
            "com.github.wez.wezterm" => return Some("WezTerm".into()),
            "net.kovidgoyal.kitty" => return Some("kitty".into()),
            b if b.to_lowercase().contains("antigravity") => return Some("Antigravity".into()),
            _ => {}
        }
    }
    // 3. 显式 TERM_PROGRAM 优先于 Windows 通用父进程（保持跨平台/单测可控，除非是模糊的 "vscode" 才由父进程树精确区分 Cursor/Windsurf/Code）
    if let Some(tp_raw) = term_program {
        let tp = tp_raw.to_lowercase();
        if tp.contains("iterm") {
            return Some("iTerm".into());
        } else if tp.contains("ghostty") {
            return Some("Ghostty".into());
        } else if tp.contains("warp") {
            return Some("Warp".into());
        } else if tp.contains("wezterm") {
            return Some("WezTerm".into());
        } else if tp.contains("cursor") {
            return Some("Cursor".into());
        } else if tp.contains("windsurf") {
            return Some("Windsurf".into());
        } else if tp.contains("apple_terminal") {
            return Some("Terminal".into());
        } else if tp.contains("vscode") {
            if let Some(mapped) = parent_exe.and_then(map_host_exe_to_app_name) {
                return Some(mapped);
            }
            return Some("Visual Studio Code".into());
        }
    }
    // 4. Windows 宿主识别：WT_SESSION 或父进程树探测
    if wt_session.is_some() {
        return Some("Windows Terminal".into());
    }
    if let Some(mapped) = parent_exe.and_then(map_host_exe_to_app_name) {
        return Some(mapped);
    }
    None
}

fn map_host_exe_to_app_name(exe: &str) -> Option<String> {
    #[cfg(target_os = "linux")]
    if let Some(label) = linux_process::host_label(exe) {
        return Some(label.into());
    }
    match exe.to_lowercase().as_str() {
        "cursor.exe" => Some("Cursor".into()),
        "windsurf.exe" => Some("Windsurf".into()),
        "antigravity.exe" => Some("Antigravity".into()),
        "workbuddy-app.exe" | "workbuddy.exe" | "workbuddy-ai-app.exe" | "workbuddy-ai.exe" => {
            Some("WorkBuddy".into())
        }
        "code.exe" | "code - insiders.exe" => Some("Visual Studio Code".into()),
        "codex.exe" | "chatgpt.exe" => Some("Codex".into()),
        "opencode.exe" => Some("OpenCode".into()),
        "windowsterminal.exe" => Some("Windows Terminal".into()),
        "wezterm-gui.exe" => Some("WezTerm".into()),
        "alacritty.exe" => Some("Alacritty".into()),
        "warp.exe" => Some("Warp".into()),
        "kitty.exe" => Some("kitty".into()),
        "mintty.exe" => Some("Git Bash".into()),
        "pwsh.exe" | "powershell.exe" => Some("PowerShell".into()),
        "cmd.exe" => Some("Command Prompt".into()),
        _ => None,
    }
}

/// Windows 向上遍历父进程树，识别真实的 GUI IDE 或终端宿主（绕开中间 shell/node 进程）
#[cfg(windows)]
fn detect_windows_parent_host() -> (Option<String>, Option<u32>) {
    use std::collections::HashMap;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    let Ok(snap) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return (None, None);
    };

    let mut table: HashMap<u32, (u32, String)> = HashMap::new();
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };

    unsafe {
        if Process32FirstW(snap, &mut entry).is_ok() {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase();
                table.insert(entry.th32ProcessID, (entry.th32ParentProcessID, name));
                if Process32NextW(snap, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snap);
    }

    const GUI_HOSTS: &[&str] = &[
        "cursor.exe",
        "windsurf.exe",
        "antigravity.exe",
        "workbuddy-app.exe",
        "workbuddy.exe",
        "workbuddy-ai-app.exe",
        "workbuddy-ai.exe",
        "code.exe",
        "code - insiders.exe",
        "codex.exe",
        "chatgpt.exe",
        "opencode.exe",
        "windowsterminal.exe",
        "wezterm-gui.exe",
        "alacritty.exe",
        "warp.exe",
        "kitty.exe",
        "mintty.exe",
    ];
    const SHELL_FALLBACKS: &[&str] = &["pwsh.exe", "powershell.exe", "cmd.exe"];

    let mut cur = std::process::id();
    let mut fallback: Option<(String, u32)> = None;
    for _ in 0..14 {
        let Some(&(ppid, _)) = table.get(&cur) else {
            break;
        };
        if ppid == 0 || ppid == cur {
            break;
        }
        if let Some((_, ref pname)) = table.get(&ppid) {
            if GUI_HOSTS.contains(&pname.as_str()) {
                return (Some(pname.clone()), Some(ppid));
            }
            if fallback.is_none() && SHELL_FALLBACKS.contains(&pname.as_str()) {
                fallback = Some((pname.clone(), ppid));
            }
        }
        cur = ppid;
    }

    match fallback {
        Some((name, pid)) => (Some(name), Some(pid)),
        None => (None, None),
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn detect_windows_parent_host() -> (Option<String>, Option<u32>) {
    (None, None)
}

/// 采集当前 Hook 所属终端的 TTY 设备路径（如 `/dev/ttys004`），供 macOS Terminal.app / iTerm2 精准定位到具体标签页！
#[cfg(unix)]
fn detect_controlling_tty() -> Option<String> {
    if let Ok(t) = env::var("SSH_TTY").or_else(|_| env::var("GPG_TTY")) {
        if t.starts_with("/dev/tty") {
            return Some(t);
        }
    }
    let pid = std::process::id().to_string();
    let out = std::process::Command::new("/bin/ps")
        .args(["-o", "tty=", "-p", &pid])
        .output()
        .ok()?;
    let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if raw.is_empty() || raw == "??" || raw == "?" {
        return None;
    }
    if raw.starts_with("/dev/") {
        Some(raw)
    } else {
        Some(format!("/dev/{}", raw))
    }
}

#[cfg(not(unix))]
fn detect_controlling_tty() -> Option<String> {
    None
}

#[derive(Default)]
struct AntigravitySqliteMeta {
    title: Option<String>,
    parent_id: Option<String>,
    agent_name: Option<String>,
}

/// 跨平台统一使用内嵌 rusqlite 只读打开 `~/.gemini/antigravity/conversation_summaries.db`
/// （SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX + 120ms busy_timeout，零写锁、零进程派生、Schema 漂移自动降级）
fn lookup_antigravity_meta_from_sqlite(conversation_id: &str) -> Option<AntigravitySqliteMeta> {
    let cid = conversation_id.trim();
    if cid.is_empty()
        || !cid
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    let db_path = env::var("DARIO_AGY_DB_PATH")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| {
            let home = env::var("DARIO_HOME_OVERRIDE")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(std::path::PathBuf::from)
                .or_else(dirs::home_dir)?;
            Some(
                home.join(".gemini")
                    .join("antigravity")
                    .join("conversation_summaries.db"),
            )
        })?;
    if !db_path.is_file() {
        return None;
    }
    let conn = rusqlite::Connection::open_with_flags(
        &db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(120));

    let mut meta = AntigravitySqliteMeta::default();

    // 1. 主查询：单条 SELECT 同步拿 title + parent_conversation_id + agent_name（容错老/新 Schema 缺列）
    if let Ok(mut stmt) = conn.prepare(
        "SELECT title, parent_conversation_id, agent_name FROM conversation_summaries WHERE conversation_id = ?1 LIMIT 1",
    ) {
        if let Ok((t, p, a)) = stmt.query_row([cid], |row| {
            Ok((
                row.get::<_, Option<String>>(0).unwrap_or(None),
                row.get::<_, Option<String>>(1).unwrap_or(None),
                row.get::<_, Option<String>>(2).unwrap_or(None),
            ))
        }) {
            meta.title = t.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            meta.parent_id = p.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            meta.agent_name = a.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        }
    } else if let Ok(mut stmt) = conn
        .prepare("SELECT title FROM conversation_summaries WHERE conversation_id = ?1 LIMIT 1")
    {
        if let Ok(t) = stmt.query_row([cid], |row| row.get::<_, String>(0)) {
            let trimmed = t.trim().to_string();
            if !trimmed.is_empty() {
                meta.title = Some(trimmed);
            }
        }
    }

    // 2. 兜底查询专门的 conversation_parents 索引表（WITHOUT ROWID，微秒级）
    if meta.parent_id.is_none() {
        if let Ok(mut stmt) =
            conn.prepare("SELECT parent_id FROM conversation_parents WHERE conversation_id = ?1 LIMIT 1")
        {
            if let Ok(p) = stmt.query_row([cid], |row| row.get::<_, String>(0)) {
                let trimmed = p.trim().to_string();
                if !trimmed.is_empty() {
                    meta.parent_id = Some(trimmed);
                }
            }
        }
    }

    if meta.title.is_none() && meta.parent_id.is_none() && meta.agent_name.is_none() {
        None
    } else {
        Some(meta)
    }
}

fn fetch_antigravity_conversation_title(conversation_id: &str) -> Option<String> {
    let addr_raw = env::var("ANTIGRAVITY_LS_ADDRESS").ok()?;
    let csrf = env::var("ANTIGRAVITY_CSRF_TOKEN").ok()?;
    if addr_raw.trim().is_empty() || csrf.trim().is_empty() {
        return None;
    }
    // 支持 localhost:PORT 或 127.0.0.1:PORT
    let normalized = addr_raw.replace("localhost:", "127.0.0.1:");
    let addr: SocketAddr = normalized.parse().ok()?;
    let timeout = Duration::from_millis(120);
    let mut stream = TcpStream::connect_timeout(&addr, timeout).ok()?;
    let _ = stream.set_write_timeout(Some(timeout));
    let _ = stream.set_read_timeout(Some(timeout));

    let body = json!({ "conversationId": conversation_id }).to_string();
    let req = format!(
        "POST /product.v1.ConversationService/GetConversation HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nConnect-Protocol-Version: 1\r\nx-antigravity-csrf-token: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        addr_raw,
        csrf,
        body.len(),
        body
    );
    stream.write_all(req.as_bytes()).ok()?;
    let mut resp = String::new();
    let _ = stream.take(16384).read_to_string(&mut resp);
    let json_start = resp.find("\r\n\r\n").map(|i| i + 4)?;
    let val: Value = serde_json::from_str(resp[json_start..].trim()).ok()?;
    val.pointer("/annotations/title")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            val.pointer("/state/summary")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
        })
        .map(|s| s.trim().to_string())
}

fn post_event(port: u16, body: &str) -> Result<(), std::io::Error> {
    let addr: SocketAddr = format!("127.0.0.1:{}", port).parse().unwrap();
    let timeout = Duration::from_millis(200);
    let mut stream = TcpStream::connect_timeout(&addr, timeout)?;
    let _ = stream.set_write_timeout(Some(timeout));
    let _ = stream.set_read_timeout(Some(timeout));

    let req = format!(
        "POST /api/hook HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        port,
        body.len(),
        body
    );
    stream.write_all(req.as_bytes())?;
    let mut discard = [0u8; 256];
    let _ = stream.read(&mut discard);
    Ok(())
}
