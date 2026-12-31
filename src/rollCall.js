import { createResetKey } from './resetKey.js';
import { dragonSource } from './dragonMeals.js';
import inspector from './inspector.svg?raw';
import './rollCall.css';

const clamp = (n) => Math.max(0, Math.min(1, n));
const ease = (n) => 1 - (1 - clamp(n)) ** 3;
const lerp = (a, b, t) => a + (b - a) * t;
const child = '<i class="kid"></i>';
const first = 4.25;
const curtain = 7.65;

const ROLL_CALL_VOICES = [
  {
    alibi: '就、就哥一个。',
    excuse: '刚学会答到，多练了几遍……',
    caught: ['哥就点了一次 Allow……', '它问的是「允许所有」。'],
    reset: {
      ask: '龙龙！试用号也能领？\n哥排第一！',
      label: '试用剩余',
      value: '0 次',
      clerk: '给您清零啦！',
      parting: '……换个邮箱再来。',
      reply: '大肥龙！清零的是「已用」！\n谁让你清「剩余」了？',
    },
  },
  {
    alibi: '就哥一个，刚吃完。',
    excuse: '刚才那几声……打嗝。',
    caught: ['就一行代码，真就一行。', '……那一行是 npm install。'],
    reset: {
      ask: '龙龙，哥刚读完八百行 CLAUDE.md。\n给哥腾点地方。',
      label: '上下文',
      value: '0 token',
      clerk: '初次见面，请多关照。',
      parting: '……你看。多干净。',
      reply: '初次？咱俩刚……\n你好！请提供一下项目背景。',
    },
  },
  {
    alibi: '哥办的单人自助。',
    excuse: '一个人，多拿几副筷子嘛。',
    caught: ['一人一份，哥记着呢！', '……谁让你们一人答一声的！'],
    reset: {
      ask: '龙龙，差一秒就能续杯！\n帮哥跳过这一秒！',
      label: '还要等',
      value: '5:00:00',
      clerk: '五小时，给您续满了。',
      parting: '……再跳一秒？',
      reply: '刚才是 00:00:01！\n大肥龙，你续的是倒计时啊！',
    },
  },
];

export function helpers(task) {
  return task?.children?.reduce((sum, c) => sum + Number(!c.done), 0) ?? 0;
}

// 炸肚时风控亲眼见过任务球。助手不够点名，就查刚吸回去的并发会话。
export function rollCallCast(running = [], { preview = false, afterBlowout = false, includeDone = false } = {}) {
  const countOf = (task) => (includeDone ? (task?.children?.length || 0) : helpers(task));
  const children = running.reduce((sum, task) => sum + countOf(task), 0);
  const byTask = afterBlowout && children < 2 && running.length >= 2;
  const total = byTask ? running.length : children;
  if (total < 2) {
    if (!preview) return { turns: [], total };
    return { turns: Array.from({ length: 3 }, () => ({ count: 1 })), total: 3, byTask: false };
  }
  // 前七个轮流答到，再多的同声答到。只取球的位置和个数。
  const turns = [];
  for (const task of running) {
    const n = byTask ? 1 : countOf(task);
    for (let i = 0; i < n && turns.length < 8; i++) turns.push({ parent: task.id, count: 1 });
    if (turns.length === 8) break;
  }
  if (total > turns.length) turns.at(-1).count += total - turns.length;
  return { turns, total, byTask };
}

