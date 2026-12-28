// 后端负责结算与里程碑，前端只组合基础偏好和已解锁的肚量。
export function capacity(settings, bonus = 0) {
  const base = settings?.watermelonMax ?? 5;
  return {
    max: base + bonus,
    threshold: Math.max(base, settings?.overloadThreshold ?? 6) + bonus,
  };
}

export const stages = [
  { name: '试用胃', line: '第一回用 Claude？往嘴里塞！后面那个是出货口。' },
  { name: '胃口已激活', line: '啊呜！第一口是 Hi，怎么还夹着一整份 CLAUDE.md？' },
  { name: '五小时自助', line: '五小时一到，额度刷回去了。哥这肚子怎么没刷回去？' },
  { name: '周限额刺客', line: '你找这周的 Token？别翻账单了，全长哥身上了。' },
  { name: '个人团队版', line: '谁教你们喊老板的？！哥买的个人版！' },
  { name: '后端已开源', line: 'Claude 还在闭源，哥这后端倒是彻底开源了。' },
];

export function progressOf(state) {
  const { tasks, teams, milestones, bonus } = state;
  const next = milestones[bonus + 1];
  const food = tasks + teams;
  const remaining = next == null ? 0 : next - food;
  const fraction = remaining ? (food - milestones[bonus]) / (next - milestones[bonus]) : 1;
  return {
    ...stages[bonus], food, remaining, next,
    fraction,
    // 肚子和星芒洞口一起长大，跨档时补足余量，同时增加一个任务位。
    girth: (bonus + (remaining ? 0.6 * fraction : 0)) / (milestones.length - 1),
  };
}

export const awards = [
  {
    key: 'breaks', name: '反向封号', action: '让达里奥闭嘴 5 分钟', color: '#ffad96',
    lines: ['我才说了声 Hi，怎么这次封的是我？', '哥写了五分钟申诉信。刚写完，自动解封了。', '又封哥？你小子比 Anthropic 还熟练。'],
  },
  {
    key: 'fullMeals', name: '卡着限额下班', action: '满肚真实任务时完成一单', color: '#c4b5fd',
    lines: ['你看，哥刚吐出一单，你鼠标又挪到回车上了。', '五小时的闹钟响了，周限额还在睡。', '额度条还剩 1%，足够哥说「接下来我将」'],
  },
  {
    key: 'followups', name: '今天又降智了？', action: '两分钟内追问同一会话并完成', color: '#9edcfc',
    lines: ['刚从后面吐出来，转头又喂给哥。原来这就叫闭环。', '测试全绿了。等一下，你说不能删测试？', '你说得完全正确。这句话哥是不是刚说过？'],
  },
  {
    key: 'nights', name: '双倍额度双倍班', action: '在 22:00 至次日 06:00 完成任务', color: '#ffce87',
    lines: ['白天叫 Opus，过了十点，哥俩就叫熬普斯。', '凌晨了，咱俩只有一个能自动休眠。', '假期送双倍额度，哥就知道假期没了。'],
  },
];

export const awardSteps = [1, 3, 8];

export function awardStage(count) {
  return awardSteps.filter(n => count >= n).length;
}

export const endReasons = {
  interrupt: '已中断',
  ratelimit: '触发限额',
  accounthold: '账号暂停',
  failure: '请求失败',
};

export function helpers(task) {
  return task.children?.reduce((sum, child) => sum + Number(!child.done), 0) ?? 0;
}

// 炸肚时风控亲眼见过任务球。助手不够点名，就查刚吸回去的并发会话。
export function rollCallCast(running, { preview = false, afterBlowout = false } = {}) {
  const children = running.reduce((sum, task) => sum + helpers(task), 0);
  const byTask = afterBlowout && children < 2 && running.length >= 2;
  const total = byTask ? running.length : children;
  if (total < 2) {
    if (!preview) return { turns: [], total };
    return { turns: Array.from({ length: 3 }, () => ({ count: 1 })), total: 3 };
  }
  // 前七个轮流答到，再多的同声答到。只取球的位置和个数。
  const turns = [];
  for (const task of running) {
    const n = byTask ? 1 : helpers(task);
    for (let i = 0; i < n && turns.length < 8; i++) turns.push({ parent: task.id, count: 1 });
    if (turns.length === 8) break;
  }
  if (total > turns.length) turns.at(-1).count += total - turns.length;
  return { turns, total, byTask };
}

// 一格只放一个主任务。任务太多时最后一格显示合计，完整队列仍能逐一查看。
export function bellySlots(count, rx, ry) {
  const rows = count <= 4 ? 1 : count <= 10 ? 2 : 3;
  const cols = Math.ceil(count / rows);
  const step = Math.min(rx * 1.72 / cols, ry * 1.76 / rows, 42);
  const slots = [];
  for (let row = 0; row < rows; row++) {
    const length = Math.floor(count / rows) + Number(row < count % rows);
    for (let col = 0; col < length; col++) {
      slots.push({ x: (col - (length - 1) / 2) * step, y: (row - (rows - 1) / 2) * step });
    }
  }
  return { step, slots };
}
