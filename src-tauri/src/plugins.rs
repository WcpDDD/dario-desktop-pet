use crate::agent_contract::{
    load_agent_pack_manifests, resolve_agent_profiles, AgentHookSpec, AgentPackManifest,
};
use crate::models::{
    agent_visual_meta, dario_custom_plugins_dir, resolve_home_dir, AgentPluginStatus, AppSettings,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

const HOOK_MARKER: &str = "dario-hook";

/// 插件化 Agent 接入统一接口：任何主流或自定义 Agent 都只需实现此 trait（或放置声明式 JSON 插件）
pub trait AgentPlugin: Send + Sync {
    fn id(&self) -> &str;
    fn name(&self) -> &str;
    fn description(&self) -> &str;
    fn source(&self) -> &str {
        "builtin"
    }
    fn config_path(&self) -> PathBuf;
    fn hook_events(&self) -> Vec<String>;
    fn detect(&self) -> bool;
    fn is_installed(&self) -> bool;
    fn has_any_hook(&self) -> bool {
        false
    }
    fn supports_subagent(&self) -> bool {
        false
    }
    fn needs_update(&self) -> bool {
        !self.is_installed() && self.has_any_hook()
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String>;
    fn uninstall(&self) -> Result<String, String>;

    fn status(&self) -> AgentPluginStatus {
        let installed = self.is_installed();
        let needs_update = !installed && self.has_any_hook();
        AgentPluginStatus {
            id: self.id().to_string(),
            name: self.name().to_string(),
            description: self.description().to_string(),
            config_path: self.config_path().to_string_lossy().to_string(),
            detected: self.detect(),
            installed,
            needs_update,
            source: self.source().to_string(),
            visual: agent_visual_meta(self.id()),
            hook_events: self.hook_events(),
            feeder_preset: match self.id() {
                "dsh" => "dafeiyu".to_string(),
                "codex" => "dafeilong".to_string(),
                _ => "none".to_string(),
            },
            has_custom_feeder: false,
            override_source: "builtin".to_string(),
            supports_subagent: self.supports_subagent(),
        }
    }
}

/// 声明式自定义 Agent 插件清单（放置于 ~/.dario-pet/plugins/*.json 即可零编译接入新 Agent！）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPluginManifest {
    pub id: String,
    pub name: String,
    pub description: String,
    /// 相对于 Home 的配置文件路径，例如 ".my-agent/hooks.json"
    pub config_relative_path: String,
    /// 钩子格式："nested_matchers" (Claude/Gemini) | "flat_commands" (Cursor/Windsurf)
    pub format: String,
    pub start_event: String,
    pub end_event: String,
    #[serde(default)]
    pub json_ack: bool,
    #[serde(default)]
    pub detect_apps: Vec<String>,
}

// ============================================================================
// 通用无损配置读写工具
// ============================================================================

fn backup_once(path: &Path) {
    if !path.exists() {
        return;
    }
    let bak = PathBuf::from(format!("{}.dario.bak", path.display()));
    if !bak.exists() {
        let _ = fs::copy(path, bak);
    }
}

fn read_json_or_empty(path: &Path) -> Result<Value, String> {
    if !path.exists() {
        return Ok(json!({}));
    }
    let text = fs::read_to_string(path).map_err(|e| format!("读取配置失败: {}", e))?;
    if text.trim().is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str(&text).map_err(|e| format!("解析 JSON 失败 ({}): {}", path.display(), e))
}

fn write_json_pretty(path: &Path, val: &Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
    }
    backup_once(path);
    let formatted = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    fs::write(path, format!("{}\n", formatted)).map_err(|e| format!("写入配置失败: {}", e))
}

fn quote_shell(path: &Path) -> String {
    let s = path.to_string_lossy();
    if s.contains(' ') {
        format!("\"{}\"", s)
    } else {
        s.to_string()
    }
}

/// WorkBuddy 在 Windows 下强制使用 Git Bash 执行 Hook，需将反斜杠转为正斜杠防止被 Bash 转义，
/// 且当路径含空格或 Bash 特殊字符时安全加双引号并转义 `$`/`"`/`` ` ``。
fn quote_bash_shell(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    let needs_quote = s.chars().any(|c| {
        matches!(
            c,
            ' ' | '\t' | '(' | ')' | '&' | ';' | '\'' | '"' | '$' | '`' | '!' | '*' | '?' | '[' | ']'
        )
    });
    if needs_quote {
        let escaped = s
            .replace('"', "\\\"")
            .replace('$', "\\$")
            .replace('`', "\\`");
        format!("\"{}\"", escaped)
    } else {
        s
    }
}

fn build_hook_cmd(hook_bin: &Path, agent_id: &str, event: &str, json_ack: bool) -> String {
    build_hook_cmd_ex(hook_bin, agent_id, event, json_ack, false)
}

fn build_hook_cmd_ex(
    hook_bin: &Path,
    agent_id: &str,
    event: &str,
    json_ack: bool,
    bash_paths: bool,
) -> String {
    let bin = if bash_paths {
        quote_bash_shell(hook_bin)
    } else {
        quote_shell(hook_bin)
    };
    if json_ack {
        format!("{} --agent {} --event {} --json-ack", bin, agent_id, event)
    } else {
        format!("{} --agent {} --event {}", bin, agent_id, event)
    }
}

fn to_file_uri(path: &Path) -> String {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy().replace('\\', "/");
        if raw.starts_with('/') {
            format!("file://{}", raw)
        } else {
            format!("file:///{}", raw)
        }
    }
    #[cfg(not(windows))]
    {
        format!("file://{}", path.to_string_lossy())
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn has_app_installed(app_names: &[&str]) -> bool {
    for name in app_names {
        if Path::new("/Applications").join(name).exists() {
            return true;
        }
        if resolve_home_dir().join("Applications").join(name).exists() {
            return true;
        }
    }
    false
}

#[cfg(target_os = "linux")]
fn has_app_installed(app_names: &[&str]) -> bool {
    app_names.iter().any(|name| {
        let executable = name.strip_suffix(".app").unwrap_or(name).to_ascii_lowercase();
        which_exists(&executable)
    })
}

#[cfg(windows)]
fn has_app_installed(app_names: &[&str]) -> bool {
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let program_files = std::env::var_os("ProgramFiles").map(PathBuf::from);
    let program_files_x86 = std::env::var_os("ProgramFiles(x86)").map(PathBuf::from);

    for raw in app_names {
        let stem = raw
            .strip_suffix(".app")
            .or_else(|| raw.strip_suffix(".exe"))
            .unwrap_or(raw);
        let low = stem.to_lowercase();
        let exe_candidates: Vec<(&str, &str)> = match low.as_str() {
            "antigravity" => vec![("Antigravity", "Antigravity.exe")],
            "cursor" => vec![("cursor", "Cursor.exe"), ("Cursor", "Cursor.exe")],
            "windsurf" => vec![("Windsurf", "Windsurf.exe"), ("windsurf", "Windsurf.exe")],
            "codex" => vec![("Codex", "Codex.exe")],
            "chatgpt" => vec![("ChatGPT", "ChatGPT.exe")],
            "opencode" => vec![("OpenCode", "OpenCode.exe")],
            "workbuddy" => vec![
                ("WorkBuddy", "WorkBuddy.exe"),
                ("workbuddy", "WorkBuddy.exe"),
                ("WorkBuddy AI", "WorkBuddy.exe"),
                ("Tencent\\WorkBuddy", "WorkBuddy.exe"),
            ],
            _ => vec![],
        };

        if let Some(ref lad) = local_app_data {
            for (dir_name, exe_name) in &exe_candidates {
                if lad.join("Programs").join(dir_name).join(exe_name).exists()
                    || lad.join(dir_name).join(exe_name).exists()
                    || lad.join("Microsoft").join("WindowsApps").join(exe_name).exists()
                {
                    return true;
                }
            }
            if lad.join("Programs").join(stem).join(format!("{}.exe", stem)).exists() {
                return true;
            }
        }
        for root_opt in [&program_files, &program_files_x86] {
            if let Some(ref root) = root_opt {
                for (dir_name, exe_name) in &exe_candidates {
                    if root.join(dir_name).join(exe_name).exists() {
                        return true;
                    }
                }
                if root.join(stem).join(format!("{}.exe", stem)).exists() {
                    return true;
                }
            }
        }
    }
    false
}

fn uninstall_nested_matcher_hooks(
    path: &Path,
    agent_id: &str,
    start_event: &str,
    end_event: &str,
) -> Result<String, String> {
    if !path.exists() {
        return Ok(format!("{} 未安装 Hook", agent_id));
    }
    let mut root = read_json_or_empty(path)?;
    if let Some(hooks_obj) = root.get_mut("hooks").and_then(Value::as_object_mut) {
        for ev_key in [start_event, end_event] {
            if let Some(arr) = hooks_obj.get_mut(ev_key).and_then(Value::as_array_mut) {
                arr.retain(|entry| !entry.to_string().contains(HOOK_MARKER));
            }
        }
    }
    write_json_pretty(path, &root)?;
    Ok(format!("已从 {} 卸载 {} Hook", path.display(), agent_id))
}

fn check_nested_matcher_installed(path: &Path, start_event: &str, end_event: &str) -> bool {
    let Ok(root) = read_json_or_empty(path) else {
        return false;
    };
    let Some(hooks) = root.get("hooks").and_then(Value::as_object) else {
        return false;
    };
    let has_start = hooks
        .get(start_event)
        .map(|v| v.to_string().contains(HOOK_MARKER))
        .unwrap_or(false);
    let has_end = hooks
        .get(end_event)
        .map(|v| v.to_string().contains(HOOK_MARKER))
        .unwrap_or(false);
    has_start && has_end
}

/// 模式 2：Cursor / Windsurf 扁平 command 对象数组风格：
/// { "version": 1, "hooks": { "<Event>": [ { "command": "..." } ] } }
fn install_flat_command_hooks(
    path: &Path,
    hook_bin: &Path,
    agent_id: &str,
    start_event: &str,
    end_event: &str,
    json_ack: bool,
    with_version: bool,
) -> Result<String, String> {
    let mut root = read_json_or_empty(path)?;
    let root_obj = root
        .as_object_mut()
        .ok_or_else(|| "配置文件根节点不是 JSON 对象".to_string())?;
    if with_version && !root_obj.contains_key("version") {
        root_obj.insert("version".into(), json!(1));
    }
    let hooks_obj = root_obj
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| "hooks 字段不是 JSON 对象".to_string())?;

    for (ev_key, ev_kind) in [(start_event, "start"), (end_event, "end")] {
        let cmd = build_hook_cmd(hook_bin, agent_id, ev_kind, json_ack);
        let arr = hooks_obj
            .entry(ev_key)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or_else(|| format!("hooks.{} 不是数组", ev_key))?;

        arr.retain(|entry| !entry.to_string().contains(HOOK_MARKER));
        arr.push(json!({ "command": cmd }));
    }

    write_json_pretty(path, &root)?;
    Ok(format!("已安装 {} Hook 到 {}", agent_id, path.display()))
}

