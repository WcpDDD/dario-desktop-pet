use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

pub const DEFAULT_PORT: u16 = 47821;
pub const DEFAULT_HOTKEY: &str = "CommandOrControl+Shift+J";

#[cfg(test)]
pub static TEST_HOME_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 返回用户 Home 目录（测试时可通过 DARIO_HOME_OVERRIDE 隔离，绝不污染真实配置）
pub fn resolve_home_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("DARIO_HOME_OVERRIDE") {
        if !override_dir.trim().is_empty() {
            return PathBuf::from(override_dir);
        }
    }
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("."))
}

pub fn dario_data_dir() -> PathBuf {
    resolve_home_dir().join(".dario-pet")
}

pub fn hook_binary_filename() -> &'static str {
    #[cfg(windows)]
    {
        "dario-hook.exe"
    }
    #[cfg(not(windows))]
    {
        "dario-hook"
    }
}

pub fn dario_hook_bin_path() -> PathBuf {
    dario_data_dir().join("bin").join(hook_binary_filename())
}

pub fn dario_custom_plugins_dir() -> PathBuf {
    dario_data_dir().join("plugins")
}

pub fn dario_agents_dir() -> PathBuf {
    dario_data_dir().join("agents")
}

pub fn dario_runtime_port_path() -> PathBuf {
    dario_data_dir().join("runtime-port")
}

