//! 长期成长只保存累计数据，不保存会话、消息、工作目录或账号状态。
use crate::models::AppSettings;
use serde::{Deserialize, Serialize};
use std::{fs, io::ErrorKind, path::PathBuf};

const MEALS: [u64; 6] = [0, 1, 5, 12, 24, 48];

#[derive(Debug, Default, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Growth {
    pub tasks: u32,
    pub teams: u32,
    #[serde(default)]
    pub full_meals: u32,
    #[serde(default)]
    pub followups: u32,
    #[serde(default)]
    pub nights: u32,
    #[serde(default)]
    pub breaks: u32,
    #[serde(default)]
    pub quiet_until: i64,
    #[serde(default)]
    pub revision: u64,
}

#[derive(Clone, Serialize)]
pub struct Progress {
    #[serde(flatten)]
    pub growth: Growth,
    pub bonus: usize,
    pub milestones: &'static [u64],
}

impl Growth {
    pub fn bonus(self) -> usize {
        let food = u64::from(self.tasks) + u64::from(self.teams);
        MEALS.partition_point(|&n| n <= food) - 1
    }

    pub fn progress(self) -> Progress {
        Progress {
            growth: self,
            bonus: self.bonus(),
            milestones: &MEALS,
        }
    }

    // 滑块始终保存基础值，成长额外增加相同格数，不改写用户的偏好。
    pub fn limits(self, settings: &AppSettings) -> (usize, usize) {
        let extra = self.bonus();
        (
            settings.watermelon_max + extra,
            settings.overload_threshold + extra,
        )
    }
}

pub struct Meal {
    pub team: bool,
    pub followup: bool,
    pub concurrent: usize,
    pub hour: u32,
}

pub struct GrowthStore {
    file: PathBuf,
    state: Result<Growth, String>,
}

impl GrowthStore {
    pub fn open(dir: PathBuf) -> Self {
        let file = dir.join("growth.json");
        // 试用过早期瓜田的用户沿用历史主单和协作单，原存档不改写。
        let bytes = fs::read(&file).or_else(|err| {
            if err.kind() == ErrorKind::NotFound {
                fs::read(dir.join("garden.json"))
            } else {
                Err(err)
            }
        });
        let state = match bytes {
            Ok(bytes) => serde_json::from_slice::<Growth>(&bytes)
                .map_err(|e| format!("成长存档无法解析，已保留原文件。{e}"))
                .and_then(|g| {
                    if g.teams <= g.tasks {
                        Ok(g)
                    } else {
                        Err("协作单数异常，已保留原存档".into())
                    }
                }),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Growth::default()),
            Err(e) => Err(format!("无法读取成长存档。{e}")),
        };
        Self { file, state }
    }

    pub fn snapshot(&self) -> Result<Growth, String> {
        self.state.clone()
    }

    pub fn reward(&mut self, meal: Meal, settings: &AppSettings) -> Result<Growth, String> {
        let mut next = self.snapshot()?;
        let (capacity, _) = next.limits(settings);
        next.tasks = next.tasks.saturating_add(1);
        next.teams = next.teams.saturating_add(meal.team.into());
        next.followups = next.followups.saturating_add(meal.followup.into());
        next.full_meals = next
            .full_meals
            .saturating_add((meal.concurrent >= capacity).into());
        next.nights = next
            .nights
            .saturating_add((!(6..22).contains(&meal.hour)).into());
        self.save(next)
    }

    // “反封”只让桌宠暂时闭嘴，绝不改 Agent、账号或全局气泡设置。
    pub fn quiet(&mut self, enabled: bool, now: i64) -> Result<Growth, String> {
        let mut next = self.snapshot()?;
        if (next.quiet_until > now) == enabled {
            return Ok(next);
        }
        if enabled {
            next.breaks = next.breaks.saturating_add(1);
            next.quiet_until = now + 5 * 60_000;
        } else {
            next.quiet_until = 0;
        }
        self.save(next)
    }

    fn save(&mut self, mut next: Growth) -> Result<Growth, String> {
        next.revision = next.revision.saturating_add(1);
        let dir = self.file.parent().ok_or("成长存档路径无效")?;
        let tmp = self.file.with_extension("json.tmp");
        let bytes = serde_json::to_vec(&next).map_err(|e| e.to_string())?;
        fs::create_dir_all(dir)
            .and_then(|_| fs::write(&tmp, bytes))
            .and_then(|_| fs::rename(&tmp, &self.file))
            .map_err(|e| format!("成长未保存。{e}"))?;
        self.state = Ok(next);
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meal(hour: u32) -> Meal {
        Meal {
            team: false,
            followup: false,
            concurrent: 5,
            hour,
        }
    }

    #[test]
    fn rewards_use_pre_meal_capacity_and_local_time() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = GrowthStore::open(dir.path().into());
        let settings = AppSettings::default();
        for hour in [5, 6, 21, 22] {
            store.reward(meal(hour), &settings).unwrap();
        }
        let result = store
            .reward(
                Meal {
                    team: true,
                    followup: true,
                    ..meal(12)
                },
                &settings,
            )
            .unwrap();
        assert_eq!((result.tasks, result.teams, result.full_meals), (5, 1, 1));
        assert_eq!((result.followups, result.nights), (1, 2));
        assert_eq!(result.limits(&settings), (7, 8));
        assert_eq!(
            GrowthStore::open(dir.path().into()).snapshot().unwrap(),
            result
        );
        assert_eq!(settings.watermelon_max, 5);
    }

    #[test]
    fn highest_stage_keeps_custom_threshold_gap_and_stops_growing() {
        let s = AppSettings {
            watermelon_max: 8,
            overload_threshold: 12,
            ..AppSettings::default()
        };
        for (tasks, bonus) in [
            (0, 0),
            (1, 1),
            (4, 1),
            (5, 2),
            (12, 3),
            (24, 4),
            (47, 4),
            (48, 5),
            (u32::MAX, 5),
        ] {
            let g = Growth {
                tasks,
                ..Growth::default()
            };
            assert_eq!(g.limits(&s), (8 + bonus, 12 + bonus));
        }
    }

    #[test]
    fn quiet_expires_and_never_grants_capacity() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = GrowthStore::open(dir.path().into());
        let quiet = store.quiet(true, 1_000).unwrap();
        assert_eq!(store.quiet(true, 2_000).unwrap(), quiet);
        assert_eq!(quiet.quiet_until, 301_000);
        let next = store.quiet(true, 301_000).unwrap();
        assert_eq!((next.breaks, next.bonus()), (2, 0));
        assert_eq!(store.quiet(false, 302_000).unwrap().quiet_until, 0);
    }

    #[test]
    fn legacy_file_remains_and_failed_writes_do_not_advance() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("garden.json");
        let legacy = r#"{"seeds":4,"tasks":3,"teams":2,"plots":[0,1,1]}"#;
        fs::write(&old, legacy).unwrap();
        let mut store = GrowthStore::open(dir.path().into());
        assert_eq!(store.snapshot().unwrap().bonus(), 2);
        fs::create_dir(dir.path().join("growth.json.tmp")).unwrap();
        assert!(store.reward(meal(10), &AppSettings::default()).is_err());
        assert_eq!(store.snapshot().unwrap().tasks, 3);
        assert_eq!(fs::read_to_string(old).unwrap(), legacy);
        let path = dir.path().join("growth.json");
        fs::write(&path, "broken").unwrap();
        assert!(GrowthStore::open(dir.path().into()).quiet(true, 1).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "broken");
    }
}
