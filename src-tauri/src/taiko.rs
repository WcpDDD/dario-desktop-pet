use crate::models::dario_data_dir;
use crate::skins::is_safe_segment;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

/// 本地 `~/.dario-pet/taiko/` 自定义太鼓曲目描述（支持 `.tja + 音频` 曲包与任意单独音频文件）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaikoSongDescriptor {
    pub id: String,
    pub title: String,
    pub subtitle: String,
    pub bpm: Option<f64>,
    /// `"tja"` | `"audio"`
    pub source: String,
    pub audio_url: String,
    pub tja_url: Option<String>,
    pub folder: String,
    pub file_name: String,
}

pub fn taiko_dir() -> PathBuf {
    dario_data_dir().join("taiko")
}

pub fn mime_for_taiko_ext(file_name: &str) -> Option<&'static str> {
    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".mp3") {
        Some("audio/mpeg")
    } else if lower.ends_with(".wav") {
        Some("audio/wav")
    } else if lower.ends_with(".ogg") {
        Some("audio/ogg")
    } else if lower.ends_with(".m4a") || lower.ends_with(".mp4") {
        Some("audio/mp4")
    } else if lower.ends_with(".flac") {
        Some("audio/flac")
    } else if lower.ends_with(".tja") {
        Some("text/plain; charset=utf-8")
    } else {
        None
    }
}

fn is_audio_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".mp3")
        || lower.ends_with(".wav")
        || lower.ends_with(".ogg")
        || lower.ends_with(".m4a")
        || lower.ends_with(".flac")
}