pub fn write_runtime_port(port: u16) {
    let path = dario_runtime_port_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(path, port.to_string());
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum HookEventKind {
    Start,
    End,
    Interrupt,
    RateLimit,
    AccountHold,
    Failure,
    ChildStart,
    ChildEnd,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FocusTarget {
    pub app_name: Option<String>,
    pub bundle_id: Option<String>,
    pub term_program: Option<String>,
    pub tty: Option<String>,
    pub iterm_session_id: Option<String>,
    pub tmux_pane: Option<String>,
    pub tmux_socket: Option<String>,
    pub kitty_window_id: Option<String>,
    pub wezterm_pane: Option<String>,
    pub workspace: Option<String>,
    pub window_title: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub wt_session: Option<String>,
    #[serde(default)]
    pub parent_exe: Option<String>,
    #[serde(default)]
    pub parent_pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookPayload {
    #[serde(default)]
    pub child_id: Option<String>,
    #[serde(default)]
    pub turn_id: Option<String>,
    pub agent: String,
    pub event: HookEventKind,
    pub session_id: Option<String>,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub pid: Option<u32>,
    #[serde(default)]
    pub focus_target: FocusTarget,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentVisualMeta {
    pub id: String,
    pub name: String,
    pub short: String,
    pub code: String,
    pub emoji: String,
    pub hex: String,
}

pub fn agent_visual_meta(agent_id: &str) -> AgentVisualMeta {
    match agent_id.to_lowercase().as_str() {
        "claude-code" | "claude" => AgentVisualMeta {
            id: "claude-code".into(),
            name: "Claude Code".into(),
            short: "Claude".into(),
            code: "CC".into(),
            emoji: "🟠".into(),
            hex: "#f97316".into(),
        },
        "cursor" => AgentVisualMeta {
            id: "cursor".into(),
            name: "Cursor".into(),
            short: "Cursor".into(),
            code: "CU".into(),
            emoji: "🔵".into(),
            hex: "#0ea5e9".into(),
        },
        "codex" => AgentVisualMeta {
            id: "codex".into(),
            name: "Codex".into(),
            short: "Codex".into(),
            code: "CX".into(),
            emoji: "🟢".into(),
            hex: "#10b981".into(),
        },
        "codex-cli" => AgentVisualMeta {
            id: "codex-cli".into(),
            name: "Codex CLI".into(),
            short: "CLI".into(),
            code: ">_".into(),
            emoji: "🟢".into(),
            hex: "#087764".into(),
        },
        "gemini-cli" | "gemini" => AgentVisualMeta {
            id: "gemini-cli".into(),
            name: "Gemini CLI".into(),
            short: "Gemini".into(),
            code: "GM".into(),
            emoji: "🟣".into(),
            hex: "#8b5cf6".into(),
        },
        "windsurf" => AgentVisualMeta {
            id: "windsurf".into(),
            name: "Windsurf".into(),
            short: "Windsurf".into(),
            code: "WS".into(),
            emoji: "🩵".into(),
            hex: "#14b8a6".into(),
        },
        "opencode" => AgentVisualMeta {
            id: "opencode".into(),
            name: "OpenCode".into(),
            short: "OpenCode".into(),
            code: "OC".into(),
            emoji: "🟡".into(),
            hex: "#eab308".into(),
        },
        "antigravity" => AgentVisualMeta {
            id: "antigravity".into(),
            name: "Antigravity".into(),
            short: "AGY".into(),
            code: "AG".into(),
            emoji: "🟣".into(),
            hex: "#a855f7".into(),
        },
        "dsh" | "deepseek-harness" | "deepseek" => AgentVisualMeta {
            id: "dsh".into(),
            name: "DeepSeek Harness".into(),
            short: "DSH".into(),
            code: "DS".into(),
            emoji: "🐟".into(),
            hex: "#2563eb".into(),
        },
        "workbuddy" | "codebuddy" => AgentVisualMeta {
            id: "workbuddy".into(),
            name: "WorkBuddy".into(),
            short: "WB".into(),
            code: "WB".into(),
            emoji: "💼".into(),
            hex: "#0052d9".into(),
        },
        other => {
            let clean = if other.is_empty() { "agent" } else { other };
            let code: String = clean
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .take(2)
                .collect::<String>()
                .to_uppercase();
            AgentVisualMeta {
                id: clean.to_string(),
                name: clean.to_string(),
                short: clean.to_string(),
                code: if code.is_empty() { "AG".into() } else { code },
                emoji: "⚪".into(),
                hex: "#64748b".into(),
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildTask {
    pub id: String,
    pub role: String,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskItem {
    #[serde(default)]
    pub followup: bool,
    #[serde(default)]
    pub end_reason: Option<String>,
    #[serde(default)]
    pub children: Vec<ChildTask>,
    #[serde(skip)]
    pub turn_id: Option<String>,
    pub id: String,
    pub agent: String,
    pub visual: AgentVisualMeta,
    pub session_id: String,
    pub title: String,
    pub cwd: Option<String>,
    pub pid: Option<u32>,
    pub started_at: i64,
    pub completed_at: Option<i64>,
    pub focus_target: FocusTarget,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueSnapshot {
    pub running: Vec<TaskItem>,
    pub completed: Vec<TaskItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PopOrder {
    Fifo,
    Lifo,
}

fn default_true() -> bool {
    true
}

fn default_watermelon_max() -> usize {
    5
}

fn default_overload_threshold() -> usize {
    6
}

fn default_overload_cooldown_sec() -> u64 {
    14
}

fn default_task_flow_mode() -> String {
    "normal".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUserOverride {
    #[serde(default)]
    pub feeder_preset: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub hotkey: String,
    pub pop_order: PopOrder,
    pub pet_scale: f64,
    pub sfx_enabled: bool,
    pub click_through: bool,
    #[serde(default = "default_true")]
    pub quips_enabled: bool,
    #[serde(default = "default_true")]
    pub christmas_dress: bool,
    /// 当前穿戴的皮肤插件 ID（`"default"` / `"christmas"` / 自定义插件 ID）
    #[serde(default)]
    pub active_skin: Option<String>,
    /// 西瓜肚达到最大鼓胀极限所需的并行任务数（默认 5，范围 2..8）
    #[serde(default = "default_watermelon_max")]
    pub watermelon_max: usize,
    /// 是否启用过载炸肛模式（阿黑颜喷发 → 鞠躬道歉屁股倒吸 → 事后创可贴）
    #[serde(default = "default_true")]
    pub overload_blowout: bool,
    /// 过载炸肛触发并发阈值（默认 6，范围 3..12）
    #[serde(default = "default_overload_threshold")]
    pub overload_threshold: usize,
    /// 两次炸肛之间的冷却秒数（默认 14s，范围 3..60s）
    #[serde(default = "default_overload_cooldown_sec")]
    pub overload_cooldown_sec: u64,
    /// 炸肛吸回后是否在 Claude Logo 正中心贴「事后十字创可贴 + 青烟」
    #[serde(default = "default_true")]
    pub bandaid_enabled: bool,
    /// 任务进出模式：normal(嘴进屁股出) / reverse(屁股进嘴吐出) / logo_loop(屁股进屁股出) / chaos(混沌随机)
    #[serde(default = "default_task_flow_mode")]
    pub task_flow_mode: String,
    /// 每个 Agent 的 UI 级轻量覆写（如切换投喂角色 none / dafeiyu / custom），优先级高于内置与目录扩展包
    #[serde(default)]
    pub agent_overrides: HashMap<String, AgentUserOverride>,
    pub port: u16,
}

impl AppSettings {
    pub fn effective_active_skin(&self) -> String {
        if let Some(ref s) = self.active_skin {
            if !s.trim().is_empty() {
                return s.trim().to_string();
            }
        }
        if self.christmas_dress {
            "christmas".to_string()
        } else {
            "default".to_string()
        }
    }

    pub fn normalize(&mut self) {
        self.watermelon_max = self.watermelon_max.clamp(2, 8);
        self.overload_threshold = self.overload_threshold.clamp(3, 12);
        if self.overload_threshold < self.watermelon_max {
            self.overload_threshold = self.watermelon_max;
        }
        self.overload_cooldown_sec = self.overload_cooldown_sec.clamp(3, 60);
        let skin = self.effective_active_skin();
        self.active_skin = Some(skin.clone());
        self.christmas_dress = skin == "christmas";
        if !matches!(
            self.task_flow_mode.as_str(),
            "normal" | "reverse" | "logo_loop" | "chaos"
        ) {
            self.task_flow_mode = "normal".to_string();
        }
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            hotkey: DEFAULT_HOTKEY.to_string(),
            pop_order: PopOrder::Fifo,
            pet_scale: 0.92,
            sfx_enabled: true,
            click_through: true,
            quips_enabled: true,
            christmas_dress: true,
            active_skin: Some("christmas".to_string()),
            watermelon_max: 5,
            overload_blowout: true,
            overload_threshold: 6,
            overload_cooldown_sec: 14,
            bandaid_enabled: true,
            task_flow_mode: "normal".to_string(),
            agent_overrides: HashMap::new(),
            port: DEFAULT_PORT,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPluginStatus {
    pub id: String,
    pub name: String,
    pub description: String,
    pub config_path: String,
    pub detected: bool,
    pub installed: bool,
    pub needs_update: bool,
    pub source: String, // "builtin" | "custom"
    pub visual: AgentVisualMeta,
    pub hook_events: Vec<String>,
    #[serde(default)]
    pub feeder_preset: String,
    #[serde(default)]
    pub has_custom_feeder: bool,
    #[serde(default)]
    pub override_source: String,
    #[serde(default)]
    pub supports_subagent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetEventEnvelope {
    pub kind: String, // "started" | "completed" | "popped" | "removed" | "cleared" | "reaped"
    pub task: Option<TaskItem>,
    pub focus_note: Option<String>,
    pub snapshot: QueueSnapshot,
}
