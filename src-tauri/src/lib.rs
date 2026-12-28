pub mod focus;
mod growth;
pub mod models;
pub mod plugins;
pub mod queue;
pub mod server;
pub mod skins;

use chrono::Timelike;
use growth::{GrowthStore, Meal, Progress};
use models::{
    dario_data_dir, dario_hook_bin_path, resolve_home_dir, AgentPluginStatus, AppSettings,
    FocusTarget, HitRect, HookEventKind, HookPayload, PetEventEnvelope, QueueSnapshot,
};
use plugins::{CustomPluginManifest, PluginRegistry};
use queue::{QueueAction, QueueManager};
use server::ServerCallbacks;
use skins::SkinDescriptor;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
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
            can_become_key_window: false,
            is_floating_panel: true
        }
    })
}

const TRAY_ID: &str = "dario-pet-tray";

pub struct AppCore {
    pub queue: Mutex<QueueManager>,
    growth: Mutex<GrowthStore>,
    pub settings: Mutex<AppSettings>,
    pub hit_rects: Mutex<Vec<HitRect>>,
    /// 缓存宠物窗口逻辑坐标与缩放倍率 `(x, y, scale)`，避免后台 30Hz 线程同步打主线程造成休眠/弹窗卡死！
    pub pet_bounds: Mutex<(f64, f64, f64)>,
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
        Self::with_settings(settings, dario_data_dir())
    }

    fn with_settings(settings: AppSettings, dir: PathBuf) -> Self {
        Self {
            queue: Mutex::new(QueueManager::new()),
            growth: Mutex::new(GrowthStore::open(dir)),
            settings: Mutex::new(settings),
            // 第一批实际轮廓到达前，保持透明窗口穿透。
            hit_rects: Mutex::new(Vec::new()),
            pet_bounds: Mutex::new((900.0, 480.0, 2.0)),
            app_handle: Mutex::new(None),
        }
    }

    fn limits(&self) -> (usize, usize) {
        let growth = self.growth.lock().unwrap().snapshot().unwrap_or_default();
        growth.limits(&self.settings.lock().unwrap())
    }

    pub fn emit_envelope(&self, env: &PetEventEnvelope) {
        if let Ok(guard) = self.app_handle.lock() {
            if let Some(app) = guard.as_ref() {
                let _ = app.emit("pet-queue-event", env);
                update_tray_title(app, &env.snapshot, self.limits().0);
            }
        }
    }

    pub fn handle_hook_event(&self, payload: HookPayload) -> PetEventEnvelope {
        self.process_hook(payload, false)
    }

    fn process_hook(&self, payload: HookPayload, external: bool) -> PetEventEnvelope {
        let (kind, task, snapshot, should_emit, concurrent) = {
            let mut q = self.queue.lock().unwrap();
            if external && q.is_replay(&payload) {
                return PetEventEnvelope {
                    kind: "ignored".into(), task: None, focus_note: None, snapshot: q.snapshot(),
                };
            }
            let concurrent = q.running.iter().filter(|t| t.rewardable).count();
            let action = match payload.event {
                HookEventKind::Start => q.handle_start(payload, external),
                HookEventKind::End | HookEventKind::Interrupt | HookEventKind::RateLimit
                | HookEventKind::AccountHold | HookEventKind::Failure => q.handle_end(payload),
                HookEventKind::ChildStart | HookEventKind::ChildEnd => {
                    let Some(parent) = q.handle_child(payload, external) else {
                        return PetEventEnvelope {
                            kind: "ignored".into(), task: None, focus_note: None, snapshot: q.snapshot(),
                        };
                    };
                    QueueAction::Updated(parent)
                }
            };
            let (k, t, emit) = match action {
                QueueAction::Started(t) => ("started".to_string(), Some(t), true),
                QueueAction::Updated(t) => ("updated".to_string(), Some(t), true),
                QueueAction::Completed(t) => {
                    if t.rewardable && external {
                        q.remember_meal(&t);
                    }
                    ("completed".to_string(), Some(t), true)
                }
                QueueAction::Ignored(t) => ("ignored".to_string(), Some(t), false),
            };
            (k, t, q.snapshot(), emit, concurrent)
        };
        let env = PetEventEnvelope {
            kind,
            task,
            focus_note: None,
            snapshot,
        };
        if should_emit {
            self.emit_envelope(&env);
        }
        if let Some(t) = env.task.as_ref().filter(|t| external && env.kind == "completed" && t.rewardable) {
            let meal = Meal {
                team: t.children.iter().any(|child| child.done),
                followup: t.followup,
                concurrent,
                hour: chrono::Local::now().hour(),
            };
            let settings = self.settings.lock().unwrap().clone();
            let (old_bonus, result) = {
                let mut store = self.growth.lock().unwrap();
                (store.snapshot().unwrap_or_default().bonus(), store.reward(meal, &settings))
            };
            let app = self.app_handle.lock().unwrap().clone();
            if let Some(app) = app {
                match result {
                    Ok(state) => {
                        let _ = app.emit("growth-changed", state.progress());
                        if old_bonus != state.bonus() {
                            refresh_tray_menu(&app, self);
                            let snapshot = self.queue.lock().unwrap().snapshot();
                            update_tray_title(&app, &snapshot, self.limits().0);
                        }
                    }
                    Err(reason) => { let _ = app.emit("growth-error", reason); }
                }
            }
        }
        env
    }

    pub fn pop_and_focus(&self, task_id: Option<String>, do_focus: bool) -> Option<PetEventEnvelope> {
        let order = self.settings.lock().unwrap().pop_order.clone();
        let popped = self.queue.lock().unwrap().pop_completed(task_id.as_deref(), &order)?;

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
            // 切换窗口可能耗时，期间子代理状态仍在变化。
            snapshot: self.queue.lock().unwrap().snapshot(),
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
        self.core.process_hook(payload, true)
    }

    fn on_pop(&self, task_id: Option<String>) -> Option<PetEventEnvelope> {
        let skip_focus = std::env::var("DARIO_SKIP_FOCUS").ok().as_deref() == Some("1");
        self.core.pop_and_focus(task_id, !skip_focus)
    }

    fn get_snapshot(&self) -> QueueSnapshot {
        self.core.queue.lock().unwrap().snapshot()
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

fn write_settings(settings: &AppSettings) -> std::io::Result<()> {
    let path = settings_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    // 在同一目录内写入临时文件，再替换设置，避免中途退出留下半份 JSON。
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(settings)?)?;
    fs::rename(tmp, path)
}

