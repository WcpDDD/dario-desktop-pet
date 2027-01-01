pub mod agent_contract;
pub mod focus;
#[cfg(target_os = "linux")]
pub mod focus_linux;
#[cfg(target_os = "windows")]
pub mod focus_windows;
pub mod growth;
pub mod models;
#[cfg(target_os = "windows")]
pub mod platform_win;
#[cfg(target_os = "linux")]
pub mod platform_linux;
pub mod plugins;
pub mod queue;
pub mod server;
pub mod skins;
pub mod taiko;
#[cfg(any(target_os = "linux", target_os = "windows"))]
mod tray_badge;

use agent_contract::AgentProfile;
use growth::{GrowthActionPayload, GrowthConfig, GrowthManager, GrowthSnapshot};
use models::{
    dario_data_dir, dario_hook_bin_path, hook_binary_filename, resolve_home_dir, AgentPluginStatus,
    AgentUserOverride, AppSettings, FocusTarget, HitRect, HookEventKind, HookPayload,
    PetEventEnvelope, QueueSnapshot,
};
use plugins::{CustomPluginManifest, PluginRegistry};
use queue::{QueueAction, QueueManager};
use server::ServerCallbacks;
use skins::SkinDescriptor;
use std::fs;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Runtime, State,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[cfg(target_os = "macos")]
use tauri_nspanel::{tauri_panel, ManagerExt as PanelManagerExt, PanelLevel, WebviewWindowExt as PanelWindowExt};

#[cfg(target_os = "macos")]
tauri_panel! {
    panel!(DarioPetPanel {
        config: {
            can_become_key_window: true,
            is_floating_panel: true
        }
    })
}

const TRAY_ID: &str = "dario-pet-tray";

pub struct AppCore {
    pub queue: Mutex<QueueManager>,
    pub growth: Mutex<GrowthManager>,
    pub settings: Mutex<AppSettings>,
    pub hit_rects: Mutex<Vec<HitRect>>,
    /// 缓存宠物窗口逻辑坐标与缩放倍率 `(x, y, scale)`，避免后台 30Hz 线程同步打主线程造成休眠/弹窗卡死！
    pub pet_bounds: Mutex<(f64, f64, f64)>,
    pub taiko_keyboard_active: AtomicBool,
    pub app_handle: Mutex<Option<AppHandle>>,
}

impl AppCore {
    pub fn new() -> Self {
        let mut settings = load_settings();
        if let Ok(port_str) = std::env::var("DARIO_PET_PORT") {
            if let Ok(p) = port_str.parse::<u16>() {
                settings.port = p;
            }
        }
        Self {
            queue: Mutex::new(QueueManager::new()),
            growth: Mutex::new(GrowthManager::load()),
            settings: Mutex::new(settings),
            hit_rects: Mutex::new(vec![HitRect {
                x: 80.0,
                y: 80.0,
                w: 290.0,
                h: 290.0,
            }]),
            pet_bounds: Mutex::new((900.0, 480.0, 2.0)),
            taiko_keyboard_active: AtomicBool::new(false),
            app_handle: Mutex::new(None),
        }
    }

    pub fn emit_envelope(&self, env: &PetEventEnvelope) {
        if let Ok(guard) = self.app_handle.lock() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit("pet-queue-event", env);
                update_tray_title(app, &env.snapshot);
            }
        }
    }

    pub fn emit_growth(&self, snap: &GrowthSnapshot) {
        if let Ok(guard) = self.app_handle.lock() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit("pet-growth-changed", snap);
            }
        }
    }

    pub fn handle_growth_action(&self, payload: GrowthActionPayload) -> GrowthSnapshot {
        let now_ms = chrono::Utc::now().timestamp_millis();
        let snap = {
            let mut g = self.growth.lock().unwrap();
            match payload.action.as_str() {
                "config" => {
                    if let Some(cfg) = payload.config {
                        g.set_config(cfg)
                    } else {
                        g.snapshot_at(now_ms)
                    }
                }
                "simulate_task" => {
                    let count = payload.count.unwrap_or(1).clamp(1, 50);
                    let dur = payload.duration_secs.unwrap_or(120.0);
                    let mut last = g.snapshot_at(now_ms);
                    for i in 0..count {
                        last = g.record_task_complete(
                            dur,
                            payload.end_reason.as_deref(),
                            now_ms + (i as i64) * 1000,
                        );
                    }
                    last
                }
                "simulate_idle" => {
                    let hours = payload.idle_hours.unwrap_or(48.0);
                    g.simulate_idle_hours(hours, now_ms)
                }
                "blowout" => g.record_blowout_survived(now_ms),
                "reset" => g.reset_progress(),
                _ => g.snapshot_at(now_ms),
            }
        };
        self.emit_growth(&snap);
        snap
    }

    pub fn handle_hook_event(&self, payload: HookPayload) -> PetEventEnvelope {
        let is_child_end = matches!(payload.event, HookEventKind::ChildEnd);
        let (kind, task, snapshot, should_emit) = {
            let mut q = self.queue.lock().unwrap();
            let (k, t, emit) = match payload.event {
                HookEventKind::ChildStart | HookEventKind::ChildEnd => match q.handle_child(payload) {
                    Some(t) => ("updated".to_string(), Some(t), true),
                    None => ("ignored".to_string(), None, false),
                },
                HookEventKind::Start => match q.handle_start(payload) {
                    QueueAction::Started(t) => ("started".to_string(), Some(t), true),
                    QueueAction::Updated(t) => ("updated".to_string(), Some(t), true),
                    QueueAction::Completed(t) => ("completed".to_string(), Some(t), true),
                    QueueAction::Ignored(t) => ("ignored".to_string(), Some(t), false),
                },
                HookEventKind::End
                | HookEventKind::Interrupt
                | HookEventKind::RateLimit
                | HookEventKind::AccountHold
                | HookEventKind::Failure => match q.handle_end(payload) {
                    QueueAction::Started(t) => ("started".to_string(), Some(t), true),
                    QueueAction::Updated(t) => ("updated".to_string(), Some(t), true),
                    QueueAction::Completed(t) => ("completed".to_string(), Some(t), true),
                    QueueAction::Ignored(t) => ("ignored".to_string(), Some(t), false),
                },
            };
            (k, t, q.snapshot(), emit)
        };
        let env = PetEventEnvelope {
            kind,
            task,
            focus_note: None,
            snapshot,
        };
        if should_emit {
            self.emit_envelope(&env);
            let now_ms = chrono::Utc::now().timestamp_millis();
            let growth_snap = {
                let mut g = self.growth.lock().unwrap();
                if env.kind == "started" {
                    Some(g.record_task_start(now_ms))
                } else if env.kind == "completed" {
                    let dur_secs = env
                        .task
                        .as_ref()
                        .map(|t| {
                            let end_ts = t.completed_at.unwrap_or(now_ms);
                            ((end_ts - t.started_at).max(0) as f64) / 1000.0
                        })
                        .unwrap_or(45.0);
                    let reason = env.task.as_ref().and_then(|t| t.end_reason.as_deref());
                    Some(g.record_task_complete(dur_secs, reason, now_ms))
                } else if is_child_end {
                    Some(g.record_subagent_end(now_ms))
                } else {
                    None
                }
            };
            if let Some(snap) = growth_snap {
                self.emit_growth(&snap);
            }
        }
        env
    }

    pub fn pop_and_focus(&self, task_id: Option<String>, do_focus: bool) -> Option<PetEventEnvelope> {
        let order = self.settings.lock().unwrap().pop_order.clone();
        let (popped, snapshot) = {
            let mut q = self.queue.lock().unwrap();
            let item = q.pop_completed(task_id.as_deref(), &order)?;
            (item, q.snapshot())
        };

        let focus_note = if do_focus {
            match focus::focus_task_session(&popped) {
                Ok(msg) => Some(msg),
                Err(err) => Some(format!("已弹出（{}）", err)),
            }
        } else {
            Some("已弹出任务".into())
        };

        let env = PetEventEnvelope {
            kind: "popped".into(),
            task: Some(popped),
            focus_note,
            snapshot,
        };
        self.emit_envelope(&env);
        Some(env)
    }
}

struct BridgeCallbacks {
    core: Arc<AppCore>,
}

impl ServerCallbacks for BridgeCallbacks {
    fn on_hook(&self, payload: HookPayload) -> PetEventEnvelope {
        self.core.handle_hook_event(payload)
    }

    fn on_pop(&self, task_id: Option<String>) -> Option<PetEventEnvelope> {
        let skip_focus = std::env::var("DARIO_SKIP_FOCUS").ok().as_deref() == Some("1");
        self.core.pop_and_focus(task_id, !skip_focus)
    }

    fn get_snapshot(&self) -> QueueSnapshot {
        self.core.queue.lock().unwrap().snapshot()
    }

    fn get_growth(&self) -> GrowthSnapshot {
        self.core.growth.lock().unwrap().snapshot()
    }