fn uninstall_flat_command_hooks(
    path: &Path,
    agent_id: &str,
    start_event: &str,
    end_event: &str,
) -> Result<String, String> {
    uninstall_nested_matcher_hooks(path, agent_id, start_event, end_event)
}

// ============================================================================
// 内置 7 大主流 macOS Agent 插件（含 Antigravity 原生全局 hooks.json）
// ============================================================================

/// 0. Antigravity (~/.gemini/config/hooks.json)
/// 格式：{ "dario-desktop-pet": { "enabled": true, "PreInvocation": [...], "Stop": [...] } }
pub struct AntigravityPlugin;
impl AgentPlugin for AntigravityPlugin {
    fn id(&self) -> &str { "antigravity" }
    fn name(&self) -> &str { "Antigravity" }
    fn description(&self) -> &str { "原生 hooks.json 监听 PreInvocation / Stop，同库只读识别子代理、取消与错误状态" }
    fn supports_subagent(&self) -> bool { true }
    fn config_path(&self) -> PathBuf {
        resolve_home_dir().join(".gemini").join("config").join("hooks.json")
    }
    fn hook_events(&self) -> Vec<String> { vec!["PreInvocation".into(), "Stop".into()] }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".gemini").join("config").exists()
            || has_app_installed(&["Antigravity.app"])
    }
    fn is_installed(&self) -> bool {
        let Ok(root) = read_json_or_empty(&self.config_path()) else {
            return false;
        };
        let Some(entry) = root.get("dario-desktop-pet") else {
            return false;
        };
        let enabled = entry.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        let text = entry.to_string();
        enabled && text.contains("PreInvocation") && text.contains("Stop") && text.contains(HOOK_MARKER)
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        let path = self.config_path();
        let mut root = read_json_or_empty(&path)?;
        let root_obj = root
            .as_object_mut()
            .ok_or_else(|| "hooks.json 根节点不是 JSON 对象".to_string())?;

        let start_cmd = build_hook_cmd(hook_bin, self.id(), "start", true);
        let end_cmd = build_hook_cmd(hook_bin, self.id(), "end", true);

        root_obj.insert(
            "dario-desktop-pet".into(),
            json!({
                "enabled": true,
                "PreInvocation": [
                    {
                        "type": "command",
                        "command": start_cmd,
                        "timeout": 5
                    }
                ],
                "Stop": [
                    {
                        "type": "command",
                        "command": end_cmd,
                        "timeout": 5
                    }
                ]
            }),
        );

        write_json_pretty(&path, &root)?;
        Ok(format!("已安装 Antigravity 全局 Hook 到 {}", path.display()))
    }
    fn uninstall(&self) -> Result<String, String> {
        let path = self.config_path();
        if !path.exists() {
            return Ok("antigravity 未安装 Hook".into());
        }
        let mut root = read_json_or_empty(&path)?;
        if let Some(obj) = root.as_object_mut() {
            obj.remove("dario-desktop-pet");
        }
        write_json_pretty(&path, &root)?;
        Ok(format!("已从 {} 卸载 Antigravity Hook", path.display()))
    }
}

/// 判断路径字符串的文件名是否为本项目的 `dario-hook` 或 `dario-hook.exe`（跨平台兼容 `/` 与 `\`）。
fn is_hook_binary_path(raw: &str) -> bool {
    let trimmed = raw.trim_matches('"');
    let name = trimmed.rsplit(['/', '\\']).next().unwrap_or("");
    name == HOOK_MARKER || name == "dario-hook.exe"
}

/// 精确判定某条 Hook handler 命令是否属于 DarioPet 指定 `(agent, kind, json_ack)` 配置
/// （避免误伤用户自己写的 `echo dario-hook` 或同一 matcher 组内的其它命令）。
fn owns_command_ex(
    agent: &str,
    handler: &Value,
    kind: &str,
    json_ack: bool,
    bash_paths: bool,
) -> bool {
    let Some(cmd) = handler.get("command").and_then(Value::as_str) else {
        return false;
    };
    let suffix = if json_ack {
        format!(" --agent {} --event {} --json-ack", agent, kind)
    } else {
        format!(" --agent {} --event {}", agent, kind)
    };
    let Some(bin) = cmd.strip_suffix(&suffix) else {
        return false;
    };
    if !is_hook_binary_path(bin) {
        return false;
    }
    let path = Path::new(bin.trim_matches('"'));
    if bash_paths {
        quote_bash_shell(path) == bin || quote_shell(path) == bin
    } else {
        quote_shell(path) == bin
    }
}

/// 判定某条 Hook handler 命令是否属于 DarioPet 对应 `agent` 的任意事件（用于安全卸载/升级替换，保留外部命令）。
fn owns_agent_command(agent: &str, handler: &Value, bash_paths: bool) -> bool {
    let Some(cmd) = handler.get("command").and_then(Value::as_str) else {
        return false;
    };
    let marker = format!(" --agent {} --event ", agent);
    let Some((bin, rest)) = cmd.split_once(&marker) else {
        return false;
    };
    if rest.trim().is_empty() || !is_hook_binary_path(bin) {
        return false;
    }
    let path = Path::new(bin.trim_matches('"'));
    if bash_paths {
        quote_bash_shell(path) == bin || quote_shell(path) == bin
    } else {
        quote_shell(path) == bin
    }
}

/// 通用嵌套 matcher 多事件更新器（支持 Claude Code / Codex / WorkBuddy）：
/// - `bin = Some(path)`：幂等升级/写入全部事件，同一 matcher 下保留用户自己的其它 command；
/// - `bin = None`：仅移除本插件命令，保留用户自定义命令与空壳外配置。
fn update_nested_event_hooks(
    agent: &str,
    events: &[(&str, &str)],
    root: &mut Value,
    bin: Option<&Path>,
    json_ack: bool,
    bash_paths: bool,
    with_timeout: Option<u64>,
) -> Result<(), String> {
    let hooks = root
        .as_object_mut()
        .ok_or("配置文件根节点不是 JSON 对象")?
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("hooks 字段不是 JSON 对象")?;

    for (event, kind) in events {
        if bin.is_none() && !hooks.contains_key(*event) {
            continue;
        }
        let groups = hooks
            .entry(*event)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or_else(|| format!("hooks.{} 不是数组", event))?;

        groups.retain_mut(|group| {
            let Some(items) = group.get_mut("hooks").and_then(Value::as_array_mut) else {
                return true;
            };
            let before = items.len();
            items.retain(|item| !owns_agent_command(agent, item, bash_paths));
            before == 0 || !items.is_empty()
        });

        if let Some(path) = bin {
            let cmd = build_hook_cmd_ex(path, agent, kind, json_ack, bash_paths);
            let mut handler = json!({
                "type": "command",
                "command": cmd
            });
            if let Some(t) = with_timeout {
                handler["timeout"] = json!(t);
            }
            groups.push(json!({
                "matcher": "",
                "hooks": [handler]
            }));
        }
    }
    Ok(())
}

fn count_nested_event_hooks(
    path: &Path,
    agent: &str,
    events: &[(&str, &str)],
    json_ack: bool,
    bash_paths: bool,
) -> usize {
    let Ok(root) = read_json_or_empty(path) else {
        return 0;
    };
    events
        .iter()
        .filter(|(event, kind)| {
            root["hooks"][*event]
                .as_array()
                .into_iter()
                .flatten()
                .flat_map(|group| group["hooks"].as_array().into_iter().flatten())
                .any(|item| owns_command_ex(agent, item, kind, json_ack, bash_paths))
        })
        .count()
}

fn has_any_nested_hook(
    path: &Path,
    agent: &str,
    events: &[(&str, &str)],
    bash_paths: bool,
) -> bool {
    let Ok(root) = read_json_or_empty(path) else {
        return false;
    };
    events.iter().any(|(event, _)| {
        root["hooks"][*event]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|group| group["hooks"].as_array().into_iter().flatten())
            .any(|item| owns_agent_command(agent, item, bash_paths))
    })
}

/// 通用扁平 command 数组多事件更新器（支持 Cursor / Windsurf 等）：
/// 仅替换/卸载本插件自己的 command 条目，保留同一事件下的用户其它 Hook。
fn update_flat_event_hooks(
    agent: &str,
    events: &[(&str, &str)],
    root: &mut Value,
    bin: Option<&Path>,
    json_ack: bool,
    with_version: bool,
) -> Result<(), String> {
    let root_obj = root
        .as_object_mut()
        .ok_or("配置文件根节点不是 JSON 对象")?;
    if bin.is_some() && with_version && !root_obj.contains_key("version") {
        root_obj.insert("version".into(), json!(1));
    }
    let hooks = root_obj
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("hooks 字段不是 JSON 对象")?;

    for (event, kind) in events {
        if bin.is_none() && !hooks.contains_key(*event) {
            continue;
        }
        let arr = hooks
            .entry(*event)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or_else(|| format!("hooks.{} 不是数组", event))?;
        arr.retain(|item| !owns_agent_command(agent, item, false));
        if let Some(path) = bin {
            let cmd = build_hook_cmd(path, agent, kind, json_ack);
            arr.push(json!({ "command": cmd }));
        }
    }
    Ok(())
}

fn count_flat_event_hooks(
    path: &Path,
    agent: &str,
    events: &[(&str, &str)],
    json_ack: bool,
) -> usize {
    let Ok(root) = read_json_or_empty(path) else {
        return 0;
    };
    events
        .iter()
        .filter(|(event, kind)| {
            root["hooks"][*event]
                .as_array()
                .into_iter()
                .flatten()
                .any(|item| owns_command_ex(agent, item, kind, json_ack, false))
        })
        .count()
}

