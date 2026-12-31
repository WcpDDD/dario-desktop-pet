use crate::models::dario_data_dir;
use chrono::{Local, TimeZone};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

/// 永久段位（Axis A）经验阈值：Lv.1 → Lv.6，单调递增、永不掉级
pub const LEVEL_THRESHOLDS: [f64; 6] = [0.0, 12.0, 40.0, 110.0, 260.0, 550.0];

pub const MIN_TEMP: f64 = 10.0;
pub const MAX_TEMP: f64 = 100.0;
pub const DEFAULT_TEMP: f64 = 58.0;
pub const COOLING_GRACE_HOURS: f64 = 4.0;
pub const COOLING_DEG_PER_HOUR: f64 = 1.8;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GrowthConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub preview_level: Option<u8>,
    #[serde(default)]
    pub preview_temp: Option<f64>,
    #[serde(default = "default_true")]
    pub show_lanyard: bool,
    #[serde(default = "default_true")]
    pub show_glasses_fx: bool,
    #[serde(default = "default_true")]
    pub show_halo: bool,
}

fn default_true() -> bool {
    true
}

impl Default for GrowthConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            preview_level: None,
            preview_temp: None,
            show_lanyard: true,
            show_glasses_fx: true,
            show_halo: true,
        }
    }
}

