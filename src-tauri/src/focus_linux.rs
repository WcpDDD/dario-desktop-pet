//! Best-effort Linux session focusing through X11's EWMH window manager protocol.

use crate::models::TaskItem;
use crate::{focus::run_cmd_timeout, platform_linux};
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{
    Atom, AtomEnum, ClientMessageEvent, ConnectionExt, EventMask, Window,
};
use x11rb::CURRENT_TIME;

#[derive(Debug)]
struct DesktopWindow {
    id: Window,
    pid: Option<u32>,
    title: String,
    class: String,
}

fn property_bytes<C: Connection>(conn: &C, window: Window, atom: Atom) -> Option<Vec<u8>> {
    conn.get_property(false, window, atom, AtomEnum::ANY, 0, 4096)
        .ok()?
        .reply()
        .ok()
        .map(|reply| reply.value)
        .filter(|value| !value.is_empty())
}

fn property_u32s<C: Connection>(conn: &C, window: Window, atom: Atom) -> Option<Vec<u32>> {
    let reply = conn
        .get_property(false, window, atom, AtomEnum::ANY, 0, 4096)
        .ok()?
        .reply()
        .ok()?;
    let values = reply.value32()?.collect();
    Some(values)
}

fn atom<C: Connection>(conn: &C, name: &[u8]) -> Option<Atom> {
    Some(conn.intern_atom(false, name).ok()?.reply().ok()?.atom)
}

fn window_list<C: Connection>(conn: &C, root: Window) -> Option<Vec<DesktopWindow>> {
    let clients = atom(conn, b"_NET_CLIENT_LIST_STACKING")?;
    let pid = atom(conn, b"_NET_WM_PID")?;
    let name = atom(conn, b"_NET_WM_NAME")?;
    let wm_name = AtomEnum::WM_NAME.into();
    let wm_class = AtomEnum::WM_CLASS.into();
    let ids = property_u32s(conn, root, clients)?;
    Some(
        ids.into_iter()
            .rev()
            .filter_map(|id| {
                let title =
                    property_bytes(conn, id, name).or_else(|| property_bytes(conn, id, wm_name))?;
                let class = property_bytes(conn, id, wm_class).unwrap_or_default();
                Some(DesktopWindow {
                    id,
                    pid: property_u32s(conn, id, pid).and_then(|values| values.first().copied()),
                    title: String::from_utf8_lossy(&title).to_lowercase(),
                    class: String::from_utf8_lossy(&class).to_lowercase(),
                })
            })
            .collect(),
    )
}

fn class_matches(class: &str, app: &str) -> bool {
    let aliases: &[&str] = match app.to_lowercase().as_str() {
        "visual studio code" => &["code", "code-oss", "vscodium"],
        "gnome terminal" => &["gnome-terminal", "org.gnome.terminal"],
        "wezterm" => &["wezterm"],
        "kitty" => &["kitty"],
        "cursor" => &["cursor"],
        "windsurf" => &["windsurf"],
        "antigravity" => &["antigravity"],
        "workbuddy" => &["workbuddy"],
        "konsole" => &["konsole"],
        "alacritty" => &["alacritty"],
        "ghostty" => &["ghostty"],
        _ => &[],
    };
    class
        .split('\0')
        .any(|part| aliases.iter().any(|alias| part == *alias))
}

fn select_window<'a>(windows: &'a [DesktopWindow], task: &TaskItem) -> Option<&'a DesktopWindow> {
    let target = &task.focus_target;
    let project = target
        .workspace
        .as_deref()
        .or(task.cwd.as_deref())
        .and_then(|path| Path::new(path).file_name())
        .and_then(|name| name.to_str())
        .filter(|name| name.len() >= 3)
        .map(str::to_lowercase);
    let title = target
        .window_title
        .as_deref()
        .unwrap_or(&task.title)
        .trim()
        .to_lowercase();
    let title_score = |window: &DesktopWindow| {
        let project_match = project.as_ref().is_some_and(|p| window.title.contains(p));
        let title_match = title.len() >= 4 && window.title.contains(&title);
        (project_match as u8) + 2 * (title_match as u8)
    };

    // A shared Electron process can own several windows. Avoid selecting an
    // arbitrary window when the available title information cannot distinguish them.
    let dedicated_app = match task.agent.to_ascii_lowercase().as_str() {
        "cursor" => Some("Cursor"),
        "windsurf" => Some("Windsurf"),
        "antigravity" => Some("Antigravity"),
        "workbuddy" => Some("WorkBuddy"),
        _ => None,
    };
    let by_pid: Vec<_> = windows
        .iter()
        .filter(|w| {
            target.parent_pid.is_some()
                && w.pid == target.parent_pid
                && dedicated_app.map_or(true, |app| class_matches(&w.class, app))
        })
        .collect();
    let candidates: Vec<_> = if by_pid.is_empty() {
        let app = target.app_name.as_deref().unwrap_or("");
        windows
            .iter()
            .filter(|w| class_matches(&w.class, app) && title_score(w) > 0)
            .collect()
    } else {
        by_pid
    };
    if candidates.len() == 1 {
        return candidates.first().copied();
    }
    let best = candidates.iter().map(|w| title_score(w)).max()?;
    if best == 0 {
        return None;
    }
    let mut matches = candidates.into_iter().filter(|w| title_score(w) == best);
    let result = matches.next()?;
    matches.next().is_none().then_some(result)
}