    fn on_growth_action(&self, payload: GrowthActionPayload) -> GrowthSnapshot {
        self.core.handle_growth_action(payload)
    }
}

fn settings_path() -> PathBuf {
    dario_data_dir().join("settings.json")
}

fn load_settings() -> AppSettings {
    let path = settings_path();
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(mut s) = serde_json::from_str::<AppSettings>(&raw) {
            s.normalize();
            return s;
        }
    }
    let mut def = AppSettings::default();
    def.normalize();
    def
}

fn save_settings(settings: &AppSettings) {
    let path = settings_path();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(raw) = serde_json::to_string_pretty(settings) {
        let _ = fs::write(path, raw);
    }
}

/// 将编译好的原生 `dario-hook`（Windows 为 `dario-hook.exe`）二进制同步到 `~/.dario-pet/bin/`，
/// 确保所有 GUI IDE（Cursor / Windsurf / Antigravity）和终端都能通过稳定绝对路径调用，不依赖 PATH！
pub fn ensure_hook_binary_installed() -> PathBuf {
    let target = dario_hook_bin_path();
    let bin_name = hook_binary_filename();
    if let Some(parent) = target.parent() {
        let _ = fs::create_dir_all(parent);
    }

    // 尝试从当前可执行文件同级目录或安装包资源目录找到 `dario-hook` / `dario-hook.exe`
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(bin_name));
            // Windows Tauri NSIS/MSI bundle resources 可能位于同级 resources/ 或根目录
            candidates.push(dir.join("resources").join(bin_name));
            // macOS .app bundle 内也可能在 Resources/
            candidates.push(dir.join("../Resources").join(bin_name));
        }
    }
    // 开发模式 cargo target 目录兜底（优先 release，其次 debug）
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("release")
            .join(bin_name),
    );
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("debug")
            .join(bin_name),
    );

    for src in candidates {
        if src.exists() && src.is_file() {
            if fs::copy(&src, &target).is_ok() {
                #[cfg(unix)]
                let _ = fs::set_permissions(&target, fs::Permissions::from_mode(0o755));
                break;
            }
        }
    }

    // Unix 顺手在 ~/.local/bin/dario-hook 建一个软链方便命令行直接调用
    #[cfg(unix)]
    {
        let local_bin = resolve_home_dir().join(".local").join("bin");
        if target.exists() && fs::create_dir_all(&local_bin).is_ok() {
            let link = local_bin.join(bin_name);
            if !link.exists() && fs::symlink_metadata(&link).is_err() {
                let _ = std::os::unix::fs::symlink(&target, &link);
            }
        }
    }

    target
}

fn update_tray_title<R: Runtime>(app: &AppHandle<R>, snapshot: &QueueSnapshot) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let r = snapshot.running.len();
        let c = snapshot.completed.len();
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        let helpers: usize = snapshot
            .running
            .iter()
            .flat_map(|t| &t.children)
            .filter(|ch| !ch.done)
            .count();

        #[cfg(target_os = "macos")]
        {
            // 空闲时只显示紧凑圆头像（避免被 MacBook 刘海挤掉）；有任务或子代理时紧凑显示数字
            let sub = if helpers > 0 {
                format!("↳{}", helpers)
            } else {
                String::new()
            };
            let title = if r == 0 && c == 0 {
                String::new()
            } else if r >= 5 {
                format!("🍉{}{}·{}", r, sub, c)
            } else if c > 0 {
                format!("{}{}·✓{}", r, sub, c)
            } else {
                format!("{}{}", r, sub)
            };
            let _ = tray.set_title(Some(title));
        }

        #[cfg(any(target_os = "windows", target_os = "linux"))]
        {
            // Windows 和 Linux 使用动态数字角标，Windows 另显示 tooltip。
            #[cfg(target_os = "windows")]
            let tip = if r == 0 && c == 0 {
                "达里奥桌宠 · 空闲待命（点击管理 Hook / 退出）".to_string()
            } else if helpers > 0 {
                format!(
                    "达里奥桌宠 · 运行中 {}（子代理 {}）· 已完成 {}（按快捷键跳转）",
                    r, helpers, c
                )
            } else {
                format!("达里奥桌宠 · 运行中 {} · 已完成 {}（按快捷键跳转）", r, c)
            };
            #[cfg(target_os = "windows")]
            let _ = tray.set_tooltip(Some(tip));
            if let Ok(base_img) = Image::from_bytes(include_bytes!("../icons/tray-icon.png")) {
                let w = base_img.width();
                let h = base_img.height();
                let badged = tray_badge::render_tray_badge_icon(base_img.rgba(), w, h, r, c);
                let _ = tray.set_icon(Some(Image::new_owned(badged, w, h)));
            }
        }
    }
}

fn register_shortcut_binding(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let core = app.state::<Arc<AppCore>>().inner().clone();
    gs.on_shortcut(hotkey, move |_app, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            let core_c = core.clone();
            std::thread::spawn(move || {
                let _ = core_c.pop_and_focus(None, true);
            });
        }
    })
    .map_err(|e| format!("注册全局快捷键 {} 失败: {}", hotkey, e))
}

// ============================================================================
// macOS 原生鼠标穿透（CoreGraphics 光标位置轮询，透明空白区 100% 穿透到底层 IDE！）
// ============================================================================

#[cfg(target_os = "macos")]
fn current_macos_cursor_pos() -> Option<(f64, f64)> {
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }
    extern "C" {
        fn CGEventCreate(source: *const std::ffi::c_void) -> *const std::ffi::c_void;
        fn CGEventGetLocation(event: *const std::ffi::c_void) -> CGPoint;
        fn CFRelease(cf: *const std::ffi::c_void);
    }
    unsafe {
        let ev = CGEventCreate(std::ptr::null());
        if ev.is_null() {
            return None;
        }
        let pt = CGEventGetLocation(ev);
        CFRelease(ev);
        Some((pt.x, pt.y))
    }
}

#[cfg(target_os = "windows")]
fn current_cursor_pos() -> Option<(f64, f64)> {
    platform_win::current_cursor_pos()
}

#[cfg(target_os = "macos")]
fn current_cursor_pos() -> Option<(f64, f64)> {
    current_macos_cursor_pos()
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn current_cursor_pos() -> Option<(f64, f64)> {
    None
}

fn spawn_click_through_watcher(app: AppHandle, core: Arc<AppCore>) {
    std::thread::spawn(move || {
        #[cfg(target_os = "linux")]
        let Some(pointer) = platform_linux::X11Pointer::connect() else {
            // Wayland does not expose global pointer coordinates. Keep the
            // window interactive so it can always be opened and dragged.
            return;
        };
        let mut last_ignore: Option<bool> = None;
        let mut last_hovered: Option<bool> = None;
        let mut last_mouse: Option<(f64, f64)> = None;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(33));
            #[cfg(target_os = "linux")]
            let position = pointer.position();
            #[cfg(not(target_os = "linux"))]
            let position = current_cursor_pos();
            let Some((mx, my)) = position else {
                if last_ignore == Some(true) {
                    if let Some(win) = app.get_webview_window("pet") {
                        let _ = win.set_ignore_cursor_events(false);
                    }
                    last_ignore = Some(false);
                }
                continue;
            };
            // 纯内存读取已缓存的窗口坐标与缩放因子，彻底避免 30Hz 同步阻塞主线程！
            let (wx, wy, scale) = *core.pet_bounds.lock().unwrap();
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            let (lx, ly) = {
                let s = if scale > 0.1 { scale } else { 1.0 };
                ((mx - wx) / s, (my - wy) / s)
            };
            #[cfg(not(any(target_os = "windows", target_os = "linux")))]
            let (lx, ly) = {
                let _ = scale;
                (mx - wx, my - wy)
            };

            // 全局实时注视鼠标：仅当光标确实移动时才推送事件，零多余 IPC 压力
            let moved = match last_mouse {
                Some((pmx, pmy)) => (mx - pmx).abs() > 2.0 || (my - pmy).abs() > 2.0,
                None => true,
            };
            if moved {
                last_mouse = Some((mx, my));
                let gx = ((lx - 185.0) / 360.0).tanh();
                let gy = ((130.0 - ly) / 300.0).tanh();
                let _ = app.emit("pet-cursor-gaze", serde_json::json!({ "x": gx, "y": gy }));
            }

            let rects = core.hit_rects.lock().unwrap().clone();
            let inside = rects
                .iter()
                .any(|r| lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h);

            // 由系统级 CoreGraphics 直接驱动悬停状态（彻底解决 NonactivatingPanel 下 WebKit 不触发 pointerenter 的问题！）
            if last_hovered != Some(inside) {
                last_hovered = Some(inside);
                if !inside {
                    apply_macos_cursor(&app, "default");
                }
                let _ = app.emit("pet-hover-changed", inside);
            }

            let taiko_on = core.taiko_keyboard_active.load(Ordering::Relaxed);
            let enabled = core.settings.lock().unwrap().click_through;
            // 太鼓模式下保持窗口全程可交互，即使光标移出窗口用纯键盘 D/F/J/K 打歌也不切回穿透！
            let should_ignore = if taiko_on || !enabled { false } else { !inside };
            if last_ignore != Some(should_ignore) {
                last_ignore = Some(should_ignore);
                let app_c = app.clone();
                // 异步派发到主线程更新穿透状态，绝不反向卡死监控线程
                let _ = app.run_on_main_thread(move || {
                    if let Some(win) = app_c.get_webview_window("pet") {
                        let _ = win.set_ignore_cursor_events(should_ignore);
                    }
                });
            }
        }
    });
}

