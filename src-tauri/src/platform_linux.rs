//! Linux desktop integration. Global pointer access is available on X11 only.

use std::ffi::OsStr;
use std::process::{Command, Stdio};

use x11rb::connection::Connection;
use x11rb::protocol::xproto::ConnectionExt;
use x11rb::protocol::xproto::Window;
use x11rb::rust_connection::RustConnection;

fn x11_environment(
    display: Option<&str>,
    wayland_display: Option<&str>,
    session_type: Option<&str>,
    gdk_backend: Option<&str>,
) -> bool {
    let present = |value: Option<&str>| value.is_some_and(|s| !s.is_empty());
    present(display)
        && !present(wayland_display)
        && session_type != Some("wayland")
        && gdk_backend.map_or(true, |backend| backend == "x11")
}

pub fn is_x11_session() -> bool {
    let display = std::env::var("DISPLAY").ok();
    let wayland = std::env::var("WAYLAND_DISPLAY").ok();
    let session = std::env::var("XDG_SESSION_TYPE").ok();
    let backend = std::env::var("GDK_BACKEND").ok();
    x11_environment(
        display.as_deref(),
        wayland.as_deref(),
        session.as_deref(),
        backend.as_deref(),
    )
}

/// Keep a single X11 connection for the pointer watcher.
pub struct X11Pointer {
    connection: RustConnection,
    root: Window,
}

impl X11Pointer {
    pub fn connect() -> Option<Self> {
        if !is_x11_session() {
            return None;
        }
        let (connection, screen) = x11rb::connect(None).ok()?;
        let root = connection.setup().roots.get(screen)?.root;
        Some(Self { connection, root })
    }

    pub fn position(&self) -> Option<(f64, f64)> {
        let reply = self
            .connection
            .query_pointer(self.root)
            .ok()?
            .reply()
            .ok()?;
        reply
            .same_screen
            .then_some((reply.root_x as f64, reply.root_y as f64))
    }
}

/// Open a path or URL using the desktop's registered handler.
pub fn open_default(target: &OsStr) -> Result<(), String> {
    let mut child = Command::new("xdg-open")
        .arg(target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法启动 xdg-open: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::x11_environment;

    #[test]
    fn only_x11_sessions_use_global_pointer() {
        assert!(x11_environment(Some(":0"), None, Some("x11"), None));
        assert!(x11_environment(Some(":1"), None, None, Some("x11")));
        assert!(!x11_environment(None, None, None, None));
        assert!(!x11_environment(
            Some(":0"),
            Some("wayland-0"),
            Some("wayland"),
            None
        ));
        assert!(!x11_environment(Some(":0"), None, Some("wayland"), None));
        assert!(!x11_environment(
            Some(":0"),
            None,
            Some("x11"),
            Some("wayland")
        ));
    }
}
