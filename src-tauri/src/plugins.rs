use crate::models::{
    agent_visual_meta, dario_custom_plugins_dir, resolve_home_dir, AgentPluginStatus,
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
    fn install(&self, hook_bin: &Path) -> Result<String, String>;
    fn uninstall(&self) -> Result<String, String>;

    fn status(&self) -> AgentPluginStatus {
        AgentPluginStatus {
            id: self.id().to_string(),
            name: self.name().to_string(),
            description: self.description().to_string(),
            config_path: self.config_path().to_string_lossy().to_string(),
            detected: self.detect(),
            installed: self.is_installed(),
            source: self.source().to_string(),
            visual: agent_visual_meta(self.id()),
            hook_events: self.hook_events(),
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

#[cfg(not(windows))]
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

/// 模式 1：Claude Code / Gemini CLI / WorkBuddy 嵌套 matcher 数组风格：
/// { "hooks": { "<Event>": [ { "matcher": "", "hooks": [ { "type": "command", "command": "..." } ] } ] } }
fn install_nested_matcher_hooks(
    path: &Path,
    hook_bin: &Path,
    agent_id: &str,
    start_event: &str,
    end_event: &str,
    json_ack: bool,
) -> Result<String, String> {
    install_nested_matcher_hooks_ex(path, hook_bin, agent_id, start_event, end_event, json_ack, false)
}

fn install_nested_matcher_hooks_ex(
    path: &Path,
    hook_bin: &Path,
    agent_id: &str,
    start_event: &str,
    end_event: &str,
    json_ack: bool,
    bash_paths: bool,
) -> Result<String, String> {
    let mut root = read_json_or_empty(path)?;
    let root_obj = root
        .as_object_mut()
        .ok_or_else(|| "配置文件根节点不是 JSON 对象".to_string())?;
    let hooks_obj = root_obj
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| "hooks 字段不是 JSON 对象".to_string())?;

    for (ev_key, ev_kind) in [(start_event, "start"), (end_event, "end")] {
        let cmd = build_hook_cmd_ex(hook_bin, agent_id, ev_kind, json_ack, bash_paths);
        let arr = hooks_obj
            .entry(ev_key)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or_else(|| format!("hooks.{} 不是数组", ev_key))?;

        // 去重：先移除旧版 dario-hook 条目，保证幂等
        arr.retain(|entry| !entry.to_string().contains(HOOK_MARKER));
        arr.push(json!({
            "matcher": "",
            "hooks": [
                {
                    "type": "command",
                    "command": cmd
                }
            ]
        }));
    }

    write_json_pretty(path, &root)?;
    Ok(format!("已安装 {} Hook 到 {}", agent_id, path.display()))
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
    fn description(&self) -> &str { "原生全局 hooks.json 监听 PreInvocation（开始）与 Stop（完成），保留原有全部 Hook" }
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

/// 1. Claude Code (~/.claude/settings.json)
pub struct ClaudeCodePlugin;
impl AgentPlugin for ClaudeCodePlugin {
    fn id(&self) -> &str { "claude-code" }
    fn name(&self) -> &str { "Claude Code" }
    fn description(&self) -> &str { "监听 UserPromptSubmit（开始）与 Stop（完成），自动捕获终端会话" }
    fn config_path(&self) -> PathBuf { resolve_home_dir().join(".claude").join("settings.json") }
    fn hook_events(&self) -> Vec<String> { vec!["UserPromptSubmit".into(), "Stop".into()] }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".claude").exists() || which_exists("claude")
    }
    fn is_installed(&self) -> bool {
        check_nested_matcher_installed(&self.config_path(), "UserPromptSubmit", "Stop")
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        install_nested_matcher_hooks(&self.config_path(), hook_bin, self.id(), "UserPromptSubmit", "Stop", false)
    }
    fn uninstall(&self) -> Result<String, String> {
        uninstall_nested_matcher_hooks(&self.config_path(), self.id(), "UserPromptSubmit", "Stop")
    }
}

/// 2. Cursor (~/.cursor/hooks.json)
pub struct CursorPlugin;
impl AgentPlugin for CursorPlugin {
    fn id(&self) -> &str { "cursor" }
    fn name(&self) -> &str { "Cursor" }
    fn description(&self) -> &str { "监听 beforeSubmitPrompt（开始）与 stop（完成），支持多项目窗口精准聚焦" }
    fn config_path(&self) -> PathBuf { resolve_home_dir().join(".cursor").join("hooks.json") }
    fn hook_events(&self) -> Vec<String> { vec!["beforeSubmitPrompt".into(), "stop".into()] }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".cursor").exists() || has_app_installed(&["Cursor.app"])
    }
    fn is_installed(&self) -> bool {
        check_nested_matcher_installed(&self.config_path(), "beforeSubmitPrompt", "stop")
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        install_flat_command_hooks(&self.config_path(), hook_bin, self.id(), "beforeSubmitPrompt", "stop", true, true)
    }
    fn uninstall(&self) -> Result<String, String> {
        uninstall_flat_command_hooks(&self.config_path(), self.id(), "beforeSubmitPrompt", "stop")
    }
}