/// 后台定时清理已异常退出的僵尸运行任务 + 监听 Codex sessions 新会话开始
fn spawn_background_watchers(core: Arc<AppCore>) {
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(4));
        loop {
            interval.tick().await;
            let (reaped, snapshot) = {
                let mut q = core.queue.lock().unwrap();
                let r = q.reap_dead_pids();
                (r, q.snapshot())
            };
            if !reaped.is_empty() {
                for dead in reaped {
                    let env = PetEventEnvelope {
                        kind: "reaped".into(),
                        task: Some(dead),
                        focus_note: None,
                        snapshot: snapshot.clone(),
                    };
                    core.emit_envelope(&env);
                }
            }
        }
    });
}

// ============================================================================
// Tauri IPC 命令（供 Pet 浮窗与 Dashboard 管理面板调用）
// ============================================================================

#[tauri::command]
fn get_state(core: State<'_, Arc<AppCore>>) -> QueueSnapshot {
    core.queue.lock().unwrap().snapshot()
}

#[tauri::command]
fn get_settings(core: State<'_, Arc<AppCore>>) -> AppSettings {
    core.settings.lock().unwrap().clone()
}

#[tauri::command]
fn update_settings(
    app: AppHandle,
    core: State<'_, Arc<AppCore>>,
    mut next: AppSettings,
) -> Result<AppSettings, String> {
    next.normalize();
    let old_hotkey = core.settings.lock().unwrap().hotkey.clone();
    if old_hotkey != next.hotkey {
        register_shortcut_binding(&app, &next.hotkey)?;
    }
    {
        let mut guard = core.settings.lock().unwrap();
        next.port = guard.port;
        *guard = next.clone();
    }
    save_settings(&next);
    refresh_tray_menu(&app, &core);
    let _ = app.emit("pet-settings-changed", &next);
    let _ = app.emit("pet-skins-changed", ());
    Ok(next)
}

#[tauri::command]
fn list_skins(core: State<'_, Arc<AppCore>>) -> Vec<SkinDescriptor> {
    let port = core.settings.lock().unwrap().port;
    skins::list_skins(port)
}

#[tauri::command]
fn set_active_skin(
    app: AppHandle,
    core: State<'_, Arc<AppCore>>,
    skin_id: String,
) -> Result<AppSettings, String> {
    let next = {
        let mut guard = core.settings.lock().unwrap();
        guard.active_skin = Some(skin_id);
        guard.normalize();
        guard.clone()
    };
    save_settings(&next);
    refresh_tray_menu(&app, &core);
    let _ = app.emit("pet-settings-changed", &next);
    let _ = app.emit("pet-skins-changed", ());
    Ok(next)
}