fn activate_window(task: &TaskItem) -> Option<()> {
    if !platform_linux::is_x11_session() {
        return None;
    }
    let (conn, screen) = x11rb::connect(None).ok()?;
    let root = conn.setup().roots.get(screen)?.root;
    let windows = window_list(&conn, root)?;
    let window = select_window(&windows, task)?;
    let active = atom(&conn, b"_NET_ACTIVE_WINDOW")?;
    let event = ClientMessageEvent::new(32, window.id, active, [1, CURRENT_TIME, 0, 0, 0]);
    conn.send_event(
        false,
        root,
        EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
        event,
    )
    .ok()?
    .check()
    .ok()?;
    conn.flush().ok()?;
    Some(())
}

fn select_terminal_pane(task: &TaskItem) -> bool {
    let target = &task.focus_target;
    let run = |cmd: &mut Command| {
        run_cmd_timeout(
            std::mem::replace(cmd, Command::new("true")),
            Duration::from_secs(2),
        )
        .map(|out| out.status.success())
        .unwrap_or(false)
    };
    if let Some(pane) = target.tmux_pane.as_deref().filter(|s| !s.is_empty()) {
        let mut window = Command::new("tmux");
        let mut select = Command::new("tmux");
        if let Some(socket) = target.tmux_socket.as_deref().filter(|s| !s.is_empty()) {
            window.args(["-S", socket]);
            select.args(["-S", socket]);
        }
        window.args(["select-window", "-t", pane]);
        select.args(["select-pane", "-t", pane]);
        return run(&mut window) && run(&mut select);
    }
    if let Some(pane) = target.wezterm_pane.as_deref().filter(|s| !s.is_empty()) {
        return run(Command::new("wezterm").args(["cli", "activate-pane", "--pane-id", pane]));
    }
    if let Some(pane) = target.kitty_window_id.as_deref().filter(|s| !s.is_empty()) {
        return run(Command::new("kitty").args([
            "@",
            "focus-window",
            "--match",
            &format!("id:{pane}"),
        ]));
    }
    false
}

pub fn focus_task_session(task: &TaskItem) -> Result<String, String> {
    if task.agent.eq_ignore_ascii_case("dsh") {
        let url = task
            .focus_target
            .url
            .as_deref()
            .filter(|url| url.starts_with("http://") || url.starts_with("https://"))
            .unwrap_or("http://127.0.0.1:3080/");
        platform_linux::open_default(url.as_ref())?;
        return Ok(format!("已请求打开 DSH · {}", task.title));
    }
    if activate_window(task).is_some() {
        select_terminal_pane(task);
        return Ok(format!("已请求聚焦 X11 窗口 · {}", task.title));
    }
    if select_terminal_pane(task) {
        return Ok(format!("已切换终端窗格，请手动前置窗口 · {}", task.title));
    }
    Err("未找到可聚焦的窗口。Wayland 可能限制窗口前置，请手动切回会话".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{agent_visual_meta, FocusTarget};

    fn task() -> TaskItem {
        TaskItem {
            followup: false,
            end_reason: None,
            children: vec![],
            turn_id: None,
            id: "task".into(),
            agent: "claude-code".into(),
            visual: agent_visual_meta("claude-code"),
            session_id: "session".into(),
            title: "Fix parser".into(),
            cwd: Some("/home/user/project".into()),
            pid: None,
            started_at: 0,
            completed_at: None,
            focus_target: FocusTarget {
                parent_pid: Some(42),
                app_name: Some("Visual Studio Code".into()),
                ..Default::default()
            },
        }
    }

    fn window(id: Window, pid: u32, title: &str, class: &str) -> DesktopWindow {
        DesktopWindow {
            id,
            pid: Some(pid),
            title: title.into(),
            class: class.into(),
        }
    }

    #[test]
    fn chooses_matching_project_for_shared_process() {
        let windows = [
            window(1, 42, "other - code", "code"),
            window(2, 42, "project - code", "code"),
        ];
        assert_eq!(select_window(&windows, &task()).map(|w| w.id), Some(2));
    }

    #[test]
    fn refuses_ambiguous_or_unrelated_windows() {
        let windows = [window(1, 42, "one", "code"), window(2, 42, "two", "code")];
        assert!(select_window(&windows, &task()).is_none());
        let windows = [window(3, 9, "project", "unrelated")];
        assert!(select_window(&windows, &task()).is_none());
    }

    #[test]
    fn uses_class_and_title_when_pid_is_unavailable() {
        let windows = [window(3, 9, "project - code", "code\0code")];
        assert_eq!(select_window(&windows, &task()).map(|w| w.id), Some(3));
    }

    #[test]
    fn dedicated_agent_does_not_focus_a_different_host() {
        let mut task = task();
        task.agent = "cursor".into();
        task.focus_target.app_name = Some("Cursor".into());
        let windows = [window(1, 42, "project", "code")];
        assert!(select_window(&windows, &task).is_none());
    }
}