/// 3. OpenAI Codex（Desktop App & CLI 双模支持：~/.codex/hooks.json + ~/.codex/config.toml notify）
pub struct CodexPlugin;
impl CodexPlugin {
    fn toml_path(&self) -> PathBuf {
        resolve_home_dir().join(".codex").join("config.toml")
    }
}
impl AgentPlugin for CodexPlugin {
    fn id(&self) -> &str { "codex" }
    fn name(&self) -> &str { "Codex (Desktop & CLI)" }
    fn description(&self) -> &str {
        "同时写入 ~/.codex/hooks.json（UserPromptSubmit/Stop）与 config.toml notify，支持 Codex 桌面版与 CLI（桌面版首次需在 Settings > Hooks 点 Trust）"
    }
    fn config_path(&self) -> PathBuf { resolve_home_dir().join(".codex").join("hooks.json") }
    fn hook_events(&self) -> Vec<String> {
        vec!["UserPromptSubmit".into(), "Stop".into(), "notify".into()]
    }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".codex").exists()
            || which_exists("codex")
            || has_app_installed(&["Codex.app", "ChatGPT.app"])
    }
    fn is_installed(&self) -> bool {
        let hooks_ok = check_nested_matcher_installed(
            &self.config_path(),
            "UserPromptSubmit",
            "Stop",
        );
        let notify_ok = fs::read_to_string(self.toml_path())
            .ok()
            .and_then(|t| t.parse::<toml_edit::DocumentMut>().ok())
            .and_then(|doc| doc.get("notify").map(|item| item.to_string().contains(HOOK_MARKER)))
            .unwrap_or(false);
        hooks_ok && notify_ok
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        // 1) 写入 Codex 官方 ~/.codex/hooks.json（UserPromptSubmit 开始 + Stop 完成，桌面版与 CLI 通用）
        let hooks_path = self.config_path();
        let mut root = read_json_or_empty(&hooks_path)?;
        let root_obj = root
            .as_object_mut()
            .ok_or_else(|| "hooks.json 根节点不是 JSON 对象".to_string())?;
        let hooks_obj = root_obj
            .entry("hooks")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .ok_or_else(|| "hooks 字段不是 JSON 对象".to_string())?;

        for (ev_key, ev_kind) in [("UserPromptSubmit", "start"), ("Stop", "end")] {
            let cmd = build_hook_cmd(hook_bin, self.id(), ev_kind, false);
            let arr = hooks_obj
                .entry(ev_key)
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .ok_or_else(|| format!("hooks.{} 不是数组", ev_key))?;
            arr.retain(|entry| !entry.to_string().contains(HOOK_MARKER));
            arr.push(json!({
                "hooks": [
                    {
                        "type": "command",
                        "command": cmd,
                        "timeout": 5
                    }
                ]
            }));
        }
        write_json_pretty(&hooks_path, &root)?;

        // 2) 同时无损写入 ~/.codex/config.toml notify 作为完成兜底（兼容旧版 CLI 及未点 Trust 前的完成事件）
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
        let _ = uninstall_nested_matcher_hooks(
            &self.config_path(),
            self.id(),
            "UserPromptSubmit",
            "Stop",
        );
        let toml_path = self.toml_path();
        if toml_path.exists() {
            let text = fs::read_to_string(&toml_path).map_err(|e| e.to_string())?;
            let mut doc = text
                .parse::<toml_edit::DocumentMut>()
                .map_err(|e| format!("解析 config.toml 失败: {}", e))?;
            if let Some(item) = doc.get("notify") {
                if item.to_string().contains(HOOK_MARKER) {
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
    fn description(&self) -> &str { "监听 BeforeAgent（开始）与 AfterAgent（完成）官方 Hook" }
    fn config_path(&self) -> PathBuf { resolve_home_dir().join(".gemini").join("settings.json") }
    fn hook_events(&self) -> Vec<String> { vec!["BeforeAgent".into(), "AfterAgent".into()] }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".gemini").exists() || which_exists("gemini")
    }
    fn is_installed(&self) -> bool {
        check_nested_matcher_installed(&self.config_path(), "BeforeAgent", "AfterAgent")
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        install_nested_matcher_hooks(&self.config_path(), hook_bin, self.id(), "BeforeAgent", "AfterAgent", true)
    }
    fn uninstall(&self) -> Result<String, String> {
        uninstall_nested_matcher_hooks(&self.config_path(), self.id(), "BeforeAgent", "AfterAgent")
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

/// 6. OpenCode (~/.config/opencode/plugins/dario-pet-hook.js)
pub struct OpenCodePlugin;
impl AgentPlugin for OpenCodePlugin {
    fn id(&self) -> &str { "opencode" }
    fn name(&self) -> &str { "OpenCode" }
    fn description(&self) -> &str { "以独立插件文件接入 session.status 与 session.idle，零改动原配置" }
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
    fn hook_events(&self) -> Vec<String> { vec!["session.status".into(), "session.idle".into()] }
    fn detect(&self) -> bool {
        resolve_home_dir().join(".config").join("opencode").exists() || which_exists("opencode")
    }
    fn is_installed(&self) -> bool {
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
import {{ spawn }} from "node:child_process";

const HOOK_BIN = "{bin}";

function notify(event, sessionId, cwd, title) {{
  try {{
    const args = ["--agent", "opencode", "--event", event];
    if (sessionId) args.push("--session", String(sessionId));
    if (cwd) args.push("--cwd", String(cwd));
    if (title) args.push("--title", String(title));
    const child = spawn(HOOK_BIN, args, {{ stdio: "ignore", detached: true, windowsHide: true }});
    child.unref();
  }} catch {{}}
}}

export const DarioPetHookPlugin = async ({{ directory }}) => ({{
  event: async ({{ event }}) => {{
    if (event.type === "session.status" && event.properties?.status?.type === "busy") {{
      notify("start", event.properties?.sessionID, directory, "");
    }} else if (event.type === "session.idle") {{
      notify("end", event.properties?.sessionID, directory, "");
    }}
  }},
}});
"#,
            bin = bin_str
        );
        fs::write(&path, js).map_err(|e| format!("写入 OpenCode 插件失败: {}", e))?;
        Ok(format!("已安装 OpenCode 插件到 {}", path.display()))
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
        "全局 ~/.dsh/cordis.patch.yml 挂载轻量 Cordis 插件（覆盖 dsh web / headless），触发专属大肥鱼女仆跪滑硬塞动画"
    }
    fn config_path(&self) -> PathBuf {
        resolve_home_dir().join(".dsh").join("cordis.patch.yml")
    }
    fn hook_events(&self) -> Vec<String> {
        vec!["agent/status (running → idle)".into(), "agent/inbox/inserted".into()]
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
        let script_ok = Self::script_path().exists();
        let patch_ok = fs::read_to_string(self.config_path())
            .map(|s| s.contains("dario-pet-hook") && s.contains("dsh-dario-hook.mjs"))
            .unwrap_or(false);
        script_ok && patch_ok
    }
    fn install(&self, _hook_bin: &Path) -> Result<String, String> {
        let script_path = Self::script_path();
        if let Some(parent) = script_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建 DSH 插件目录失败: {}", e))?;
        }
        let js = r#"/**
 * DarioPet ↔ DeepSeek Harness (dsh) 原生 Cordis 监听插件
 * 通过 ~/.dsh/cordis.patch.yml 挂载，一次配置同时覆盖 dsh web / dsh headless。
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
    console.log('[dario-pet-hook] mounted on dsh! hookUrl=', HOOK_URL);
  }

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
    if (!sid) return;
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
    if (!sid || !activeSessions.has(sid)) return;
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

/// 动态加载的用户自定义 JSON 插件适配器
pub struct DynamicCustomPlugin {
    manifest: CustomPluginManifest,
}

impl AgentPlugin for DynamicCustomPlugin {
    fn id(&self) -> &str { &self.manifest.id }
    fn name(&self) -> &str { &self.manifest.name }
    fn description(&self) -> &str { &self.manifest.description }
    fn source(&self) -> &str { "custom" }
    fn config_path(&self) -> PathBuf {
        resolve_home_dir().join(&self.manifest.config_relative_path)
    }
    fn hook_events(&self) -> Vec<String> {
        vec![self.manifest.start_event.clone(), self.manifest.end_event.clone()]
    }
    fn detect(&self) -> bool {
        let parent_exists = self
            .config_path()
            .parent()
            .map(|p| p.exists())
            .unwrap_or(false);
        let app_exists = self
            .manifest
            .detect_apps
            .iter()
            .any(|a| has_app_installed(&[a.as_str()]));
        parent_exists || app_exists
    }
    fn is_installed(&self) -> bool {
        check_nested_matcher_installed(
            &self.config_path(),
            &self.manifest.start_event,
            &self.manifest.end_event,
        )
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        if self.manifest.format == "flat_commands" {
            install_flat_command_hooks(
                &self.config_path(),
                hook_bin,
                self.id(),
                &self.manifest.start_event,
                &self.manifest.end_event,
                self.manifest.json_ack,
                true,
            )
        } else {
            install_nested_matcher_hooks(
                &self.config_path(),
                hook_bin,
                self.id(),
                &self.manifest.start_event,
                &self.manifest.end_event,
                self.manifest.json_ack,
            )
        }
    }
    fn uninstall(&self) -> Result<String, String> {
        uninstall_nested_matcher_hooks(
            &self.config_path(),
            self.id(),
            &self.manifest.start_event,
            &self.manifest.end_event,
        )
    }
}

#[cfg(not(windows))]
fn which_exists(cmd: &str) -> bool {
    std::process::Command::new("/usr/bin/which")
        .arg(cmd)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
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
    fn description(&self) -> &str { "监听 UserPromptSubmit / Stop（写入 ~/.workbuddy/settings.json，Windows 自动兼容 Git Bash 路径）" }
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
    fn hook_events(&self) -> Vec<String> { vec!["UserPromptSubmit".into(), "Stop".into()] }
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
        check_nested_matcher_installed(&self.config_path(), "UserPromptSubmit", "Stop")
    }
    fn install(&self, hook_bin: &Path) -> Result<String, String> {
        // WorkBuddy 在 Windows 上强制通过 Git Bash 执行 Hook，开启 bash_paths 将 \ 转为 /
        install_nested_matcher_hooks_ex(
            &self.config_path(),
            hook_bin,
            "workbuddy",
            "UserPromptSubmit",
            "Stop",
            false,
            true,
        )
    }
    fn uninstall(&self) -> Result<String, String> {
        uninstall_nested_matcher_hooks(&self.config_path(), "workbuddy", "UserPromptSubmit", "Stop")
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

        // 加载用户自定义插件目录 ~/.dario-pet/plugins/*.json
        let custom_dir = dario_custom_plugins_dir();
        if let Ok(entries) = fs::read_dir(custom_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.extension().and_then(|s| s.to_str()) == Some("json") {
                    if let Ok(raw) = fs::read_to_string(&p) {
                        if let Ok(manifest) = serde_json::from_str::<CustomPluginManifest>(&raw) {
                            if !plugins.iter().any(|existing| existing.id() == manifest.id) {
                                plugins.push(Box::new(DynamicCustomPlugin { manifest }));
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
            "claude-code" => serde_json::to_string_pretty(&json!({
                "hooks": {
                    "UserPromptSubmit": [{ "matcher": "", "hooks": [{ "type": "command", "command": format!("{} --agent claude-code --event start", bin) }] }],
                    "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": format!("{} --agent claude-code --event end", bin) }] }]
                }
            }))
            .unwrap(),
            "cursor" => serde_json::to_string_pretty(&json!({
                "version": 1,
                "hooks": {
                    "beforeSubmitPrompt": [{ "command": format!("{} --agent cursor --event start --json-ack", bin) }],
                    "stop": [{ "command": format!("{} --agent cursor --event end --json-ack", bin) }]
                }
            }))
            .unwrap(),
            "codex" => format!(
                "# 写入 ~/.codex/config.toml\nnotify = [\"{}\", \"--agent\", \"codex\", \"--event\", \"end\"]",
                hook_bin.display()
            ),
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
                let wb_bin = quote_bash_shell(hook_bin);
                serde_json::to_string_pretty(&json!({
                    "hooks": {
                        "UserPromptSubmit": [{ "matcher": "", "hooks": [{ "type": "command", "command": format!("{} --agent workbuddy --event start", wb_bin) }] }],
                        "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": format!("{} --agent workbuddy --event end", wb_bin) }] }]
                    }
                }))
                .unwrap()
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
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn all_builtin_and_custom_plugins_install_idempotent_and_uninstall_cleanly() {
        let _guard = ENV_LOCK.lock().unwrap();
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