fn has_any_flat_hook(path: &Path, agent: &str, events: &[(&str, &str)]) -> bool {
    let Ok(root) = read_json_or_empty(path) else {
        return false;
    };
    events.iter().any(|(event, _)| {
        root["hooks"][*event]
            .as_array()
            .into_iter()
            .flatten()
            .any(|item| owns_agent_command(agent, item, false))
    })
}

const CLAUDE_CODE_EVENTS: &[(&str, &str)] = &[
    ("UserPromptSubmit", "start"),
    ("Stop", "end"),
    ("Interrupt", "interrupt"),
    ("SubagentStart", "childstart"),
    ("SubagentStop", "childend"),
    ("StopFailure", "failure"),
];

const CODEX_EVENTS: &[(&str, &str)] = &[
    ("UserPromptSubmit", "start"),
    ("Stop", "end"),
    ("Interrupt", "interrupt"),
    ("SubagentStart", "childstart"),
    ("SubagentStop", "childend"),
];

const CURSOR_EVENTS: &[(&str, &str)] = &[
    ("beforeSubmitPrompt", "start"),
    ("stop", "end"),
    ("subagentStart", "childstart"),
    ("subagentStop", "childend"),
];

const GEMINI_CLI_EVENTS: &[(&str, &str, &str)] = &[
    ("BeforeAgent", "start", ""),
    ("AfterAgent", "end", ""),
    ("BeforeTool", "childstart", "codebase_investigator|generalist_agent|.*_agent"),
    ("AfterTool", "childend", "codebase_investigator|generalist_agent|.*_agent"),
];

const WORKBUDDY_EVENTS: &[(&str, &str)] = &[
    ("UserPromptSubmit", "start"),
    ("Stop", "end"),
    ("SubagentStart", "childstart"),
    ("SubagentStop", "childend"),
];

/// 1. Claude Code (~/.claude/settings.json)
pub struct ClaudeCodePlugin;
impl AgentPlugin for ClaudeCodePlugin {
    fn id(&self) -> &str { "claude-code" }
    fn name(&self) -> &str { "Claude Code" }
    fn description(&self) -> &str { "跟踪主任务、子代理、中断与 API 失败（StopFailure），自动保留终端会话定位" }
    fn supports_subagent(&self) -> bool { true }
    fn config_path(&self) -> PathBuf { resolve_home_dir().join(".claude").join("settings.json") }
    fn hook_events(&self) -> Vec<String> {
        CLAUDE_CODE_EVENTS.iter().map(|(e, _)| (*e).to_string()).collect()
    }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".claude").exists() || which_exists("claude")
    }
    fn is_installed(&self) -> bool {
        count_nested_event_hooks(&self.config_path(), self.id(), CLAUDE_CODE_EVENTS, false, false)
            == CLAUDE_CODE_EVENTS.len()
    }
    fn has_any_hook(&self) -> bool {
        has_any_nested_hook(&self.config_path(), self.id(), CLAUDE_CODE_EVENTS, false)
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        let path = self.config_path();
        let mut root = read_json_or_empty(&path)?;
        update_nested_event_hooks(
            self.id(),
            CLAUDE_CODE_EVENTS,
            &mut root,
            Some(hook_bin),
            false,
            false,
            Some(5),
        )?;
        write_json_pretty(&path, &root)?;
        Ok(format!("已安装 Claude Code Hook 到 {}", path.display()))
    }
    fn uninstall(&self) -> Result<String, String> {
        let path = self.config_path();
        if !path.exists() {
            return Ok("claude-code 未安装 Hook".into());
        }
        let mut root = read_json_or_empty(&path)?;
        update_nested_event_hooks(self.id(), CLAUDE_CODE_EVENTS, &mut root, None, false, false, None)?;
        write_json_pretty(&path, &root)?;
        Ok(format!("已从 {} 卸载 Claude Code Hook", path.display()))
    }
}

/// 2. Cursor (~/.cursor/hooks.json)
pub struct CursorPlugin;
impl AgentPlugin for CursorPlugin {
    fn id(&self) -> &str { "cursor" }
    fn name(&self) -> &str { "Cursor" }
    fn description(&self) -> &str { "监听 beforeSubmitPrompt / stop 与 subagentStart / subagentStop，支持子代理与多项目窗口精准聚焦" }
    fn supports_subagent(&self) -> bool { true }
    fn config_path(&self) -> PathBuf { resolve_home_dir().join(".cursor").join("hooks.json") }
    fn hook_events(&self) -> Vec<String> {
        CURSOR_EVENTS.iter().map(|(e, _)| (*e).to_string()).collect()
    }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".cursor").exists() || has_app_installed(&["Cursor.app"])
    }
    fn is_installed(&self) -> bool {
        count_flat_event_hooks(&self.config_path(), self.id(), CURSOR_EVENTS, true)
            == CURSOR_EVENTS.len()
    }
    fn has_any_hook(&self) -> bool {
        has_any_flat_hook(&self.config_path(), self.id(), CURSOR_EVENTS)
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        let path = self.config_path();
        let mut root = read_json_or_empty(&path)?;
        update_flat_event_hooks(self.id(), CURSOR_EVENTS, &mut root, Some(hook_bin), true, true)?;
        write_json_pretty(&path, &root)?;
        Ok(format!("已安装 Cursor Hook 到 {}", path.display()))
    }
    fn uninstall(&self) -> Result<String, String> {
        let path = self.config_path();
        if !path.exists() {
            return Ok("cursor 未安装 Hook".into());
        }
        let mut root = read_json_or_empty(&path)?;
        update_flat_event_hooks(self.id(), CURSOR_EVENTS, &mut root, None, true, true)?;
        write_json_pretty(&path, &root)?;
        Ok(format!("已从 {} 卸载 Cursor Hook", path.display()))
    }
}

/// 3. OpenAI Codex（Desktop App & CLI 双模支持：~/.codex/hooks.json + ~/.codex/config.toml notify）
pub struct CodexPlugin;
impl CodexPlugin {
    fn owns_notify(item: &toml_edit::Item) -> bool {
        let Some(args) = item.as_array() else {
            return false;
        };
        args.get(0)
            .and_then(|v| v.as_str())
            .is_some_and(is_hook_binary_path)
            && args
                .iter()
                .skip(1)
                .map(|v| v.as_str())
                .eq(["--agent", "codex", "--event", "end"].map(Some))
    }

    fn toml_path(&self) -> PathBuf {
        resolve_home_dir().join(".codex").join("config.toml")
    }
}
impl AgentPlugin for CodexPlugin {
    fn id(&self) -> &str { "codex" }
    fn name(&self) -> &str { "Codex (Desktop & CLI)" }
    fn description(&self) -> &str {
        "跟踪主任务、子代理与中断，保留已有 notify。桌面版安装后请在 Settings → Hooks 信任命令"
    }
    fn supports_subagent(&self) -> bool { true }
    fn config_path(&self) -> PathBuf { resolve_home_dir().join(".codex").join("hooks.json") }
    fn hook_events(&self) -> Vec<String> {
        CODEX_EVENTS.iter().map(|(e, _)| (*e).to_string()).collect()
    }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".codex").exists()
            || which_exists("codex")
            || has_app_installed(&["Codex.app", "ChatGPT.app"])
    }
    fn is_installed(&self) -> bool {
        count_nested_event_hooks(&self.config_path(), self.id(), CODEX_EVENTS, false, false)
            == CODEX_EVENTS.len()
    }
    fn has_any_hook(&self) -> bool {
        has_any_nested_hook(&self.config_path(), self.id(), CODEX_EVENTS, false)
            || fs::read_to_string(self.toml_path())
                .ok()
                .and_then(|t| t.parse::<toml_edit::DocumentMut>().ok())
                .and_then(|doc| doc.get("notify").map(Self::owns_notify))
                .unwrap_or(false)
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        // 1) 写入 Codex 官方 ~/.codex/hooks.json（主任务 + 子代理 + 中断，桌面版与 CLI 通用）
        let hooks_path = self.config_path();
        let mut root = read_json_or_empty(&hooks_path)?;
        update_nested_event_hooks(
            self.id(),
            CODEX_EVENTS,
            &mut root,
            Some(hook_bin),
            false,
            false,
            Some(5),
        )?;

        // 2) 同时无损写入 ~/.codex/config.toml notify 作为完成兜底（若用户已配置自己的 notify 则原样保留）
        let toml_path = self.toml_path();
        if let Some(parent) = toml_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {}", e))?;
        }
        let text = if toml_path.exists() {
            fs::read_to_string(&toml_path).map_err(|e| format!("读取 config.toml 失败: {}", e))?
        } else {
            String::new()
        };
        let mut doc = text
            .parse::<toml_edit::DocumentMut>()
            .map_err(|e| format!("解析 config.toml 失败: {}", e))?;

        write_json_pretty(&hooks_path, &root)?;
        if doc.get("notify").is_some_and(|item| !Self::owns_notify(item)) {
            return Ok("已安装 Codex Hook，已保留你原有的 notify 配置（完成事件由 Stop Hook 处理）".into());
        }

        let mut arr = toml_edit::Array::new();
        arr.push(hook_bin.to_string_lossy().to_string());
        arr.push("--agent");
        arr.push("codex");
        arr.push("--event");
        arr.push("end");
        doc["notify"] = toml_edit::value(arr);

        backup_once(&toml_path);
        fs::write(&toml_path, doc.to_string())
            .map_err(|e| format!("写入 config.toml 失败: {}", e))?;

        Ok(format!(
            "已安装 Codex Hook 到 {} 及 {}",
            hooks_path.display(),
            toml_path.display()
        ))
    }
    fn uninstall(&self) -> Result<String, String> {
        let path = self.config_path();
        if path.exists() {
            let mut root = read_json_or_empty(&path)?;
            update_nested_event_hooks(self.id(), CODEX_EVENTS, &mut root, None, false, false, None)?;
            write_json_pretty(&path, &root)?;
        }
        let toml_path = self.toml_path();
        if toml_path.exists() {
            let text = fs::read_to_string(&toml_path).map_err(|e| e.to_string())?;
            let mut doc = text
                .parse::<toml_edit::DocumentMut>()
                .map_err(|e| format!("解析 config.toml 失败: {}", e))?;
            if let Some(item) = doc.get("notify") {
                if Self::owns_notify(item) {
                    doc.remove("notify");
                    fs::write(&toml_path, doc.to_string()).map_err(|e| e.to_string())?;
                }
            }
        }
        Ok("已从 ~/.codex/hooks.json 和 config.toml 卸载 Codex Hook".into())
    }
}

