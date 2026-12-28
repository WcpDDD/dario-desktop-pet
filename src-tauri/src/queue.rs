use crate::models::{agent_visual_meta, HookPayload, PopOrder, QueueSnapshot, TaskItem};
use crate::models::{ChildTask, HookEventKind};
use chrono::Utc;
use std::collections::VecDeque;
use std::path::Path;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub enum QueueAction {
    Started(TaskItem),
    Updated(TaskItem),
    Completed(TaskItem),
    Ignored(TaskItem),
}

struct RecentMeal {
    agent: String,
    session: String,
    turn: Option<String>,
    time: i64,
}

pub struct QueueManager {
    pub running: Vec<TaskItem>,
    pub completed: Vec<TaskItem>,
    // 同一会话的短时追问，弹出完成胶囊后仍可识别。只存在内存中。
    recent: VecDeque<RecentMeal>,
}

impl QueueManager {
    pub fn new() -> Self {
        Self {
            running: Vec::new(),
            completed: Vec::new(),
            recent: VecDeque::new(),
        }
    }

    pub fn snapshot(&self) -> QueueSnapshot {
        QueueSnapshot {
            running: self.running.clone(),
            completed: self.completed.clone(),
        }
    }

    fn normalize_title(payload: &HookPayload) -> String {
        if let Some(t) = payload.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let truncated: String = t.chars().take(28).collect();
            return truncated;
        }
        if let Some(cwd) = payload
            .cwd
            .as_deref()
            .or(payload.focus_target.workspace.as_deref())
        {
            if let Some(name) = Path::new(cwd).file_name().and_then(|s| s.to_str()) {
                if !name.is_empty() {
                    return name.to_string();
                }
            }
        }
        format!("{} 会话", agent_visual_meta(&payload.agent).short)
    }

    // 子代理只属于仍在运行的精确父会话。终态优先，晚到的 start 不能复活已结束的孩子。
    pub fn handle_child(&mut self, payload: HookPayload, external: bool) -> Option<TaskItem> {
        let sid = payload.session_id.filter(|s| !s.trim().is_empty())?;
        let id = payload.child_id.filter(|s| !s.trim().is_empty() && s.len() <= 256)?;
        let parent = self.running.iter_mut().find(|t| t.agent == payload.agent && t.session_id == sid && t.rewardable == external)?;
        if matches!((&parent.turn_id, &payload.turn_id), (Some(a), Some(b)) if a != b) {
            return None;
        }
        let done = payload.event == HookEventKind::ChildEnd;
        if let Some(child) = parent.children.iter_mut().find(|c| c.id == id) {
            if !done || child.done {
                return None;
            }
            child.done = true;
        } else {
            if parent.children.len() >= 64 {
                return None;
            }
            let role = payload.title.as_deref().map(str::trim).filter(|t| !t.is_empty())
                .unwrap_or("助手").chars().take(28).collect();
            parent.children.push(ChildTask { id, role, done });
        }
        Some(parent.clone())
    }

    pub fn remember_meal(&mut self, task: &TaskItem) {
        if self.recent.len() == 64 {
            self.recent.pop_front();
        }
        self.recent.push_back(RecentMeal {
            agent: task.agent.clone(),
            session: task.session_id.clone(),
            turn: task.turn_id.clone(),
            time: task.completed_at.unwrap_or_default(),
        });
    }

    // Stop 与 notify 可能先后送达，弹走胶囊之后也要认得刚结算过的轮次。
    pub fn is_replay(&self, payload: &HookPayload) -> bool {
        let Some(sid) = &payload.session_id else { return false };
        let now = Utc::now().timestamp_millis();
        self.recent.iter().rev().any(|meal| {
            if meal.agent != payload.agent || meal.session != *sid {
                return false;
            }
            let age = now - meal.time;
            if let (Some(a), Some(b)) = (&payload.turn_id, &meal.turn) {
                return a == b && (0..=120_000).contains(&age);
            }
            payload.event == HookEventKind::End && (0..=5_000).contains(&age)
                && !self.running.iter().any(|t| t.agent == payload.agent && t.session_id == *sid)
        })
    }

    pub fn handle_start(&mut self, payload: HookPayload, rewardable: bool) -> QueueAction {
        let now = Utc::now().timestamp_millis();
        let session_id = payload
            .session_id
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("sess_{}", &Uuid::new_v4().simple().to_string()[..6]));
        let title = Self::normalize_title(&payload);
        self.recent.retain(|meal| (0..=120_000).contains(&(now - meal.time)));
        let followup = rewardable && self.recent.iter().any(|meal| {
            meal.agent == payload.agent && meal.session == session_id
        });

        // 若同一 (agent, session_id) 已在运行中，更新上下文而非重复堆叠
        if let Some(existing) = self
            .running
            .iter_mut()
            .find(|t| t.agent == payload.agent && t.session_id == session_id)
        {
            if payload.turn_id.is_some() && payload.turn_id != existing.turn_id {
                existing.children.clear();
                existing.rewardable = rewardable;
                existing.followup = followup;
                existing.turn_id = payload.turn_id;
            }
            existing.title = title;
            existing.started_at = now;
            if payload.cwd.is_some() {
                existing.cwd = payload.cwd;
            }
            if payload.pid.is_some() {
                existing.pid = payload.pid;
            }
            if payload.focus_target.workspace.is_some()
                || payload.focus_target.iterm_session_id.is_some()
                || payload.focus_target.tmux_pane.is_some()
            {
                existing.focus_target = payload.focus_target;
            }
            return QueueAction::Updated(existing.clone());
        }

        let visual = agent_visual_meta(&payload.agent);
        let item = TaskItem {
            followup,
            end_reason: None,
            children: Vec::new(),
            turn_id: payload.turn_id,
            rewardable,
            id: Uuid::new_v4().to_string(),
            agent: payload.agent,
            visual,
            session_id,
            title,
            cwd: payload.cwd.clone().or_else(|| payload.focus_target.workspace.clone()),
            pid: payload.pid,
            started_at: now,
            completed_at: None,
            focus_target: payload.focus_target,
        };
        self.running.push(item.clone());
        QueueAction::Started(item)
    }

    pub fn handle_end(&mut self, payload: HookPayload) -> QueueAction {
        let now = Utc::now().timestamp_millis();

        let sid = payload.session_id.as_deref().filter(|s| !s.trim().is_empty());
        let exact = sid.and_then(|id| {
            self.running.iter().position(|t| t.agent == payload.agent && t.session_id == id)
        });
        // Codex 的 Stop 和 notify 可能重复或乱序到达，不能消费其他线程。
        if let Some(i) = exact {
            let task = &self.running[i];
            if matches!((&task.turn_id, &payload.turn_id), (Some(a), Some(b)) if a != b) {
                return QueueAction::Ignored(task.clone());
            }
        }
        let found_idx = if matches!(payload.agent.as_str(), "codex" | "codex-cli" | "chatgpt" | "claude-code") {
            exact
        } else {
            exact.or_else(|| self.running.iter().position(|t| t.agent == payload.agent))
        };

        let mut task = if let Some(idx) = found_idx {
            let mut item = self.running.remove(idx);
            item.rewardable &= exact.is_some() && payload.event == HookEventKind::End;
            if let Some(new_title) = payload.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                item.title = new_title.chars().take(28).collect();
            }
            if item.focus_target.workspace.is_none() && payload.focus_target.workspace.is_some() {
                item.focus_target = payload.focus_target;
            }
            item
        } else {
            // 若刚刚（5 秒内）已完成过同一 (agent, session_id)（例如 Codex hooks.json Stop 与 config.toml notify 同时触发），静默去重避免重复吐出动画
            if let Some(sid) = sid {
                if let Some(recent) = self.completed.iter().find(|t| {
                    t.agent == payload.agent
                        && t.session_id == sid
                        && t.completed_at.map(|ts| (now - ts).abs() <= 5_000).unwrap_or(false)
                }) {
                    return QueueAction::Ignored(recent.clone());
                }
            }
            // 某些只支持 end notify 的 Agent（如旧版 Codex notify）：直接构造完成项，确保不漏单
            let visual = agent_visual_meta(&payload.agent);
            let session_id = payload
                .session_id
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("sess_{}", &Uuid::new_v4().simple().to_string()[..6]));
            TaskItem {
                followup: false,
                end_reason: None,
                children: Vec::new(),
                turn_id: payload.turn_id.clone(),
                rewardable: false,
                id: Uuid::new_v4().to_string(),
                agent: payload.agent.clone(),
                visual,
                session_id,
                title: Self::normalize_title(&payload),
                cwd: payload.cwd.clone().or_else(|| payload.focus_target.workspace.clone()),
                pid: payload.pid,
                started_at: now,
                completed_at: Some(now),
                focus_target: payload.focus_target,
            }
        };

        task.completed_at = Some(now);
        if payload.event != HookEventKind::End {
            task.end_reason = Some(payload.event);
        }
        // 避免同一会话在完成队列里堆重复两条
        self.completed
            .retain(|t| !(t.agent == task.agent && t.session_id == task.session_id));
        self.completed.push(task.clone());
        QueueAction::Completed(task)
    }

    pub fn pop_completed(&mut self, task_id: Option<&str>, order: &PopOrder) -> Option<TaskItem> {
        if self.completed.is_empty() {
            return None;
        }
        if let Some(id) = task_id {
            if let Some(idx) = self.completed.iter().position(|t| t.id == id) {
                return Some(self.completed.remove(idx));
            }
            return None;
        }
        match order {
            PopOrder::Fifo => Some(self.completed.remove(0)),
            PopOrder::Lifo => self.completed.pop(),
        }
    }

    pub fn remove_task(&mut self, task_id: &str) -> Option<TaskItem> {
        if let Some(idx) = self.running.iter().position(|t| t.id == task_id) {
            return Some(self.running.remove(idx));
        }
        if let Some(idx) = self.completed.iter().position(|t| t.id == task_id) {
            return Some(self.completed.remove(idx));
        }
        None
    }

    pub fn remove_by_session_prefix(&mut self, prefix: &str) -> usize {
        let before = self.running.len() + self.completed.len();
        self.running.retain(|t| !t.session_id.starts_with(prefix));
        self.completed.retain(|t| !t.session_id.starts_with(prefix));
        before.saturating_sub(self.running.len() + self.completed.len())
    }

    pub fn clear(&mut self) {
        self.running.clear();
        self.completed.clear();
        self.recent.clear();
    }

    /// 检测并清理已异常退出（如 Ctrl+C 强杀）的僵尸运行任务，防止西瓜肚卡死
    pub fn reap_dead_pids(&mut self) -> Vec<TaskItem> {
        let mut reaped = Vec::new();
        let mut i = 0;
        while i < self.running.len() {
            let dead = match self.running[i].pid {
                Some(pid) if pid > 1 => !is_pid_alive(pid),
                _ => false,
            };
            if dead {
                reaped.push(self.running.remove(i));
            } else {
                i += 1;
            }
        }
        reaped
    }
}

