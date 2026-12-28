//! 极薄原生 Rust Hook 上报 CLI (`dario-hook`)
//!
//! 特点：
//! - 零重型依赖，冷启动 <5ms，发送 200ms 超时即退出
//! - 原生兼容 Claude Code / Cursor / Codex / Gemini CLI / Windsurf / OpenCode 各种 stdin / argv JSON 协议
//! - 自动采集 macOS 宿主终端与 IDE 聚焦指纹（iTerm2 Session / tmux Pane / Kitty / WezTerm / Workspace / 父进程 PID）
//! - 无论桌宠是否启动，永远静默 exit 0（--json-ack 时输出 `{}`），绝对不阻塞或破坏任何 Agent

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
    let mut title: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut pid: Option<u32> = None;
    let mut json_ack = false;
    let mut port: u16 = env::var("DARIO_PET_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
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

    // 读取 stdin（Claude Code / Cursor / Gemini CLI / Windsurf 均通过 stdin 传入 JSON）
    let is_codex = matches!(agent.as_str(), "codex" | "codex-cli");
    let mut raw_json = positional_json.unwrap_or_default();
    if raw_json.is_empty() && !std::io::stdin().is_terminal() {
        let mut buf = String::new();
        // 长提示词和 Stop 的最终回复可能超过 64 KiB。
        let limit = if is_codex || agent == "claude-code" { 4 * 1024 * 1024 } else { 65536 };
        let _ = std::io::stdin().take(limit).read_to_string(&mut buf);
        if buf.trim_start().starts_with('{') {
            raw_json = buf;
        }
    }

    let parsed: Value = serde_json::from_str(&raw_json).unwrap_or(Value::Null);

    let mut turn_id = None;
    if is_codex || agent == "claude-code" {
        let hook = first_str(&parsed, &["hook_event_name", "hookEventName"]);
        match hook.as_deref() {
            Some("SubagentStart") => event = "childstart".into(),
            Some("SubagentStop") => event = "childend".into(),
            Some("Interrupt") => event = "interrupt".into(),
            Some("StopFailure") if agent == "claude-code" => {
                // 仅识别官方的错误类型。不能把登录失败、欠费等归成封号，也不透传错误原文。
                event = match parsed["error"].as_str() {
                    Some("rate_limit") => "ratelimit",
                    Some("account_on_hold") => "accounthold",
                    _ => "failure",
                }.into();
            }
            _ => {}
        }
        let id = first_str(&parsed, &["agent_id", "agentId"]);
        turn_id = first_str(&parsed, &["turn_id", "turn-id", "turnId", "prompt_id"]);
        if matches!(event.as_str(), "childstart" | "childend") {
            // 子代理不能单独跳转，只发送归属、角色和生命周期。
            if (event == "childend" && is_codex) || json_ack {
                println!("{{}}");
            }
            let parent = first_str(&parsed, &["session_id", "sessionId"]);
            if let (Some(child_id), Some(parent)) = (id, parent) {
                let role = first_str(&parsed, &["agent_type", "agentType"])
                    .unwrap_or_else(|| "助手".into());
                let payload = json!({
                    "agent": agent, "event": event, "sessionId": parent, "childId": child_id,
                    "turnId": turn_id, "title": role.chars().take(28).collect::<String>(),
                });
                let _ = post_event(port, &payload.to_string());
            }
            return;
        } else if session_id.is_none() {
            // 普通 Stop 上的 agent_id 不能结束主会话。
            if id.is_some() {
                return;
            }
            session_id = first_str(&parsed, &["thread-id", "thread_id", "threadId", "session_id", "sessionId"]);
            if session_id.is_none() {
                return;
            }
        }
    }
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

    // Antigravity 专属增强：优先从本地 conversation_summaries.db（或 ConversationService）获取精准的侧边栏会话标题（用于 ⌘K 精准跳转！）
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
            if let Some(t) = lookup_antigravity_title_from_sqlite(&real_cid)
                .or_else(|| fetch_antigravity_conversation_title(&real_cid))
            {
                exact_conv_title = Some(t.clone());
                title = Some(clean_title(&t));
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

    // 采集 macOS 宿主窗口 / 终端会话定位指纹（含精确 __CFBundleIdentifier、TTY 设备名、tmux socket）
    let term_program = env::var("TERM_PROGRAM").ok();
    let bundle_id = if agent == "codex"
        && env::var("CODEX_INTERNAL_ORIGINATOR_OVERRIDE").as_deref() == Ok("Codex Desktop")
    {
        Some("com.openai.codex".into())
    } else {
        env::var("__CFBundleIdentifier").ok()
    };
    let tty_dev = detect_controlling_tty();
    let tmux_socket = env::var("TMUX")
        .ok()
        .and_then(|v| v.split(',').next().map(str::to_string))
        .filter(|s| !s.is_empty());
    let app_name = infer_app_name(&agent, term_program.as_deref(), bundle_id.as_deref());
    let payload = json!({
        "agent": agent,
        "event": event,
        "turnId": turn_id,
        "sessionId": session_id,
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
        }
    });

    let _ = post_event(port, &payload.to_string());

    if json_ack {
        println!("{{}}");
    }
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
) -> Option<String> {
    // 1. 专属 GUI IDE Agent 永远归属自身应用（避免在外部 shell 或跨 IDE 触发时被父进程 $__CFBundleIdentifier 覆盖）
    match agent.to_lowercase().as_str() {
        "cursor" => return Some("Cursor".into()),
        "windsurf" => return Some("Windsurf".into()),
        "antigravity" => return Some("Antigravity".into()),
        _ => {}
    }
    // 2. CLI Agent 优先用 macOS 原生 $__CFBundleIdentifier（避免 Cursor/Windsurf 内置终端里 TERM_PROGRAM=vscode 误判成 VS Code！）
    if let Some(bid) = bundle_id {
        match bid {
            "com.todesktop.230313mzl4w4u92" => return Some("Cursor".into()),
            "com.exafunction.windsurf" => return Some("Windsurf".into()),
            "com.openai.codex" => return Some("Codex".into()),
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
    let tp = term_program?.to_lowercase();
    if tp.contains("iterm") {
        Some("iTerm".into())
    } else if tp.contains("ghostty") {
        Some("Ghostty".into())
    } else if tp.contains("warp") {
        Some("Warp".into())
    } else if tp.contains("wezterm") {
        Some("WezTerm".into())
    } else if tp.contains("cursor") {
        Some("Cursor".into())
    } else if tp.contains("vscode") {
        Some("Visual Studio Code".into())
    } else if tp.contains("apple_terminal") {
        Some("Terminal".into())
    } else {
        None
    }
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

fn lookup_antigravity_title_from_sqlite(conversation_id: &str) -> Option<String> {
    let cid = conversation_id.trim();
    if cid.is_empty()
        || !cid
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    let home = env::var("HOME").ok()?;
    let db_path = format!("{}/.gemini/antigravity/conversation_summaries.db", home);
    if !std::path::Path::new(&db_path).exists() {
        return None;
    }
    let sql = format!(
        "SELECT title FROM conversation_summaries WHERE conversation_id = '{}' LIMIT 1;",
        cid
    );
    let out = std::process::Command::new("/usr/bin/sqlite3")
        .args(["-readonly", &db_path, &sql])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let title = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    if title.is_empty() {
        None
    } else {
        Some(title)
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