/// 4. Gemini CLI (~/.gemini/settings.json)
pub struct GeminiCliPlugin;
impl AgentPlugin for GeminiCliPlugin {
    fn id(&self) -> &str { "gemini-cli" }
    fn name(&self) -> &str { "Gemini CLI" }
    fn description(&self) -> &str { "监听 BeforeAgent / AfterAgent 及内置子代理工具调用（BeforeTool / AfterTool）" }
    fn supports_subagent(&self) -> bool { true }
    fn config_path(&self) -> PathBuf { resolve_home_dir().join(".gemini").join("settings.json") }
    fn hook_events(&self) -> Vec<String> {
        GEMINI_CLI_EVENTS.iter().map(|(e, _, _)| (*e).to_string()).collect()
    }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".gemini").exists() || which_exists("gemini")
    }
    fn is_installed(&self) -> bool {
        let pairs: Vec<(&str, &str)> = GEMINI_CLI_EVENTS.iter().map(|(e, k, _)| (*e, *k)).collect();
        count_nested_event_hooks(&self.config_path(), self.id(), &pairs, true, false) == pairs.len()
    }
    fn has_any_hook(&self) -> bool {
        let pairs: Vec<(&str, &str)> = GEMINI_CLI_EVENTS.iter().map(|(e, k, _)| (*e, *k)).collect();
        has_any_nested_hook(&self.config_path(), self.id(), &pairs, false)
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        let path = self.config_path();
        let mut root = read_json_or_empty(&path)?;
        let hooks = root
            .as_object_mut()
            .ok_or("配置文件根节点不是 JSON 对象")?
            .entry("hooks")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .ok_or("hooks 字段不是 JSON 对象")?;
        for (event, kind, matcher) in GEMINI_CLI_EVENTS {
            let groups = hooks
                .entry(*event)
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .ok_or_else(|| format!("hooks.{} 不是数组", event))?;
            groups.retain_mut(|group| {
                let Some(items) = group.get_mut("hooks").and_then(Value::as_array_mut) else {
                    return true;
                };
                let before = items.len();
                items.retain(|item| !owns_agent_command(self.id(), item, false));
                before == 0 || !items.is_empty()
            });
            let cmd = build_hook_cmd_ex(hook_bin, self.id(), kind, true, false);
            groups.push(json!({
                "matcher": matcher,
                "hooks": [{
                    "type": "command",
                    "command": cmd
                }]
            }));
        }
        write_json_pretty(&path, &root)?;
        Ok(format!("已安装 gemini-cli Hook（含子代理工具拦截）到 {}", path.display()))
    }
    fn uninstall(&self) -> Result<String, String> {
        let path = self.config_path();
        if !path.exists() {
            return Ok("gemini-cli 未安装 Hook".into());
        }
        let pairs: Vec<(&str, &str)> = GEMINI_CLI_EVENTS.iter().map(|(e, k, _)| (*e, *k)).collect();
        let mut root = read_json_or_empty(&path)?;
        update_nested_event_hooks(self.id(), &pairs, &mut root, None, true, false, None)?;
        write_json_pretty(&path, &root)?;
        Ok(format!("已从 {} 卸载 gemini-cli Hook", path.display()))
    }
}

/// 5. Windsurf Cascade (~/.codeium/windsurf/hooks.json)
pub struct WindsurfPlugin;
impl AgentPlugin for WindsurfPlugin {
    fn id(&self) -> &str { "windsurf" }
    fn name(&self) -> &str { "Windsurf" }
    fn description(&self) -> &str { "监听 pre_user_prompt（开始）与 post_cascade_response（完成）" }
    fn config_path(&self) -> PathBuf {
        resolve_home_dir().join(".codeium").join("windsurf").join("hooks.json")
    }
    fn hook_events(&self) -> Vec<String> {
        vec!["pre_user_prompt".into(), "post_cascade_response".into()]
    }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".codeium").join("windsurf").exists()
            || has_app_installed(&["Windsurf.app"])
    }
    fn is_installed(&self) -> bool {
        check_nested_matcher_installed(&self.config_path(), "pre_user_prompt", "post_cascade_response")
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        install_flat_command_hooks(
            &self.config_path(),
            hook_bin,
            self.id(),
            "pre_user_prompt",
            "post_cascade_response",
            false,
            false,
        )
    }
    fn uninstall(&self) -> Result<String, String> {
        uninstall_flat_command_hooks(
            &self.config_path(),
            self.id(),
            "pre_user_prompt",
            "post_cascade_response",
        )
    }
}

const OPENCODE_HOOK_VERSION: &str = "DARIO-OPENCODE-HOOK-V2";

/// 6. OpenCode (~/.config/opencode/plugins/dario-pet-hook.js)
pub struct OpenCodePlugin;
impl AgentPlugin for OpenCodePlugin {
    fn id(&self) -> &str { "opencode" }
    fn name(&self) -> &str { "OpenCode" }
    fn description(&self) -> &str { "独立插件接入 session.status / session.idle 与 parentID 子代理会话追踪" }
    fn supports_subagent(&self) -> bool { true }
    fn config_path(&self) -> PathBuf {
        if std::env::var_os("DARIO_HOME_OVERRIDE").is_none() {
            if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
                if !xdg.trim().is_empty() {
                    return PathBuf::from(xdg)
                        .join("opencode")
                        .join("plugins")
                        .join("dario-pet-hook.js");
                }
            }
        }
        resolve_home_dir()
            .join(".config")
            .join("opencode")
            .join("plugins")
            .join("dario-pet-hook.js")
    }
    fn hook_events(&self) -> Vec<String> {
        vec![
            "session.created".into(),
            "session.updated".into(),
            "session.status".into(),
            "session.idle".into(),
        ]
    }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".config").join("opencode").exists() || which_exists("opencode")
    }
    fn is_installed(&self) -> bool {
        fs::read_to_string(self.config_path())
            .map(|s| s.contains(OPENCODE_HOOK_VERSION))
            .unwrap_or(false)
    }
    fn has_any_hook(&self) -> bool {
        self.config_path().exists()
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        let path = self.config_path();
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建 OpenCode 插件目录失败: {}", e))?;
        }
        let bin_str = hook_bin.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
        let js = format!(
            r#"// Auto-generated by Dario Desktop Pet (dario-hook)
// {ver}
import {{ spawn }} from "node:child_process";

const HOOK_BIN = "{bin}";

function notify(event, sessionId, cwd, title, childId) {{
  try {{
    const args = ["--agent", "opencode", "--event", event];
    if (sessionId) args.push("--session", String(sessionId));
    if (childId) args.push("--child-id", String(childId));
    if (cwd) args.push("--cwd", String(cwd));
    if (title) args.push("--title", String(title));
    const child = spawn(HOOK_BIN, args, {{ stdio: "ignore", detached: true, windowsHide: true }});
    child.unref();
  }} catch {{}}
}}

export const DarioPetHookPlugin = async ({{ directory }}) => {{
  const childParents = new Map();
  const sessionTitles = new Map();

  function rememberSession(info) {{
    if (!info || !info.id) return;
    const sid = String(info.id);
    if (typeof info.title === "string" && info.title.trim()) {{
      sessionTitles.set(sid, info.title.trim());
    }}
    const parent = info.parentID || info.parentId || info.parent_id;
    if (parent && String(parent) !== sid) {{
      childParents.set(sid, String(parent));
    }}
  }}

  return {{
    event: async ({{ event }}) => {{
      if (event.type === "session.created" || event.type === "session.updated") {{
        rememberSession(event.properties?.info || event.properties);
        return;
      }}
      const sid = event.properties?.sessionID ? String(event.properties.sessionID) : "";
      if (!sid) return;
      const parentId = childParents.get(sid);
      const title = sessionTitles.get(sid) || "";

      if (event.type === "session.status" && event.properties?.status?.type === "busy") {{
        if (parentId) {{
          notify("childstart", parentId, directory, title || "子代理", sid);
        }} else {{
          notify("start", sid, directory, title, null);
        }}
      }} else if (event.type === "session.idle") {{
        if (parentId) {{
          notify("childend", parentId, directory, title, sid);
        }} else {{
          notify("end", sid, directory, title, null);
        }}
      }}
    }},
  }};
}};
"#,
            ver = OPENCODE_HOOK_VERSION,
            bin = bin_str
        );
        fs::write(&path, js).map_err(|e| format!("写入 OpenCode 插件失败: {}", e))?;
        Ok(format!("已安装 OpenCode 插件（含子代理追踪）到 {}", path.display()))
    }
    fn uninstall(&self) -> Result<String, String> {
        let path = self.config_path();
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("删除 OpenCode 插件失败: {}", e))?;
        }
        Ok(format!("已移除 OpenCode 插件 {}", path.display()))
    }
}

/// 8. DeepSeek Harness (dsh) — 全局 ~/.dsh/cordis.patch.yml 挂载轻量 Cordis 插件（同时覆盖 dsh web / headless）
///    任务开始时触发专属「大肥鱼女仆双膝跪滑按头硬塞」联动动画！
pub struct DshPlugin;

const DSH_BEGIN_MARK: &str = "# BEGIN DARIO-PET-DSH-HOOK";
const DSH_END_MARK: &str = "# END DARIO-PET-DSH-HOOK";
const DSH_HOOK_VERSION: &str = "DARIO-DSH-HOOK-V2";

impl DshPlugin {
    fn script_path() -> PathBuf {
        resolve_home_dir()
            .join(".dario-pet")
            .join("hooks")
            .join("dsh-dario-hook.mjs")
    }

