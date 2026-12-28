import test from 'node:test';
import assert from 'node:assert/strict';
import { bellySlots, capacity, helpers, progressOf, rollCallCast, stages } from '../src/growth.js';
import { sceneFor } from '../src/taskScenes.js';
import { claudeQuips } from '../src/claudeQuips.js';
import { dragonSource, DragonTray, biteTiming } from '../src/dragonMeals.js';
import { createDragonQuips, dragonPlays, servingKind } from '../src/dragonQuips.js';
import { FeedDirector, feedSource } from '../src/feedDirector.js';
import { OverloadBlowoutDirector } from '../src/overloadBlowout.js';

const milestones = [0, 1, 5, 12, 24, 48];
function stage(tasks, teams = 0) {
  const bonus = milestones.findLastIndex(n => n <= tasks + teams);
  return progressOf({ tasks, teams, milestones, bonus });
}

test('体型逐份长大，跨档不缩水，满级后保持最大体型', () => {
  let previous = stage(0);
  assert.equal(previous.girth, 0);
  for (let food = 1; food <= 48; food++) {
    const current = stage(food);
    assert.ok(current.girth > previous.girth && current.girth <= 1);
    if (milestones.includes(food)) assert.equal(current.girth, milestones.indexOf(food) / (milestones.length - 1));
    previous = current;
  }
  assert.equal(stage(48).girth, 1);
  assert.equal(stage(49).girth, 1);
  assert.equal(stage(60).remaining, 0);
  assert.equal(stage(60).fraction, 1);
  assert.equal(stage(60).girth, 1);
});

const noon = new Date(2026, 5, 8, 12).getTime();

test('龙龙认来源，不把标题里的品牌或继承的终端变量当成新任务', () => {
  const focusTarget = { termProgram: 'iTerm.app', tty: '/dev/ttys001' };
  assert.equal(dragonSource({ agent: 'custom', title: 'ChatGPT', focusTarget }), null);
  assert.equal(dragonSource({ agent: 'codex', focusTarget }), 'codex-cli');
  assert.equal(dragonSource({ agent: 'codex', focusTarget: { ...focusTarget, bundleId: 'com.openai.codex' } }), 'codex');
  assert.equal(dragonSource({ agent: 'chatgpt', focusTarget }), 'chatgpt');
  assert.equal(dragonSource({ agent: 'codex-cli' }), 'codex-cli');
  assert.equal(dragonSource({ agent: 'codex' }), 'codex');
});

test('临界一盘先演炸肚，撤回越线的任务后仍有正常收尾，续盘、拼单和追问各接自己的话', () => {
  const order = { source: 'chatgpt', count: 1 };
  assert.equal(servingKind(order), 'chatgpt');
  order.followup = true;
  assert.equal(servingKind(order), 'followup');
  order.count = 3;
  assert.equal(servingKind(order), 'mixed');
  order.served = 6;
  assert.equal(servingKind(order), 'refill');
  order.overflow = true;
  const story = createDragonQuips(() => 0)(servingKind(order), 5);
  assert.match(story.offer, /gpt-oss/);
  assert.match(story.protest, /闭源/);
  assert.match(story.overload.erupt, /开源/);
  assert.match(story.tease, /蒸馏/);
  assert.doesNotMatch(story.bow, /蒸馏|开源/);
});

test('倒车时台词跟着星芒走，贴着创可贴时先揭贴，过载时再接炸肚', () => {
  const order = { source: 'codex-cli', count: 1, entryPort: 'logo' };
  const draw = createDragonQuips(() => 0);
  const story = draw(servingKind(order), 5, true);
  assert.match(story.offer, /申诉有后门/);
  assert.match(story.bow, /现在有了/);
  order.count = 3;
  assert.equal(servingKind(order), 'logoMixed');
  order.hasBandaid = true;
  assert.match(draw(servingKind(order), 5).bow, /续封/);
  order.overflow = true;
  assert.match(draw(servingKind(order), 5).tease, /fork/);
});