#[cfg(unix)]
fn is_pid_alive(pid: u32) -> bool {
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    let res = unsafe { kill(pid as i32, 0) };
    if res == 0 {
        return true;
    }
    // EPERM (1) 表示进程活着只是无权发信号；ESRCH (3) 表示进程确实不存在
    let err = std::io::Error::last_os_error();
    err.raw_os_error() == Some(1)
}

#[cfg(not(unix))]
fn is_pid_alive(_pid: u32) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{FocusTarget, HookEventKind};

    fn sample_payload(agent: &str, event: HookEventKind, sid: &str, title: &str) -> HookPayload {
        HookPayload {
            turn_id: None,
            child_id: None,
            agent: agent.into(),
            event,
            session_id: Some(sid.into()),
            title: Some(title.into()),
            cwd: Some("/Users/demo/my-project".into()),
            pid: None,
            focus_target: FocusTarget::default(),
        }
    }

    #[test]
    fn lifecycle_fifo_and_lifo() {
        let mut q = QueueManager::new();
        q.handle_start(sample_payload("claude-code", HookEventKind::Start, "s1", "Task 1"), true);
        q.handle_start(sample_payload("cursor", HookEventKind::Start, "s2", "Task 2"), true);
        assert_eq!(q.running.len(), 2);
        assert_eq!(q.completed.len(), 0);

        q.handle_end(sample_payload("claude-code", HookEventKind::End, "s1", ""));
        q.handle_end(sample_payload("cursor", HookEventKind::End, "s2", ""));
        assert_eq!(q.running.len(), 0);
        assert_eq!(q.completed.len(), 2);

        let first = q.pop_completed(None, &PopOrder::Fifo).unwrap();
        assert_eq!(first.session_id, "s1");

        q.handle_end(sample_payload("codex", HookEventKind::End, "s3", "Notify Only"));
        let last = q.pop_completed(None, &PopOrder::Lifo).unwrap();
        assert_eq!(last.session_id, "s3");
    }

    #[test]
    fn out_of_order_end_never_consumes_another_thread() {
        for agent in ["codex", "codex-cli", "chatgpt", "claude-code"] {
            let mut q = QueueManager::new();
            for sid in ["a", "b"] {
                q.handle_start(sample_payload(agent, HookEventKind::Start, sid, sid), true);
            }
            let end = |sid| sample_payload(agent, HookEventKind::End, sid, "");
            assert!(matches!(q.handle_end(end("a")), QueueAction::Completed(_)));
            assert!(matches!(q.handle_end(end("a")), QueueAction::Ignored(_)));
            assert!(matches!(q.handle_end(end("c")), QueueAction::Completed(_)));
            q.handle_end(end(""));
            assert_eq!(q.running.len(), 1);
            assert_eq!(q.running[0].session_id, "b");
            assert_eq!(q.completed[1].session_id, "c");
        }
    }

    #[test]
    fn reaps_exited_pid() {
        let mut q = QueueManager::new();
        let mut child = std::process::Command::new("/bin/sh")
            .args(["-c", "exit 0"])
            .spawn()
            .unwrap();
        let pid = child.id();
        let _ = child.wait();

        let mut p = sample_payload("claude-code", HookEventKind::Start, "s-dead", "Dead Task");
        p.pid = Some(pid);
        q.handle_start(p, true);
        assert_eq!(q.running.len(), 1);

        let reaped = q.reap_dead_pids();
        assert_eq!(reaped.len(), 1);
        assert_eq!(q.running.len(), 0);
    }
}