fn open_directory(dir: &std::path::Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        platform_win::open_dir_in_explorer(dir);
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        platform_linux::open_default(dir.as_os_str())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(dir).spawn()
            .map(|_| ()).map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn open_skins_dir() -> Result<String, String> {
    let dir = skins::ensure_skins_dir_with_readme();
    open_directory(&dir)?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn list_taiko_songs(core: State<'_, Arc<AppCore>>) -> Vec<taiko::TaikoSongDescriptor> {
    let port = core.settings.lock().unwrap().port;
    taiko::list_taiko_songs(port)
}

#[tauri::command]
fn open_taiko_dir() -> Result<String, String> {
    let dir = taiko::ensure_taiko_dir_with_readme();
    open_directory(&dir)?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn save_taiko_tja(file_name: String, content: String) -> Result<String, String> {
    let path = taiko::save_taiko_tja(&file_name, &content)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn read_local_taiko_file(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = taiko::read_local_taiko_file(std::path::Path::new(&path))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn set_pet_keyboard_focus(app: AppHandle, core: State<'_, Arc<AppCore>>, enabled: bool) {
    core.taiko_keyboard_active.store(enabled, Ordering::Relaxed);
    let app_c = app.clone();
    let _ = app.run_on_main_thread(move || {
        #[cfg(target_os = "macos")]
        {
            use objc2_app_kit::{NSApplication, NSWindow, NSWindowStyleMask};
            use tauri_nspanel::objc2_foundation::MainThreadMarker;

            if let Some(w) = app_c.get_webview_window("pet") {
                if let Ok(raw_ns_win) = w.ns_window() {
                    unsafe {
                        let ns_win: &NSWindow = &*(raw_ns_win as *const NSWindow);
                        let mut mask = ns_win.styleMask();
                        if enabled {
                            mask.remove(NSWindowStyleMask::NonactivatingPanel);
                        } else {
                            mask.insert(NSWindowStyleMask::NonactivatingPanel);
                        }
                        ns_win.setStyleMask(mask);
                    }
                }
                if enabled {
                    let _ = w.set_ignore_cursor_events(false);
                }
            }

            if enabled {
                if let Some(mtm) = MainThreadMarker::new() {
                    let ns_app = NSApplication::sharedApplication(mtm);
                    #[allow(deprecated)]
                    ns_app.activateIgnoringOtherApps(true);
                }
                if let Ok(panel) = app_c.get_webview_panel("pet") {
                    panel.set_becomes_key_only_if_needed(false);
                    panel.make_key_and_order_front();
                }
                if let Some(w) = app_c.get_webview_window("pet") {
                    let _ = w.set_focus();
                }
            } else if let Ok(panel) = app_c.get_webview_panel("pet") {
                panel.set_becomes_key_only_if_needed(true);
                panel.resign_key_window();
            }
        }
        #[cfg(target_os = "windows")]
        {
            if let Some(w) = app_c.get_webview_window("pet") {
                platform_win::set_pet_keyboard_focus(&w, enabled);
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            if let Some(w) = app_c.get_webview_window("pet") {
                if enabled {
                    let _ = w.set_ignore_cursor_events(false);
                    let _ = w.set_focus();
                }
            }
        }
    });
}

fn spawn_overload_demo_tasks(core_bg: Arc<AppCore>, threshold: usize) {
    let target = threshold.clamp(3, 12);
    std::thread::spawn(move || {
        // 先清理之前残留的 boom_ 演示任务（保留用户真实的 Agent 运行任务！）
        let (removed_old, snap_after_clean, existing_real) = {
            let mut q = core_bg.queue.lock().unwrap();
            let removed = q.remove_by_session_prefix("boom_");
            let snap = q.snapshot();
            let real_len = snap.running.len();
            (removed, snap, real_len)
        };
        if removed_old > 0 {
            core_bg.emit_envelope(&PetEventEnvelope {
                kind: "removed".into(),
                task: None,
                focus_note: None,
                snapshot: snap_after_clean,
            });
            std::thread::sleep(std::time::Duration::from_millis(160));
        }

        let batch_prefix = format!("boom_{}_", chrono::Utc::now().timestamp_millis());
        let need = target.saturating_sub(existing_real).max(1);

        let agents = [
            ("antigravity", "并发 1: 深度重构"),
            ("claude-code", "并发 2: 全量测试"),
            ("cursor", "并发 3: 性能优化"),
            ("codex", "并发 4: 接口联调"),
            ("gemini-cli", "并发 5: 架构审阅"),
            ("windsurf", "并发 6: 最后一根稻草"),
            ("opencode", "并发 7: 追加需求"),
            ("antigravity", "并发 8: 紧急热修"),
            ("cursor", "并发 9: UI 精修"),
            ("codex", "并发 10: 压测脚本"),
            ("claude-code", "并发 11: 文档同步"),
            ("gemini-cli", "并发 12: 彻底过载"),
        ];
        for idx in 0..need {
            let (ag, title) = agents[idx % agents.len()];
            core_bg.handle_hook_event(HookPayload {
                agent: ag.to_string(),
                event: HookEventKind::Start,
                session_id: Some(format!("{}{}", batch_prefix, idx)),
                child_id: None,
                turn_id: None,
                title: Some(title.to_string()),
                cwd: Some(resolve_home_dir().to_string_lossy().to_string()),
                pid: None,
                focus_target: FocusTarget::default(),
            });
            std::thread::sleep(std::time::Duration::from_millis(240));
        }

        // 等 4 幕炸肛演出（阿黑颜 1.5s + 喷发 1.55s + 倒吸 ~3.6s + 居中创可贴展示 2.6s）完整演完后，
        // 自动回收本次测试注入的模拟任务，让达里奥自然消肿、撕掉创可贴恢复原状！
        std::thread::sleep(std::time::Duration::from_millis(9400));
        let (cleaned, final_snap) = {
            let mut q = core_bg.queue.lock().unwrap();
            let c = q.remove_by_session_prefix(&batch_prefix);
            (c, q.snapshot())
        };
        if cleaned > 0 {
            core_bg.emit_envelope(&PetEventEnvelope {
                kind: "removed".into(),
                task: None,
                focus_note: None,
                snapshot: final_snap,
            });
        }
    });
}

#[tauri::command]
fn trigger_overload_test(core: State<'_, Arc<AppCore>>) -> Result<usize, String> {
    let threshold = core.settings.lock().unwrap().overload_threshold.clamp(3, 12);
    spawn_overload_demo_tasks(core.inner().clone(), threshold);
    Ok(threshold)
}

fn spawn_dsh_feed_demo(core: Arc<AppCore>) {
    let sid = format!("dsh_demo_{}", chrono::Utc::now().timestamp_millis() % 100000);
    core.handle_hook_event(HookPayload {
        agent: "dsh".into(),
        event: HookEventKind::Start,
        session_id: Some(sid.clone()),
        child_id: None,
        turn_id: None,
        title: Some("大肥鱼跪滑硬塞 · 白饭任务".into()),
        cwd: Some(resolve_home_dir().to_string_lossy().to_string()),
        pid: None,
        focus_target: FocusTarget {
            app_name: Some("DeepSeek Harness".into()),
            url: Some("http://127.0.0.1:3080/".into()),
            ..FocusTarget::default()
        },
    });
}

#[tauri::command]
fn trigger_dsh_feed_test(core: State<'_, Arc<AppCore>>) {
    spawn_dsh_feed_demo(core.inner().clone());
}

#[tauri::command]
fn get_hook_bin_path() -> String {
    dario_hook_bin_path().to_string_lossy().to_string()
}

#[tauri::command]
fn list_agent_plugins(core: State<'_, Arc<AppCore>>) -> Vec<AgentPluginStatus> {
    let settings = core.settings.lock().unwrap().clone();
    PluginRegistry::load().list_statuses_with_profiles(settings.port, &settings)
}

#[tauri::command]
fn list_agent_profiles(core: State<'_, Arc<AppCore>>) -> Vec<AgentProfile> {
    let settings = core.settings.lock().unwrap().clone();
    agent_contract::resolve_agent_profiles(settings.port, &settings)
}

#[tauri::command]
fn set_agent_feeder_override(
    app: AppHandle,
    core: State<'_, Arc<AppCore>>,
    agent_id: String,
    feeder_preset: Option<String>,
) -> Result<Vec<AgentProfile>, String> {
    let clean_id = agent_id.trim().to_string();
    if clean_id.is_empty() {
        return Err("agentId 不能为空".into());
    }
    let next = {
        let mut guard = core.settings.lock().unwrap();
        match feeder_preset.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some("default") | None => {
                guard.agent_overrides.remove(&clean_id);
            }
            Some(preset) => {
                guard.agent_overrides.insert(
                    clean_id,
                    AgentUserOverride {
                        feeder_preset: Some(preset.to_string()),
                    },
                );
            }
        }
        guard.normalize();
        guard.clone()
    };
    save_settings(&next);
    let profiles = agent_contract::resolve_agent_profiles(next.port, &next);
    let _ = app.emit("pet-settings-changed", &next);
    let _ = app.emit("pet-agents-changed", ());
    let _ = app.emit("pet-plugins-changed", ());
    Ok(profiles)
}

#[tauri::command]
fn open_agents_dir() -> Result<String, String> {
    let dir = agent_contract::ensure_agents_dir_with_readme();
    open_directory(&dir)?;
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn get_growth_state(core: State<Arc<AppCore>>) -> GrowthSnapshot {
    core.growth.lock().unwrap().snapshot()
}

#[tauri::command]
fn set_growth_config(core: State<Arc<AppCore>>, config: GrowthConfig) -> GrowthSnapshot {
    let snap = core.growth.lock().unwrap().set_config(config);
    core.emit_growth(&snap);
    snap
}

#[tauri::command]
fn trigger_growth_action(
    core: State<Arc<AppCore>>,
    payload: GrowthActionPayload,
) -> GrowthSnapshot {
    core.handle_growth_action(payload)
}

#[tauri::command]
fn record_growth_blowout(core: State<Arc<AppCore>>) -> GrowthSnapshot {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let snap = core.growth.lock().unwrap().record_blowout_survived(now_ms);
    core.emit_growth(&snap);
    snap
}

#[tauri::command]
fn trigger_growth_effect(app: AppHandle, effect: String) {
    let _ = app.emit("pet-trigger-growth-effect", effect);
}

#[tauri::command]
fn trigger_rollcall_preview(app: AppHandle, mode: Option<String>) {
    let m = mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("rollcall")
        .to_string();
    let _ = app.emit("pet-trigger-rollcall", m);
}

#[tauri::command]
fn trigger_agent_feeder_test(core: State<'_, Arc<AppCore>>, agent_id: String) {
    let clean = agent_id.trim();
    let ag = if clean.is_empty() { "dsh" } else { clean };
    let sid = format!("feeder_demo_{}", chrono::Utc::now().timestamp_millis() % 100000);
    core.handle_hook_event(HookPayload {
        agent: ag.to_string(),
        event: HookEventKind::Start,
        session_id: Some(sid),
        child_id: None,
        turn_id: None,
        title: Some(format!("{} · 投喂对齐试播", ag)),
        cwd: Some(resolve_home_dir().to_string_lossy().to_string()),
        pid: None,
        focus_target: FocusTarget::default(),
    });
}

fn format_tray_hotkey(hotkey: &str) -> String {
    #[cfg(target_os = "macos")]
    {
        hotkey
            .replace("CommandOrControl", "⌘")
            .replace("Shift", "⇧")
            .replace("Alt", "⌥")
            .replace('+', "")
    }
    #[cfg(not(target_os = "macos"))]
    {
        hotkey.replace("CommandOrControl", "Ctrl")
    }
}

fn build_tray_menu(app: &AppHandle, core: &AppCore) -> tauri::Result<Menu<tauri::Wry>> {
    let settings = core.settings.lock().unwrap().clone();
    let plugins = PluginRegistry::load().list_statuses();

    let item_pop = MenuItem::with_id(
        app,
        "pop",
        format!("⚡ 弹出下一个已完成会话 ({})", format_tray_hotkey(&settings.hotkey)),
        true,
        None::<&str>,
    )?;
    let item_dash = MenuItem::with_id(app, "dashboard", "🎛 打开控制中心（Hook / 队列 / 设置）", true, None::<&str>)?;

    // 子菜单 1：手动逐个安装 / 更新 / 卸载各 Agent Hook！
    let mut hook_items: Vec<Box<dyn tauri::menu::IsMenuItem<tauri::Wry>>> = Vec::new();
    for p in &plugins {
        let mark = if p.installed {
            "✓"
        } else if p.needs_update {
            "⬆"
        } else if p.detected {
            "○"
        } else {
            "·"
        };
        let status = if p.installed {
            "已安装 · 点击卸载"
        } else if p.needs_update {
            "可更新 · 点击更新"
        } else if p.detected {
            "已检测到 · 点击安装"
        } else {
            "点击安装"
        };
        let label = format!("{} {} ({})", mark, p.name, status);
        let item = MenuItem::with_id(app, format!("hook_toggle:{}", p.id), label, true, None::<&str>)?;
        hook_items.push(Box::new(item));
    }
    hook_items.push(Box::new(PredefinedMenuItem::separator(app)?));
    hook_items.push(Box::new(MenuItem::with_id(app, "hook_install_detected", "✨ 一键安装 / 更新所有已检测到的 Agent", true, None::<&str>)?));
    hook_items.push(Box::new(MenuItem::with_id(app, "hook_uninstall_all", "🗑 卸载全部 Agent Hook", true, None::<&str>)?));
    let hook_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = hook_items.iter().map(|b| b.as_ref()).collect();
    let sub_hooks = Submenu::with_items(app, "🔌 手动安装 / 卸载 Agent Hook", true, &hook_refs)?;

    // 子菜单 2：达里奥快捷操控
    let item_taiko = MenuItem::with_id(app, "act_taiko", "🥁 启动 / 退出太鼓达人摸鱼模式", true, None::<&str>)?;
    let item_quip = MenuItem::with_id(app, "act_quip", "💬 让达里奥蹦一句骚话", true, None::<&str>)?;
    let item_guide = MenuItem::with_id(app, "act_guide", "❓ 显示 3 秒上手指南（快捷键说明）", true, None::<&str>)?;
    let item_tour = MenuItem::with_id(app, "act_tour", "🎬 互动演示一次「吃进 → 吐出 → 快捷键跳转」", true, None::<&str>)?;
    let item_sim_start = MenuItem::with_id(app, "act_sim_start", "＋ 模拟喂一个任务", true, None::<&str>)?;
    let item_sim_end = MenuItem::with_id(app, "act_sim_end", "✓ 完成最早运行任务", true, None::<&str>)?;
    let item_sim_5 = MenuItem::with_id(
        app,
        "act_sim_5",
        format!("🍉 塞满 {} 个（西瓜肚极限）", settings.watermelon_max),
        true,
        None::<&str>,
    )?;
    let item_sim_overload = MenuItem::with_id(
        app,
        "act_sim_overload",
        format!("💥 塞爆 {} 个（触发过载炸肛 + 道歉倒吸）", settings.overload_threshold),
        true,
        None::<&str>,
    )?;
    let item_sim_dsh = MenuItem::with_id(
        app,
        "act_sim_dsh",
        "🐟 召唤大肥鱼女仆硬塞（模拟 DSH 任务）",
        true,
        None::<&str>,
    )?;
    let item_sim_dragon = MenuItem::with_id(
        app,
        "act_sim_dragon",
        "🐉 召唤大肥龙硬塞（模拟 Codex 任务）",
        true,
        None::<&str>,
    )?;
    let item_clear = MenuItem::with_id(app, "act_clear", "🧹 清空全部队列", true, None::<&str>)?;
    let sep_act = PredefinedMenuItem::separator(app)?;
    let item_ct = MenuItem::with_id(
        app,
        "toggle_click_through",
        if settings.click_through { "✓ 透明区域鼠标穿透（开启）" } else { "○ 透明区域鼠标穿透（关闭）" },
        true,
        None::<&str>,
    )?;
    let item_sfx = MenuItem::with_id(
        app,
        "toggle_sfx",
        if settings.sfx_enabled { "✓ 吞咽与吐出微音效（开启）" } else { "○ 吞咽与吐出微音效（关闭）" },
        true,
        None::<&str>,
    )?;
    let item_quips = MenuItem::with_id(
        app,
        "toggle_quips",
        if settings.quips_enabled { "✓ 随机骚话气泡（开启）" } else { "○ 随机骚话气泡（关闭）" },
        true,
        None::<&str>,
    )?;
    // 插件化皮肤切换子菜单（动态列出所有内置 + ~/.dario-pet/skins/ 自定义皮肤！）
    let active_skin_id = settings.effective_active_skin();
    let all_skins = skins::list_skins(settings.port);
    let mut skin_items: Vec<MenuItem<tauri::Wry>> = Vec::new();
    for sk in &all_skins {
        let mark = if sk.id == active_skin_id { "✓ " } else { "○ " };
        let suffix = if sk.source == "custom" { " [插件]" } else { "" };
        skin_items.push(MenuItem::with_id(
            app,
            format!("skin_select:{}", sk.id),
            format!("{}{}{}", mark, sk.name, suffix),
            true,
            None::<&str>,
        )?);
    }
    let sep_skins = PredefinedMenuItem::separator(app)?;
    let item_open_skins = MenuItem::with_id(app, "open_skins_dir", "📂 打开皮肤插件目录 (~/.dario-pet/skins)", true, None::<&str>)?;
    let mut skin_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = Vec::new();
    for it in &skin_items {
        skin_refs.push(it);
    }
    skin_refs.push(&sep_skins);
    skin_refs.push(&item_open_skins);
    let sub_skins = Submenu::with_items(app, "👗 皮肤插件切换", true, &skin_refs)?;

    let item_overload_toggle = MenuItem::with_id(
        app,
        "toggle_overload_blowout",
        if settings.overload_blowout {
            format!("✓ 💥 过载炸肛模式（阈值 {} 个）", settings.overload_threshold)
        } else {
            "○ 💥 过载炸肛模式（关闭）".to_string()
        },
        true,
        None::<&str>,
    )?;
    let item_reset_pos = MenuItem::with_id(app, "reset_pos", "📍 重置达里奥回到主屏右下角", true, None::<&str>)?;

    let sub_ctrl = Submenu::with_items(
        app,
        "🎭 达里奥快捷控制",
        true,
        &[
            &item_guide,
            &item_tour,
            &item_taiko,
            &item_quip,
            &item_sim_start,
            &item_sim_end,
            &item_sim_5,
            &item_sim_dsh,
            &item_sim_dragon,
            &item_sim_overload,
            &item_clear,
            &sep_act,
            &item_overload_toggle,
            &item_ct,
            &item_sfx,
            &item_quips,
            &item_reset_pos,
        ],
    )?;

    // 子菜单：任务进出模式（正常 / 倒车屁股进嘴出 / 单口屁股进出 / 混沌随机）
    let cur_flow = settings.task_flow_mode.as_str();
    let flow_defs = [
        ("normal", "🟠 正常模式（嘴进 → 屁股出）"),
        ("reverse", "🍑 倒车模式（屁股进 → 嘴吐出）"),
        ("logo_loop", "🔁 单口吞吐（屁股进 → 屁股出）"),
        ("chaos", "🎲 混沌随机（每次随机挑洞）"),
    ];
    let mut flow_items: Vec<MenuItem<tauri::Wry>> = Vec::new();
    for (fid, flabel) in flow_defs {
        let mark = if cur_flow == fid { "✓ " } else { "○ " };
        flow_items.push(MenuItem::with_id(
            app,
            format!("flow_select:{}", fid),
            format!("{}{}", mark, flabel),
            true,
            None::<&str>,
        )?);
    }
    let flow_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = flow_items
        .iter()
        .map(|it| it as &dyn tauri::menu::IsMenuItem<tauri::Wry>)
        .collect();
    let sub_flow = Submenu::with_items(app, "🍑 任务进出模式", true, &flow_refs)?;

    let sep1 = PredefinedMenuItem::separator(app)?;
    let item_toggle = MenuItem::with_id(app, "toggle", "👁 显示 / 隐藏达里奥", true, None::<&str>)?;
    let item_quit = MenuItem::with_id(app, "quit", "退出达里奥桌宠", true, None::<&str>)?;

    Menu::with_items(
        app,
        &[&item_pop, &item_dash, &sep1, &sub_flow, &sub_skins, &sub_hooks, &sub_ctrl, &item_toggle, &item_quit],
    )
}

fn refresh_tray_menu(app: &AppHandle, core: &AppCore) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(menu) = build_tray_menu(app, core) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

fn position_pet_bottom_right(win: &tauri::WebviewWindow, core: &AppCore) {
    if let Ok(Some(monitor)) = win.primary_monitor() {
        let scale = monitor.scale_factor();
        #[cfg(target_os = "windows")]
        {
            // Windows 优先使用 work_area() 自动避让底部任务栏，并缓存物理坐标以精准匹配 GetCursorPos()
            let wa = monitor.work_area();
            let wx_log = wa.position.x as f64 / scale;
            let wy_log = wa.position.y as f64 / scale;
            let ww_log = wa.size.width as f64 / scale;
            let wh_log = wa.size.height as f64 / scale;
            let x_log = (wx_log + ww_log - 555.0).max(wx_log + 12.0);
            let y_log = (wy_log + wh_log - 432.0).max(wy_log + 12.0);
            let _ = win.set_position(tauri::LogicalPosition::new(x_log, y_log));
            if let Ok(outer) = win.outer_position() {
                *core.pet_bounds.lock().unwrap() = (outer.x as f64, outer.y as f64, scale);
            } else {
                *core.pet_bounds.lock().unwrap() = (x_log * scale, y_log * scale, scale);
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let pos = monitor.position();
            let size = monitor.size();
            let mx = pos.x as f64 / scale;
            let my = pos.y as f64 / scale;
            let screen_w = size.width as f64 / scale;
            let screen_h = size.height as f64 / scale;
            let x = (mx + screen_w - 555.0).max(mx + 12.0);
            let y = (my + screen_h - 445.0).max(my + 40.0);
            let _ = win.set_position(tauri::LogicalPosition::new(x, y));
            #[cfg(target_os = "linux")]
            {
                let (px, py) = win.outer_position()
                    .map(|p| (p.x as f64, p.y as f64))
                    .unwrap_or((x * scale, y * scale));
                *core.pet_bounds.lock().unwrap() = (px, py, scale);
            }
            #[cfg(not(target_os = "linux"))]
            { *core.pet_bounds.lock().unwrap() = (x, y, scale); }
        }
    }
    // 兜底强制恢复穿透状态（仅在系统支持光标穿透轮询且用户开启时生效，避免不支持平台误锁死）
    let ct_enabled = core.settings.lock().unwrap().click_through;
    if ct_enabled && cfg!(any(target_os = "macos", target_os = "windows")) {
        let _ = win.set_ignore_cursor_events(true);
    } else {
        let _ = win.set_ignore_cursor_events(false);
    }
}

#[tauri::command]
fn install_agent_plugin(app: AppHandle, core: State<'_, Arc<AppCore>>, plugin_id: String) -> Result<String, String> {
    let hook_bin = ensure_hook_binary_installed();
    let res = PluginRegistry::load().install(&plugin_id, &hook_bin)?;
    refresh_tray_menu(&app, &core);
    let _ = app.emit("pet-plugins-changed", ());
    Ok(res)
}

#[tauri::command]
fn uninstall_agent_plugin(app: AppHandle, core: State<'_, Arc<AppCore>>, plugin_id: String) -> Result<String, String> {
    let res = PluginRegistry::load().uninstall(&plugin_id)?;
    refresh_tray_menu(&app, &core);
    let _ = app.emit("pet-plugins-changed", ());
    Ok(res)
}

#[tauri::command]
fn install_all_detected_plugins(app: AppHandle, core: State<'_, Arc<AppCore>>, include_undetected: Option<bool>) -> Result<Vec<String>, String> {
    let hook_bin = ensure_hook_binary_installed();
    let reg = PluginRegistry::load();
    let all = include_undetected.unwrap_or(false);
    let mut results = Vec::new();
    for st in reg.list_statuses() {
        if all || st.detected || st.needs_update {
            if let Ok(msg) = reg.install(&st.id, &hook_bin) {
                results.push(msg);
            }
        }
    }
    refresh_tray_menu(&app, &core);
    let _ = app.emit("pet-plugins-changed", ());
    Ok(results)
}

#[tauri::command]
fn uninstall_all_plugins(app: AppHandle, core: State<'_, Arc<AppCore>>) -> Result<Vec<String>, String> {
    let reg = PluginRegistry::load();
    let mut results = Vec::new();
    for st in reg.list_statuses() {
        if st.installed || st.needs_update {
            if let Ok(msg) = reg.uninstall(&st.id) {
                results.push(msg);
            }
        }
    }
    refresh_tray_menu(&app, &core);
    let _ = app.emit("pet-plugins-changed", ());
    Ok(results)
}

#[tauri::command]
fn read_plugin_config(plugin_id: String) -> Result<String, String> {
    PluginRegistry::load().read_config_preview(&plugin_id)
}

#[tauri::command]
fn get_plugin_manual_snippet(plugin_id: String) -> Result<String, String> {
    let hook_bin = ensure_hook_binary_installed();
    PluginRegistry::load().manual_snippet(&plugin_id, &hook_bin)
}

#[tauri::command]
fn reveal_plugin_config(plugin_id: String) -> Result<(), String> {
    let path = PluginRegistry::load().config_path_of(&plugin_id)?;
    #[cfg(target_os = "windows")]
    {
        if path.exists() {
            platform_win::reveal_file_in_explorer(&path);
        } else if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
            platform_win::open_dir_in_explorer(parent);
        }
    }
    #[cfg(target_os = "macos")]
    {
        if path.exists() {
            let _ = std::process::Command::new("open").args(["-R", &path.to_string_lossy()]).spawn();
        } else if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
            let _ = std::process::Command::new("open").arg(parent).spawn();
        }
    }
    #[cfg(target_os = "linux")]
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        open_directory(parent)?;
    }
    Ok(())
}

#[tauri::command]
fn create_custom_plugin(app: AppHandle, core: State<'_, Arc<AppCore>>, manifest: CustomPluginManifest) -> Result<String, String> {
    let res = PluginRegistry::save_custom_manifest(&manifest)?;
    refresh_tray_menu(&app, &core);
    let _ = app.emit("pet-plugins-changed", ());
    Ok(res)
}

#[tauri::command]
fn delete_custom_plugin(app: AppHandle, core: State<'_, Arc<AppCore>>, plugin_id: String) -> Result<String, String> {
    let _ = PluginRegistry::load().uninstall(&plugin_id);
    let res = PluginRegistry::delete_custom_manifest(&plugin_id)?;
    refresh_tray_menu(&app, &core);
    let _ = app.emit("pet-plugins-changed", ());
    Ok(res)
}

#[tauri::command]
fn trigger_quip(app: AppHandle, category: Option<String>) {
    let _ = app.emit("pet-trigger-quip", category.unwrap_or_else(|| "idle".into()));
}

#[tauri::command]
fn show_pet_guide(app: AppHandle) {
    let _ = app.emit("pet-show-guide", ());
}

#[tauri::command]
fn run_pet_tour(app: AppHandle) {
    let _ = app.emit("pet-run-tour", ());
}

#[tauri::command]
fn reset_pet_position(app: AppHandle, core: State<'_, Arc<AppCore>>) {
    if let Some(win) = app.get_webview_window("pet") {
        position_pet_bottom_right(&win, &core);
    }
}

#[cfg(target_os = "macos")]
fn apply_macos_cursor(app: &AppHandle, kind: &str) {
    let k = kind.to_string();
    let _ = app.run_on_main_thread(move || {
        use objc2_app_kit::NSCursor;
        match k.as_str() {
            "pointer" => NSCursor::pointingHandCursor().set(),
            "grab" => NSCursor::openHandCursor().set(),
            "grabbing" => NSCursor::closedHandCursor().set(),
            _ => NSCursor::arrowCursor().set(),
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn apply_macos_cursor(_app: &AppHandle, _kind: &str) {}

#[tauri::command]
fn set_cursor_style(app: AppHandle, kind: String) {
    apply_macos_cursor(&app, &kind);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn check_accessibility_permission() -> bool {
    focus::is_accessibility_trusted()
}

#[tauri::command]
fn open_accessibility_settings() {
    focus::open_accessibility_settings();
}

#[tauri::command]
fn simulate_hook_event(
    core: State<'_, Arc<AppCore>>,
    agent: String,
    event: HookEventKind,
    title: Option<String>,
    session_id: Option<String>,
    child_id: Option<String>,
) -> PetEventEnvelope {
    let payload = HookPayload {
        agent: agent.clone(),
        event,
        session_id,
        child_id,
        turn_id: None,
        title,
        cwd: Some(resolve_home_dir().to_string_lossy().to_string()),
        pid: None,
        focus_target: FocusTarget {
            app_name: match agent.as_str() {
                "cursor" => Some("Cursor".into()),
                "windsurf" => Some("Windsurf".into()),
                "antigravity" => Some("Antigravity".into()),
                "workbuddy" => Some("WorkBuddy".into()),
                _ => Some("Terminal".into()),
            },
            ..Default::default()
        },
    };
    core.handle_hook_event(payload)
}

#[tauri::command]
async fn pop_completed_task(
    core: State<'_, Arc<AppCore>>,
    task_id: Option<String>,
) -> Result<Option<PetEventEnvelope>, String> {
    let c = core.inner().clone();
    // 放到后台阻塞线程池执行，彻底避免 focus/osascript/sleep 阻塞 macOS AppKit 主线程导致假死！
    tauri::async_runtime::spawn_blocking(move || c.pop_and_focus(task_id, true))
        .await
        .map_err(|e| format!("弹出任务线程异常: {}", e))
}

#[tauri::command]
fn remove_task(core: State<'_, Arc<AppCore>>, task_id: String) -> PetEventEnvelope {
    let (removed, snapshot) = {
        let mut q = core.queue.lock().unwrap();
        let r = q.remove_task(&task_id);
        (r, q.snapshot())
    };
    let env = PetEventEnvelope {
        kind: "removed".into(),
        task: removed,
        focus_note: None,
        snapshot,
    };
    core.emit_envelope(&env);
    env
}

#[tauri::command]
fn clear_queues(core: State<'_, Arc<AppCore>>) -> PetEventEnvelope {
    let snapshot = {
        let mut q = core.queue.lock().unwrap();
        q.clear();
        q.snapshot()
    };
    let env = PetEventEnvelope {
        kind: "cleared".into(),
        task: None,
        focus_note: None,
        snapshot,
    };
    core.emit_envelope(&env);
    env
}

#[tauri::command]
fn update_hit_rects(core: State<'_, Arc<AppCore>>, rects: Vec<HitRect>) {
    *core.hit_rects.lock().unwrap() = rects;
}

#[cfg(target_os = "macos")]
fn convert_and_show_macos_pet_panel(win: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSWindowCollectionBehavior, NSWindowStyleMask};

    match win.to_panel::<DarioPetPanel>() {
        Ok(panel) => {
            // 关键：必须为 NSPanel + NonactivatingPanel，macOS 才允许它真正悬浮在全屏 App（Full-Screen Space）上方！
            let _ = panel.add_style_mask(NSWindowStyleMask::NonactivatingPanel);
            panel.set_floating_panel(true);
            panel.set_accepts_mouse_moved_events(true);
            panel.set_becomes_key_only_if_needed(true);
            panel.set_hides_on_deactivate(false);
            panel.set_works_when_modal(true);
            panel.set_level(PanelLevel::Status.value()); // 25: NSStatusWindowLevel
            panel.set_transparent(true);
            panel.set_has_shadow(false);
            panel.set_collection_behavior(
                NSWindowCollectionBehavior::CanJoinAllSpaces
                    | NSWindowCollectionBehavior::FullScreenAuxiliary
                    | NSWindowCollectionBehavior::Stationary
                    | NSWindowCollectionBehavior::IgnoresCycle,
            );
            panel.order_front_regardless();
        }
        Err(err) => {
            eprintln!("[dario-pet] to_panel failed, falling back to NSWindow: {:?}", err);
            let _ = win.set_always_on_top(true);
            let _ = win.set_visible_on_all_workspaces(true);
            let _ = win.show();
        }
    }
}

#[cfg(target_os = "windows")]
fn convert_and_show_macos_pet_panel(win: &tauri::WebviewWindow) {
    platform_win::setup_pet_window(win);
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn convert_and_show_macos_pet_panel(win: &tauri::WebviewWindow) {
    let _ = win.set_always_on_top(true);
    let _ = win.show();
}

#[cfg(target_os = "macos")]
fn toggle_pet_panel_visibility(app: &AppHandle) {
    if let Ok(panel) = app.get_webview_panel("pet") {
        if panel.is_visible() {
            panel.hide();
        } else {
            panel.order_front_regardless();
        }
        return;
    }
    if let Some(w) = app.get_webview_window("pet") {
        if w.is_visible().unwrap_or(true) {
            let _ = w.hide();
        } else {
            let _ = w.show();
        }
    }
}

#[cfg(not(target_os = "macos"))]
fn toggle_pet_panel_visibility(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("pet") {
        if w.is_visible().unwrap_or(true) {
            let _ = w.hide();
        } else {
            let _ = w.show();
        }
    }
}

#[cfg(target_os = "macos")]
fn bring_dashboard_front(win: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSApplication, NSWindow};
    use tauri_nspanel::objc2_foundation::MainThreadMarker;

    let _ = win.show();
    let _ = win.unminimize();
    let _ = win.set_focus();
    if let Some(mtm) = MainThreadMarker::new() {
        let app = NSApplication::sharedApplication(mtm);
        #[allow(deprecated)]
        app.activateIgnoringOtherApps(true);
    }
    if let Ok(raw_ns_win) = win.ns_window() {
        unsafe {
            let ns_win: &NSWindow = &*(raw_ns_win as *const NSWindow);
            ns_win.makeKeyAndOrderFront(None);
        }
    }
}

#[cfg(target_os = "windows")]
fn bring_dashboard_front(win: &tauri::WebviewWindow) {
    platform_win::bring_window_front(win);
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn bring_dashboard_front(win: &tauri::WebviewWindow) {
    let _ = win.show();
    let _ = win.set_focus();
}

#[tauri::command]
fn open_dashboard(app: AppHandle) {
    if let Some(win) = app.get_webview_window("dashboard") {
        bring_dashboard_front(&win);
    }
}

#[tauri::command]
fn toggle_pet_visibility(app: AppHandle) {
    toggle_pet_panel_visibility(&app);
}

pub fn run() {
    let core = Arc::new(AppCore::new());
    let preferred_port = core.settings.lock().unwrap().port;
    let init_hotkey = core.settings.lock().unwrap().hotkey.clone();
    let _ = ensure_hook_binary_installed();

    // 在窗口创建前先绑定本地 HTTP 端口：若默认 47821 不可用（例如 Windows 保留端口段），自动回退并写入 ~/.dario-pet/runtime-port
    let bound_listener = match server::bind_listener_with_fallback(preferred_port) {
        Ok((listener, actual_port)) => {
            if actual_port != preferred_port {
                eprintln!(
                    "[dario-pet] port {} unavailable, automatically fell back to 127.0.0.1:{}",
                    preferred_port, actual_port
                );
            }
            core.settings.lock().unwrap().port = actual_port;
            models::write_runtime_port(actual_port);
            Some(listener)
        }
        Err(e) => {
            eprintln!("[dario-pet] local server bind error: {}", e);
            None
        }
    };
    let listener_slot = Arc::new(Mutex::new(bound_listener));

    let core_for_setup = core.clone();
    let listener_for_setup = listener_slot.clone();

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build());

    #[cfg(target_os = "macos")]
    {
        builder = builder.plugin(tauri_nspanel::init());
    }

    builder
        .manage(core.clone())
        .invoke_handler(tauri::generate_handler![
            get_state,
            get_settings,
            update_settings,
            get_hook_bin_path,
            list_agent_plugins,
            list_agent_profiles,
            set_agent_feeder_override,
            open_agents_dir,
            trigger_agent_feeder_test,
            trigger_rollcall_preview,
            get_growth_state,
            set_growth_config,
            trigger_growth_action,
            record_growth_blowout,
            trigger_growth_effect,
            install_agent_plugin,
            uninstall_agent_plugin,
            install_all_detected_plugins,
            uninstall_all_plugins,
            read_plugin_config,
            get_plugin_manual_snippet,
            reveal_plugin_config,
            create_custom_plugin,
            delete_custom_plugin,
            list_skins,
            set_active_skin,
            open_skins_dir,
            list_taiko_songs,
            open_taiko_dir,
            save_taiko_tja,
            read_local_taiko_file,
            set_pet_keyboard_focus,
            trigger_overload_test,
            trigger_dsh_feed_test,
            trigger_quip,
            show_pet_guide,
            run_pet_tour,
            reset_pet_position,
            set_cursor_style,
            quit_app,
            check_accessibility_permission,
            open_accessibility_settings,
            simulate_hook_event,
            pop_completed_task,
            remove_task,
            clear_queues,
            update_hit_rects,
            open_dashboard,
            toggle_pet_visibility,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            *core_for_setup.app_handle.lock().unwrap() = Some(handle.clone());

            // macOS 关键设置：设为 Accessory 桌宠模式（不占 Dock 图标，且允许窗口真正悬浮在全屏 App 之上！）
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            // 定位桌宠到主屏右下角，并在显示前将其升级为真正的 macOS NSPanel（支持全屏 Space 悬浮置顶！）
            if let Some(pet_win) = app.get_webview_window("pet") {
                position_pet_bottom_right(&pet_win, &core_for_setup);
                convert_and_show_macos_pet_panel(&pet_win);

                // 监听窗口移动与缩放变化，实时刷新内存坐标缓存，替代 30Hz 轮询主线程！
                let core_bounds = core_for_setup.clone();
                let pet_for_ev = pet_win.clone();
                pet_win.on_window_event(move |ev| {
                    match ev {
                        tauri::WindowEvent::Moved(pos) => {
                            let scale = pet_for_ev.scale_factor().unwrap_or_else(|_| core_bounds.pet_bounds.lock().unwrap().2);
                            let mut b = core_bounds.pet_bounds.lock().unwrap();
                            #[cfg(any(target_os = "windows", target_os = "linux"))]
                            {
                                b.0 = pos.x as f64;
                                b.1 = pos.y as f64;
                                b.2 = scale;
                            }
                            #[cfg(not(any(target_os = "windows", target_os = "linux")))]
                            {
                                b.0 = pos.x as f64 / scale;
                                b.1 = pos.y as f64 / scale;
                                b.2 = scale;
                            }
                        }
                        tauri::WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                            let mut b = core_bounds.pet_bounds.lock().unwrap();
                            b.2 = *scale_factor;
                            #[cfg(any(target_os = "windows", target_os = "linux"))]
                            if let Ok(outer) = pet_for_ev.outer_position() {
                                b.0 = outer.x as f64;
                                b.1 = outer.y as f64;
                            }
                        }
                        _ => {}
                    }
                });
            }

            // 拦截 Dashboard 关闭按钮改为隐藏，保证桌宠常驻后台不退出
            if let Some(dash) = app.get_webview_window("dashboard") {
                let dash_c = dash.clone();
                dash.on_window_event(move |ev| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                        api.prevent_close();
                        let _ = dash_c.hide();
                    }
                });
            }

            // 构建 macOS 系统状态栏常驻托盘（紧凑圆形达里奥头像，防刘海遮挡；含逐个 Agent Hook 安装/卸载与退出！）
            let menu = build_tray_menu(&handle, &core_for_setup)?;
            let icon = Image::from_bytes(include_bytes!("../icons/tray-icon.png"))
                .unwrap_or_else(|_| app.default_window_icon().unwrap().clone());

            let core_tray = core_for_setup.clone();
            let _tray = TrayIconBuilder::with_id(TRAY_ID)
                .icon(icon)
                .tooltip("达里奥桌宠 · 点击管理 Hook / 退出")
                .menu(&menu)
                .show_menu_on_left_click(true)
                .on_menu_event(move |app, event| {
                    let id = event.id().as_ref();
                    if let Some(plugin_id) = id.strip_prefix("hook_toggle:") {
                        let reg = PluginRegistry::load();
                        let installed = reg
                            .list_statuses()
                            .into_iter()
                            .find(|s| s.id == plugin_id)
                            .map(|s| s.installed)
                            .unwrap_or(false);
                        if installed {
                            let _ = reg.uninstall(plugin_id);
                        } else {
                            let hook_bin = ensure_hook_binary_installed();
                            let _ = reg.install(plugin_id, &hook_bin);
                        }
                        refresh_tray_menu(app, &core_tray);
                        let _ = app.emit("pet-plugins-changed", ());
                        return;
                    }

                    if let Some(flow_mode) = id.strip_prefix("flow_select:") {
                        let next = {
                            let mut s = core_tray.settings.lock().unwrap();
                            s.task_flow_mode = flow_mode.to_string();
                            s.normalize();
                            s.clone()
                        };
                        save_settings(&next);
                        refresh_tray_menu(app, &core_tray);
                        let _ = app.emit("pet-settings-changed", &next);
                        return;
                    }

                    if let Some(skin_id) = id.strip_prefix("skin_select:") {
                        let next = {
                            let mut s = core_tray.settings.lock().unwrap();
                            s.active_skin = Some(skin_id.to_string());
                            s.normalize();
                            s.clone()
                        };
                        save_settings(&next);
                        refresh_tray_menu(app, &core_tray);
                        let _ = app.emit("pet-settings-changed", &next);
                        let _ = app.emit("pet-skins-changed", ());
                        return;
                    }
                    if id == "open_skins_dir" {
                        let dir = skins::ensure_skins_dir_with_readme();
                        let _ = open_directory(&dir);
                        return;
                    }

                    match id {
                        "pop" => {
                            let c = core_tray.clone();
                            std::thread::spawn(move || {
                                let _ = c.pop_and_focus(None, true);
                            });
                        }
                        "dashboard" => {
                            if let Some(w) = app.get_webview_window("dashboard") {
                                bring_dashboard_front(&w);
                            }
                        }
                        "hook_install_detected" => {
                            let hook_bin = ensure_hook_binary_installed();
                            let reg = PluginRegistry::load();
                            for st in reg.list_statuses() {
                                if st.detected || st.needs_update {
                                    let _ = reg.install(&st.id, &hook_bin);
                                }
                            }
                            refresh_tray_menu(app, &core_tray);
                            let _ = app.emit("pet-plugins-changed", ());
                        }
                        "hook_uninstall_all" => {
                            let reg = PluginRegistry::load();
                            for st in reg.list_statuses() {
                                if st.installed || st.needs_update {
                                    let _ = reg.uninstall(&st.id);
                                }
                            }
                            refresh_tray_menu(app, &core_tray);
                            let _ = app.emit("pet-plugins-changed", ());
                        }
                        "act_guide" => {
                            let _ = app.emit("pet-show-guide", ());
                        }
                        "act_tour" => {
                            let _ = app.emit("pet-run-tour", ());
                        }
                        "act_taiko" => {
                            let _ = app.emit("pet-toggle-taiko", ());
                        }
                        "act_quip" => {
                            let _ = app.emit("pet-trigger-quip", "idle");
                        }
                        "act_sim_start" => {
                            let agents = ["antigravity", "claude-code", "cursor", "codex", "gemini-cli"];
                            let idx = (chrono::Utc::now().timestamp_millis() as usize) % agents.len();
                            let ag = agents[idx].to_string();
                            core_tray.handle_hook_event(HookPayload {
                                agent: ag,
                                event: HookEventKind::Start,
                                session_id: None,
                                child_id: None,
                                turn_id: None,
                                title: Some("快捷模拟任务".into()),
                                cwd: Some(resolve_home_dir().to_string_lossy().to_string()),
                                pid: None,
                                focus_target: FocusTarget::default(),
                            });
                        }
                        "act_sim_end" => {
                            let first = core_tray.queue.lock().unwrap().running.first().cloned();
                            if let Some(t) = first {
                                core_tray.handle_hook_event(HookPayload {
                                    agent: t.agent,
                                    event: HookEventKind::End,
                                    session_id: Some(t.session_id),
                                    child_id: None,
                                    turn_id: None,
                                    title: Some(t.title),
                                    cwd: t.cwd,
                                    pid: None,
                                    focus_target: t.focus_target,
                                });
                            }
                        }
                        "act_sim_5" => {
                            let c = core_tray.clone();
                            std::thread::spawn(move || {
                                for (i, ag) in ["antigravity", "claude-code", "cursor", "codex", "windsurf"].iter().enumerate() {
                                    c.handle_hook_event(HookPayload {
                                        agent: (*ag).to_string(),
                                        event: HookEventKind::Start,
                                        session_id: None,
                                        child_id: None,
                                        turn_id: None,
                                        title: Some(format!("西瓜肚测试 #{}", i + 1)),
                                        cwd: Some(resolve_home_dir().to_string_lossy().to_string()),
                                        pid: None,
                                        focus_target: FocusTarget::default(),
                                    });
                                    std::thread::sleep(std::time::Duration::from_millis(240));
                                }
                            });
                        }
                        "act_sim_dsh" => {
                            spawn_dsh_feed_demo(core_tray.clone());
                        }
                        "act_sim_dragon" => {
                            let sid = format!("dragon_demo_{}", chrono::Utc::now().timestamp_millis() % 100000);
                            core_tray.handle_hook_event(HookPayload {
                                agent: "codex".into(),
                                event: HookEventKind::Start,
                                session_id: Some(sid),
                                child_id: None,
                                turn_id: None,
                                title: Some("大肥龙跪滑硬塞 · Codex 任务".into()),
                                cwd: Some(resolve_home_dir().to_string_lossy().to_string()),
                                pid: None,
                                focus_target: FocusTarget {
                                    app_name: Some("Codex".into()),
                                    ..FocusTarget::default()
                                },
                            });
                        }
                        "act_sim_overload" => {
                            let threshold = core_tray.settings.lock().unwrap().overload_threshold.max(3);
                            spawn_overload_demo_tasks(core_tray.clone(), threshold);
                        }
                        "act_clear" => {
                            let snapshot = {
                                let mut q = core_tray.queue.lock().unwrap();
                                q.clear();
                                q.snapshot()
                            };
                            core_tray.emit_envelope(&PetEventEnvelope {
                                kind: "cleared".into(),
                                task: None,
                                focus_note: None,
                                snapshot,
                            });
                        }
                        "toggle_click_through" => {
                            let next = {
                                let mut s = core_tray.settings.lock().unwrap();
                                s.click_through = !s.click_through;
                                s.clone()
                            };
                            save_settings(&next);
                            refresh_tray_menu(app, &core_tray);
                            let _ = app.emit("pet-settings-changed", &next);
                        }
                        "toggle_sfx" => {
                            let next = {
                                let mut s = core_tray.settings.lock().unwrap();
                                s.sfx_enabled = !s.sfx_enabled;
                                s.clone()
                            };
                            save_settings(&next);
                            refresh_tray_menu(app, &core_tray);
                            let _ = app.emit("pet-settings-changed", &next);
                        }
                        "toggle_quips" => {
                            let next = {
                                let mut s = core_tray.settings.lock().unwrap();
                                s.quips_enabled = !s.quips_enabled;
                                s.clone()
                            };
                            save_settings(&next);
                            refresh_tray_menu(app, &core_tray);
                            let _ = app.emit("pet-settings-changed", &next);
                        }
                        "toggle_overload_blowout" => {
                            let next = {
                                let mut s = core_tray.settings.lock().unwrap();
                                s.overload_blowout = !s.overload_blowout;
                                s.normalize();
                                s.clone()
                            };
                            save_settings(&next);
                            refresh_tray_menu(app, &core_tray);
                            let _ = app.emit("pet-settings-changed", &next);
                        }
                        "reset_pos" => {
                            if let Some(w) = app.get_webview_window("pet") {
                                position_pet_bottom_right(&w, &core_tray);
                            }
                        }
                        "toggle" => {
                            toggle_pet_panel_visibility(app);
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|_tray, ev| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Right,
                        button_state: MouseButtonState::Up,
                        ..
                    } = ev
                    {}
                })
                .build(app)?;

            // 注册系统全局快捷键
            let _ = register_shortcut_binding(&handle, &init_hotkey);

            // 启动本地 Axum HTTP 事件监听服务（复用启动时已绑定的监听器，确保端口与前端/Hook 一致）
            if let Some(std_listener) = listener_for_setup.lock().unwrap().take() {
                let server_cb = Arc::new(BridgeCallbacks {
                    core: core_for_setup.clone(),
                });
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = server::start_server_with_listener(std_listener, server_cb).await {
                        eprintln!("[dario-pet] local server error: {}", e);
                    }
                });
            }

            // 启动 macOS 透明点击穿透追踪 + 僵尸 PID 清理器
            spawn_click_through_watcher(handle.clone(), core_for_setup.clone());
            spawn_background_watchers(core_for_setup.clone());

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Dario Desktop Pet");
}