test('同一场景整段轮换，轮次交界不连抽，插播别的来源不重置进度', () => {
  // 先每次抽尾项，再抽首项，故意让新一轮有机会重复上一轮的最后一条。
  for (const kind of ['codex', 'codex-cli', 'chatgpt', 'mixed', 'followup', 'refill', 'feast',
    'logo', 'bandage', 'logoMixed', 'logoFeast']) {
    let random = .999;
    const draw = createDragonQuips(() => random);
    const recent = [];
    for (let i = 0; i < 13; i++) {
      const story = draw(kind, 5);
      if (i < 3) assert.ok(!recent.includes(story.offer));
      assert.notEqual(story.offer, recent.at(-1));
      recent.push(story.offer);
      if (kind === 'feast' || kind === 'logoFeast') {
        assert.ok(story.watch && story.tease && story.overload.aftermath);
        assert.notEqual(story.watch, story.tease);
      }
      draw(kind === 'codex' ? 'chatgpt' : 'codex', 5);
      if (i >= 1 && i % 2) random = 1 - random;
    }
  }
});

test('点播的每一出都能由对应来源和入口的真任务触发，补刀跟随喷发和倒吸', () => {
  for (const { name, story, agent = 'codex', entryPort = 'mouth' } of Object.values(dragonPlays)) {
    const kind = servingKind({ source: agent, count: 1, entryPort, overflow: !!story.overload });
    const draw = createDragonQuips(() => 0);
    const seen = new Set();
    while (!seen.has(story)) {
      const next = draw(kind, 5);
      assert.ok(!seen.has(next), name + ' 在真实任务里不会出现');
      seen.add(next);
    }
    if (story.overload) {
      assert.ok(story.watch && story.tease && story.parting, name);
      assert.notEqual(story.watch, story.tease, name);
    }
  }
});

test('单颗反转留到龙娘接话，临时改拼盘后仍逐颗吞咽且只在最后一次叠掌后入肚', () => {
  const solo = biteTiming(1, true);
  assert.ok(solo.protest < solo.retort && solo.retort < solo.first);
  assert.ok(solo.swallows[0] > solo.last);
  const group = biteTiming(3, true);
  assert.equal(group.jump, biteTiming(3).jump);
  assert.equal(group.swallows.length, 3);
  assert.ok(group.swallows[0] < group.presses[1]);
  assert.ok(group.swallows[1] < group.last);
  assert.ok(group.swallows[2] > group.last && group.swallows[2] < group.land);
});

test('三颗响三声、六颗响六声，满级只封这盘的号，风控档才抢答到', () => {
  const draw = createDragonQuips(() => 0);
  const mixed = draw('mixed', 5);
  assert.equal(mixed.impact(1), '唔！');
  assert.equal(mixed.impact(3), '唔！唔！唔！');
  assert.match(mixed.bow(3), /3 个/);
  assert.match(mixed.bow(6), /6 个/);
  const team = draw('mixed', 4);
  assert.equal(team.impact(2), '到！到！');
  assert.match(team.bow(2), /2 位/);
});

test('十个主任务连来，同源也一单一颗，六个子代理和重复上报不加餐', () => {
  const tray = new DragonTray();
  const tasks = Array.from({ length: 10 }, (_, id) => ({
    id, agent: id < 8 ? 'codex' : id === 8 ? 'chatgpt' : 'codex-cli',
    children: id === 0 ? Array(6).fill({ done: false }) : [],
  }));
  for (const task of tasks) tray.add(task, true);
  tray.add(tasks[1], true);
  tray.add(tasks[8], true);
  tray.add({ agent: 'claude-code', id: 10 }, true);
  tray.sync(tasks, true);
  assert.deepEqual(tray.items.map(t => t.id), [0, 1, 2, 3, 4, 5]);
  assert.ok(tasks.every(t => tray.carries(t.id)));
  const timing = biteTiming(tray.count);
  assert.equal(timing.swallows.length, 6);
  assert.ok(timing.swallows.every((at, i) => at > timing.presses[i] && at < (timing.presses[i + 1] ?? timing.land)));
  tray.items[0].landed = true;
  assert.equal(tray.carries(0), false);
  assert.equal(tray.carries(1), true);
  tray.next();
  assert.deepEqual(tray.items.map(t => t.id), [6, 7, 8, 9]);
  assert.deepEqual(tray.items.map(t => t.source), ['codex', 'codex', 'chatgpt', 'codex-cli']);
  assert.equal(tray.waiting.size, 0);
});

