//! 统一 Agent 扩展契约（Unified Agent Contract v1）
//!
//! 将内置 Agent 与社区扩展包统一收束到 `~/.dario-pet/agents/<agent-id>/agent.json`：
//! - 第 1 层：内置 9 大 Agent 默认契约（含 DSH 大肥鱼投喂、WorkBuddy 专属骚话与深度链接等）
//! - 第 2 层：目录扩展包 `~/.dario-pet/agents/<id>/agent.json`（既可新建 Agent，也可局部覆写任意内置 Agent 的形象、配色、台词与跳转模板）
//! - 第 3 层：控制台 UI 覆写 `AppSettings.agent_overrides`（用户实时切换投喂角色或停用访客，优先级最高）

use crate::models::{
    agent_visual_meta, dario_agents_dir, AgentUserOverride, AgentVisualMeta, AppSettings,
};
use crate::skins::{is_safe_segment, mime_for_image_ext};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

const MAX_AGENT_ASSET_BYTES: u64 = 8 * 1024 * 1024;

fn default_schema_version() -> u32 {
    1
}
fn default_author() -> String {
    "Community".to_string()
}
fn default_feeder_preset() -> String {
    "none".to_string()
}
fn default_feeder_mode() -> String {
    "ram".to_string()
}
fn default_facing() -> String {
    "left".to_string()
}
fn default_scale_ratio() -> f64 {
    0.85
}
fn default_logo_scale_ratio() -> f64 {
    0.82
}
fn default_mouth_push_anchor() -> [f64; 2] {
    [0.14, 0.52]
}
fn default_logo_push_anchor() -> [f64; 2] {
    [0.14, 0.60]
}
fn default_ball_anchor() -> [f64; 2] {
    [0.08, 0.54]
}
fn default_head_box() -> [f64; 4] {
    [0.20, 0.04, 0.60, 0.34]
}
fn default_watch_offset() -> [f64; 2] {
    [108.0, 16.0]
}
fn default_bubble_bg() -> String {
    "#f0f9ff".to_string()
}
fn default_bubble_border() -> String {
    "#3b82f6".to_string()
}
fn default_bubble_text() -> String {
    "#1e3a8a".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFeederAlign {
    #[serde(default = "default_scale_ratio")]
    pub scale_ratio: f64,
    #[serde(default = "default_logo_scale_ratio")]
    pub logo_scale_ratio: f64,
    #[serde(default = "default_mouth_push_anchor")]
    pub mouth_push_anchor: [f64; 2],
    #[serde(default = "default_logo_push_anchor")]
    pub logo_push_anchor: [f64; 2],
    #[serde(default = "default_ball_anchor")]
    pub ball_anchor: [f64; 2],
    #[serde(default = "default_head_box")]
    pub head_box: [f64; 4],
    #[serde(default = "default_watch_offset")]
    pub watch_offset: [f64; 2],
}

impl Default for AgentFeederAlign {
    fn default() -> Self {
        Self {
            scale_ratio: default_scale_ratio(),
            logo_scale_ratio: default_logo_scale_ratio(),
            mouth_push_anchor: default_mouth_push_anchor(),
            logo_push_anchor: default_logo_push_anchor(),
            ball_anchor: default_ball_anchor(),
            head_box: default_head_box(),
            watch_offset: default_watch_offset(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFeederBubble {
    #[serde(default = "default_bubble_bg")]
    pub bg: String,
    #[serde(default = "default_bubble_border")]
    pub border: String,
    #[serde(default = "default_bubble_text")]
    pub text: String,
}

impl Default for AgentFeederBubble {
    fn default() -> Self {
        Self {
            bg: default_bubble_bg(),
            border: default_bubble_border(),
            text: default_bubble_text(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFeederSheet {
    pub file: String,
    #[serde(default)]
    pub url: Option<String>,
    pub cols: u32,
    pub rows: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFeederSprites {
    #[serde(default)]
    pub single: Option<String>,
    #[serde(default)]
    pub single_url: Option<String>,
    #[serde(default)]
    pub mouth_frames: Vec<String>,
    #[serde(default)]
    pub mouth_frame_urls: Vec<String>,
    #[serde(default)]
    pub logo_frames: Vec<String>,
    #[serde(default)]
    pub logo_frame_urls: Vec<String>,
    #[serde(default)]
    pub sheet: Option<AgentFeederSheet>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFeederLines {
    #[serde(default)]
    pub mouth_arrive: Vec<String>,
    #[serde(default)]
    pub mouth_done: Vec<String>,
    #[serde(default)]
    pub logo_arrive: Vec<String>,
    #[serde(default)]
    pub logo_done: Vec<String>,
    #[serde(default)]
    pub bandaid_arrive: Vec<String>,
    #[serde(default)]
    pub bandaid_done: Vec<String>,
    #[serde(default)]
    pub overload_arrive: Vec<String>,
    #[serde(default)]
    pub blowout_watch: Vec<String>,
    #[serde(default)]
    pub blowout_followup: Vec<String>,
    #[serde(default)]
    pub dario_mouth_pinned: Vec<String>,
    #[serde(default)]
    pub dario_mouth_stuffed: Vec<String>,
    #[serde(default)]
    pub dario_logo_pinned: Vec<String>,
    #[serde(default)]
    pub dario_logo_stuffed: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFeederConfig {
    /// `"none"` | `"dafeiyu"` | `"dafeilong"` | `"button-dragon"` | `"custom"`
    #[serde(default = "default_feeder_preset")]
    pub preset: String,
    /// 自定义贴图模式：`"ram"`（单图撞球）| `"sprite4"`（4 帧精绘）| `"sheet"`（精灵表）
    #[serde(default = "default_feeder_mode")]
    pub mode: String,
    /// 角色原图朝向：`"left"`（默认面向左侧达里奥）| `"right"`（引擎自动水平翻转及镜像锚点）
    #[serde(default = "default_facing")]
    pub facing: String,
    #[serde(default)]
    pub flip_x: bool,
    #[serde(default)]
    pub sprites: AgentFeederSprites,
    #[serde(default)]
    pub align: AgentFeederAlign,
    #[serde(default)]
    pub bubble: AgentFeederBubble,
    #[serde(default)]
    pub lines: AgentFeederLines,
}

impl Default for AgentFeederConfig {
    fn default() -> Self {
        Self {
            preset: default_feeder_preset(),
            mode: default_feeder_mode(),
            facing: default_facing(),
            flip_x: false,
            sprites: AgentFeederSprites::default(),
            align: AgentFeederAlign::default(),
            bubble: AgentFeederBubble::default(),
            lines: AgentFeederLines::default(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentQuipsConfig {
    #[serde(default)]
    pub start: Vec<String>,
    #[serde(default)]
    pub complete: Vec<String>,
    #[serde(default)]
    pub abnormal: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentFocusConfig {
    #[serde(default)]
    pub app_name: Option<String>,
    /// 自定义深度链接模板，支持 `{sessionId}` 占位符（例如 `myagent://chat/{sessionId}`）
    #[serde(default)]
    pub url_template: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartialVisualMeta {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub short: Option<String>,
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub emoji: Option<String>,
    #[serde(default)]
    pub hex: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentHookSpec {
    pub config_relative_path: String,
    /// `"nested_matchers"` | `"flat_commands"`
    #[serde(default = "default_nested_format")]
    pub format: String,
    /// 完整事件映射，如 `{"start": "UserPromptSubmit", "end": "Stop", "childstart": "SubagentStart", "childend": "SubagentStop"}`
    #[serde(default)]
    pub events: HashMap<String, String>,
    /// 兼容简写：仅写 startEvent / endEvent 时自动补齐到 events
    #[serde(default)]
    pub start_event: Option<String>,
    #[serde(default)]
    pub end_event: Option<String>,
    #[serde(default)]
    pub json_ack: bool,
    #[serde(default)]
    pub bash_paths: bool,
    #[serde(default)]
    pub detect_apps: Vec<String>,
}

fn default_nested_format() -> String {
    "nested_matchers".to_string()
}

impl AgentHookSpec {
    /// 规范化事件列表：返回 `(配置里的原生事件名, dario-hook --event 类型)`，按稳定顺序排列
    pub fn normalized_events(&self) -> Vec<(String, String)> {
        let mut out = Vec::new();
        let canonical_order = [
            "start",
            "end",
            "interrupt",
            "childstart",
            "childend",
            "failure",
        ];
        for kind in canonical_order {
            if let Some(ev_name) = self.events.get(kind) {
                let trimmed = ev_name.trim();
                if !trimmed.is_empty() {
                    out.push((trimmed.to_string(), kind.to_string()));
                }
            }
        }
        if out.is_empty() {
            if let Some(s) = self.start_event.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                out.push((s.to_string(), "start".to_string()));
            }
            if let Some(e) = self.end_event.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                out.push((e.to_string(), "end".to_string()));
            }
        }
        out
    }
}

/// 放置在 `~/.dario-pet/agents/<id>/agent.json` 的统一扩展包清单
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPackManifest {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub visual: Option<PartialVisualMeta>,
    #[serde(default)]
    pub hook: Option<AgentHookSpec>,
    #[serde(default)]
    pub focus: Option<AgentFocusConfig>,
    #[serde(default)]
    pub feeder: Option<AgentFeederConfig>,
    #[serde(default)]
    pub quips: Option<AgentQuipsConfig>,
}

/// 三层合并后的 Agent 运行时完整画像（供前端渲染引擎、控制中心与聚焦路由统一消费）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProfile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub author: String,
    /// `"builtin"` | `"override"` | `"custom"`
    pub source: String,
    /// `"builtin"` | `"directory"` | `"ui"`
    pub override_source: String,
    pub aliases: Vec<String>,
    pub visual: AgentVisualMeta,
    pub focus: AgentFocusConfig,
    pub feeder: AgentFeederConfig,
    pub quips: AgentQuipsConfig,
    pub has_custom_feeder: bool,
    pub dir_path: Option<String>,
}

pub fn builtin_agent_ids() -> &'static [&'static str] {
    &[
        "antigravity",
        "dsh",
        "workbuddy",
        "claude-code",
        "cursor",
        "codex",
        "gemini-cli",
        "windsurf",
        "opencode",
    ]
}

pub fn builtin_agent_profile(id: &str) -> AgentProfile {
    let visual = agent_visual_meta(id);
    let mut profile = AgentProfile {
        id: id.to_string(),
        name: visual.name.clone(),
        description: String::new(),
        author: "DarioPet".to_string(),
        source: "builtin".to_string(),
        override_source: "builtin".to_string(),
        aliases: Vec::new(),
        visual,
        focus: AgentFocusConfig::default(),
        feeder: AgentFeederConfig::default(),
        quips: AgentQuipsConfig::default(),
        has_custom_feeder: false,
        dir_path: None,
    };

    match id {
        "antigravity" => {
            profile.description = "原生全局 hooks.json 监听 PreInvocation（开始）与 Stop（完成）".into();
            profile.focus.app_name = Some("Antigravity".into());
        }
        "dsh" => {
            profile.name = "DeepSeek Harness (DSH)".into();
            profile.description = "全局 Cordis 插件监听 dsh web / headless，默认绑定大肥鱼女仆硬塞".into();
            profile.aliases = vec!["deepseek".into(), "deepseek-harness".into()];
            profile.focus.app_name = Some("DeepSeek Harness".into());
            profile.feeder.preset = "dafeiyu".into();
            profile.feeder.mode = "sprite4".into();
        }
        "workbuddy" => {
            profile.description = "腾讯职场 AI 工作台，支持主任务与子代理，深度链接直达会话".into();
            profile.aliases = vec!["codebuddy".into()];
            profile.focus.app_name = Some("WorkBuddy".into());
            profile.focus.url_template = Some("workbuddy://chat/{sessionId}".into());
            profile.quips.start = vec![
                "WorkBuddy 派新活啦！打工人和哥今天都别想下班 💼💧".into(),
                "企微远程发指令是吧？行，哥张嘴先帮你扛着 💼".into(),
                "WorkBuddy 的职场大单已吞下，正在肚子里疯狂写周报…".into(),
            ];
            profile.quips.complete = vec![
                "💼 WorkBuddy 交差啦！快按快捷键回去验收给老板画大饼 ✨".into(),
                "搞定！WorkBuddy 这单活已经顺产出来了，快接住 💼".into(),
            ];
        }
        "claude-code" => {
            profile.aliases = vec!["claude".into()];
            profile.description = "跟踪主任务、子代理、中断与 StopFailure".into();
        }
        "cursor" => {
            profile.description = "监听主任务与子代理，深度链接直达多项目窗口".into();
            profile.focus.app_name = Some("Cursor".into());
        }
        "codex" => {
            profile.name = "Codex (Desktop & CLI)".into();
            profile.aliases = vec!["codex-cli".into(), "chatgpt".into()];
            profile.description = "跟踪桌面版与 CLI 的主任务、子代理与中断，默认绑定大肥龙甩尾抽击".into();
            profile.focus.app_name = Some("Codex".into());
            profile.feeder.preset = "dafeilong".into();
            profile.feeder.mode = "sprite4".into();
        }
        "gemini-cli" => {
            profile.aliases = vec!["gemini".into()];
            profile.description = "监听 BeforeAgent / AfterAgent 官方 Hook".into();
        }
        "windsurf" => {
            profile.description = "监听 pre_user_prompt / post_cascade_response".into();
            profile.focus.app_name = Some("Windsurf".into());
        }
        "opencode" => {
            profile.description = "独立插件文件接入 session.status / session.idle".into();
            profile.focus.app_name = Some("OpenCode".into());
        }
        _ => {}
    }

    profile
}

pub fn ensure_agents_dir_with_readme() -> PathBuf {
    let dir = dario_agents_dir();
    let _ = fs::create_dir_all(&dir);
    let readme = dir.join("README.txt");
    if !readme.exists() {
        let doc = r#"DarioPet 统一 Agent 扩展目录 (~/.dario-pet/agents/)
===================================================

在这里放置任意子目录 `<agent-id>/agent.json`，即可：
1. 【局部覆写内置 Agent】：例如建一个 `cursor/agent.json`，只写 `feeder` 和 `quips`，
   就能给 Cursor 换上你自己的投喂角色和专属骚话，原有官方 Hook 保持不变！
2. 【零编译接入全新 Agent】：写全 `visual` + `hook` + `focus` + `feeder` + `quips`，
   打包整个目录即可分享给社区！

最小单图撞球示例 (~/.dario-pet/agents/cursor/agent.json)：
{
  "schemaVersion": 1,
  "id": "cursor",
  "author": "YourName",
  "feeder": {
    "preset": "custom",
    "mode": "ram",
    "facing": "left",
    "sprites": {
      "single": "avatar.png"
    },
    "align": {
      "scaleRatio": 0.85,
      "mouthPushAnchor": [0.14, 0.52],
      "logoPushAnchor": [0.14, 0.60],
      "ballAnchor": [0.08, 0.54],
      "headBox": [0.20, 0.04, 0.60, 0.34]
    },
    "lines": {
      "mouthArrive": ["……张嘴，Cursor 来塞活了。"],
      "mouthDone": ["……咽下去了，继续写代码。"]
    }
  }
}

提示：
- 支持图片格式：.png / .webp / .jpg / .jpeg（单文件 ≤ 8MB）
- 如果原图角色朝右，请设 `"facing": "right"`（引擎会自动镜像及翻转锚点）
- 改完后在控制中心点击「↻ 扫描」或「🎭 试播投喂」即可秒看对齐效果！
"#;
        let _ = fs::write(readme, doc);
    }
    dir
}

/// 扫描 `~/.dario-pet/agents/<dir>/agent.json` 全部扩展包清单
pub fn load_agent_pack_manifests() -> Vec<(PathBuf, AgentPackManifest)> {
    let dir = dario_agents_dir();
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let sub = entry.path();
        if !sub.is_dir() {
            continue;
        }
        let Some(folder_name) = sub.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !is_safe_segment(folder_name) {
            continue;
        }
        let manifest_path = sub.join("agent.json");
        let Ok(raw) = fs::read_to_string(&manifest_path) else {
            continue;
        };
        let Ok(mut manifest) = serde_json::from_str::<AgentPackManifest>(&raw) else {
            continue;
        };
        if manifest.id.trim().is_empty() {
            manifest.id = folder_name.to_string();
        }
        if !is_safe_segment(&manifest.id) {
            continue;
        }
        found.push((sub, manifest));
    }
    found.sort_by(|a, b| a.1.id.cmp(&b.1.id));
    found
}

fn asset_url_if_valid(port: u16, folder_name: &str, dir: &PathBuf, file_name: &str) -> Option<String> {
    if !is_safe_segment(folder_name) || !is_safe_segment(file_name) {
        return None;
    }
    mime_for_image_ext(file_name)?;
    let full = dir.join(file_name);
    let meta = fs::metadata(&full).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_AGENT_ASSET_BYTES {
        return None;
    }
    Some(format!(
        "http://127.0.0.1:{}/api/agents/{}/{}",
        port, folder_name, file_name
    ))
}

fn apply_pack_overlay(
    profile: &mut AgentProfile,
    pack_dir: &PathBuf,
    manifest: &AgentPackManifest,
    port: u16,
) {
    let folder_name = pack_dir
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&manifest.id);

    if let Some(ref name) = manifest.name {
        if !name.trim().is_empty() {
            profile.name = name.trim().to_string();
            profile.visual.name = profile.name.clone();
        }
    }
    if let Some(ref desc) = manifest.description {
        if !desc.trim().is_empty() {
            profile.description = desc.trim().to_string();
        }
    }
    if let Some(ref author) = manifest.author {
        if !author.trim().is_empty() {
            profile.author = author.trim().to_string();
        }
    }
    for alias in &manifest.aliases {
        let a = alias.trim().to_lowercase();
        if !a.is_empty() && !profile.aliases.contains(&a) {
            profile.aliases.push(a);
        }
    }
    if let Some(ref vis) = manifest.visual {
        if let Some(ref v) = vis.name {
            profile.visual.name = v.clone();
        }
        if let Some(ref v) = vis.short {
            profile.visual.short = v.clone();
        }
        if let Some(ref v) = vis.code {
            profile.visual.code = v.clone();
        }
        if let Some(ref v) = vis.emoji {
            profile.visual.emoji = v.clone();
        }
        if let Some(ref v) = vis.hex {
            profile.visual.hex = v.clone();
        }
    }
    if let Some(ref focus) = manifest.focus {
        if focus.app_name.is_some() {
            profile.focus.app_name = focus.app_name.clone();
        }
        if focus.url_template.is_some() {
            profile.focus.url_template = focus.url_template.clone();
        }
    }
    if let Some(ref quips) = manifest.quips {
        if !quips.start.is_empty() {
            profile.quips.start = quips.start.clone();
        }
        if !quips.complete.is_empty() {
            profile.quips.complete = quips.complete.clone();
        }
        if !quips.abnormal.is_empty() {
            profile.quips.abnormal = quips.abnormal.clone();
        }
    }
    if let Some(ref feeder) = manifest.feeder {
        let mut next = feeder.clone();
        // 解析相对贴图路径为受控本地 HTTP URL（自动防穿越与大小校验）
        if let Some(ref f) = feeder.sprites.single {
            next.sprites.single_url = asset_url_if_valid(port, folder_name, pack_dir, f);
        }
        next.sprites.mouth_frame_urls = feeder
            .sprites
            .mouth_frames
            .iter()
            .filter_map(|f| asset_url_if_valid(port, folder_name, pack_dir, f))
            .collect();
        next.sprites.logo_frame_urls = feeder
            .sprites
            .logo_frames
            .iter()
            .filter_map(|f| asset_url_if_valid(port, folder_name, pack_dir, f))
            .collect();
        if let Some(ref sh) = feeder.sprites.sheet {
            let mut sh_next = sh.clone();
            sh_next.url = asset_url_if_valid(port, folder_name, pack_dir, &sh.file);
            next.sprites.sheet = Some(sh_next);
        }

        let has_valid_assets = next.sprites.single_url.is_some()
            || !next.sprites.mouth_frame_urls.is_empty()
            || next
                .sprites
                .sheet
                .as_ref()
                .and_then(|s| s.url.as_ref())
                .is_some();

        profile.has_custom_feeder = has_valid_assets;
        // 如果声明了 custom 但贴图缺失/无效，安全降级为 none，绝不卡死任务流！
        if next.preset == "custom" && !has_valid_assets {
            next.preset = "none".into();
        }
        profile.feeder = next;
    }

    profile.dir_path = Some(pack_dir.to_string_lossy().to_string());
    if profile.source == "builtin" {
        profile.source = "override".into();
    }
    profile.override_source = "directory".into();
}

fn apply_ui_override(profile: &mut AgentProfile, ov: &AgentUserOverride) {
    if let Some(ref preset) = ov.feeder_preset {
        let p = preset.trim();
        match p {
            "none" | "dafeiyu" | "dafeilong" | "button-dragon" => {
                profile.feeder.preset = p.to_string();
                profile.override_source = "ui".into();
            }
            "custom" if profile.has_custom_feeder => {
                profile.feeder.preset = "custom".to_string();
                profile.override_source = "ui".into();
            }
            _ => {}
        }
    }
}

/// 三层合并生成全部 Agent 的运行时完整画像
pub fn resolve_agent_profiles(port: u16, settings: &AppSettings) -> Vec<AgentProfile> {
    let mut profiles: Vec<AgentProfile> = builtin_agent_ids()
        .iter()
        .map(|id| builtin_agent_profile(id))
        .collect();

    // 第 2 层：~/.dario-pet/agents/<id>/agent.json 目录扩展包（支持覆写内置 + 新增自定义）
    for (dir, manifest) in load_agent_pack_manifests() {
        if let Some(existing) = profiles.iter_mut().find(|p| p.id == manifest.id) {
            apply_pack_overlay(existing, &dir, &manifest, port);
        } else {
            let mut custom = builtin_agent_profile(&manifest.id);
            custom.source = "custom".into();
            custom.author = manifest.author.clone().unwrap_or_else(default_author);
            apply_pack_overlay(&mut custom, &dir, &manifest, port);
            profiles.push(custom);
        }
    }

    // 第 3 层：控制台 UI 覆写（AppSettings.agent_overrides）
    for profile in &mut profiles {
        if let Some(ov) = settings.agent_overrides.get(&profile.id) {
            apply_ui_override(profile, ov);
        }
    }

    profiles
}

/// 为自定义 Agent 或覆写包查找深度链接模板（供 focus.rs 调用）
pub fn lookup_custom_focus_url_template(agent_id: &str) -> Option<(Option<String>, String)> {
    let low = agent_id.trim().to_lowercase();
    for (_dir, manifest) in load_agent_pack_manifests() {
        let matched = manifest.id.eq_ignore_ascii_case(&low)
            || manifest.aliases.iter().any(|a| a.eq_ignore_ascii_case(&low));
        if matched {
            if let Some(focus) = manifest.focus {
                if let Some(tpl) = focus.url_template.filter(|s| !s.trim().is_empty()) {
                    return Some((focus.app_name, tpl));
                }
            }
        }
    }
    None
}

/// 为 queue / plugins 查找覆写或自定义的视觉元数据
pub fn resolve_effective_visual(agent_id: &str) -> AgentVisualMeta {
    let mut base = agent_visual_meta(agent_id);
    let low = agent_id.trim().to_lowercase();
    for (_dir, manifest) in load_agent_pack_manifests() {
        let matched = manifest.id.eq_ignore_ascii_case(&low)
            || manifest.aliases.iter().any(|a| a.eq_ignore_ascii_case(&low));
        if matched {
            if let Some(ref name) = manifest.name {
                if !name.trim().is_empty() {
                    base.name = name.trim().to_string();
                }
            }
            if let Some(ref vis) = manifest.visual {
                if let Some(ref v) = vis.name {
                    base.name = v.clone();
                }
                if let Some(ref v) = vis.short {
                    base.short = v.clone();
                }
                if let Some(ref v) = vis.code {
                    base.code = v.clone();
                }
                if let Some(ref v) = vis.emoji {
                    base.emoji = v.clone();
                }
                if let Some(ref v) = vis.hex {
                    base.hex = v.clone();
                }
            }
            break;
        }
    }
    base
}

/// 安全解析 `/api/agents/:agent_id/:file_name` 静态图片资源（防路径穿越 + MIME 白名单 + 大小上限）
pub fn resolve_agent_asset(agent_id: &str, file_name: &str) -> Option<(PathBuf, &'static str)> {
    if !is_safe_segment(agent_id) || !is_safe_segment(file_name) {
        return None;
    }
    let mime = mime_for_image_ext(file_name)?;
    let full = dario_agents_dir().join(agent_id).join(file_name);
    let meta = fs::metadata(&full).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_AGENT_ASSET_BYTES {
        return None;
    }
    Some((full, mime))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::TEST_HOME_ENV_LOCK;

    #[test]
    fn bdd_three_layer_merge_and_asset_security() {
        let _guard = TEST_HOME_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        std::env::set_var("DARIO_HOME_OVERRIDE", tmp.path());

        // Given: 一个覆写内置 cursor 的扩展包（带合法 PNG + 自定义台词）+ 一个全新 Agent kiro
        let cursor_dir = dario_agents_dir().join("cursor");
        fs::create_dir_all(&cursor_dir).unwrap();
        fs::write(cursor_dir.join("hakimi.png"), b"\x89PNG\r\n\x1a\nfake").unwrap();
        fs::write(
            cursor_dir.join("agent.json"),
            r##"{
              "schemaVersion": 1,
              "id": "cursor",
              "author": "Tester",
              "visual": { "hex": "#ff00aa" },
              "feeder": {
                "preset": "custom",
                "mode": "ram",
                "facing": "right",
                "sprites": { "single": "hakimi.png" },
                "lines": { "mouthArrive": ["哈基米来啦"] }
              },
              "quips": { "start": ["Cursor 专属骚话"] }
            }"##,
        )
        .unwrap();

        let kiro_dir = dario_agents_dir().join("kiro");
        fs::create_dir_all(&kiro_dir).unwrap();
        fs::write(
            kiro_dir.join("agent.json"),
            r##"{
              "schemaVersion": 1,
              "id": "kiro",
              "name": "Kiro IDE",
              "visual": { "code": "KR", "short": "Kiro", "emoji": "🟣", "hex": "#7c3aed" },
              "focus": { "appName": "Kiro", "urlTemplate": "kiro://session/{sessionId}" },
              "feeder": {
                "preset": "custom",
                "mode": "ram",
                "sprites": { "single": "missing.png" }
              }
            }"##,
        )
        .unwrap();

        // When: 默认设置解析三层画像
        let mut settings = AppSettings::default();
        let profiles = resolve_agent_profiles(47821, &settings);

        // Then 1: DSH 内置默认大肥鱼；Codex 内置默认大肥龙（白龙）；WorkBuddy 内置专属骚话与深度链接模板
        let dsh = profiles.iter().find(|p| p.id == "dsh").unwrap();
        assert_eq!(dsh.feeder.preset, "dafeiyu");
        let codex = profiles.iter().find(|p| p.id == "codex").unwrap();
        assert_eq!(codex.feeder.preset, "dafeilong");
        assert!(codex.aliases.contains(&"chatgpt".to_string()));
        let wb = profiles.iter().find(|p| p.id == "workbuddy").unwrap();
        assert!(!wb.quips.start.is_empty());
        assert_eq!(wb.focus.url_template.as_deref(), Some("workbuddy://chat/{sessionId}"));

        // Then 2: Cursor 成功被目录扩展包覆写，贴图 URL 合法
        let cur = profiles.iter().find(|p| p.id == "cursor").unwrap();
        assert_eq!(cur.source, "override");
        assert_eq!(cur.override_source, "directory");
        assert_eq!(cur.visual.hex, "#ff00aa");
        assert_eq!(cur.feeder.preset, "custom");
        assert!(cur.has_custom_feeder);
        assert_eq!(
            cur.feeder.sprites.single_url.as_deref(),
            Some("http://127.0.0.1:47821/api/agents/cursor/hakimi.png")
        );
        assert_eq!(cur.quips.start, vec!["Cursor 专属骚话"]);

        // Then 3: Kiro 贴图缺失时静默降级为 none，绝不卡死队列；深度链接模板可读
        let kiro = profiles.iter().find(|p| p.id == "kiro").unwrap();
        assert_eq!(kiro.source, "custom");
        assert!(!kiro.has_custom_feeder);
        assert_eq!(kiro.feeder.preset, "none");
        assert_eq!(
            lookup_custom_focus_url_template("kiro"),
            Some((Some("Kiro".into()), "kiro://session/{sessionId}".into()))
        );

        // Then 4: UI 覆写优先级高于目录覆写与内置默认（例如把 dsh 改为 none，把 cursor 改为 dafeiyu）
        settings.agent_overrides.insert(
            "dsh".into(),
            AgentUserOverride {
                feeder_preset: Some("none".into()),
            },
        );
        settings.agent_overrides.insert(
            "cursor".into(),
            AgentUserOverride {
                feeder_preset: Some("dafeiyu".into()),
            },
        );
        let overridden = resolve_agent_profiles(47821, &settings);
        assert_eq!(overridden.iter().find(|p| p.id == "dsh").unwrap().feeder.preset, "none");
        assert_eq!(overridden.iter().find(|p| p.id == "cursor").unwrap().feeder.preset, "dafeiyu");
        assert_eq!(overridden.iter().find(|p| p.id == "cursor").unwrap().override_source, "ui");

        // Then 5: 静态资源路由安全边界：允许合法 PNG，拦截路径穿越与非图片后缀
        assert!(resolve_agent_asset("cursor", "hakimi.png").is_some());
        assert!(resolve_agent_asset("cursor", "../secret.png").is_none());
        assert!(resolve_agent_asset("..", "hakimi.png").is_none());
        assert!(resolve_agent_asset("cursor", "agent.json").is_none());

        std::env::remove_var("DARIO_HOME_OVERRIDE");
    }
}
