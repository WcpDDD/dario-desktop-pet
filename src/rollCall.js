import { voices } from './claudeQuips.js';
import { helpers, rollCallCast } from './growth.js';
import { createResetKey } from './resetKey.js';
import { dragonSource } from './dragonMeals.js';
import inspector from './inspector.svg?raw';
import './rollCall.css';

const clamp = n => Math.max(0, Math.min(1, n));
const ease = n => 1 - (1 - clamp(n)) ** 3;
const lerp = (a, b, t) => a + (b - a) * t;
const child = '<i class="kid"></i>';
const first = 4.25;
const curtain = 7.65;

// 计时跟随桌宠帧循环。退出后没有遗留的定时器、任务或可点击区域。
export function createRollCall({ renderer, landmarks, say, hush }) {
  const root = document.createElement('div');
  root.id = 'roll-call';
  root.hidden = true;
  root.setAttribute('aria-hidden', 'true');
  root.innerHTML = '<div class="officer">' + inspector + '</div>'
    + '<div class="question"></div>'
    + '<div class="notice"><div class="paper">仅限<b>封</b>本人</div></div>'
    + '<div class="appeal"><div class="aside"></div>' + child + '</div>';
  document.body.append(root);
  const get = selector => root.querySelector(selector);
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
    play.interval = turns.length > 4 ? .34 : .45;
    play.answeredAt = first + play.interval * (turns.length - 1) + .72;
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

  function begin(running, level, { preview = false, afterBlowout = false, withDragon = false } = {}) {
    stop();
    const cast = rollCallCast(running, { preview, afterBlowout });
    if (!cast.turns.length) return;
    // 最后一颗球吸回去才会走到这里。留一拍读完第四句，再让风控打断。
    const delay = afterBlowout ? 1800 : 0;
    const start = performance.now() + delay;
    const voice = voices[level] ?? voices[0];
    const [alibi, excuse] = afterBlowout ? voice.caught : [voice.alibi, voice.excuse];
    play = { start, preview, afterBlowout, withDragon, alibi, excuse, level };
    seat(cast);
    tally.textContent = '风控';
    notice.hidden = appeal.hidden = question.hidden = true;
  }

  function beginReset(level, preview) {
    stop();
    play = { preview, reset: true };
    resetKey.begin(performance.now(), (voices[level] ?? voices[0]).reset);
  }

  function place(el, x, y, scale, angle = 0) {
    const value = 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px) rotate('
      + Math.round(angle) + 'deg) scale(' + scale.toFixed(3) + ') translate(-50%,-50%)';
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

  function frame(running, level) {
    const now = performance.now();
    if (pendingAt && now >= pendingAt) begin(running, level);
    if (play?.reset) {
      if (!resetKey.frame(now)) stop();
      return;
    }
    if (!play || now < play.start) return;
    const { turns, interval, start, answeredAt, afterBlowout } = play;
    const t = (now - start) / 1000;
    const rest = t - answeredAt;
    if (rest > curtain) {
      if (afterBlowout && (play.withDragon || running.some(dragonSource))) return beginReset(play.level, play.preview);
      return stop();
    }
    if (root.hidden) {
      hush();
      if (!play.preview) lastCall = now;
      root.hidden = false;
    }
    if (t < .42) beat('enter');
    else if (t < 2.02) beat('check', afterBlowout ? '刚飞出来那一屋子，\n用的个人版？' : '这个 Max，几个人用？');
    else if (t < 3.76) beat('alibi');
    else if (t < first + .42) beat('asking', afterBlowout ? '刚吸回去的，报数。' : 'Claude，点个名。');
    else if (rest < 0) beat('reply');
    else if (rest < 2.02) beat('excuse');
    else if (rest < 3.87) beat(rest < 2.83 ? 'hand' : 'sealed',
      afterBlowout ? '行，帮你彻底闭源。' : '行。那就封你一个。');
    else if (rest < 4.3) beat('leave');
    else if (rest < 5.7) beat('caught');
    else if (rest < 7.15) beat('panic');
    else beat('exit');

    const logo = landmarks.logo;
    const bounds = landmarks.bodyBounds || landmarks.bounds;
    const s = Math.min(1.32, Math.max(.76, bounds.height / 325));
    const paperScale = Math.min(1.52, Math.max(.62, logo.radius / 51));
    const x = Math.max(96 * s, logo.x - 182 * s);
    const y = Math.min(bounds.y + bounds.height - 65 * s, logo.y + 31 * s);
    const less = reduced.matches;
    const enter = less ? 1 : ease(t / .58);
    const offer = less ? 0 : Math.sin(Math.PI * clamp((rest - 1.89) / 1.32));
    const leave = less ? 0 : ease((rest - 3.87) / .6) * (1 - ease((rest - 4.48) / .3));
    const end = less ? 0 : clamp((rest - 7.1) / .5) ** 2;
    const officerX = lerp(-80 * s, x, enter) + s * (39 * offer - 65 * leave) - (x + 90) * end;
    const hop = less ? 0 : 16 * Math.abs(Math.sin(t * 11)) * (1 - enter) + 9 * Math.abs(Math.sin(leave * 6));
    place(officer, officerX, y - hop, s, less ? 0 : 8 * offer - 12 * leave + 2 * Math.sin(t * 4));
    if (!question.hidden) {
      const qScale = Math.max(.92, s);
      place(question, Math.max(100 * qScale, x), y - 93 * s, qScale);
    }

    // 从对应的主任务球里探头。手动空场排练才会借用肚皮中央的位置。
    let counted = 0;
    turns.forEach(({ parent, count }, i) => {
      const age = t - first - i * interval;
      const el = answers[i];
      el.hidden = age < 0 || age > .95;
      if (age < 0) return;
      counted += count;
      if (el.hidden) return;
      const ball = renderer.bellyOrbs.get(parent)?.sprite;
      const dir = i % 2 ? 1 : -1;
      const sourceX = ball?.x ?? landmarks.belly.x;
      const sourceY = ball?.y ?? landmarks.belly.y;
      const up = less ? 1 : ease(age / .24);
      const away = less ? 0 : clamp((age - .67) / .28);
      const targetX = logo.x + dir * (i % 4 < 2 ? 66 : 113) * s;
      const targetY = landmarks.belly.y + (i % 4 < 2 ? -31 : 8) * s;
      place(el, lerp(sourceX, targetX, up), lerp(sourceY, targetY, up) - away * 16,
        Math.max(.8, s) * (.25 + .75 * up) * (1 - away), dir * 7);
    });
    const label = counted > 99 ? '99+' : counted ? counted + (play.byTask ? '单' : '位') : '风控';
    if (tally.textContent !== label) tally.textContent = label;

    notice.hidden = rest < 2.02 || rest > 7.52;
    if (!notice.hidden) {
      const give = less ? 1 : ease((rest - 2.04) / .8);
      const lift = ease((rest - 4.2) / .26);
      const fall = less ? 0 : clamp((rest - 7) / .52);
      place(notice, lerp(officerX + 65 * s, logo.x, give) + lift * 19 * s,
        lerp(y - 11 * s, logo.y, give) + s * (lift * 25 + 130 * fall ** 2),
        paperScale * (.65 + .35 * give) * (1 - fall), -13 + 33 * (1 - give) + 32 * lift + fall * 54);
    }
    appeal.hidden = rest < 4.3 || rest > 7.16;
    if (!appeal.hidden) {
      const rise = less ? 1 : ease((rest - 4.3) / .3) * (1 - clamp((rest - 6.96) / .2));
      const aScale = Math.max(.88, s);
      place(appeal, logo.x, logo.y - 41 * aScale * rise, rise * aScale);
    }
  }

  return {
    get active() { return !!play; },
    get resetting() { return !!play?.reset; },
    get busy() { return !!play || !!pendingAt; },
    get previewing() { return !!play?.preview; },
    // 忙碌的子代理从不足两个涨到至少两个时才上门。并发突增先等一拍，整批只查一次。
    update(previous, running, enabled) {
      if (play) {
        if (play.reset) return;
        if (performance.now() - play.start < first * 1000) {
          // 报数前重新核对在场的人。第一声「到」之后，保留风控记下的名单。
          const cast = rollCallCast(running, play);
          if (!cast.turns.length) return stop();
          seat(cast);
        }
        return;
      }
      const count = list => list.reduce((n, task) => n + helpers(task), 0);
      if (count(running) < 2) {
        stop();
      } else if (enabled && count(previous) < 2 && performance.now() - lastCall > 90_000) {
        pendingAt = performance.now() + 2200;
      }
    },
    preview: (running, level) => begin(running, level, { preview: true }),
    previewReset: level => beginReset(level, true),
    afterBlowout: (running, level, options) => begin(running, level, { ...options, afterBlowout: true }),
    react(model) { if (play?.reset) resetKey.react(model); },
    addHitRects: resetKey.addHitRects,
    frame,
    stop,
  };
}