fn save_settings(settings: &AppSettings) {
    if let Err(err) = write_settings(settings) {
        eprintln!("保存桌宠设置失败。{err}");
    }
}

/// 将编译好的原生 `dario-hook` 二进制同步到 `~/.dario-pet/bin/dario-hook`，
/// 确保所有 GUI IDE（Cursor / Windsurf）和终端都能通过稳定绝对路径调用，不依赖 $PATH！
pub fn ensure_hook_binary_installed() -> PathBuf {
    let target = dario_hook_bin_path();
    if let Some(parent) = target.parent() {
        let _ = fs::create_dir_all(parent);
    }

    // 尝试从当前可执行文件同级目录找到 `dario-hook`
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("dario-hook"));
            // macOS .app bundle 内也可能在 Resources/
            candidates.push(dir.join("../Resources/dario-hook"));
        }
    }
    // 开发模式 cargo target 目录兜底
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/debug/dario-hook"));
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/release/dario-hook"));

    for src in candidates {
        if src.exists() && src.is_file() {
            if fs::copy(&src, &target).is_ok() {
                let _ = fs::set_permissions(&target, fs::Permissions::from_mode(0o755));
                break;
            }
        }
    }

    // 顺手在 ~/.local/bin/dario-hook 建一个软链方便命令行直接调用
    let local_bin = resolve_home_dir().join(".local").join("bin");
    if target.exists() && fs::create_dir_all(&local_bin).is_ok() {
        let link = local_bin.join("dario-hook");
        let _ = fs::remove_file(&link);
        #[cfg(unix)]
        let _ = std::os::unix::fs::symlink(&target, &link);
    }

    target
}

fn update_tray_title<R: Runtime>(app: &AppHandle<R>, snapshot: &QueueSnapshot, capacity: usize) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let r = snapshot.running.len();
        let c = snapshot.completed.len();
        // 空闲时只显示紧凑圆头像（避免被 MacBook 刘海挤掉）；有任务时紧凑显示数字
        let title = if r == 0 && c == 0 {
            String::new()
        } else if r >= capacity {
            format!("🍉{}·{}", r, c)
        } else if c > 0 {
            format!("{}·✓{}", r, c)
        } else {
            format!("{}", r)
        };
        let helpers = snapshot.running.iter()
            .flat_map(|t| &t.children)
            .filter(|c| !c.done)
            .count();
        let title = if helpers > 0 { format!("{title} ↳{helpers}") } else { title };
        let _ = tray.set_title(Some(title));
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

