// 只看事件标识和本来就用于切回会话的窗口信息，不从提示词、标题、路径猜来源。
// allowAny=true 时（统一契约把任意 Agent 切换为 button-dragon 预设），非 Codex 系回落为 codex 剧本但保留真实徽章。
export function dragonSource(task, allowAny = false) {
  const agent = task?.agent?.toLowerCase();
  if (agent === 'chatgpt' || agent === 'codex-cli') return agent;
  if (agent === 'codex') {
    const focus = task.focusTarget ?? {};
    if (focus.bundleId === 'com.openai.codex') return 'codex';
    return focus.termProgram || focus.tty || focus.tmuxPane || focus.itermSessionId
      || focus.kittyWindowId || focus.weztermPane ? 'codex-cli' : 'codex';
  }
  return allowAny ? 'codex' : null;
}

// 一盘三层，最多 3 + 2 + 1 颗。起跳后锁住这一盘的顺序，迟到的任务在下一盘上桌。
const trayLimit = 6;
export class DragonTray {
  items = [];
  waiting = new Map();
  served = 0;

  add(task, loading, entryPort = 'mouth', allowAny = false) {
    const source = dragonSource(task, allowAny);
    if (!source || this.waiting.has(task.id) || this.items.some(item => item.id === task.id)) return;
    const badge = task?.visual?.code || null;
    this.waiting.set(task.id, { id: task.id, source, badge, followup: task.followup, entryPort });
    if (loading) this.fill();
  }

  fill() {
    for (const [id, item] of this.waiting) {
      // 同一盘的球沿一条轨迹依次按下，换入口时续一盘，不可越过中间的任务。
      if (this.items.length === trayLimit || (this.items.length && this.items[0].entryPort !== item.entryPort)) break;
      this.waiting.delete(id);
      this.items.push(item);
    }
  }

  sync(running, loading) {
    const active = new Set(running.map(task => task.id));
    for (const id of this.waiting.keys()) if (!active.has(id)) this.waiting.delete(id);
    // 已飞出去的球可以撤走，但不能让后面的球重播一遍吞咽。
    for (const item of this.items) if (!active.has(item.id)) item.withdrawn = true;
    if (loading) {
      this.items = this.items.filter(item => !item.withdrawn);
      this.fill();
    }
  }

  get count() { return this.items.filter(item => !item.withdrawn).length; }

  carries(id) {
    return this.waiting.has(id) || this.items.some(item => item.id === id && !item.withdrawn && !item.landed);
  }

  next() {
    this.served += this.count;
    this.items = [];
    this.fill();
  }
}

// 多单时延长端盘和连按的时间。第一掌压进第一颗，最后一颗一定要等叠掌才咽。
export function biteTiming(count, dialogue = false) {
  // 长对白留出互相接话的时间。爆冲本身仍是 85ms，拼盘按原节拍连续压入。
  const pause = dialogue && count === 1;
  const jump = pause ? 2260 : 1450 + Math.min(3, count - 1) * 160;
  const first = jump + (pause ? 890 : 600);
  const presses = Array.from({ length: Math.max(1, count - 1) }, (_, i) => first + i * 260);
  const last = presses.at(-1) + (pause ? 750 : 510);
  presses.push(last);
  const swallows = count === 1 ? [last + 100] : presses.map(at => at + (at === last ? 100 : 65));
  return { jump, first, last, presses, swallows, land: last + 520,
    protest: pause ? 1210 : jump - 540, retort: pause ? jump : first - 135 };
}

// 多单时把盘沿向外加宽，留出右边的手腕和刘海。
export function platterOffset(count) {
  return count === 1 ? 0 : count <= 3 ? 11 : 19;
}

export function traySlot(i, count) {
  const width = count <= 3 ? Math.min(2, count) : 3;
  const row = i < width ? 0 : i < width * 2 - 1 ? 1 : 2;
  const offset = row === 0 ? 0 : row === 1 ? width : 2 * width - 1;
  const length = Math.min(count - offset, width - row);
  const size = count === 1 ? 1 : width === 2 ? .8 : .68;
  return {
    size,
    x: (i - offset - (length - 1) / 2) * 38 * size - platterOffset(count),
    y: -(18 + row * 34) * size,
  };
}