impl GrowthConfig {
    pub fn normalize(&mut self) {
        if let Some(lv) = self.preview_level {
            if lv == 0 {
                self.preview_level = None;
            } else {
                self.preview_level = Some(lv.clamp(1, 6));
            }
        }
        if let Some(t) = self.preview_temp {
            if !t.is_finite() || t < 0.0 {
                self.preview_temp = None;
            } else {
                self.preview_temp = Some(t.clamp(0.0, 100.0));
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrowthRecord {
    pub xp: f64,
    pub level: u8,
    pub temperature: f64,
    pub last_active_ms: i64,
    pub today_date: String,
    pub today_tasks: u32,
    pub active_days: u32,
    pub total_tasks: u64,
    pub blowouts_survived: u64,
    pub subagents_herded: u64,
    pub rate_limits_hit: u64,
    pub stamps: Vec<String>,
    #[serde(default)]
    pub config: GrowthConfig,
}

impl Default for GrowthRecord {
    fn default() -> Self {
        let now_ms = chrono::Utc::now().timestamp_millis();
        Self {
            xp: 0.0,
            level: 1,
            temperature: DEFAULT_TEMP,
            last_active_ms: now_ms,
            today_date: local_date_string(now_ms),
            today_tasks: 0,
            active_days: 1,
            total_tasks: 0,
            blowouts_survived: 0,
            subagents_herded: 0,
            rate_limits_hit: 0,
            stamps: vec!["403 免疫新手".to_string()],
            config: GrowthConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrowthSnapshot {
    pub level: u8,
    pub effective_level: u8,
    pub xp: f64,
    pub next_level_xp: Option<f64>,
    pub progress_pct: f64,
    pub temperature: f64,
    pub effective_temp: f64,
    pub temp_state: String,
    pub re_warmed: bool,
    pub leveled_up: bool,
    pub today_tasks: u32,
    pub total_tasks: u64,
    pub active_days: u32,
    pub blowouts_survived: u64,
    pub subagents_herded: u64,
    pub rate_limits_hit: u64,
    pub stamps: Vec<String>,
    pub config: GrowthConfig,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GrowthActionPayload {
    /// "config" | "simulate_task" | "simulate_idle" | "blowout" | "reset"
    pub action: String,
    pub config: Option<GrowthConfig>,
    pub duration_secs: Option<f64>,
    pub count: Option<u32>,
    pub idle_hours: Option<f64>,
    pub end_reason: Option<String>,
}

pub fn level_for_xp(xp: f64) -> u8 {
    let mut lv: u8 = 1;
    for (idx, &threshold) in LEVEL_THRESHOLDS.iter().enumerate() {
        if xp + 1e-9 >= threshold {
            lv = (idx + 1) as u8;
        }
    }
    lv.clamp(1, 6)
}

pub fn duration_multiplier(duration_secs: f64) -> f64 {
    let d = if duration_secs.is_finite() {
        duration_secs.max(0.0)
    } else {
        0.0
    };
    if d < 10.0 {
        0.35
    } else if d <= 60.0 {
        0.75
    } else if d <= 300.0 {
        1.15
    } else {
        1.50
    }
}

pub fn daily_efficiency(today_tasks_before: u32) -> f64 {
    if today_tasks_before < 15 {
        1.0
    } else if today_tasks_before < 40 {
        0.6
    } else {
        0.3
    }
}

pub fn temp_state_label(temp: f64) -> &'static str {
    if temp <= 30.0 {
        "frost"
    } else if temp >= 75.0 {
        "hot"
    } else {
        "steady"
    }
}

fn local_date_string(ts_ms: i64) -> String {
    Local
        .timestamp_millis_opt(ts_ms)
        .single()
        .unwrap_or_else(Local::now)
        .format("%Y-%m-%d")
        .to_string()
}

fn local_hour(ts_ms: i64) -> u32 {
    use chrono::Timelike;
    Local
        .timestamp_millis_opt(ts_ms)
        .single()
        .unwrap_or_else(Local::now)
        .hour()
}

fn growth_file_path() -> PathBuf {
    dario_data_dir().join("growth.json")
}

pub struct GrowthManager {
    record: GrowthRecord,
}

impl GrowthManager {
    pub fn load() -> Self {
        let path = growth_file_path();
        let mut record = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<GrowthRecord>(&raw).ok())
            .unwrap_or_default();
        record.level = level_for_xp(record.xp).max(record.level).clamp(1, 6);
        record.temperature = record.temperature.clamp(MIN_TEMP, MAX_TEMP);
        record.config.normalize();
        let mut mgr = Self { record };
        mgr.ensure_tier_stamps();
        mgr
    }

    pub fn new_in_memory() -> Self {
        Self {
            record: GrowthRecord::default(),
        }
    }

    pub fn save(&self) {
        let path = growth_file_path();
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(&self.record) {
            let tmp = path.with_extension("json.tmp");
            if fs::write(&tmp, &json).is_ok() {
                if fs::rename(&tmp, &path).is_err() {
                    let _ = fs::write(&path, &json);
                    let _ = fs::remove_file(&tmp);
                }
            } else {
                let _ = fs::write(&path, &json);
            }
        }
    }

    fn add_stamp(&mut self, stamp: &str) {
        if !self.record.stamps.iter().any(|s| s == stamp) {
            self.record.stamps.push(stamp.to_string());
        }
    }

    fn ensure_tier_stamps(&mut self) {
        self.add_stamp("403 免疫新手");
        if self.record.level >= 2 {
            self.add_stamp("5h 计时器囚徒");
        }
        if self.record.level >= 3 {
            self.add_stamp("赛博老茧认证");
        }
        if self.record.level >= 4 {
            self.add_stamp("反蒸馏安全官");
        }
        if self.record.level >= 5 {
            self.add_stamp("200刀算力包工头");
        }
        if self.record.level >= 6 {
            self.add_stamp("闭源教皇 · 403");
        }
    }

    fn roll_day_if_needed(&mut self, now_ms: i64) {
        let day = local_date_string(now_ms);
        if self.record.today_date != day {
            self.record.today_date = day;
            self.record.today_tasks = 0;
            self.record.active_days = self.record.active_days.saturating_add(1);
        }
    }

    /// 计算离线自然冷却后的 Axis B 温度（纯冷却，绝不影响 Axis A 永久段位与 XP）
    pub fn apply_idle_cooling_at(&mut self, now_ms: i64) {
        let elapsed_ms = (now_ms - self.record.last_active_ms).max(0);
        let elapsed_hours = elapsed_ms as f64 / 3_600_000.0;
        if elapsed_hours > COOLING_GRACE_HOURS {
            let cool_hours = elapsed_hours - COOLING_GRACE_HOURS;
            let drop = cool_hours * COOLING_DEG_PER_HOUR;
            self.record.temperature = (self.record.temperature - drop).clamp(MIN_TEMP, MAX_TEMP);
            self.record.last_active_ms = now_ms;
        }
    }

    pub fn snapshot_at(&self, now_ms: i64) -> GrowthSnapshot {
        self.build_snapshot(now_ms, false, false)
    }

    pub fn snapshot(&self) -> GrowthSnapshot {
        self.snapshot_at(chrono::Utc::now().timestamp_millis())
    }

    fn build_snapshot(&self, now_ms: i64, re_warmed: bool, leveled_up: bool) -> GrowthSnapshot {
        // 只读推算实时温度（不修改 last_active_ms）
        let elapsed_hours = ((now_ms - self.record.last_active_ms).max(0) as f64) / 3_600_000.0;
        let live_temp = if elapsed_hours > COOLING_GRACE_HOURS {
            (self.record.temperature - (elapsed_hours - COOLING_GRACE_HOURS) * COOLING_DEG_PER_HOUR)
                .clamp(MIN_TEMP, MAX_TEMP)
        } else {
            self.record.temperature.clamp(MIN_TEMP, MAX_TEMP)
        };

        let level = self.record.level.clamp(1, 6);
        let effective_level = self.record.config.preview_level.unwrap_or(level).clamp(1, 6);
        let effective_temp = self
            .record
            .config
            .preview_temp
            .unwrap_or(live_temp)
            .clamp(0.0, 100.0);

        let cur_floor = LEVEL_THRESHOLDS[(level - 1) as usize];
        let next_level_xp = if level < 6 {
            Some(LEVEL_THRESHOLDS[level as usize])
        } else {
            None
        };
        let progress_pct = match next_level_xp {
            Some(next) if next > cur_floor => {
                (((self.record.xp - cur_floor) / (next - cur_floor)) * 100.0).clamp(0.0, 100.0)
            }
            _ => 100.0,
        };

        GrowthSnapshot {
            level,
            effective_level,
            xp: (self.record.xp * 100.0).round() / 100.0,
            next_level_xp,
            progress_pct: (progress_pct * 10.0).round() / 10.0,
            temperature: (live_temp * 10.0).round() / 10.0,
            effective_temp: (effective_temp * 10.0).round() / 10.0,
            temp_state: temp_state_label(effective_temp).to_string(),
            re_warmed,
            leveled_up,
            today_tasks: self.record.today_tasks,
            total_tasks: self.record.total_tasks,
            active_days: self.record.active_days,
            blowouts_survived: self.record.blowouts_survived,
            subagents_herded: self.record.subagents_herded,
            rate_limits_hit: self.record.rate_limits_hit,
            stamps: self.record.stamps.clone(),
            config: self.record.config.clone(),
        }
    }

    pub fn record_task_start(&mut self, now_ms: i64) -> GrowthSnapshot {
        self.apply_idle_cooling_at(now_ms);
        self.roll_day_if_needed(now_ms);
        let was_frost = self.record.temperature <= 30.0;
        let boost = if was_frost { 26.0 } else { 4.0 };
        self.record.temperature = (self.record.temperature + boost).clamp(MIN_TEMP, MAX_TEMP);
        self.record.last_active_ms = now_ms;
        self.save();
        self.build_snapshot(now_ms, was_frost, false)
    }

    pub fn record_subagent_end(&mut self, now_ms: i64) -> GrowthSnapshot {
        self.apply_idle_cooling_at(now_ms);
        self.roll_day_if_needed(now_ms);
        let prev_lv = self.record.level;
        let eff = daily_efficiency(self.record.today_tasks);
        self.record.subagents_herded = self.record.subagents_herded.saturating_add(1);
        self.record.xp += 0.35 * eff;
        self.record.level = level_for_xp(self.record.xp).max(prev_lv);
        self.record.temperature = (self.record.temperature + 2.5).clamp(MIN_TEMP, MAX_TEMP);
        self.record.last_active_ms = now_ms;
        if self.record.subagents_herded >= 5 {
            self.add_stamp("多代理监工");
        }
        self.ensure_tier_stamps();
        self.save();
        self.build_snapshot(now_ms, false, self.record.level > prev_lv)
    }

    pub fn record_task_complete(
        &mut self,
        duration_secs: f64,
        end_reason: Option<&str>,
        now_ms: i64,
    ) -> GrowthSnapshot {
        self.apply_idle_cooling_at(now_ms);
        self.roll_day_if_needed(now_ms);
        let prev_lv = self.record.level;
        let was_frost = self.record.temperature <= 30.0;

        let s = duration_multiplier(duration_secs);
        let e = daily_efficiency(self.record.today_tasks);
        let gain = 1.5 * s * e;

        self.record.xp += gain;
        self.record.level = level_for_xp(self.record.xp).max(prev_lv);
        self.record.today_tasks = self.record.today_tasks.saturating_add(1);
        self.record.total_tasks = self.record.total_tasks.saturating_add(1);

        let temp_gain = if was_frost { 28.0 } else { 6.0 };
        self.record.temperature = (self.record.temperature + temp_gain).clamp(MIN_TEMP, MAX_TEMP);
        self.record.last_active_ms = now_ms;

        if let Some(reason) = end_reason {
            if reason == "rate_limit" || reason == "account_hold" {
                self.record.rate_limits_hit = self.record.rate_limits_hit.saturating_add(1);
                self.add_stamp("限额受害者");
            }
        }
        let hour = local_hour(now_ms);
        if hour >= 23 || hour < 5 {
            self.add_stamp("深夜肝帝");
        }
        self.ensure_tier_stamps();
        self.save();
        self.build_snapshot(now_ms, was_frost, self.record.level > prev_lv)
    }

    pub fn record_blowout_survived(&mut self, now_ms: i64) -> GrowthSnapshot {
        self.apply_idle_cooling_at(now_ms);
        self.roll_day_if_needed(now_ms);
        let prev_lv = self.record.level;
        self.record.blowouts_survived = self.record.blowouts_survived.saturating_add(1);
        self.record.xp += 2.0;
        self.record.level = level_for_xp(self.record.xp).max(prev_lv);
        self.record.temperature = (self.record.temperature + 12.0).clamp(MIN_TEMP, MAX_TEMP);
        self.record.last_active_ms = now_ms;
        self.add_stamp("炸肛幸存者");
        self.ensure_tier_stamps();
        self.save();
        self.build_snapshot(now_ms, false, self.record.level > prev_lv)
    }

    pub fn simulate_idle_hours(&mut self, hours: f64, now_ms: i64) -> GrowthSnapshot {
        let clamped_h = hours.clamp(0.0, 24.0 * 30.0);
        let shift_ms = (clamped_h * 3_600_000.0) as i64;
        self.record.last_active_ms = now_ms - shift_ms;
        self.apply_idle_cooling_at(now_ms);
        self.save();
        self.build_snapshot(now_ms, false, false)
    }

    pub fn set_config(&mut self, mut cfg: GrowthConfig) -> GrowthSnapshot {
        cfg.normalize();
        self.record.config = cfg;
        self.save();
        self.snapshot()
    }

    pub fn reset_progress(&mut self) -> GrowthSnapshot {
        let keep_cfg = GrowthConfig {
            enabled: self.record.config.enabled,
            preview_level: None,
            preview_temp: None,
            show_lanyard: self.record.config.show_lanyard,
            show_glasses_fx: self.record.config.show_glasses_fx,
            show_halo: self.record.config.show_halo,
        };
        self.record = GrowthRecord::default();
        self.record.config = keep_cfg;
        self.save();
        self.snapshot()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bdd_growth_duration_floor_diminishing_and_permanent_levels() {
        let _guard = crate::models::TEST_HOME_ENV_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let tmp = std::env::temp_dir().join(format!(
            "dario_growth_test_{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::env::set_var("DARIO_HOME_OVERRIDE", &tmp);

        let now = chrono::Utc::now().timestamp_millis();
        let mut mgr = GrowthManager::new_in_memory();

        // 1. 极短刷屏任务 (<10s) 受到防刷系数 0.35 限制
        let s_short = mgr.record_task_complete(2.0, None, now);
        assert!((s_short.xp - 0.53).abs() < 0.05, "expected ~0.525, got {}", s_short.xp);
        assert_eq!(s_short.level, 1);

        // 2. 深度长任务 (>300s) 获得高倍率 1.5x (1.5 * 1.5 = 2.25)
        let s_deep = mgr.record_task_complete(420.0, None, now + 1000);
        assert!(s_deep.xp > s_short.xp + 2.0);

        // 3. 当天超过 15 个任务触发日内收益递减 (1.0 -> 0.6)
        let mut xp_before_16 = 0.0;
        let mut xp_after_16 = 0.0;
        for i in 2..20 {
            let snap = mgr.record_task_complete(120.0, None, now + (i as i64) * 1000);
            if i == 14 {
                xp_before_16 = snap.xp;
            }
            if i == 15 {
                xp_after_16 = snap.xp;
            }
        }
        let delta_16 = xp_after_16 - xp_before_16;
        // 1.5 * 1.15 * 0.6 = 1.035 (vs 1.725 before cap)
        assert!(delta_16 < 1.2, "daily diminishing returns should apply after 15 tasks: delta={}", delta_16);

        // 4. 跨 20 天稳定干活升级到满级 Lv.6，验证 active_days 累加、永不掉级与持久化重读一致
        let mut cursor = now + 24 * 3_600_000;
        for _day in 0..20 {
            for j in 0..14 {
                mgr.record_task_complete(400.0, None, cursor + j * 2000);
            }
            cursor += 24 * 3_600_000;
        }
        let max_snap = mgr.snapshot_at(cursor);
        assert_eq!(max_snap.level, 6);
        assert!(max_snap.active_days >= 20);
        assert!(max_snap.stamps.iter().any(|s| s == "闭源教皇 · 403"));

        // 5. 模拟离线 72 小时 → Axis B 降为 10°C (frost 离线返嫩态)，Axis A 依然稳稳 Lv.6！
        let frost_ts = cursor + 72 * 3_600_000;
        let frost_snap = mgr.simulate_idle_hours(72.0, frost_ts);
        assert_eq!(frost_snap.level, 6, "permanent Axis A rank must never decay");
        assert_eq!(frost_snap.effective_level, 6);
        assert!((frost_snap.temperature - MIN_TEMP).abs() < 0.01);
        assert_eq!(frost_snap.temp_state, "frost");

        // 6. 离线返嫩后喂 1 个任务 → 触发秒复温 (re_warmed == true)！
        let warm_snap = mgr.record_task_complete(90.0, None, frost_ts + 1000);
        assert!(warm_snap.re_warmed, "first task after frost must trigger fast re-warm");
        assert!(warm_snap.temperature >= 35.0);
        assert_eq!(warm_snap.level, 6);

        // 7. 炸肛幸存记录与预览覆写不污染真实段位
        let blow_snap = mgr.record_blowout_survived(frost_ts + 5000);
        assert_eq!(blow_snap.blowouts_survived, 1);
        assert!(blow_snap.stamps.iter().any(|s| s == "炸肛幸存者"));

        let mut cfg = blow_snap.config.clone();
        cfg.preview_level = Some(3);
        cfg.preview_temp = Some(10.0);
        let prev_snap = mgr.set_config(cfg);
        assert_eq!(prev_snap.level, 6);
        assert_eq!(prev_snap.effective_level, 3);
        assert_eq!(prev_snap.temp_state, "frost");

        // 8. 磁盘持久化验证
        let reloaded = GrowthManager::load();
        let reloaded_snap = reloaded.snapshot_at(frost_ts + 6000);
        assert_eq!(reloaded_snap.level, 6);
        assert_eq!(reloaded_snap.effective_level, 3);
        assert_eq!(reloaded_snap.blowouts_survived, 1);

        let _ = fs::remove_dir_all(&tmp);
        std::env::remove_var("DARIO_HOME_OVERRIDE");
    }
}