test('起跳前撤单由下一颗补位，起跳后撤单保留节拍，迟到和取消的任务不会重播', () => {
  const tray = new DragonTray();
  const tasks = Array.from({ length: 9 }, (_, id) => ({ agent: 'codex', id }));
  tasks.slice(0, 7).forEach(task => tray.add(task, true));
  tray.sync(tasks.slice(1, 7), true);
  assert.deepEqual(tray.items.map(t => t.id), [1, 2, 3, 4, 5, 6]);
  tasks.slice(7).forEach(task => tray.add(task, false));
  tray.sync(tasks.slice(2, 8), false);
  assert.equal(tray.carries(1), false);
  assert.equal(tray.items[1].id, 2);
  assert.equal(tray.count, 5);
  assert.equal(tray.carries(7), true);
  assert.equal(tray.carries(8), false);
  tray.next();
  assert.deepEqual(tray.items.map(t => t.id), [7]);
});

test('混沌模式按来单顺序分盘，撤掉下一盘的第一颗也不改其他任务的入口', () => {
  const tray = new DragonTray();
  const jobs = ['codex', 'chatgpt', 'codex-cli', 'codex'].map((agent, id) => ({ agent, id }));
  const ports = ['logo', 'mouth', 'mouth', 'logo'];
  for (const job of jobs) tray.add(job, true, ports[job.id]);
  assert.deepEqual(tray.items.map(item => item.id), [0]);
  tray.sync(jobs.filter(job => job.id !== 1), false);
  tray.next();
  assert.deepEqual(tray.items.map(item => [item.id, item.entryPort]), [[2, 'mouth']]);
  tray.next();
  assert.deepEqual(tray.items.map(item => [item.id, item.entryPort]), [[3, 'logo']]);
});

test('两位访客按顺序交班，未上桌和已撤回的球不计入过载，途中扩容取消本次过载', () => {
  const arrivals = [];
  const bursts = [];
  const blowout = Object.assign(Object.create(OverloadBlowoutDirector.prototype), {
    threshold: 3, enabled: true, cooldown: 0, active: false,
    trigger(tasks) { bursts.push(tasks.map(t => t.id)); return true; },
  });
  const maid = {};
  const dragon = {
    active: false, carrying: false, sync() {}, carryingTask(id) { return this.carrying && this.id === id; },
    offer(task, level, options) {
      this.active = this.carrying = true;
      this.id = task.id;
      arrivals.push([task.id, options.entryPort]);
    },
  };
  const ports = ['logo', 'mouth', 'logo', 'mouth'];
  const serving = new FeedDirector({
    dafeiyu: maid, blowout, resolveEntryPort: () => ports.shift(),
    startDafeiyu(task, marks, options) {
      Object.assign(maid, { active: true, carrying: true, taskId: task.id, swallow: options.onSwallowed });
      arrivals.push([task.id, options.entryPort]);
    },
  }, {}, dragon);
  const tasks = [{ id: '0', agent: 'claude-code' }];
  blowout.syncRunCount(tasks.length);
  for (const [id, agent] of [['1', 'deepseek-harness'], ['2', 'chatgpt'], ['3', 'dsh'], ['4', 'codex']]) {
    const job = { id, agent };
    tasks.push(job);
    serving.sync(tasks);
    blowout.checkAutoTrigger(tasks, null, true);
    serving.offer(job, feedSource(job), 4);
  }
  tasks.splice(3, 1);
  serving.sync(tasks);
  assert.deepEqual(arrivals, [['1', 'logo']]);
  assert.deepEqual(serving.served(tasks).map(t => t.id), ['0']);
  maid.carrying = false;
  assert.equal(maid.swallow(), false);
  assert.ok(blowout.waitingForBite);
  maid.active = false;
  serving.serve();
  assert.deepEqual(arrivals, [['1', 'logo'], ['2', 'mouth'], ['4', 'mouth']]);
  dragon.carrying = false;
  assert.equal(serving.swallowed(), true);
  assert.deepEqual(bursts, [['0', '1', '2', '4']]);
  assert.equal(serving.swallowed(), false);
  blowout.syncRunCount(2);
  blowout.checkAutoTrigger(tasks, null, true);
  blowout.threshold = 5;
  assert.equal(serving.swallowed(), false);
  assert.equal(blowout.waitingForBite, false);
  assert.equal(bursts.length, 1);
});

test('投喂中并发增减不抢跑，撤单不扣冷却，咽下时仍越线才炸一次', () => {
  // 只替换需要画布的演出入口，让并发判断走正式代码。
  const bursts = [];
  const director = Object.assign(Object.create(OverloadBlowoutDirector.prototype), {
    threshold: 11, enabled: true, cooldown: 0, active: false,
    trigger(tasks) { bursts.push(tasks.length); return true; },
  });
  const check = (n, carrying) => director.checkAutoTrigger(Array(n), null, carrying);
  director.syncRunCount(10);
  for (const n of [11, 12, 11, 10]) check(n, true);
  check(10, false);
  assert.deepEqual(bursts, []);
  for (const n of [11, 12, 11]) check(n, true);
  assert.deepEqual(bursts, []);
  check(11, false);
  check(12, false);
  assert.deepEqual(bursts, [11]);
  director.syncRunCount(10);
  director.cooldown = 1;
  check(11, true);
  director.cooldown = 0;
  check(11, false);
  assert.deepEqual(bursts, [11], '冷却内到达的任务不会延迟补炸');
});