fn encode_uri_seg(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

fn parse_tja_header(raw: &str) -> (Option<String>, Option<String>, Option<f64>, Option<String>) {
    let mut title = None;
    let mut subtitle = None;
    let mut bpm = None;
    let mut wave = None;
    for line in raw.lines().take(60) {
        let trimmed = line.trim().trim_start_matches('\u{feff}');
        if let Some(rest) = trimmed.strip_prefix("TITLE:") {
            let v = rest.trim();
            if !v.is_empty() && title.is_none() {
                title = Some(v.to_string());
            }
        } else if let Some(rest) = trimmed.strip_prefix("SUBTITLE:") {
            let v = rest.trim().trim_start_matches("--").trim_start_matches("++").trim();
            if !v.is_empty() && subtitle.is_none() {
                subtitle = Some(v.to_string());
            }
        } else if let Some(rest) = trimmed.strip_prefix("BPM:") {
            if bpm.is_none() {
                bpm = rest.trim().parse::<f64>().ok();
            }
        } else if let Some(rest) = trimmed.strip_prefix("WAVE:") {
            let v = rest.trim();
            if !v.is_empty() && wave.is_none() {
                wave = Some(v.to_string());
            }
        }
    }
    (title, subtitle, bpm, wave)
}

fn scan_folder(dir: &Path, folder_key: &str, port: u16, out: &mut Vec<TaikoSongDescriptor>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<String> = entries
        .flatten()
        .filter(|e| e.path().is_file())
        .filter_map(|e| e.file_name().to_str().map(str::to_string))
        .filter(|name| is_safe_segment(name))
        .collect();
    files.sort();

    let mut claimed_audio: HashSet<String> = HashSet::new();
    let enc_folder = encode_uri_seg(folder_key);

    // 1. 优先识别 .tja 专业谱面
    for name in &files {
        if !name.to_ascii_lowercase().ends_with(".tja") {
            continue;
        }
        let full = dir.join(name);
        let raw = fs::read(&full)
            .map(|b| String::from_utf8_lossy(&b).to_string())
            .unwrap_or_default();
        let (title_opt, sub_opt, bpm, wave_opt) = parse_tja_header(&raw);
        let audio_name = wave_opt
            .filter(|w| is_safe_segment(w) && dir.join(w).is_file())
            .or_else(|| {
                let stem = Path::new(name).file_stem()?.to_str()?;
                files
                    .iter()
                    .find(|f| {
                        is_audio_file(f)
                            && Path::new(f)
                                .file_stem()
                                .and_then(|s| s.to_str())
                                .map(|s| s.eq_ignore_ascii_case(stem))
                                .unwrap_or(false)
                    })
                    .cloned()
            })
            .or_else(|| files.iter().find(|f| is_audio_file(f)).cloned());

        let Some(audio_file) = audio_name else {
            continue;
        };
        claimed_audio.insert(audio_file.to_ascii_lowercase());

        let stem = Path::new(name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(name);
        out.push(TaikoSongDescriptor {
            id: format!("tja:{}:{}", folder_key, name),
            title: title_opt.unwrap_or_else(|| stem.to_string()),
            subtitle: sub_opt.unwrap_or_else(|| "自定义 .tja 谱面".into()),
            bpm,
            source: "tja".into(),
            audio_url: format!(
                "http://127.0.0.1:{}/api/taiko/{}/{}",
                port,
                enc_folder,
                encode_uri_seg(&audio_file)
            ),
            tja_url: Some(format!(
                "http://127.0.0.1:{}/api/taiko/{}/{}",
                port,
                enc_folder,
                encode_uri_seg(name)
            )),
            folder: folder_key.to_string(),
            file_name: name.clone(),
        });
    }

    // 2. 其余独立音频文件直接支持客户端自动打谱！
    for name in &files {
        if !is_audio_file(name) || claimed_audio.contains(&name.to_ascii_lowercase()) {
            continue;
        }
        let stem = Path::new(name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(name);
        out.push(TaikoSongDescriptor {
            id: format!("audio:{}:{}", folder_key, name),
            title: stem.to_string(),
            subtitle: "本地音频 · 自动生成鼓点".into(),
            bpm: None,
            source: "audio".into(),
            audio_url: format!(
                "http://127.0.0.1:{}/api/taiko/{}/{}",
                port,
                enc_folder,
                encode_uri_seg(name)
            ),
            tja_url: None,
            folder: folder_key.to_string(),
            file_name: name.clone(),
        });
    }
}

pub fn list_taiko_songs_in(root: &Path, port: u16) -> Vec<TaikoSongDescriptor> {
    let mut out = Vec::new();
    if !root.is_dir() {
        return out;
    }
    // 根目录直接投放的文件（使用特殊保留段 `_root`）
    scan_folder(root, "_root", port, &mut out);

    // 扫描一层子目录（每个子目录可放一个 `.tja + 音频` 曲包）
    if let Ok(entries) = fs::read_dir(root) {
        let mut subdirs: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        subdirs.sort();
        for dir in subdirs {
            if let Some(name) = dir.file_name().and_then(|n| n.to_str()) {
                if name != "_root" && is_safe_segment(name) {
                    scan_folder(&dir, name, port, &mut out);
                }
            }
        }
    }
    out
}

pub fn list_taiko_songs(port: u16) -> Vec<TaikoSongDescriptor> {
    list_taiko_songs_in(&taiko_dir(), port)
}

pub fn resolve_taiko_asset(folder: &str, file_name: &str) -> Option<(PathBuf, &'static str)> {
    if !is_safe_segment(file_name) {
        return None;
    }
    let mime = mime_for_taiko_ext(file_name)?;
    let root = taiko_dir();
    let base = if folder == "_root" {
        root
    } else {
        if !is_safe_segment(folder) {
            return None;
        }
        root.join(folder)
    };
    let full = base.join(file_name);
    if !full.is_file() {
        return None;
    }
    Some((full, mime))
}

pub fn ensure_taiko_dir_with_readme() -> PathBuf {
    let dir = taiko_dir();
    let _ = fs::create_dir_all(&dir);
    let readme = dir.join("README.txt");
    if !readme.exists() {
        let content = r#"DarioPet 达里奥太鼓达人 · 自定义曲库目录 (~/.dario-pet/taiko/)
================================================================

支持两种零门槛导入方式（放进来后在太鼓模式点刷新即可识别）：

方式 1：随便扔任意本地音频文件（自动分析鼓点生成谱面！）
  直接把 .mp3 / .wav / .ogg / .m4a / .flac 放到本目录即可，
  客户端会在 1 秒内按低频(咚)与高频(咔)自动生成可玩太鼓谱，还支持导出为 .tja！

方式 2：放入社区现成专业太鼓谱面（.tja + 音频）
  新建一个子文件夹（如 `千本樱/`），把 `.tja` 和对应的 `.ogg/.mp3` 放进去，
  即可直接按原谱游玩（支持 1咚/2咔/3大咚/4大咔/5连打/7气球/#GOGOSTART）！
"#;
        let _ = fs::write(&readme, content);
    }
    dir
}

pub fn save_taiko_tja(file_name: &str, content: &str) -> Result<PathBuf, String> {
    let clean = file_name.trim();
    let has_win_illegal = clean
        .chars()
        .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'));
    if !is_safe_segment(clean) || has_win_illegal || !clean.to_ascii_lowercase().ends_with(".tja") {
        return Err("非法 .tja 文件名".into());
    }
    let dir = ensure_taiko_dir_with_readme();
    let full = dir.join(clean);
    fs::write(&full, content).map_err(|e| format!("写入 .tja 失败: {}", e))?;
    Ok(full)
}

/// 安全读取用户通过原生拖拽导入的本地音频或 .tja 文件（解决 Tauri v2 Windows WebView2 拦截 HTML5 drop 的问题）
pub fn read_local_taiko_file(path: &Path) -> Result<Vec<u8>, String> {
    const MAX_BYTES: u64 = 64 * 1024 * 1024;
    if !path.is_file() {
        return Err("文件不存在或不是常规文件".into());
    }
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "无法解析文件名".to_string())?;
    if mime_for_taiko_ext(file_name).is_none() {
        return Err("仅支持拖入 MP3 / WAV / OGG / M4A / FLAC / TJA 文件".into());
    }
    let meta = fs::metadata(path).map_err(|e| format!("读取文件信息失败: {}", e))?;
    if meta.len() > MAX_BYTES {
        return Err("文件体积超过 64MB 上限".into());
    }
    fs::read(path).map_err(|e| format!("读取音频文件失败: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn discovers_tja_and_standalone_audio_and_blocks_traversal() {
        let tmp = tempdir().unwrap();
        let pack = tmp.path().join("mambo_pack");
        fs::create_dir_all(&pack).unwrap();
        fs::write(pack.join("song.mp3"), b"ID3fake").unwrap();
        fs::write(
            pack.join("chart.tja"),
            "TITLE:曼波祭典\nBPM:142\nWAVE:song.mp3\n#START\n1212,\n#END\n",
        )
        .unwrap();
        fs::write(tmp.path().join("hakimi.wav"), b"RIFFfake").unwrap();

        let songs = list_taiko_songs_in(tmp.path(), 47821);
        assert_eq!(songs.len(), 2);
        assert!(songs.iter().any(|s| s.source == "tja" && s.title == "曼波祭典" && s.bpm == Some(142.0)));
        assert!(songs.iter().any(|s| s.source == "audio" && s.title == "hakimi"));
        assert!(resolve_taiko_asset("../etc", "passwd").is_none());
        assert!(resolve_taiko_asset("_root", "../secret.mp3").is_none());

        // 验证拖拽导入本地音频校验 + Windows 非法文件名拦截
        assert!(read_local_taiko_file(&pack.join("song.mp3")).is_ok());
        assert!(read_local_taiko_file(&pack.join("chart.tja")).is_ok());
        fs::write(tmp.path().join("bad.exe"), b"MZ").unwrap();
        assert!(read_local_taiko_file(&tmp.path().join("bad.exe")).is_err());
        assert!(save_taiko_tja("bad:name?.tja", "").is_err());
    }
}
