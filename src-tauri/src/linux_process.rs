//! Identify a desktop or terminal host in the Linux /proc parent chain.

use std::path::Path;

pub fn host_label(executable: &str) -> Option<&'static str> {
    match executable.to_ascii_lowercase().as_str() {
        "code" | "code-oss" | "codium" => Some("Visual Studio Code"),
        "cursor" => Some("Cursor"),
        "windsurf" => Some("Windsurf"),
        "antigravity" => Some("Antigravity"),
        "gnome-terminal-server" | "gnome-terminal" | "kgx" => Some("GNOME Terminal"),
        "konsole" => Some("Konsole"),
        "kitty" => Some("kitty"),
        "wezterm-gui" | "wezterm" => Some("WezTerm"),
        "alacritty" => Some("Alacritty"),
        "ghostty" => Some("Ghostty"),
        "foot" | "footclient" => Some("foot"),
        "xfce4-terminal" => Some("Xfce Terminal"),
        "ptyxis" => Some("Ptyxis"),
        "xterm" => Some("xterm"),
        _ => None,
    }
}

fn parent_pid(stat: &str) -> Option<u32> {
    // The comm field is parenthesized and may itself contain spaces or ')'.
    let after_comm = stat.get(stat.rfind(')')? + 1..)?;
    let mut fields = after_comm.split_whitespace();
    fields.next()?; // process state
    fields.next()?.parse().ok()
}

pub fn find_host(proc_root: &Path, start_pid: u32) -> Option<(String, u32)> {
    let mut pid = start_pid;
    let mut visited = Vec::new();
    let mut host: Option<(String, u32)> = None;
    for _ in 0..32 {
        let Some(parent) = std::fs::read_to_string(proc_root.join(pid.to_string()).join("stat"))
            .ok()
            .and_then(|stat| parent_pid(&stat))
        else {
            break;
        };
        if parent <= 1 || parent == pid || visited.contains(&parent) {
            break;
        }
        visited.push(parent);
        let dir = proc_root.join(parent.to_string());
        if let Ok(exe) = std::fs::read_link(dir.join("exe")) {
            if let Some(name) = exe.file_name().and_then(|name| name.to_str()) {
                if let Some(label) = host_label(name) {
                    // Electron hosts often have several processes with the
                    // same executable. Prefer the outermost matching process.
                    if let Some((previous, _)) = host.as_ref() {
                        if host_label(previous) != Some(label) {
                            break;
                        }
                    }
                    host = Some((name.to_string(), parent));
                }
            }
        }
        pid = parent;
    }
    host
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_stat_with_parentheses_and_spaces() {
        assert_eq!(parent_pid("42 (a (b) c) S 123 0 0"), Some(123));
        assert_eq!(parent_pid("invalid"), None);
    }

    #[test]
    fn finds_nearest_known_host() {
        let root = tempfile::tempdir().unwrap();
        for (pid, stat) in [
            (10, "10 (hook) S 20"),
            (20, "20 (shell) S 30"),
            (30, "30 (code) S 1"),
        ] {
            let dir = root.path().join(pid.to_string());
            std::fs::create_dir(&dir).unwrap();
            std::fs::write(dir.join("stat"), stat).unwrap();
        }
        std::os::unix::fs::symlink("/opt/code", root.path().join("30/exe")).unwrap();
        assert_eq!(find_host(root.path(), 10), Some(("code".into(), 30)));
        std::fs::write(root.path().join("30/stat"), "30 (code) S 40").unwrap();
        std::fs::create_dir(root.path().join("40")).unwrap();
        std::fs::write(root.path().join("40/stat"), "40 (code) S 1").unwrap();
        std::os::unix::fs::symlink("/opt/code", root.path().join("40/exe")).unwrap();
        assert_eq!(find_host(root.path(), 10), Some(("code".into(), 40)));
        assert_eq!(host_label("code"), Some("Visual Studio Code"));
    }
}