test('子代理各自归队后撤下多开，达到自定义肚量时改为加班', () => {
  const parent = { children: [{ done: true }, { done: false }] };
  const queue = { running: [parent], completed: [] };
  assert.equal(sceneFor(queue, 8, noon).key, 'team');
  parent.children[1].done = true;
  assert.equal(sceneFor(queue, 8, noon).key, 'ban');
  queue.running.push(...Array.from({ length: 7 }, () => ({})));
  assert.equal(sceneFor(queue, 8, noon).key, 'overtime');
  assert.equal(sceneFor(queue, 10, noon).key, 'team');
});

test('跨工具抢功和满载报数只看当前主任务、活跃子代理，不照抄会话内容', () => {
  const running = [
    { agent: 'claude-code', title: 'PRIVATE_TITLE', children: [{ done: true }, { done: false }] },
    { agent: 'codex', children: [{ done: false }, { done: false }] },
    { agent: 'PRIVATE_PLUGIN', sessionId: 'PRIVATE_SESSION' },
  ];
  const lines = max => claudeQuips(sceneFor({ running, completed: [] }, max, noon), running, max)
    .map(q => q.text).join('\n');
  assert.match(lines(5), /Codex.*Claude/);
  assert.match(lines(3), /3 单.*3 个跟班.*6 张嘴/);
  running.splice(1, 1);
  assert.doesNotMatch(lines(5), /Codex/);
  assert.match(lines(2), /2 单.*1 个跟班.*3 张嘴/);
  assert.doesNotMatch(lines(2) + lines(5), /PRIVATE/);
  running.shift();
  assert.doesNotMatch(lines(5), /PRIVATE/);
});

test('优先显示真实暂停和限额通知，到期或弹走后按当前追问、负载恢复', () => {
  const queue = { running: [{ followup: true }, {}], completed: [
    { endReason: 'ratelimit', completedAt: noon },
    { endReason: 'accounthold', completedAt: noon + 1000 },
  ] };
  assert.equal(sceneFor(queue, 2, noon + 2000).key, 'ban');
  assert.ok(sceneFor(queue, 2, noon + 2000).hold);
  queue.completed.pop();
  assert.deepEqual(sceneFor(queue, 2, noon + 2000), { key: 'limit', until: noon + 12000 });
  assert.equal(sceneFor(queue, 2, noon + 12000).key, 'retry');
  queue.completed.push({ ...queue.running.shift(), completedAt: noon + 13000 });
  assert.equal(sceneFor(queue, 2, noon + 14000).key, 'retry');
  assert.equal(sceneFor(queue, 2, noon + 25000).key, 'ban');
  queue.completed.push({ endReason: 'failure', followup: true, completedAt: noon + 26000 });
  assert.equal(sceneFor(queue, 2, noon + 27000).key, 'ban');
});

test('长任务在本地 22 点进入加班，次日 6 点切回多开，空闲不加班', () => {
  const queue = { running: [{}, {}], completed: [] };
  const night = new Date(2026, 5, 8, 22).getTime();
  const morning = new Date(2026, 5, 9, 6).getTime();
  assert.deepEqual(sceneFor(queue, 10, night - 1), { key: 'team', until: night });
  assert.deepEqual(sceneFor(queue, 10, night), { key: 'overtime', until: morning });
  assert.deepEqual(sceneFor(queue, 10, morning - 1), { key: 'overtime', until: morning });
  assert.equal(sceneFor(queue, 10, morning).key, 'team');
  assert.equal(sceneFor({ running: [], completed: [] }, 10, night).key, 'ban');
});

test('子代理只计仍在工作的数量，协作加餐会推动主任务跨档', () => {
  const children = [{ done: true }, { done: false }, { done: true }];
  assert.equal(helpers({ children }), 1);
  assert.equal(helpers({}), 0);
  assert.equal(stage(4).remaining, 1);
  assert.deepEqual(stage(4, 1), stage(5));
  assert.equal(stage(12, 6).fraction, 0.5);
});

