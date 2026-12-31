use crate::agent_contract::resolve_effective_visual;
use crate::models::{
    ChildTask, HookEventKind, HookPayload, PopOrder, QueueSnapshot, TaskItem,
};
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

struct RecentFinished {
    agent: String,
    session: String,
    turn: Option<String>,
    time: i64,
}

pub struct QueueManager {
    pub running: Vec<TaskItem>,
    pub completed: Vec<TaskItem>,
    recent: VecDeque<RecentFinished>,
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
        format!("{} 会话", resolve_effective_visual(&payload.agent).short)
    }

    /// 子代理仅归属仍在运行的精确父会话；终态优先，晚到的 start 不能复活已结束的子代理。
    /// 若因 WAL 延迟等竞态，该 child_id 曾被误建为顶层运行任务，则自动将其清理并归并到父任务名下（自愈去重）。
    pub fn handle_child(&mut self, payload: HookPayload) -> Option<TaskItem> {
        let sid = payload.session_id.filter(|s| !s.trim().is_empty())?;
        let id = payload
            .child_id
            .filter(|s| !s.trim().is_empty() && s.len() <= 256)?;
        if id == sid {
            return None;
        }
        // 先确认目标父任务确实仍在运行（不要误删独立任务）
        if !self
            .running
            .iter()
            .any(|t| t.agent == payload.agent && t.session_id == sid)
        {
            return None;
        }
        // 竞态自愈：若该子代理此前被误建为顶层主任务，移出顶层并借用其标题作为角色兜底
        let mut stray_title: Option<String> = None;
        if let Some(stray_idx) = self
            .running
            .iter()
            .position(|t| t.agent == payload.agent && t.session_id == id)
        {
            let stray = self.running.remove(stray_idx);
            if !stray.title.trim().is_empty() {
                stray_title = Some(stray.title);
            }
        }
        let parent = self
            .running
            .iter_mut()
            .find(|t| t.agent == payload.agent && t.session_id == sid)?;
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
            let role = payload
                .title
                .as_deref()
                .map(str::trim)
                .filter(|t| !t.is_empty())
                .or(stray_title.as_deref())
                .unwrap_or("助手")
                .chars()
                .take(28)
                .collect();
            parent.children.push(ChildTask { id, role, done });
        }
        Some(parent.clone())
    }

    pub fn remember_finished(&mut self, task: &TaskItem) {
        if self.recent.len() >= 64 {
            self.recent.pop_front();
        }
        self.recent.push_back(RecentFinished {
            agent: task.agent.clone(),
            session: task.session_id.clone(),
            turn: task.turn_id.clone(),
            time: task.completed_at.unwrap_or_default(),
        });
    }

    /// Stop 与 notify 可能先后送达，弹走胶囊后也能识别刚结算过的同一轮次避免重复弹出
    pub fn is_replay(&self, payload: &HookPayload) -> bool {
        let Some(sid) = &payload.session_id else {
            return false;
        };
        let now = Utc::now().timestamp_millis();
        self.recent.iter().rev().any(|meal| {
            if meal.agent != payload.agent || meal.session != *sid {
                return false;
            }
            let age = now - meal.time;
            if let (Some(a), Some(b)) = (&payload.turn_id, &meal.turn) {
                return a == b && (0..=120_000).contains(&age);
            }
            payload.event == HookEventKind::End
                && (0..=5_000).contains(&age)
                && !self
                    .running
                    .iter()
                    .any(|t| t.agent == payload.agent && t.session_id == *sid)
        })
    }

    pub fn handle_start(&mut self, payload: HookPayload) -> QueueAction {
        let now = Utc::now().timestamp_millis();
        let session_id = payload
            .session_id
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("sess_{}", &Uuid::new_v4().simple().to_string()[..6]));
        let title = Self::normalize_title(&payload);
        self.recent
            .retain(|meal| (0..=120_000).contains(&(now - meal.time)));
        let followup = self
            .recent
            .iter()
            .any(|meal| meal.agent == payload.agent && meal.session == session_id);

        // 若同一 (agent, session_id) 已在运行中，更新上下文而非重复堆叠
        if let Some(existing) = self
            .running
            .iter_mut()
            .find(|t| t.agent == payload.agent && t.session_id == session_id)
        {
            if payload.turn_id.is_some() && payload.turn_id != existing.turn_id {
                existing.children.clear();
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

        let visual = resolve_effective_visual(&payload.agent);
        let item = TaskItem {
            followup,
            end_reason: None,
            children: Vec::new(),
            turn_id: payload.turn_id,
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
        let sid = payload
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        // 1. 优先按 (agent, session_id) 精确匹配；若显式传入了 session_id 却未命中，绝不乱吞其它并行会话！
        let exact = sid.and_then(|s| {
            self.running
                .iter()
                .position(|t| t.agent == payload.agent && t.session_id == s)
        });
        let found_idx = if sid.is_some() {
            exact
        } else {
            self.running.iter().position(|t| t.agent == payload.agent)
        };

        let mut task = if let Some(idx) = found_idx {
            // 若旧轮次的异常/结束事件晚到，忽略避免误关当前新轮次
            if matches!(
                (&self.running[idx].turn_id, &payload.turn_id),
                (Some(a), Some(b)) if a != b
            ) {
                return QueueAction::Ignored(self.running[idx].clone());
            }
            let mut item = self.running.remove(idx);
            if let Some(new_title) = payload
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                item.title = new_title.chars().take(28).collect();
            }
            if item.focus_target.workspace.is_none() && payload.focus_target.workspace.is_some() {
                item.focus_target = payload.focus_target;
            }
            item
        } else {
            // 若刚刚已完成过同一 (agent, session_id)，静默去重避免重复吐出动画
            if self.is_replay(&payload) {
                if let Some(recent) = sid.and_then(|s| {
                    self.completed
                        .iter()
                        .find(|t| t.agent == payload.agent && t.session_id == s)
                }) {
                    return QueueAction::Ignored(recent.clone());
                }
                let dummy = TaskItem {
                    followup: false,
                    end_reason: None,
                    children: Vec::new(),
                    turn_id: payload.turn_id.clone(),
                    id: Uuid::new_v4().to_string(),
                    agent: payload.agent.clone(),
                    visual: resolve_effective_visual(&payload.agent),
                    session_id: sid.unwrap_or("replay").to_string(),
                    title: Self::normalize_title(&payload),
                    cwd: payload.cwd.clone(),
                    pid: payload.pid,
                    started_at: now,
                    completed_at: Some(now),
                    focus_target: payload.focus_target.clone(),
                };
                return QueueAction::Ignored(dummy);
            }
            // 未匹配的 Interrupt / Failure 不应凭空捏造胶囊（仅 RateLimit/AccountHold/普通 End 可建完成项）
            if matches!(payload.event, HookEventKind::Interrupt) {
                let dummy = TaskItem {
                    followup: false,
                    end_reason: Some("interrupt".into()),
                    children: Vec::new(),
                    turn_id: payload.turn_id.clone(),
                    id: Uuid::new_v4().to_string(),
                    agent: payload.agent.clone(),
                    visual: resolve_effective_visual(&payload.agent),
                    session_id: sid.unwrap_or("unmatched").to_string(),
                    title: Self::normalize_title(&payload),
                    cwd: payload.cwd.clone(),
                    pid: payload.pid,
                    started_at: now,
                    completed_at: Some(now),
                    focus_target: payload.focus_target.clone(),
                };
                return QueueAction::Ignored(dummy);
            }
            // 某些只支持 end notify 的 Agent（如旧版 Codex notify）：直接构造完成项，确保不漏单
            let visual = resolve_effective_visual(&payload.agent);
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

        task.end_reason = match payload.event {
            HookEventKind::Interrupt => Some("interrupt".into()),
            HookEventKind::RateLimit => Some("rate_limit".into()),
            HookEventKind::AccountHold => Some("account_hold".into()),
            HookEventKind::Failure => Some("failure".into()),
            _ => None,
        };
        task.completed_at = Some(now);
        self.remember_finished(&task);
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

#[cfg(windows)]
fn is_pid_alive(pid: u32) -> bool {
    crate::platform_win::is_pid_alive(pid)
}

#[cfg(not(any(unix, windows)))]
fn is_pid_alive(_pid: u32) -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{FocusTarget, HookEventKind};

    fn sample_payload(agent: &str, event: HookEventKind, sid: &str, title: &str) -> HookPayload {
        HookPayload {
            child_id: None,
            turn_id: None,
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
    fn subagents_attach_to_parent_and_terminal_done_wins() {
        let mut q = QueueManager::new();
        q.handle_start(sample_payload("cursor", HookEventKind::Start, "conv-1", "重构路由"));

        let mut c1 = sample_payload("cursor", HookEventKind::ChildStart, "conv-1", "explore");
        c1.child_id = Some("sub-a".into());
        let updated = q.handle_child(c1).expect("childstart should attach");
        assert_eq!(updated.children.len(), 1);
        assert!(!updated.children[0].done);

        let mut c1_end = sample_payload("cursor", HookEventKind::ChildEnd, "conv-1", "explore");
        c1_end.child_id = Some("sub-a".into());
        let updated = q.handle_child(c1_end).expect("childend should mark done");
        assert!(updated.children[0].done);

        // 晚到的重复 ChildStart 不能复活已结束的子代理
        let mut c1_late = sample_payload("cursor", HookEventKind::ChildStart, "conv-1", "explore");
        c1_late.child_id = Some("sub-a".into());
        assert!(q.handle_child(c1_late).is_none());

        // 不存在的父会话不应创建孤儿子代理
        let mut orphan = sample_payload("cursor", HookEventKind::ChildStart, "conv-other", "shell");
        orphan.child_id = Some("sub-x".into());
        assert!(q.handle_child(orphan).is_none());
    }

    #[test]
    fn out_of_order_end_never_consumes_another_thread() {
        let mut q = QueueManager::new();
        q.handle_start(sample_payload("codex", HookEventKind::Start, "thread-a", "A"));
        q.handle_end(sample_payload("codex", HookEventKind::End, "thread-b", "B"));
        assert_eq!(q.running.len(), 1);
        assert_eq!(q.running[0].session_id, "thread-a");
    }

    #[test]
    fn lifecycle_fifo_and_lifo() {
        let mut q = QueueManager::new();
        q.handle_start(sample_payload("claude-code", HookEventKind::Start, "s1", "Task 1"));
        q.handle_start(sample_payload("cursor", HookEventKind::Start, "s2", "Task 2"));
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
    fn reaps_exited_pid() {
        let mut q = QueueManager::new();
        #[cfg(windows)]
        let mut child = {
            use std::os::windows::process::CommandExt;
            std::process::Command::new("cmd")
                .args(["/C", "exit 0"])
                .creation_flags(0x0800_0000)
                .spawn()
                .unwrap()
        };
        #[cfg(not(windows))]
        let mut child = std::process::Command::new("/bin/sh")
            .args(["-c", "exit 0"])
            .spawn()
            .unwrap();
        let pid = child.id();
        let _ = child.wait();

        let mut p = sample_payload("claude-code", HookEventKind::Start, "s-dead", "Dead Task");
        p.pid = Some(pid);
        q.handle_start(p);
        assert_eq!(q.running.len(), 1);

        let reaped = q.reap_dead_pids();
        assert_eq!(reaped.len(), 1);
        assert_eq!(q.running.len(), 0);
    }

    #[test]
    fn child_self_heals_stray_top_level_task() {
        let mut q = QueueManager::new();
        q.handle_start(sample_payload("antigravity", HookEventKind::Start, "parent-1", "主会话"));
        // 模拟 WAL 延迟导致子代理第一次 PreInvocation 误建为顶层任务
        q.handle_start(sample_payload("antigravity", HookEventKind::Start, "sub-9", "Research Helper"));
        assert_eq!(q.running.len(), 2);

        // 随后 Stop 或下一次 PreInvocation 查到 parent_conversation_id，上报 childend
        let mut child_ev = sample_payload("antigravity", HookEventKind::ChildEnd, "parent-1", "");
        child_ev.child_id = Some("sub-9".into());
        let parent = q.handle_child(child_ev).expect("应自动归并到父任务");
        assert_eq!(q.running.len(), 1, "误建的顶层子代理应被自动清理");
        assert_eq!(parent.children.len(), 1);
        assert_eq!(parent.children[0].id, "sub-9");
        assert_eq!(parent.children[0].role, "Research Helper");
        assert!(parent.children[0].done);
    }
}
