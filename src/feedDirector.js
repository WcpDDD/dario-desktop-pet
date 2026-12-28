import { dragonSource } from './dragonMeals.js';

export function feedSource(task) {
  const name = task?.agent?.toLowerCase();
  if (name === 'dsh' || name === 'deepseek' || name === 'deepseek-harness' || task?.visual?.id === 'dsh') return 'dsh';
  return dragonSource(task);
}

// 两位访客轮流上场。排队时只保留送单所需的字段，永远不接管真实任务的结算。
export class FeedDirector {
  pending = new Map();
  running = [];

  constructor(renderer, landmarks, dragon) {
    this.renderer = renderer;
    this.landmarks = landmarks;
    this.dragon = dragon;
    this.maid = renderer.dafeiyu;
    this.blowout = renderer.blowout;
  }

  get active() { return this.dragon.active || this.maid.active || this.pending.size > 0; }
  get carrying() { return this.dragon.carrying || this.maid.carrying || this.pending.size > 0; }

  carryingTask(id) {
    return this.pending.has(id) || this.dragon.carryingTask(id)
      || (this.maid.carrying && this.maid.taskId === id);
  }

  served(running) {
    return this.carrying ? running.filter(task => !this.carryingTask(task.id)) : running;
  }

  stop() {
    this.pending.clear();
    this.blowout.waitingForBite = false;
    this.dragon.stop();
    if (this.maid.active) this.maid.reset();
  }

  // 取消按钮龙演出时任务直接入肚，不能留下悬空的过载。
  hideDragon() {
    for (const [id, task] of this.pending) if (task.agent !== 'dsh') this.pending.delete(id);
    this.dragon.stop();
    if (!this.carrying) this.blowout.waitingForBite = false;
  }

  sync(running) {
    this.running = running;
    if (!this.active) return;
    const ids = new Set(running.map(task => task.id));
    for (const id of this.pending.keys()) if (!ids.has(id)) this.pending.delete(id);
    if (this.maid.carrying && !ids.has(this.maid.taskId)) this.maid.reset();
    this.dragon.sync(running);
  }

  offer(task, source, level) {
    if (this.carryingTask(task.id)) return;
    // 混沌模式在派单时定好入口，排队和重绘都不再掷骰。
    const entryPort = this.renderer.resolveEntryPort();
    this.pending.set(task.id, { id: task.id, agent: source, followup: task.followup, entryPort, level });
    this.serve();
  }

  serve() {
    if (!this.pending.size || this.maid.active || this.blowout.active || this.dragon.previewing) return;
    for (const [id, task] of this.pending) {
      const { agent, entryPort, level } = task;
      // 不能越过排在前面的大肥鱼拼盘。
      if (this.dragon.active && agent === 'dsh') return;
      this.pending.delete(id);
      const overflow = this.blowout.waitingForBite && this.running.length - this.pending.size >= this.blowout.threshold;
      if (agent === 'dsh') {
        this.renderer.startDafeiyu(task, this.landmarks, {
          entryPort, willOverload: overflow, onSwallowed: () => this.swallowed(),
        });
        return;
      }
      this.dragon.offer(task, level, { entryPort, overflow });
    }
  }

  // 真正入肚时再核对一次。等在外面的球不能提前喷出来，被撤回的临界单也不引爆。
  swallowed(lines) {
    if (!this.blowout.waitingForBite) return false;
    const served = this.served(this.running);
    if (this.carrying && served.length < this.blowout.threshold) return false;
    // 途中升级或调整阈值后，最后一口仍要交回过载判定，清掉之前记下的越线。
    return this.blowout.checkAutoTrigger(served, this.landmarks, false, lines);
  }
}