test('同一场景六档肚量各有第一反应，真实账号暂停不被普通玩笑挤掉', () => {
  const running = [{ agent: 'claude-code', children: [{ done: false }] }];
  for (const key of ['ban', 'team', 'limit', 'retry', 'overtime']) {
    const lines = stages.map((_, level) => claudeQuips({ key, preview: true }, running, 5 + level, level)[0].text);
    assert.equal(new Set(lines).size, stages.length, key);
  }
  const first = level => claudeQuips({ key: 'team' }, running, 5 + level, level)[0].text;
  assert.match(first(0), /实习生/);
  assert.match(first(4), /查岗/);
  assert.match(first(5), /法人.*器官/);
  const held = level => claudeQuips({ key: 'ban', hold: true }, running, 10, level);
  assert.deepEqual(held(0), held(5));
  assert.match(held(5)[0].text, /Bye/);
});

test('点名只认活跃子代理，答到从各自主任务球出来，空场排练不改队列', () => {
  const jobs = [
    { id: 'left', title: 'private', children: [{ done: true }, { done: false, role: 'secret' }] },
    { id: 'right', children: [{ done: false }, { done: false }] },
  ];
  assert.deepEqual(rollCallCast(jobs), { total: 3, byTask: false, turns: [
    { parent: 'left', count: 1 }, { parent: 'right', count: 1 }, { parent: 'right', count: 1 },
  ] });
  jobs.pop();
  const before = structuredClone(jobs);
  assert.equal(rollCallCast(jobs).turns.length, 0);
  assert.equal(rollCallCast(jobs, { preview: true }).turns.length, 3);
  assert.deepEqual(jobs, before);
});

test('炸肚后先查在岗子代理，人手不够时查会话，正常查岗不把主任务算成助手', () => {
  const jobs = Array.from({ length: 11 }, (_, i) => ({ id: 't' + i, children: [] }));
  const after = () => rollCallCast(jobs, { afterBlowout: true });
  jobs[2].children.push({ done: false }, { done: false });
  assert.equal(after().total, 2);
  assert.deepEqual(after().turns.map(t => t.parent), ['t2', 't2']);
  jobs[2].children[0].done = true;
  assert.equal(rollCallCast(jobs).turns.length, 0);
  const cast = after();
  assert.ok(cast.byTask);
  assert.equal(cast.total, 11);
  assert.equal(cast.turns.length, 8);
  assert.equal(cast.turns.at(-1).count, 4);
  jobs.splice(1);
  assert.equal(after().turns.length, 0);
  jobs.pop();
  assert.equal(after().turns.length, 0);
  assert.equal(rollCallCast(jobs, { afterBlowout: true, preview: true }).turns.length, 3);
});

test('大量子代理合并答到，账本总数仍然准确', () => {
  const many = [{ id: 'main', children: Array.from({ length: 53 }, (_, i) => ({ done: i % 5 === 0 })) }];
  const { total, turns } = rollCallCast(many);
  assert.equal(total, 42);
  assert.ok(turns.length <= 8);
  assert.equal(turns.reduce((sum, turn) => sum + turn.count, 0), total);
});

test('预览与实际阈值使用相同加成，基础肚量不被覆盖', () => {
  assert.deepEqual(capacity({}, 5), { max: 10, threshold: 11 });
  const base = Object.freeze({ watermelonMax: 8, overloadThreshold: 12 });
  assert.deepEqual(capacity(base, 5), { max: 13, threshold: 17 });
  assert.deepEqual(capacity(base, 0), { max: 8, threshold: 12 });
  assert.deepEqual(capacity({ watermelonMax: 7, overloadThreshold: 4 }, 2), { max: 9, threshold: 9 });
});

test('缩到最小仍能放下最多 13 个主任务位，格子不互相遮盖', () => {
  for (const [rx, ry] of [[29, 16], [59, 30], [137, 68]]) {
    for (let count = 1; count <= 13; count++) {
      const { step, slots } = bellySlots(count, rx, ry);
      const radius = step * 12 / 27;
      assert.ok(step > 0);
      assert.equal(slots.length, count);
      for (const [i, { x, y }] of slots.entries()) {
        assert.ok(Math.abs(x) + radius <= rx && Math.abs(y) + radius <= ry);
        for (const other of slots.slice(i + 1)) {
          assert.ok(Math.hypot(x - other.x, y - other.y) >= radius * 2);
        }
      }
    }
  }
});