// 计时跟随桌宠帧循环。退出后没有遗留的定时器、任务或可点击区域。
export function createRollCall({ renderer, landmarks, say, hush }) {
  const root = document.createElement('div');
  root.id = 'roll-call';
  root.hidden = true;
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML =
    '<div class="officer">' +
    inspector +
    '</div>' +
    '<div class="question"></div>' +
    '<div class="notice"><div class="paper">仅限<b>封</b>本人</div></div>' +
    '<div class="appeal"><div class="aside"></div>' +
    child +
    '</div>';
  document.body.append(root);
  const get = (selector) => root.querySelector(selector);
  const officer = get('.officer');
  const tally = get('.tally');
  const question = get('.question');
  const notice = get('.notice');
  const appeal = get('.appeal');
  const answers = [];
  const resetKey = createResetKey({ landmarks, renderer, say });
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let play = null;
  let pendingAt = 0;
  let lastCall = -Infinity;
  let voiceCursor = 0;

  function pickVoice() {
    const v = ROLL_CALL_VOICES[voiceCursor % ROLL_CALL_VOICES.length];
    voiceCursor += 1;
    return v;
  }

  function stop() {
    pendingAt = 0;
    if (!play) return;
    play = null;
    root.hidden = true;
    resetKey.stop();
    delete root.dataset.beat;
    hush();
  }

  function seat({ turns, total, byTask }) {
    play.turns = turns;
    play.byTask = byTask;
    play.interval = turns.length > 4 ? 0.34 : 0.45;
    play.answeredAt = first + play.interval * (turns.length - 1) + 0.72;
    while (answers.length < turns.length) {
      const el = document.createElement('div');
      el.className = 'answer';
      el.innerHTML = '<b></b>' + child;
      root.append(el);
      answers.push(el);
    }
    answers.forEach((el, i) => {
      el.hidden = true;
      if (i < turns.length) el.firstChild.textContent = turns[i].count > 1 ? '到！×' + turns[i].count : '到！';
    });
    get('.aside').textContent = byTask
      ? '哥，申诉得新开个会话……\n算第 ' + (total + 1) + ' 单吗？'
      : '哥，写申诉的那个……\n算第 ' + (total + 1) + ' 个吗？';
  }

  function begin(running, { preview = false, afterBlowout = false, withDragon = false } = {}) {
    stop();
    const cast = rollCallCast(running, { preview, afterBlowout, includeDone: !afterBlowout });
    if (!cast.turns.length) return;
    const delay = afterBlowout ? 1800 : 0;
    const start = performance.now() + delay;
    const voice = pickVoice();
    const [alibi, excuse] = afterBlowout ? voice.caught : [voice.alibi, voice.excuse];
    play = { start, preview, afterBlowout, withDragon, alibi, excuse, voice };
    seat(cast);
    tally.textContent = '风控';
    notice.hidden = appeal.hidden = question.hidden = true;
  }

  function beginReset(preview = false) {
    stop();
    const voice = pickVoice();
    play = { preview, reset: true, voice };
    resetKey.begin(performance.now(), voice.reset);
  }

  function place(el, x, y, scale, angle = 0) {
    const value =
      'translate(' +
      Math.round(x) +
      'px,' +
      Math.round(y) +
      'px) rotate(' +
      Math.round(angle) +
      'deg) scale(' +
      scale.toFixed(3) +
      ') translate(-50%,-50%)';
    if (el.style.transform !== value) el.style.transform = value;
  }

  function beat(key, line) {
    if (root.dataset.beat === key) return;
    root.dataset.beat = key;
    question.hidden = !line;
    if (line) question.textContent = line;
    if (key === 'alibi') say(play.alibi, 'smug', 1700);
    if (key === 'excuse') say(play.excuse, 'sweat', 1990);
    if (key === 'panic') say('闭嘴！别再并行了！', 'sweat', 1700);
  }

  function frame(running = []) {
    const now = performance.now();
    if (pendingAt && now >= pendingAt) begin(running);
    if (play?.reset) {
      if (!resetKey.frame(now)) stop();
      return;
    }
    if (!play || now < play.start) return;
    const { turns, interval, start, answeredAt, afterBlowout } = play;
    const t = (now - start) / 1000;
    const rest = t - answeredAt;
    if (rest > curtain) {
      if (afterBlowout && (play.withDragon || running.some((task) => dragonSource(task)))) {
        return beginReset(play.preview);
      }
      return stop();
    }
    if (root.hidden) {
      hush();
      if (!play.preview) lastCall = now;
      root.hidden = false;
    }
    if (t < 0.42) beat('enter');
    else if (t < 2.02) beat('check', afterBlowout ? '刚飞出来那一屋子，\n用的个人版？' : '这个 Max，几个人用？');
    else if (t < 3.76) beat('alibi');
    else if (t < first + 0.42) beat('asking', afterBlowout ? '刚吸回去的，报数。' : 'Claude，点个名。');
    else if (rest < 0) beat('reply');
    else if (rest < 2.02) beat('excuse');
    else if (rest < 3.87)
      beat(rest < 2.83 ? 'hand' : 'sealed', afterBlowout ? '行，帮你彻底闭源。' : '行。那就封你一个。');
    else if (rest < 4.3) beat('leave');
    else if (rest < 5.7) beat('caught');
    else if (rest < 7.15) beat('panic');
    else beat('exit');

    const logo = landmarks.logo;
    const bounds = landmarks.bodyBounds || landmarks.bounds;
    const s = Math.min(1.32, Math.max(0.76, bounds.height / 325));
    const paperScale = Math.min(1.52, Math.max(0.62, logo.radius / 51));
    const x = Math.max(96 * s, logo.x - 182 * s);
    const y = Math.min(bounds.y + bounds.height - 65 * s, logo.y + 31 * s);
    const less = reduced.matches;
    const enter = less ? 1 : ease(t / 0.58);
    const offer = less ? 0 : Math.sin(Math.PI * clamp((rest - 1.89) / 1.32));
    const leave = less ? 0 : ease((rest - 3.87) / 0.6) * (1 - ease((rest - 4.48) / 0.3));
    const end = less ? 0 : clamp((rest - 7.1) / 0.5) ** 2;
    const officerX = lerp(-80 * s, x, enter) + s * (39 * offer - 65 * leave) - (x + 90) * end;
    const hop = less ? 0 : 16 * Math.abs(Math.sin(t * 11)) * (1 - enter) + 9 * Math.abs(Math.sin(leave * 6));
    place(officer, officerX, y - hop, s, less ? 0 : 8 * offer - 12 * leave + 2 * Math.sin(t * 4));
    if (!question.hidden) {
      const qScale = Math.max(0.92, s);
      place(question, Math.max(100 * qScale, x), y - 93 * s, qScale);
    }

    // 从对应的主任务球里探头。手动空场排练才会借用肚皮中央的位置。
    let counted = 0;
    turns.forEach(({ parent, count }, i) => {
      const age = t - first - i * interval;
      const el = answers[i];
      el.hidden = age < 0 || age > 0.95;
      if (age < 0) return;
      counted += count;
      if (el.hidden) return;
      const ball = renderer.bellyOrbs.get(parent)?.sprite;
      const dir = i % 2 ? 1 : -1;
      const sourceX = ball?.x ?? landmarks.belly.x;
      const sourceY = ball?.y ?? landmarks.belly.y;
      const up = less ? 1 : ease(age / 0.24);
      const away = less ? 0 : clamp((age - 0.67) / 0.28);
      const targetX = logo.x + dir * (i % 4 < 2 ? 66 : 113) * s;
      const targetY = landmarks.belly.y + (i % 4 < 2 ? -31 : 8) * s;
      place(
        el,
        lerp(sourceX, targetX, up),
        lerp(sourceY, targetY, up) - away * 16,
        Math.max(0.8, s) * (0.25 + 0.75 * up) * (1 - away),
        dir * 7
      );
    });
    const label = counted > 99 ? '99+' : counted ? counted + (play.byTask ? '单' : '位') : '风控';
    if (tally.textContent !== label) tally.textContent = label;

    notice.hidden = rest < 2.02 || rest > 7.52;
    if (!notice.hidden) {
      const give = less ? 1 : ease((rest - 2.04) / 0.8);
      const lift = ease((rest - 4.2) / 0.26);
      const fall = less ? 0 : clamp((rest - 7) / 0.52);
      place(
        notice,
        lerp(officerX + 65 * s, logo.x, give) + lift * 19 * s,
        lerp(y - 11 * s, logo.y, give) + s * (lift * 25 + 130 * fall ** 2),
        paperScale * (0.65 + 0.35 * give) * (1 - fall),
        -13 + 33 * (1 - give) + 32 * lift + fall * 54
      );
    }
    appeal.hidden = rest < 4.3 || rest > 7.16;
    if (!appeal.hidden) {
      const rise = less ? 1 : ease((rest - 4.3) / 0.3) * (1 - clamp((rest - 6.96) / 0.2));
      const aScale = Math.max(0.88, s);
      place(appeal, logo.x, logo.y - 41 * aScale * rise, rise * aScale);
    }
  }

  return {
    get active() {
      return !!play;
    },
    get resetting() {
      return !!play?.reset;
    },
    get busy() {
      return !!play || !!pendingAt;
    },
    get previewing() {
      return !!play?.preview;
    },
    // 忙碌的子代理从不足两个涨到至少两个时才上门。并发突增稍等 0.9s 合批，整批只查一次；
    // 一旦稽查员已入场开演，哪怕快子代理中途跑完也把整场点名演完（有新子代理进来则动态加人数）。
    update(previous = [], running = [], enabled = true) {
      if (play) {
        if (play.reset) return;
        if (performance.now() - play.start < first * 1000) {
          const cast = rollCallCast(running, play);
          if (cast.turns.length > play.turns.length) {
            seat(cast);
          }
        }
        return;
      }
      const count = (list) => list.reduce((n, task) => n + helpers(task), 0);
      const totalSpawned = (list) => list.reduce((n, task) => n + (task?.children?.length || 0), 0);
      if (count(running) < 2) {
        // 若刚刚已排队触发且同轮子代理总数仍 >=2（快子代理刚结束），不取消已排队的点名
        if (!pendingAt || totalSpawned(running) < 2) pendingAt = 0;
      } else if (enabled && count(previous) < 2 && performance.now() - lastCall > 90_000) {
        pendingAt = performance.now() + 900;
      }
    },
    preview: (running) => begin(running, { preview: true }),
    previewReset: () => beginReset(true),
    afterBlowout: (running, options = {}) => begin(running, { ...options, afterBlowout: true }),
    react(model) {
      if (play?.reset) resetKey.react(model);
    },
    addHitRects: resetKey.addHitRects,
    frame,
    stop,
  };
}