    fn strip_marked_block(raw: &str) -> String {
        let mut out_lines: Vec<&str> = Vec::new();
        let mut in_block = false;
        let mut skip_legacy_insert = false;
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed == DSH_BEGIN_MARK {
                in_block = true;
                continue;
            }
            if trimmed == DSH_END_MARK {
                in_block = false;
                continue;
            }
            if in_block {
                continue;
            }
            // 兼容移除无标记的旧版 dario-pet-hook 条目
            if trimmed == "# DarioPet global hook layer for DeepSeek Harness (dsh)"
                || trimmed.starts_with("# Automatically applied across dsh web")
            {
                continue;
            }
            if trimmed == "- insert:" {
                skip_legacy_insert = true;
                out_lines.push(line);
                continue;
            }
            if skip_legacy_insert
                && (trimmed.contains("id: dario-pet-hook")
                    || trimmed.contains("dsh-dario-hook.mjs"))
            {
                // 如果上一行是刚压入的 `- insert:`，也顺手清理掉
                if let Some(last) = out_lines.last() {
                    if last.trim() == "- insert:" {
                        out_lines.pop();
                    }
                }
                continue;
            }
            skip_legacy_insert = false;
            out_lines.push(line);
        }
        out_lines.join("\n").trim().to_string()
    }
}

impl AgentPlugin for DshPlugin {
    fn id(&self) -> &str { "dsh" }
    fn name(&self) -> &str { "DeepSeek Harness (DSH)" }
    fn description(&self) -> &str {
        "全局 ~/.dsh/cordis.patch.yml 挂载轻量 Cordis 插件（覆盖主会话与 subagent/start|end 子代理）"
    }
    fn supports_subagent(&self) -> bool { true }
    fn config_path(&self) -> PathBuf {
        resolve_home_dir().join(".dsh").join("cordis.patch.yml")
    }
    fn hook_events(&self) -> Vec<String> {
        vec![
            "agent/status (running → idle)".into(),
            "subagent/start".into(),
            "subagent/end".into(),
        ]
    }
    fn detect(&self) -> bool {
        if resolve_home_dir().join(".dsh").exists() || which_exists("dsh") {
            return true;
        }
        #[cfg(not(windows))]
        {
            // macOS nvm/homebrew 常见路径兜底检测（GUI 启动时 PATH 可能不含 nvm）
            for p in ["/opt/homebrew/bin/dsh", "/usr/local/bin/dsh"] {
                if Path::new(p).exists() {
                    return true;
                }
            }
            let nvm_dir = resolve_home_dir().join(".nvm/versions/node");
            if let Ok(entries) = fs::read_dir(nvm_dir) {
                for e in entries.flatten() {
                    if e.path().join("bin/dsh").exists() {
                        return true;
                    }
                }
            }
        }
        #[cfg(windows)]
        {
            if let Some(appdata) = std::env::var_os("APPDATA").map(PathBuf::from) {
                if appdata.join("npm").join("dsh.cmd").exists()
                    || appdata.join("npm").join("dsh.exe").exists()
                {
                    return true;
                }
            }
            if let Some(lad) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
                if lad.join("pnpm").join("dsh.cmd").exists()
                    || lad.join("pnpm").join("dsh.exe").exists()
                {
                    return true;
                }
            }
            if let Some(nvm) = std::env::var_os("NVM_HOME").map(PathBuf::from) {
                if let Ok(entries) = fs::read_dir(nvm) {
                    for e in entries.flatten() {
                        if e.path().join("dsh.cmd").exists() {
                            return true;
                        }
                    }
                }
            }
        }
        false
    }
    fn is_installed(&self) -> bool {
        let script_ok = fs::read_to_string(Self::script_path())
            .map(|s| s.contains(DSH_HOOK_VERSION))
            .unwrap_or(false);
        let patch_ok = fs::read_to_string(self.config_path())
            .map(|s| s.contains("dario-pet-hook") && s.contains("dsh-dario-hook.mjs"))
            .unwrap_or(false);
        script_ok && patch_ok
    }
    fn has_any_hook(&self) -> bool {
        Self::script_path().exists()
            || fs::read_to_string(self.config_path())
                .map(|s| s.contains("dario-pet-hook") && s.contains("dsh-dario-hook.mjs"))
                .unwrap_or(false)
    }
    fn install(&self, _hook_bin: &Path) -> Result<String, String> {
        let script_path = Self::script_path();
        if let Some(parent) = script_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建 DSH 插件目录失败: {}", e))?;
        }
        let js = r#"/**
 * DarioPet ↔ DeepSeek Harness (dsh) 原生 Cordis 监听插件
 * DARIO-DSH-HOOK-V2
 * 通过 ~/.dsh/cordis.patch.yml 挂载，一次配置同时覆盖 dsh web / dsh headless 与子代理事件。
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const name = 'dario-pet-hook';

const DEBUG_LOG = process.env.DARIO_PET_DSH_DEBUG === '1';

function resolveHookUrl() {
  if (process.env.DARIO_PET_HOOK_URL) return process.env.DARIO_PET_HOOK_URL;
  try {
    const raw = readFileSync(join(homedir(), '.dario-pet', 'runtime-port'), 'utf8').trim();
    const p = Number.parseInt(raw, 10);
    if (Number.isInteger(p) && p > 0 && p <= 65535) {
      return `http://127.0.0.1:${p}/api/hook`;
    }
  } catch {}
  return 'http://127.0.0.1:47821/api/hook';
}

function extractText(message) {
  if (!message) return '';
  if (typeof message === 'string') return message;
  if (typeof message.text === 'string') return message.text;
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    const part = message.content.find((p) => p && typeof p.text === 'string' && p.text.trim());
    if (part) return part.text;
  }
  return '';
}

function trimTitle(raw, fallback = 'DSH 任务') {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;
  return clean.length > 42 ? clean.slice(0, 42) + '…' : clean;
}

async function postHook(payload) {
  try {
    await fetch(resolveHookUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1500),
    });
  } catch (err) {
    if (DEBUG_LOG) console.error('[dario-pet-hook] post failed:', err?.message || err);
  }
}

export function apply(ctx) {
  const sessionTitles = new Map();
  const activeSessions = new Set();
  const subagentParents = new Map(); // childSessionId -> parentSessionId

  function getSessionUrl(sessionId) {
    try {
      const root = ctx.get?.('webApp')?.getAdvertisedUrl?.() || ctx.webApp?.getAdvertisedUrl?.();
      if (!root) return 'http://127.0.0.1:3080/';
      const u = new URL(root);
      if (sessionId) u.searchParams.set('session', String(sessionId));
      return u.toString();
    } catch {
      return 'http://127.0.0.1:3080/';
    }
  }

  function getSessionCwd(agent) {
    try {
      const s = ctx.get?.('sessions')?.get?.(agent.id) || ctx.sessions?.get?.(agent.id);
      return s?.meta?.cwd || s?.cwd || process.cwd();
    } catch {
      return process.cwd();
    }
  }

  if (DEBUG_LOG) {
    console.log('[dario-pet-hook] mounted on dsh (V2)! hookUrl=', resolveHookUrl());
  }

  // 原生子代理事件（@deepseek-ai/dsh-subagent）
  ctx.on('subagent/start', (info) => {
    const childId = String(info?.id || info?.runId || '');
    const parentId = String(info?.parentSessionId || '');
    if (!childId || !parentId || childId === parentId) return;
    subagentParents.set(childId, parentId);
    const role = trimTitle(info?.provider || sessionTitles.get(childId) || '子代理', '子代理');
    void postHook({
      agent: 'dsh',
      event: 'childstart',
      sessionId: parentId,
      childId,
      title: role,
    });
  });

  ctx.on('subagent/end', (info) => {
    const childId = String(info?.id || info?.runId || '');
    const parentId = String(info?.parentSessionId || subagentParents.get(childId) || '');
    if (!childId || !parentId || childId === parentId) return;
    void postHook({
      agent: 'dsh',
      event: 'childend',
      sessionId: parentId,
      childId,
      title: trimTitle(info?.provider || sessionTitles.get(childId) || '子代理', '子代理'),
    });
  });

  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const sid = String(agent?.id || '');
    if (!sid) return;
    const text = extractText(message);
    if (text) sessionTitles.set(sid, trimTitle(text));
  });

  ctx.on('session/title', (payload) => {
    const sid = String(payload?.sessionId || payload?.id || '');
    const title = payload?.title;
    if (sid && typeof title === 'string' && title.trim()) {
      sessionTitles.set(sid, trimTitle(title));
    }
  });

  ctx.on('agent/status', ({ agent, status }) => {
    const sid = String(agent?.id || '');
    if (!sid || subagentParents.has(sid)) return;
    const title = sessionTitles.get(sid) || `DSH 会话 ${sid.slice(0, 6)}`;
    const cwd = getSessionCwd(agent);
    const webUrl = getSessionUrl(sid);

    if (status === 'running') {
      if (activeSessions.has(sid)) return;
      activeSessions.add(sid);
      void postHook({
        agent: 'dsh',
        event: 'start',
        sessionId: sid,
        title,
        cwd,
        focusTarget: { appName: 'DeepSeek Harness', url: webUrl },
      });
    } else if (status === 'idle') {
      if (!activeSessions.has(sid)) return;
      activeSessions.delete(sid);
      void postHook({
        agent: 'dsh',
        event: 'end',
        sessionId: sid,
        title,
        cwd,
        focusTarget: { appName: 'DeepSeek Harness', url: webUrl },
      });
    }
  });

  ctx.on('agent/disposed', ({ agent }) => {
    const sid = String(agent?.id || '');
    if (!sid || subagentParents.has(sid) || !activeSessions.has(sid)) return;
    activeSessions.delete(sid);
    void postHook({
      agent: 'dsh',
      event: 'end',
      sessionId: sid,
      title: sessionTitles.get(sid) || `DSH 会话 ${sid.slice(0, 6)}`,
      cwd: process.cwd(),
      focusTarget: { appName: 'DeepSeek Harness', url: getSessionUrl(sid) },
    });
  });
}
"#;
        fs::write(&script_path, js).map_err(|e| format!("写入 DSH 插件脚本失败: {}", e))?;

        let patch_path = self.config_path();
        if let Some(parent) = patch_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建 ~/.dsh 目录失败: {}", e))?;
        }
        backup_once(&patch_path);

        let existing = fs::read_to_string(&patch_path).unwrap_or_default();
        let cleaned = Self::strip_marked_block(&existing);
        let file_url = to_file_uri(&script_path);
        let block = format!(
            "{}\n- insert:\n    - id: dario-pet-hook\n      name: '{}'\n{}",
            DSH_BEGIN_MARK, file_url, DSH_END_MARK
        );

        let next_content = if cleaned.is_empty() || cleaned == "[]" {
            format!("{}\n", block)
        } else {
            format!("{}\n\n{}\n", cleaned, block)
        };
        fs::write(&patch_path, next_content)
            .map_err(|e| format!("写入 {} 失败: {}", patch_path.display(), e))?;
        Ok(format!(
            "已挂载 DeepSeek Harness 全局插件到 {}（重启 dsh web 立即生效）",
            patch_path.display()
        ))
    }
    fn uninstall(&self) -> Result<String, String> {
        let patch_path = self.config_path();
        if patch_path.exists() {
            let existing = fs::read_to_string(&patch_path).unwrap_or_default();
            let cleaned = Self::strip_marked_block(&existing);
            let next_content = if cleaned.is_empty() {
                "[]\n".to_string()
            } else {
                format!("{}\n", cleaned)
            };
            fs::write(&patch_path, next_content)
                .map_err(|e| format!("更新 {} 失败: {}", patch_path.display(), e))?;
        }
        let script_path = Self::script_path();
        if script_path.exists() {
            let _ = fs::remove_file(&script_path);
        }
        Ok(format!("已从 {} 移除 DeepSeek Harness 监听插件", patch_path.display()))
    }
}