#[cfg(not(target_os = "macos"))]
fn current_macos_cursor_pos() -> Option<(f64, f64)> {
    None
}

fn spawn_click_through_watcher(app: AppHandle, core: Arc<AppCore>) {
    std::thread::spawn(move || {
        let mut last_ignore: Option<bool> = None;
        let mut last_hovered: Option<bool> = None;
        let mut last_mouse: Option<(f64, f64)> = None;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(33));
            let Some((mx, my)) = current_macos_cursor_pos() else {
                continue;
            };
            // 纯内存读取已缓存的窗口坐标与缩放因子，彻底避免 30Hz 同步阻塞 macOS AppKit 主线程！
            let (wx, wy, _scale) = *core.pet_bounds.lock().unwrap();
            let lx = mx - wx;
            let ly = my - wy;

            // 全局实时注视鼠标：仅当光标确实移动时才推送事件，零多余 IPC 压力
            let moved = match last_mouse {
                Some((pmx, pmy)) => (mx - pmx).abs() > 2.0 || (my - pmy).abs() > 2.0,
                None => true,
            };
            if moved {
                last_mouse = Some((mx, my));
                let view = pet_view(core.settings.lock().unwrap().pet_scale);
                let gx = ((lx - view.width * 0.5 + 77.0) / 360.0).tanh();
                let gy = ((view.height * 0.4 - ly) / 300.0).tanh();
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

            let enabled = core.settings.lock().unwrap().click_through;
            let should_ignore = if !enabled { false } else { !inside };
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
fn get_growth(core: State<'_, Arc<AppCore>>) -> Result<Progress, String> {
    core.growth.lock().unwrap().snapshot().map(|g| g.progress())
}

#[tauri::command]
fn set_pet_quiet(app: AppHandle, core: State<'_, Arc<AppCore>>, enabled: bool) -> Result<Progress, String> {
    let now = chrono::Utc::now().timestamp_millis();
    let state = core.growth.lock().unwrap().quiet(enabled, now)?.progress();
    let _ = app.emit("growth-changed", &state);
    Ok(state)
}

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
    let previous = core.settings.lock().unwrap().clone();
    if previous.hotkey != next.hotkey {
        register_shortcut_binding(&app, &next.hotkey)?;
    }
    {
        let mut guard = core.settings.lock().unwrap();
        *guard = next.clone();
        save_settings(&guard);
    }
    if previous.pet_scale != next.pet_scale {
        if let Some(win) = app.get_webview_window("pet") {
            resize_pet_view(&win, next.pet_scale);
        }
    }
    refresh_tray_menu(&app, &core);
    let snapshot = core.queue.lock().unwrap().snapshot();
    update_tray_title(&app, &snapshot, core.limits().0);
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
        save_settings(&guard);
        guard.clone()
    };
    refresh_tray_menu(&app, &core);
    let _ = app.emit("pet-settings-changed", &next);
    let _ = app.emit("pet-skins-changed", ());
    Ok(next)
}

#[tauri::command]
fn open_skins_dir() -> Result<String, String> {
    let dir = skins::ensure_skins_dir_with_readme();
    let _ = std::process::Command::new("open").arg(&dir).spawn();
    Ok(dir.to_string_lossy().to_string())
}

fn fill_belly(core: &Arc<AppCore>) {
    let c = core.clone();
    let target = c.limits().0;
    std::thread::spawn(move || {
        let agents = ["antigravity", "claude-code", "cursor", "codex", "windsurf", "opencode", "gemini-cli"];
        for idx in 0..target {
            if c.queue.lock().unwrap().running.len() >= target { break; }
            c.handle_hook_event(HookPayload {
                child_id: None,
                turn_id: None,
                agent: agents[idx % agents.len()].to_string(),
                event: HookEventKind::Start,
                session_id: None,
                title: Some(format!("西瓜肚测试 #{}", idx + 1)),
                cwd: None,
                pid: None,
                focus_target: FocusTarget::default(),
            });
            std::thread::sleep(std::time::Duration::from_millis(240));
        }
    });
}

#[tauri::command]
fn simulate_full_belly(core: State<'_, Arc<AppCore>>) {
    fill_belly(core.inner());
}

fn spawn_overload_demo_tasks(core_bg: Arc<AppCore>, threshold: usize) {
    let target = threshold;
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
                child_id: None,
                turn_id: None,
                agent: ag.to_string(),
                event: HookEventKind::Start,
                session_id: Some(format!("{}{}", batch_prefix, idx)),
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
    let threshold = core.limits().1;
    spawn_overload_demo_tasks(core.inner().clone(), threshold);
    Ok(threshold)
}

// 托盘和控制中心共用模拟入口。由队列分配独立会话，连点也能拼盘，不计成长。
enum FeedGuest {
    Dafeiyu,
    Dragon,
}

fn spawn_feed_demo(core: &AppCore, guest: FeedGuest) {
    let (agent, title, focus_target) = match guest {
        FeedGuest::Dafeiyu => ("dsh", "大肥鱼跪滑硬塞 · 白饭任务", FocusTarget {
            app_name: Some("DeepSeek Harness".into()),
            url: Some("http://127.0.0.1:3080/".into()),
            ..FocusTarget::default()
        }),
        FeedGuest::Dragon => ("codex", "按钮龙硬塞 · 再改一行", FocusTarget::default()),
    };
    core.handle_hook_event(HookPayload {
        child_id: None,
        turn_id: None,
        agent: agent.into(),
        event: HookEventKind::Start,
        session_id: None,
        title: Some(title.into()),
        cwd: Some(resolve_home_dir().to_string_lossy().to_string()),
        pid: None,
        focus_target,
    });
}

#[tauri::command]
fn trigger_dsh_feed_test(core: State<'_, Arc<AppCore>>) {
    spawn_feed_demo(&core, FeedGuest::Dafeiyu);
}

#[tauri::command]
fn trigger_dragon_feed_test(core: State<'_, Arc<AppCore>>) {
    spawn_feed_demo(&core, FeedGuest::Dragon);
}

#[tauri::command]
fn get_hook_bin_path() -> String {
    dario_hook_bin_path().to_string_lossy().to_string()
}

#[tauri::command]
fn list_agent_plugins() -> Vec<AgentPluginStatus> {
    PluginRegistry::load().list_statuses()
}

fn build_tray_menu(app: &AppHandle, core: &AppCore) -> tauri::Result<Menu<tauri::Wry>> {
    let settings = core.settings.lock().unwrap().clone();
    let (capacity, threshold) = core.limits();
    let plugins = PluginRegistry::load().list_statuses();

    let item_pop = MenuItem::with_id(
        app,
        "pop",
        format!("⚡ 弹出下一个已完成会话 ({})", settings.hotkey.replace("CommandOrControl", "⌘").replace("Shift", "⇧").replace("Alt", "⌥").replace('+', "")),
        true,
        None::<&str>,
    )?;
    let item_dash = MenuItem::with_id(app, "dashboard", "🎛 打开控制中心（Hook / 队列 / 设置）", true, None::<&str>)?;

    // 子菜单 1：手动逐个安装 / 卸载各 Agent Hook！
    let mut hook_items: Vec<Box<dyn tauri::menu::IsMenuItem<tauri::Wry>>> = Vec::new();
    for p in &plugins {
        let mark = if p.installed { "✓" } else if p.detected { "○" } else { "·" };
        let status = if p.installed { "已安装 · 点击卸载" } else if p.needs_update { "点击更新 Hook" } else if p.detected { "已检测到 · 点击安装" } else { "点击安装" };
        let label = format!("{} {} ({})", mark, p.name, status);
        let item = MenuItem::with_id(app, format!("hook_toggle:{}", p.id), label, true, None::<&str>)?;
        hook_items.push(Box::new(item));
    }
    hook_items.push(Box::new(PredefinedMenuItem::separator(app)?));
    hook_items.push(Box::new(MenuItem::with_id(app, "hook_install_detected", "✨ 一键安装所有已检测到的 Agent", true, None::<&str>)?));
    hook_items.push(Box::new(MenuItem::with_id(app, "hook_uninstall_all", "🗑 卸载全部 Agent Hook", true, None::<&str>)?));
    let hook_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = hook_items.iter().map(|b| b.as_ref()).collect();
    let sub_hooks = Submenu::with_items(app, "🔌 手动安装 / 卸载 Agent Hook", true, &hook_refs)?;

    // 子菜单 2：达里奥快捷操控
    let item_quip = MenuItem::with_id(app, "act_quip", "💬 让达里奥蹦一句骚话", true, None::<&str>)?;
    let item_guide = MenuItem::with_id(app, "act_guide", "❓ 显示 3 秒上手指南（快捷键说明）", true, None::<&str>)?;
    let item_tour = MenuItem::with_id(app, "act_tour", "🎬 互动演示一次「吃进 → 吐出 → 快捷键跳转」", true, None::<&str>)?;
    let item_sim_start = MenuItem::with_id(app, "act_sim_start", "＋ 模拟喂一个任务", true, None::<&str>)?;
    let item_sim_end = MenuItem::with_id(app, "act_sim_end", "✓ 完成最早运行任务", true, None::<&str>)?;
    let item_sim_5 = MenuItem::with_id(
        app,
        "act_sim_5",
        format!("🍉 塞满 {} 个（西瓜肚极限）", capacity),
        true,
        None::<&str>,
    )?;
    let item_sim_overload = MenuItem::with_id(
        app,
        "act_sim_overload",
        format!("💥 塞爆 {} 个（触发过载炸肛 + 道歉倒吸）", threshold),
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
        "🐉 召唤按钮龙硬塞（模拟 Codex 任务）",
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
            format!("✓ 💥 过载炸肛模式（阈值 {} 个）", threshold)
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

// 给满级躯干、头顶气泡和右侧胶囊留出空间，初始体型在桌面上的位置不变。
fn pet_view(scale: f64) -> tauri::LogicalSize<f64> {
    let extra = (scale - 0.92).clamp(0.0, 0.53);
    tauri::LogicalSize::new(608.0 + (extra * 530.0).round(), 520.0 + (extra * 560.0).round())
}

// 以右下角为锚，给菜单栏和程序坞让位。小屏幕先收掉透明余量，保留用户的缩放偏好。
fn fit_pet_view(
    view: &mut tauri::LogicalSize<f64>,
    corner: tauri::LogicalPosition<f64>,
    area: &tauri::PhysicalRect<i32, u32>,
    dpi: f64,
) -> tauri::LogicalPosition<f64> {
    let start = area.position.to_logical::<f64>(dpi);
    let size = area.size.to_logical::<f64>(dpi);
    if size.width <= 0.0 || size.height <= 0.0 {
        return tauri::LogicalPosition::new(corner.x - view.width, corner.y - view.height);
    }
    view.width = view.width.min(size.width);
    view.height = view.height.min(size.height);
    tauri::LogicalPosition::new(
        (corner.x.min(start.x + size.width) - view.width).max(start.x),
        (corner.y.min(start.y + size.height) - view.height).max(start.y),
    )
}

fn resize_pet_view(win: &tauri::WebviewWindow, scale: f64) {
    let (Ok(position), Ok(old), Ok(dpi)) = (win.outer_position(), win.inner_size(), win.scale_factor()) else { return };
    let old = old.to_logical::<f64>(dpi);
    let mut new = pet_view(scale);
    if old == new { return; }
    let pos = position.to_logical::<f64>(dpi);
    let corner = tauri::LogicalPosition::new(pos.x + old.width, pos.y + old.height);
    let origin = if let Ok(Some(monitor)) = win.current_monitor() {
        fit_pet_view(&mut new, corner, monitor.work_area(), monitor.scale_factor())
    } else {
        tauri::LogicalPosition::new(corner.x - new.width, corner.y - new.height)
    };
    if win.set_size(new).is_ok() {
        let _ = win.set_position(origin);
    }
}

fn position_pet_bottom_right(win: &tauri::WebviewWindow, core: &AppCore) {
    if let Ok(Some(monitor)) = win.primary_monitor() {
        let scale = monitor.scale_factor();
        let pos = monitor.position().to_logical::<f64>(scale);
        let size = monitor.size().to_logical::<f64>(scale);
        let corner = tauri::LogicalPosition::new(pos.x + size.width - 15.0, pos.y + size.height - 25.0);
        let mut view = pet_view(core.settings.lock().unwrap().pet_scale);
        let origin = fit_pet_view(&mut view, corner, monitor.work_area(), scale);
        let _ = win.set_size(view);
        let _ = win.set_position(origin);
        *core.pet_bounds.lock().unwrap() = (origin.x, origin.y, scale);
    }
    // 兜底强制恢复穿透状态，防止异常唤醒后误锁点击
    let _ = win.set_ignore_cursor_events(true);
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
        if all || st.detected {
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
    if path.exists() {
        let _ = std::process::Command::new("open").args(["-R", &path.to_string_lossy()]).spawn();
    } else if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
        let _ = std::process::Command::new("open").arg(parent).spawn();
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
        child_id,
        turn_id: None,
        agent: agent.clone(),
        event,
        session_id,
        title,
        cwd: Some(resolve_home_dir().to_string_lossy().to_string()),
        pid: None,
        focus_target: FocusTarget {
            app_name: match agent.as_str() {
                "cursor" => Some("Cursor".into()),
                "windsurf" => Some("Windsurf".into()),
                "antigravity" => Some("Antigravity".into()),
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

#[cfg(not(target_os = "macos"))]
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

#[cfg(not(target_os = "macos"))]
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
    let port = core.settings.lock().unwrap().port;
    let init_hotkey = core.settings.lock().unwrap().hotkey.clone();
    let _ = ensure_hook_binary_installed();

    let core_for_setup = core.clone();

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
            get_growth,
            set_pet_quiet,
            get_settings,
            update_settings,
            get_hook_bin_path,
            list_agent_plugins,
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
            trigger_overload_test,
            trigger_dsh_feed_test,
            trigger_dragon_feed_test,
            simulate_full_belly,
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
                            b.0 = pos.x as f64 / scale;
                            b.1 = pos.y as f64 / scale;
                            b.2 = scale;
                        }
                        tauri::WindowEvent::ScaleFactorChanged { scale_factor, .. } => {
                            let mut b = core_bounds.pet_bounds.lock().unwrap();
                            b.2 = *scale_factor;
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
                            save_settings(&s);
                            s.clone()
                        };
                        refresh_tray_menu(app, &core_tray);
                        let _ = app.emit("pet-settings-changed", &next);
                        let _ = app.emit("pet-skins-changed", ());
                        return;
                    }
                    if id == "open_skins_dir" {
                        let dir = skins::ensure_skins_dir_with_readme();
                        let _ = std::process::Command::new("open").arg(dir).spawn();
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
                                if st.detected {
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
                        "act_quip" => {
                            let _ = app.emit("pet-trigger-quip", "idle");
                        }
                        "act_sim_start" => {
                            let agents = ["antigravity", "claude-code", "cursor", "codex", "gemini-cli"];
                            let idx = (chrono::Utc::now().timestamp_millis() as usize) % agents.len();
                            let ag = agents[idx].to_string();
                            core_tray.handle_hook_event(HookPayload {
                                child_id: None,
                                turn_id: None,
                                agent: ag,
                                event: HookEventKind::Start,
                                session_id: None,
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
                                    child_id: None,
                                    turn_id: None,
                                    agent: t.agent,
                                    event: HookEventKind::End,
                                    session_id: Some(t.session_id),
                                    title: Some(t.title),
                                    cwd: t.cwd,
                                    pid: None,
                                    focus_target: t.focus_target,
                                });
                            }
                        }
                        "act_sim_5" => {
                            fill_belly(&core_tray);
                        }
                        "act_sim_dsh" => {
                            spawn_feed_demo(&core_tray, FeedGuest::Dafeiyu);
                        }
                        "act_sim_dragon" => {
                            spawn_feed_demo(&core_tray, FeedGuest::Dragon);
                        }
                        "act_sim_overload" => {
                            let threshold = core_tray.limits().1;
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
                                save_settings(&s);
                                s.clone()
                            };
                            refresh_tray_menu(app, &core_tray);
                            let _ = app.emit("pet-settings-changed", &next);
                        }
                        "toggle_sfx" => {
                            let next = {
                                let mut s = core_tray.settings.lock().unwrap();
                                s.sfx_enabled = !s.sfx_enabled;
                                save_settings(&s);
                                s.clone()
                            };
                            refresh_tray_menu(app, &core_tray);
                            let _ = app.emit("pet-settings-changed", &next);
                        }
                        "toggle_quips" => {
                            let next = {
                                let mut s = core_tray.settings.lock().unwrap();
                                s.quips_enabled = !s.quips_enabled;
                                save_settings(&s);
                                s.clone()
                            };
                            refresh_tray_menu(app, &core_tray);
                            let _ = app.emit("pet-settings-changed", &next);
                        }
                        "toggle_overload_blowout" => {
                            let next = {
                                let mut s = core_tray.settings.lock().unwrap();
                                s.overload_blowout = !s.overload_blowout;
                                s.normalize();
                                save_settings(&s);
                                s.clone()
                            };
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

            // 启动本地 Axum HTTP 事件监听服务 (127.0.0.1:47821)
            let server_cb = Arc::new(BridgeCallbacks {
                core: core_for_setup.clone(),
            });
            tauri::async_runtime::spawn(async move {
                if let Err(e) = server::start_server(port, server_cb).await {
                    eprintln!("[dario-pet] local server error: {}", e);
                }
            });

            // 启动 macOS 透明点击穿透追踪 + 僵尸 PID 清理器
            spawn_click_through_watcher(handle.clone(), core_for_setup.clone());
            spawn_background_watchers(core_for_setup.clone());

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Dario Desktop Pet");
}

#[cfg(test)]
mod growth_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn grown_pet_and_controls_stay_inside_the_desktop_work_area() {
        // 右下角有程序坞，旧位置会把浮窗底部的 26 个逻辑像素压在程序坞下。
        let area = tauri::PhysicalRect {
            position: tauri::PhysicalPosition::new(0, 50),
            size: tauri::PhysicalSize::new(2880, 1648),
        };
        let mut view = pet_view(0.92);
        let corner = tauri::LogicalPosition::new(1425.0, 875.0);
        let origin = fit_pet_view(&mut view, corner, &area, 2.0);
        assert_eq!(origin.x + view.width, 1425.0);
        assert_eq!(origin.y + view.height, 849.0);

        // 左侧小屏，放到最大时仍要看得见头顶气泡和底部操作条。
        let area = tauri::PhysicalRect {
            position: tauri::PhysicalPosition::new(-1280, 25),
            size: tauri::PhysicalSize::new(1220, 724),
        };
        let mut view = pet_view(1.45);
        let corner = tauri::LogicalPosition::new(-15.0, 760.0);
        let origin = fit_pet_view(&mut view, corner, &area, 1.0);
        assert_eq!(origin.x + view.width, -60.0);
        assert_eq!(origin.y, 25.0);
        assert_eq!(view.height, 724.0);
    }

    fn core_at(dir: &std::path::Path) -> AppCore {
        AppCore::with_settings(AppSettings::default(), dir.to_path_buf())
    }

    fn hook(event: &str, turn: &str, child: Option<&str>) -> HookPayload {
        serde_json::from_value(json!({
            "agent": "codex", "sessionId": "parent", "turnId": turn,
            "event": event, "childId": child, "title": child.unwrap_or("主任务")
        })).unwrap()
    }

    #[test]
    fn mixed_feed_demos_keep_independent_sessions_and_never_earn_growth() {
        let dir = tempfile::tempdir().unwrap();
        let core = core_at(dir.path());
        spawn_feed_demo(&core, FeedGuest::Dafeiyu);
        spawn_feed_demo(&core, FeedGuest::Dragon);
        spawn_feed_demo(&core, FeedGuest::Dragon);
        let tasks = core.queue.lock().unwrap().snapshot().running;
        assert_eq!(tasks.len(), 3);
        assert_eq!(tasks[0].agent, "dsh");
        assert_eq!(tasks[0].focus_target.url.as_deref(), Some("http://127.0.0.1:3080/"));
        assert_eq!(tasks[1].agent, "codex");
        assert_eq!(tasks[2].agent, "codex");
        assert_ne!(tasks[1].session_id, tasks[2].session_id);
        assert!(tasks.iter().all(|task| !task.rewardable));
    }

    #[test]
    fn team_gives_one_bonus_and_one_focus_target() {
        let dir = tempfile::tempdir().unwrap();
        let core = core_at(dir.path());
        let send = |event, child| core.process_hook(hook(event, "one", child), true);
        assert_eq!(send("childstart", Some("orphan")).kind, "ignored");
        send("start", None);
        send("childstart", Some("review"));
        assert_eq!(send("childstart", Some("review")).kind, "ignored");
        send("childend", Some("test"));
        assert_eq!(send("childstart", Some("test")).kind, "ignored");
        let update = send("childend", Some("review"));
        assert_eq!(update.snapshot.running.len(), 1);
        assert_eq!(update.snapshot.running[0].title, "主任务");
        assert_eq!(update.snapshot.running[0].children.len(), 2);
        assert!(update.snapshot.completed.is_empty());
        assert_eq!(send("childend", Some("review")).kind, "ignored");
        send("end", None);
        assert_eq!(send("end", None).kind, "ignored");
        assert_eq!(send("childend", Some("late")).kind, "ignored");
        let popped = core.pop_and_focus(None, false).unwrap().task.unwrap();
        assert_eq!(popped.session_id, "parent");
        assert_eq!(send("end", None).kind, "ignored");
        assert_eq!(send("start", None).kind, "ignored");
        let mut fallback = hook("end", "one", None);
        fallback.turn_id = None;
        assert_eq!(core.process_hook(fallback, true).kind, "ignored");
        assert!(core.pop_and_focus(None, false).is_none());
        let growth = core_at(dir.path()).growth.into_inner().unwrap().snapshot().unwrap();
        assert_eq!((growth.tasks, growth.teams, growth.bonus()), (1, 1, 1));
    }

    #[test]
    fn failure_releases_only_its_slot_and_never_rewards() {
        let dir = tempfile::tempdir().unwrap();
        let core = core_at(dir.path());
        let send = |event, turn| {
            let mut payload = hook(event, turn, None);
            payload.agent = "claude-code".to_string();
            core.process_hook(payload, true)
        };
        for reason in ["interrupt", "failure", "ratelimit", "accounthold"] {
            send("start", reason);
            let result = send(reason, reason);
            assert!(result.snapshot.running.is_empty());
            assert_eq!(result.snapshot.completed.len(), 1);
            let task = result.task.unwrap();
            assert_eq!(serde_json::to_value(task.end_reason).unwrap(), reason);
            assert_eq!(task.title, "主任务");
        }
        assert_eq!(core.growth.lock().unwrap().snapshot().unwrap().tasks, 0);
        assert_eq!(core.limits(), (5, 6));
    }

    #[test]
    fn followups_survive_pop_but_not_clear_and_mock_helpers_cannot_give_credit() {
        let dir = tempfile::tempdir().unwrap();
        let core = core_at(dir.path());
        let send = |event, turn| core.process_hook(hook(event, turn, None), true);
        send("start", "a");
        let fake = core.handle_hook_event(hook("childend", "a", Some("fake")));
        assert_eq!(fake.kind, "ignored");
        send("end", "a");
        core.pop_and_focus(None, false).unwrap();
        assert!(send("start", "b").task.unwrap().followup);
        send("end", "b");
        assert_eq!(core.limits(), (6, 7));
        core.queue.lock().unwrap().clear();
        assert!(!send("start", "c").task.unwrap().followup);
        let state = core.growth.lock().unwrap().snapshot().unwrap();
        assert_eq!((state.followups, state.tasks, state.teams), (1, 2, 0));
    }

    #[test]
    fn old_turn_interruption_and_simulation_do_not_pay() {
        let dir = tempfile::tempdir().unwrap();
        let core = core_at(dir.path());
        let send = |event, turn| core.process_hook(hook(event, turn, None), true);
        send("end", "notify-only");
        send("start", "old");
        core.process_hook(hook("childstart", "old", Some("a")), true);
        let next = send("start", "new");
        assert!(next.snapshot.running[0].children.is_empty());
        assert_eq!(send("end", "old").kind, "ignored");
        let late = core.process_hook(hook("childend", "old", Some("a")), true);
        assert_eq!(late.kind, "ignored");
        assert_eq!(send("interrupt", "new").kind, "completed");
        core.handle_hook_event(hook("start", "demo", None));
        send("end", "demo");
        send("start", "manual");
        core.handle_hook_event(hook("end", "manual", None));
        assert_eq!(core.growth.lock().unwrap().snapshot().unwrap(), growth::Growth::default());
        send("start", "normal");
        send("end", "normal");
        assert_eq!(core.growth.lock().unwrap().snapshot().unwrap().tasks, 1);
    }
}