/// 动态加载的用户自定义 Agent 插件适配器（统一兼容 `~/.dario-pet/agents/<id>/agent.json` 与旧版 `~/.dario-pet/plugins/*.json`）
pub struct DynamicCustomPlugin {
    id: String,
    name: String,
    description: String,
    hook: AgentHookSpec,
}

impl DynamicCustomPlugin {
    fn from_legacy(manifest: CustomPluginManifest) -> Self {
        let mut events = std::collections::HashMap::new();
        events.insert("start".into(), manifest.start_event.clone());
        events.insert("end".into(), manifest.end_event.clone());
        Self {
            id: manifest.id,
            name: manifest.name,
            description: manifest.description,
            hook: AgentHookSpec {
                config_relative_path: manifest.config_relative_path,
                format: manifest.format,
                events,
                start_event: Some(manifest.start_event),
                end_event: Some(manifest.end_event),
                json_ack: manifest.json_ack,
                bash_paths: false,
                detect_apps: manifest.detect_apps,
            },
        }
    }

    fn from_pack(pack: &AgentPackManifest, hook: AgentHookSpec) -> Self {
        Self {
            id: pack.id.clone(),
            name: pack.name.clone().unwrap_or_else(|| pack.id.clone()),
            description: pack
                .description
                .clone()
                .unwrap_or_else(|| "用户自定义 Agent 扩展包".to_string()),
            hook,
        }
    }

    fn event_pairs(&self) -> Vec<(String, String)> {
        self.hook.normalized_events()
    }
}

impl AgentPlugin for DynamicCustomPlugin {
    fn id(&self) -> &str { &self.id }
    fn name(&self) -> &str { &self.name }
    fn description(&self) -> &str { &self.description }
    fn source(&self) -> &str { "custom" }
    fn supports_subagent(&self) -> bool {
        self.event_pairs().iter().any(|(_, k)| k == "childstart" || k == "childend")
    }
    fn config_path(&self) -> PathBuf {
        resolve_home_dir().join(&self.hook.config_relative_path)
    }
    fn hook_events(&self) -> Vec<String> {
        self.event_pairs().into_iter().map(|(ev, _)| ev).collect()
    }
    fn detect(&self) -> bool {
        let parent_exists = self
            .config_path()
            .parent()
            .map(|p| p.exists())
            .unwrap_or(false);
        let app_exists = self
            .hook
            .detect_apps
            .iter()
            .any(|a| has_app_installed(&[a.as_str()]));
        parent_exists || app_exists
    }
    fn is_installed(&self) -> bool {
        let pairs = self.event_pairs();
        if pairs.is_empty() {
            return false;
        }
        let refs: Vec<(&str, &str)> = pairs.iter().map(|(e, k)| (e.as_str(), k.as_str())).collect();
        if self.hook.format == "flat_commands" {
            count_flat_event_hooks(&self.config_path(), self.id(), &refs, self.hook.json_ack)
                == refs.len()
        } else {
            count_nested_event_hooks(
                &self.config_path(),
                self.id(),
                &refs,
                self.hook.json_ack,
                self.hook.bash_paths,
            ) == refs.len()
        }
    }
    fn has_any_hook(&self) -> bool {
        let pairs = self.event_pairs();
        let refs: Vec<(&str, &str)> = pairs.iter().map(|(e, k)| (e.as_str(), k.as_str())).collect();
        if self.hook.format == "flat_commands" {
            has_any_flat_hook(&self.config_path(), self.id(), &refs)
        } else {
            has_any_nested_hook(&self.config_path(), self.id(), &refs, self.hook.bash_paths)
        }
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        let pairs = self.event_pairs();
        let refs: Vec<(&str, &str)> = pairs.iter().map(|(e, k)| (e.as_str(), k.as_str())).collect();
        let path = self.config_path();
        let mut root = read_json_or_empty(&path)?;
        if self.hook.format == "flat_commands" {
            update_flat_event_hooks(self.id(), &refs, &mut root, Some(hook_bin), self.hook.json_ack, true)?;
        } else {
            update_nested_event_hooks(
                self.id(),
                &refs,
                &mut root,
                Some(hook_bin),
                self.hook.json_ack,
                self.hook.bash_paths,
                None,
            )?;
        }
        write_json_pretty(&path, &root)?;
        Ok(format!("已安装 {} Hook 到 {}", self.id(), path.display()))
    }
    fn uninstall(&self) -> Result<String, String> {
        let path = self.config_path();
        if !path.exists() {
            return Ok(format!("{} 未安装 Hook", self.id()));
        }
        let pairs = self.event_pairs();
        let refs: Vec<(&str, &str)> = pairs.iter().map(|(e, k)| (e.as_str(), k.as_str())).collect();
        let mut root = read_json_or_empty(&path)?;
        if self.hook.format == "flat_commands" {
            update_flat_event_hooks(self.id(), &refs, &mut root, None, self.hook.json_ack, true)?;
        } else {
            update_nested_event_hooks(
                self.id(),
                &refs,
                &mut root,
                None,
                self.hook.json_ack,
                self.hook.bash_paths,
                None,
            )?;
        }
        write_json_pretty(&path, &root)?;
        Ok(format!("已从 {} 卸载 {} Hook", path.display(), self.id()))
    }
}

#[cfg(unix)]
fn which_exists(cmd: &str) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let Some(paths) = std::env::var_os("PATH") else {
        return false;
    };
    std::env::split_paths(&paths).any(|dir| {
        dir.join(cmd).metadata()
            .map(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    })
}

#[cfg(not(any(unix, windows)))]
fn which_exists(_cmd: &str) -> bool {
    false
}

#[cfg(windows)]
fn which_exists(cmd: &str) -> bool {
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    let exts_raw = std::env::var("PATHEXT").unwrap_or_else(|_| ".EXE;.CMD;.BAT;.COM".into());
    let exts: Vec<String> = exts_raw
        .split(';')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let has_ext = Path::new(cmd).extension().is_some();

    for dir in std::env::split_paths(&path_var) {
        if has_ext {
            if dir.join(cmd).is_file() {
                return true;
            }
        } else {
            if dir.join(cmd).is_file() {
                return true;
            }
            for ext in &exts {
                if dir.join(format!("{}{}", cmd, ext)).is_file() {
                    return true;
                }
            }
        }
    }
    false
}

// ============================================================================
// 9. WorkBuddy（腾讯职场 AI 桌面工作台，Claude Code 同构 ~/.workbuddy/settings.json Hooks）
// ============================================================================
pub struct WorkBuddyPlugin;
impl AgentPlugin for WorkBuddyPlugin {
    fn id(&self) -> &str { "workbuddy" }
    fn name(&self) -> &str { "WorkBuddy" }
    fn description(&self) -> &str { "监听 UserPromptSubmit / Stop 与 SubagentStart / SubagentStop（Windows 自动兼容 Git Bash 路径）" }
    fn supports_subagent(&self) -> bool { true }
    fn config_path(&self) -> PathBuf {
        // 与 WorkBuddy 实机源码对齐：优先读取 WORKBUDDY_CONFIG_DIR（测试隔离时尊重 DARIO_HOME_OVERRIDE），
        // 海外版目录 `~/.workbuddy-ai` 存在且 `~/.workbuddy` 不存在时自动适配。
        if std::env::var("DARIO_HOME_OVERRIDE")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .is_none()
        {
            if let Ok(custom_dir) = std::env::var("WORKBUDDY_CONFIG_DIR") {
                let trimmed = custom_dir.trim();
                if !trimmed.is_empty() {
                    return PathBuf::from(trimmed).join("settings.json");
                }
            }
        }
        let home = resolve_home_dir();
        let cn_dir = home.join(".workbuddy");
        let global_dir = home.join(".workbuddy-ai");
        if !cn_dir.exists() && global_dir.exists() {
            global_dir.join("settings.json")
        } else {
            cn_dir.join("settings.json")
        }
    }
    fn hook_events(&self) -> Vec<String> {
        WORKBUDDY_EVENTS.iter().map(|(e, _)| (*e).to_string()).collect()
    }
    fn detect(&self) -> bool {
        let cfg_dir_exists = self
            .config_path()
            .parent()
            .map(|d| d.exists())
            .unwrap_or(false);
        #[cfg(target_os = "windows")]
        let proto_registered = crate::platform_win::is_url_protocol_registered("workbuddy")
            || crate::platform_win::is_url_protocol_registered("workbuddy-ai");
        #[cfg(not(target_os = "windows"))]
        let proto_registered = false;

        cfg_dir_exists
            || has_app_installed(&["WorkBuddy.app"])
            || which_exists("workbuddy")
            || proto_registered
    }
    fn is_installed(&self) -> bool {
        count_nested_event_hooks(&self.config_path(), self.id(), WORKBUDDY_EVENTS, false, true)
            == WORKBUDDY_EVENTS.len()
    }
    fn has_any_hook(&self) -> bool {
        has_any_nested_hook(&self.config_path(), self.id(), WORKBUDDY_EVENTS, true)
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        // WorkBuddy 在 Windows 上强制通过 Git Bash 执行 Hook，开启 bash_paths 将 \ 转为 /
        let path = self.config_path();
        let mut root = read_json_or_empty(&path)?;
        update_nested_event_hooks(
            self.id(),
            WORKBUDDY_EVENTS,
            &mut root,
            Some(hook_bin),
            false,
            true,
            None,
        )?;
        write_json_pretty(&path, &root)?;
        Ok(format!("已安装 WorkBuddy Hook 到 {}", path.display()))
    }
    fn uninstall(&self) -> Result<String, String> {
        let path = self.config_path();
        if !path.exists() {
            return Ok("workbuddy 未安装 Hook".into());
        }
        let mut root = read_json_or_empty(&path)?;
        update_nested_event_hooks(self.id(), WORKBUDDY_EVENTS, &mut root, None, false, true, None)?;
        write_json_pretty(&path, &root)?;
        Ok(format!("已从 {} 卸载 WorkBuddy Hook", path.display()))
    }
}

/// 插件注册表：自动聚合 9 大内置主流 Agent + ~/.dario-pet/plugins/*.json 用户自定义插件
pub struct PluginRegistry {
    plugins: Vec<Box<dyn AgentPlugin>>,
}

impl PluginRegistry {
    pub fn load() -> Self {
        let mut plugins: Vec<Box<dyn AgentPlugin>> = vec![
            Box::new(AntigravityPlugin),
            Box::new(DshPlugin),
            Box::new(WorkBuddyPlugin),
            Box::new(ClaudeCodePlugin),
            Box::new(CursorPlugin),
            Box::new(CodexPlugin),
            Box::new(GeminiCliPlugin),
            Box::new(WindsurfPlugin),
            Box::new(OpenCodePlugin),
        ];

        // 1) 加载统一 Agent 扩展包 ~/.dario-pet/agents/<id>/agent.json 中带 hook 声明的新 Agent
        for (_dir, pack) in load_agent_pack_manifests() {
            if let Some(hook) = pack.hook.clone() {
                if !plugins.iter().any(|existing| existing.id() == pack.id) {
                    plugins.push(Box::new(DynamicCustomPlugin::from_pack(&pack, hook)));
                }
            }
        }

        // 2) 向后兼容加载旧版自定义插件目录 ~/.dario-pet/plugins/*.json
        let custom_dir = dario_custom_plugins_dir();
        if let Ok(entries) = fs::read_dir(custom_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|s| s.to_str()) == Some("json") {
                    if let Ok(raw) = fs::read_to_string(&p) {
                        if let Ok(manifest) = serde_json::from_str::<CustomPluginManifest>(&raw) {
                            if !plugins.iter().any(|existing| existing.id() == manifest.id) {
                                plugins.push(Box::new(DynamicCustomPlugin::from_legacy(manifest)));
                            }
                        }
                    }
                }
            }
        }

        Self { plugins }
    }

    pub fn list_statuses(&self) -> Vec<AgentPluginStatus> {
        self.plugins.iter().map(|p| p.status()).collect()
    }

    /// 融合统一 Agent 契约（三层合并后的视觉元数据、投喂角色预设与覆写来源）
    pub fn list_statuses_with_profiles(
        &self,
        port: u16,
        settings: &AppSettings,
    ) -> Vec<AgentPluginStatus> {
        let profiles = resolve_agent_profiles(port, settings);
        self.plugins
            .iter()
            .map(|p| {
                let mut st = p.status();
                if let Some(prof) = profiles.iter().find(|pr| pr.id == st.id) {
                    st.visual = prof.visual.clone();
                    st.feeder_preset = prof.feeder.preset.clone();
                    st.has_custom_feeder = prof.has_custom_feeder;
                    st.override_source = prof.override_source.clone();
                }
                st
            })
            .collect()
    }

    pub fn install(&self, plugin_id: &str, hook_bin: &Path) -> Result<String, String> {
        let plugin = self
            .plugins
            .iter()
            .find(|p| p.id() == plugin_id)
            .ok_or_else(|| format!("未找到 Agent 插件: {}", plugin_id))?;
        plugin.install(hook_bin)
    }

    pub fn uninstall(&self, plugin_id: &str) -> Result<String, String> {
        let plugin = self
            .plugins
            .iter()
            .find(|p| p.id() == plugin_id)
            .ok_or_else(|| format!("未找到 Agent 插件: {}", plugin_id))?;
        plugin.uninstall()
    }

    pub fn config_path_of(&self, plugin_id: &str) -> Result<PathBuf, String> {
        let plugin = self
            .plugins
            .iter()
            .find(|p| p.id() == plugin_id)
            .ok_or_else(|| format!("未找到 Agent 插件: {}", plugin_id))?;
        Ok(plugin.config_path())
    }

    pub fn read_config_preview(&self, plugin_id: &str) -> Result<String, String> {
        let path = self.config_path_of(plugin_id)?;
        if !path.exists() {
            return Ok(format!("# 配置文件尚不存在：{}\n# 点击「一键安装 Hook」会自动创建并写入。", path.display()));
        }
        fs::read_to_string(&path).map_err(|e| format!("读取 {} 失败: {}", path.display(), e))
    }

    pub fn manual_snippet(&self, plugin_id: &str, hook_bin: &Path) -> Result<String, String> {
        let bin = quote_shell(hook_bin);
        let snippet = match plugin_id {
            "antigravity" => serde_json::to_string_pretty(&json!({
                "dario-desktop-pet": {
                    "enabled": true,
                    "PreInvocation": [{ "type": "command", "command": format!("{} --agent antigravity --event start --json-ack", bin), "timeout": 5 }],
                    "Stop": [{ "type": "command", "command": format!("{} --agent antigravity --event end --json-ack", bin), "timeout": 5 }]
                }
            }))
            .unwrap(),
            "claude-code" => {
                let mut root = json!({});
                update_nested_event_hooks(
                    "claude-code",
                    CLAUDE_CODE_EVENTS,
                    &mut root,
                    Some(hook_bin),
                    false,
                    false,
                    Some(5),
                )?;
                serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?
            }
            "cursor" => {
                let mut root = json!({});
                update_flat_event_hooks("cursor", CURSOR_EVENTS, &mut root, Some(hook_bin), true, true)?;
                serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?
            }
            "codex" => {
                let mut root = json!({});
                update_nested_event_hooks(
                    "codex",
                    CODEX_EVENTS,
                    &mut root,
                    Some(hook_bin),
                    false,
                    false,
                    Some(5),
                )?;
                serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?
            }
            "gemini-cli" => serde_json::to_string_pretty(&json!({
                "hooks": {
                    "BeforeAgent": [{ "matcher": "", "hooks": [{ "type": "command", "command": format!("{} --agent gemini-cli --event start --json-ack", bin) }] }],
                    "AfterAgent": [{ "matcher": "", "hooks": [{ "type": "command", "command": format!("{} --agent gemini-cli --event end --json-ack", bin) }] }]
                }
            }))
            .unwrap(),
            "windsurf" => serde_json::to_string_pretty(&json!({
                "hooks": {
                    "pre_user_prompt": [{ "command": format!("{} --agent windsurf --event start", bin) }],
                    "post_cascade_response": [{ "command": format!("{} --agent windsurf --event end", bin) }]
                }
            }))
            .unwrap(),
            "opencode" => format!(
                "// 放置于 ~/.config/opencode/plugins/dario-pet-hook.js\n// 监听 session.status (busy) 与 session.idle 并调用：\n// {} --agent opencode --event start|end --session <id>",
                bin
            ),
            "dsh" => format!(
                "# 写入 ~/.dsh/cordis.patch.yml（全局覆盖 dsh web / headless）\n- insert:\n    - id: dario-pet-hook\n      name: '{}'",
                to_file_uri(&DshPlugin::script_path())
            ),
            "workbuddy" => {
                let mut root = json!({});
                update_nested_event_hooks(
                    "workbuddy",
                    WORKBUDDY_EVENTS,
                    &mut root,
                    Some(hook_bin),
                    false,
                    true,
                    None,
                )?;
                serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?
            }
            other => format!(
                "# 通用手动接入：\n{} --agent {} --event start --session <id> --title \"任务标题\"\n{} --agent {} --event end --session <id>",
                bin, other, bin, other
            ),
        };
        Ok(snippet)
    }

    pub fn save_custom_manifest(manifest: &CustomPluginManifest) -> Result<String, String> {
        let id = manifest.id.trim();
        if id.is_empty()
            || !id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err("插件 ID 只能包含字母、数字、- 和 _".into());
        }
        let dir = dario_custom_plugins_dir();
        fs::create_dir_all(&dir).map_err(|e| format!("创建插件目录失败: {}", e))?;
        let path = dir.join(format!("{}.json", id));
        let text = serde_json::to_string_pretty(manifest).map_err(|e| e.to_string())?;
        fs::write(&path, format!("{}\n", text)).map_err(|e| format!("保存自定义插件失败: {}", e))?;
        Ok(format!("已创建自定义插件 {}", path.display()))
    }

    pub fn delete_custom_manifest(plugin_id: &str) -> Result<String, String> {
        let path = dario_custom_plugins_dir().join(format!("{}.json", plugin_id));
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("删除自定义插件失败: {}", e))?;
        }
        Ok(format!("已删除自定义插件 {}", plugin_id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::TEST_HOME_ENV_LOCK;

    #[test]
    fn codex_cursor_workbuddy_claude_upgrade_and_preserve_external_hooks() {
        let _guard = TEST_HOME_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        std::env::set_var("DARIO_HOME_OVERRIDE", tmp.path());

        let bin = tmp.path().join("Dario Pet/dario-hook");

        // 1) Codex：旧版仅装了 Stop（且与外部命令共享 matcher）+ 用户自有 notify -> needs_update = true -> 升级保留外部配置
        let codex = CodexPlugin;
        let other = json!({"type": "command", "command": "echo dario-hook"});
        let group = json!({"hooks": [
            other.clone(),
            {"type": "command", "command": build_hook_cmd(&bin, "codex", "end", false)}
        ]});
        write_json_pretty(&codex.config_path(), &json!({"hooks": {"Stop": [group]}})).unwrap();
        let notify = "notify = [\"my-notifier\", \"dario-hook\"] # preserve\n";
        fs::write(codex.toml_path(), notify).unwrap();
        assert!(!codex.is_installed());
        assert!(codex.status().needs_update);
        for _ in 0..2 {
            codex.install(&bin).unwrap();
            assert!(codex.is_installed());
            assert!(!codex.status().needs_update);
            let root = read_json_or_empty(&codex.config_path()).unwrap();
            assert_eq!(root["hooks"]["Stop"].as_array().unwrap().len(), 2);
            for ev in ["Interrupt", "SubagentStart", "SubagentStop"] {
                assert_eq!(root["hooks"][ev].as_array().unwrap().len(), 1);
            }
            assert_eq!(fs::read_to_string(codex.toml_path()).unwrap(), notify);
        }
        codex.uninstall().unwrap();
        let root = read_json_or_empty(&codex.config_path()).unwrap();
        assert_eq!(root["hooks"]["Stop"], json!([{"hooks": [other]}]));
        assert_eq!(root["hooks"]["Interrupt"], json!([]));
        assert!(!codex.status().needs_update);
        assert_eq!(fs::read_to_string(codex.toml_path()).unwrap(), notify);

        // 2) Cursor：旧版 2-event 安装 + 用户自定义 hook -> needs_update = true -> 升级到 4-event 且保留用户 hook
        let cursor = CursorPlugin;
        let cursor_other = json!({"command": "my-cursor-audit.sh"});
        write_json_pretty(
            &cursor.config_path(),
            &json!({
                "version": 1,
                "hooks": {
                    "beforeSubmitPrompt": [
                        cursor_other.clone(),
                        {"command": build_hook_cmd(&bin, "cursor", "start", true)}
                    ],
                    "stop": [
                        {"command": build_hook_cmd(&bin, "cursor", "end", true)}
                    ]
                }
            }),
        )
        .unwrap();
        assert!(!cursor.is_installed());
        assert!(cursor.status().needs_update);
        cursor.install(&bin).unwrap();
        assert!(cursor.is_installed());
        assert!(!cursor.status().needs_update);
        let cur_root = read_json_or_empty(&cursor.config_path()).unwrap();
        assert_eq!(cur_root["hooks"]["beforeSubmitPrompt"].as_array().unwrap().len(), 2);
        assert_eq!(cur_root["hooks"]["subagentStart"].as_array().unwrap().len(), 1);
        assert_eq!(cur_root["hooks"]["subagentStop"].as_array().unwrap().len(), 1);
        cursor.uninstall().unwrap();
        let cur_after = read_json_or_empty(&cursor.config_path()).unwrap();
        assert_eq!(cur_after["hooks"]["beforeSubmitPrompt"], json!([cursor_other]));
        assert!(!cursor.status().needs_update);

        // 3) WorkBuddy：旧版 2-event 安装 -> needs_update = true -> 升级到 4-event
        let wb = WorkBuddyPlugin;
        write_json_pretty(
            &wb.config_path(),
            &json!({
                "hooks": {
                    "UserPromptSubmit": [{"matcher": "", "hooks": [{"type": "command", "command": build_hook_cmd_ex(&bin, "workbuddy", "start", false, true)}]}],
                    "Stop": [{"matcher": "", "hooks": [{"type": "command", "command": build_hook_cmd_ex(&bin, "workbuddy", "end", false, true)}]}]
                }
            }),
        )
        .unwrap();
        assert!(!wb.is_installed());
        assert!(wb.status().needs_update);
        wb.install(&bin).unwrap();
        assert!(wb.is_installed());
        assert!(!wb.status().needs_update);

        // 4) Claude Code：旧版 2-event 安装 -> needs_update = true -> 升级到 6-event（含 StopFailure）
        let cc = ClaudeCodePlugin;
        write_json_pretty(
            &cc.config_path(),
            &json!({
                "hooks": {
                    "UserPromptSubmit": [{"matcher": "", "hooks": [{"type": "command", "command": build_hook_cmd(&bin, "claude-code", "start", false)}]}],
                    "Stop": [{"matcher": "", "hooks": [{"type": "command", "command": build_hook_cmd(&bin, "claude-code", "end", false)}]}]
                }
            }),
        )
        .unwrap();
        assert!(!cc.is_installed());
        assert!(cc.status().needs_update);
        cc.install(&bin).unwrap();
        assert!(cc.is_installed());
        assert!(!cc.status().needs_update);

        // 5) 统一 Agent 扩展包 (~/.dario-pet/agents/kiro/agent.json)：多事件安装/升级/卸载
        let kiro_dir = tmp.path().join(".dario-pet/agents/kiro");
        fs::create_dir_all(&kiro_dir).unwrap();
        fs::write(
            kiro_dir.join("agent.json"),
            r#"{
              "schemaVersion": 1,
              "id": "kiro",
              "name": "Kiro",
              "description": "Unified Agent Pack Hook BDD test",
              "hook": {
                "configRelativePath": ".kiro/hooks.json",
                "format": "flat_commands",
                "jsonAck": true,
                "events": {
                  "start": "onPrompt",
                  "end": "onStop",
                  "childstart": "onSubStart",
                  "childend": "onSubStop"
                }
              }
            }"#,
        )
        .unwrap();
        let reg = PluginRegistry::load();
        reg.install("kiro", &bin).unwrap();
        let kiro_st = reg
            .list_statuses_with_profiles(47821, &AppSettings::default())
            .into_iter()
            .find(|s| s.id == "kiro")
            .unwrap();
        assert!(kiro_st.installed);
        assert!(!kiro_st.needs_update);
        assert_eq!(kiro_st.hook_events.len(), 4);
        reg.uninstall("kiro").unwrap();
        let kiro_after = reg.list_statuses().into_iter().find(|s| s.id == "kiro").unwrap();
        assert!(!kiro_after.installed);

        std::env::remove_var("DARIO_HOME_OVERRIDE");
    }

    #[test]
    fn all_builtin_and_custom_plugins_install_idempotent_and_uninstall_cleanly() {
        let _guard = TEST_HOME_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        std::env::set_var("DARIO_HOME_OVERRIDE", tmp.path());

        let hook_bin = tmp.path().join(".dario-pet/bin/dario-hook");

        // 预先写入用户原有配置，验证无损合并与卸载还原！
        let claude_path = tmp.path().join(".claude/settings.json");
        fs::create_dir_all(claude_path.parent().unwrap()).unwrap();
        fs::write(
            &claude_path,
            r#"{
              "theme": "dark",
              "hooks": {
                "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "echo existing-user-hook" }] }]
              }
            }"#,
        )
        .unwrap();

        let codex_path = tmp.path().join(".codex/config.toml");
        fs::create_dir_all(codex_path.parent().unwrap()).unwrap();
        fs::write(&codex_path, "# user comment\nmodel = \"o3\"\n").unwrap();

        // 写入一个自定义 JSON 插件验证动态插件加载！
        let custom_dir = tmp.path().join(".dario-pet/plugins");
        fs::create_dir_all(&custom_dir).unwrap();
        fs::write(
            custom_dir.join("my-agent.json"),
            r#"{
              "id": "my-agent",
              "name": "My Custom Agent",
              "description": "Drop-in JSON plugin test",
              "configRelativePath": ".my-agent/hooks.json",
              "format": "flat_commands",
              "startEvent": "onStart",
              "endEvent": "onEnd",
              "jsonAck": true
            }"#,
        )
        .unwrap();

        let reg = PluginRegistry::load();
        let ids: Vec<String> = reg.list_statuses().into_iter().map(|s| s.id).collect();
        for expected in [
            "antigravity",
            "dsh",
            "workbuddy",
            "claude-code",
            "cursor",
            "codex",
            "gemini-cli",
            "windsurf",
            "opencode",
            "my-agent",
        ] {
            assert!(ids.contains(&expected.to_string()), "missing plugin {}", expected);
        }

        // 逐个安装两次（验证幂等）-> 检查已安装 -> 卸载 -> 检查已卸载
        for id in &ids {
            reg.install(id, &hook_bin).unwrap();
            reg.install(id, &hook_bin).unwrap();
            let st = reg.list_statuses().into_iter().find(|s| &s.id == id).unwrap();
            assert!(st.installed, "plugin {} should be installed", id);

            reg.uninstall(id).unwrap();
            let st_after = reg.list_statuses().into_iter().find(|s| &s.id == id).unwrap();
            assert!(!st_after.installed, "plugin {} should be uninstalled", id);
        }

        // 确认 Claude Code 原有用户配置和 hook 完整保留
        let claude_final = fs::read_to_string(&claude_path).unwrap();
        assert!(claude_final.contains("existing-user-hook"));
        assert!(claude_final.contains("\"theme\": \"dark\""));
        assert!(!claude_final.contains("dario-hook"));

        // 确认 Codex 原有注释与字段完整保留
        let codex_final = fs::read_to_string(&codex_path).unwrap();
        assert!(codex_final.contains("# user comment"));
        assert!(codex_final.contains("model = \"o3\""));
        assert!(!codex_final.contains("dario-hook"));

        std::env::remove_var("DARIO_HOME_OVERRIDE");
    }

    #[test]
    fn workbuddy_bash_command_uses_forward_slashes() {
        let cmd = build_hook_cmd_ex(
            Path::new(r"C:\Users\demo\.dario-pet\bin\dario-hook.exe"),
            "workbuddy",
            "start",
            false,
            true,
        );
        assert_eq!(
            cmd,
            "C:/Users/demo/.dario-pet/bin/dario-hook.exe --agent workbuddy --event start"
        );
        let spaced = build_hook_cmd_ex(
            Path::new(r"C:\Users\John (Work)\.dario-pet\bin\dario-hook.exe"),
            "workbuddy",
            "end",
            false,
            true,
        );
        assert_eq!(
            spaced,
            "\"C:/Users/John (Work)/.dario-pet/bin/dario-hook.exe\" --agent workbuddy --event end"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_plugin_helpers_work() {
        assert!(which_exists("cmd"));
        let uri = to_file_uri(Path::new(r"C:\Users\demo\.dario-pet\hooks\dsh-dario-hook.mjs"));
        assert_eq!(uri, "file:///C:/Users/demo/.dario-pet/hooks/dsh-dario-hook.mjs");
    }
}
