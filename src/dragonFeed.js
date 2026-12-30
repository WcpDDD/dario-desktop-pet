import { biteTiming, DragonTray, platterOffset, traySlot } from './dragonMeals.js';
import { createDragonQuips, servingKind } from './dragonQuips.js';
import { clamp, drawDragon, ease, mix, place, reducedMotion, stageSize } from './dragonStage.js';

const marks = { codex: 'CX', chatgpt: 'GPT', 'codex-cli': '>_' };
const sampleSources = ['codex', 'chatgpt', 'codex-cli'];
const bowDuration = 2030;

// 掌心、入口和任务球对齐。每颗单独按，最后一颗弹起来再叠掌补一下。
function pressure(t, timing) {
  let at = timing.first;
  for (const hit of timing.presses) {
    if (Math.abs(t - hit) < Math.abs(t - at)) at = hit;
  }
  const since = t - at;
  const quick = timing.presses.length > 2 && at < timing.last;
  // 和大肥鱼同样的 85ms 爆冲。连按时缩短回弹，最后一掌多压一拍。
  const hit = clamp((since + 85) / 85) ** 3;
  const push = hit * (1 - (quick ? ease((since - 32) / 90) : ease((since - 105) / 215)));
  return { since, push };
}

// 仅保留在途任务的 ID、来源、入口和追问标志，子代理和结算仍由真实队列管理。
export function createDragonFeed({ renderer, landmarks, say, hush, maySpeak, onLand }) {
  const root = document.createElement('div');
  root.id = 'dragon-feed';
  root.className = 'dragon-stage';
  root.hidden = true;
  root.innerHTML = '<div class="dragon-actor"></div><div class="dragon-platter" aria-hidden="true"></div>'
    + '<div class="dragon-line"></div><span class="dragon-heart" aria-hidden="true">♥</span>'
    + '<div class="dragon-smack" aria-hidden="true">啪</div>';
  document.body.append(root);
  const actor = root.querySelector('.dragon-actor');
  const platter = root.querySelector('.dragon-platter');
  const balls = [];
  const prompt = root.querySelector('.dragon-line');
  const heart = root.querySelector('.dragon-heart');
  const smack = root.querySelector('.dragon-smack');
  const draw = createDragonQuips();
  let meal = null;
  let logoApertureOverride = null;

  function seal() {
    if (!meal.peeled) return;
    renderer.blowout.snapBackBandaid();
    meal.peeled = false;
  }

  function stop() {
    if (!meal) return;
    const prev = meal;
    seal();
    if ((prev.preview && !prev.laughed) || (!prev.landed && !prev.silent)) hush();
    meal = null;
    logoApertureOverride = null;
    root.hidden = true;
    prev.onIdle?.();
  }

  function describe() {
    const { tray } = meal;
    const task = tray.items.find(item => !item.withdrawn);
    root.dataset.source = task.source;
    if (meal.port !== task.entryPort) {
      seal();
      meal.port = root.dataset.port = task.entryPort;
      meal.seat = null;
      meal.hasBandaid = meal.port === 'logo' && renderer.blowout.hasVisibleBandaid();
    }
    if (!meal.launched && (meal.layoutCount !== tray.items.length || tray.items.some(item => !item.slot))) {
      const count = tray.items.length;
      meal.layoutCount = count;
      meal.timing = biteTiming(count, !!meal.story || meal.script?.dialogue);
      meal.restacked = performance.now();
      meal.previousOffset = meal.offset ?? 0;
      meal.offset = platterOffset(count);
      tray.items.forEach((item, i) => {
        const slot = traySlot(i, count);
        item.before = item.slot ?? { ...slot, y: slot.y - 28, size: .3 };
        item.slot = slot;
      });
    }
    platter.style.width = (54 + 2 * meal.offset) + 'px';
    // 同时最多六颗。复用节点，结束或撤单时不会把上一盘的球留在画面里。
    while (balls.length < tray.items.length) {
      const ball = document.createElement('div');
      ball.className = 'dragon-ball';
      root.insertBefore(ball, actor);
      balls.push(ball);
    }
    balls.forEach((ball, i) => {
      const item = tray.items[i];
      ball.hidden = !item || item.withdrawn || item.landed;
      if (ball.hidden) return;
      ball.dataset.source = item.source;
      ball.textContent = item.badge || marks[item.source];
    });
  }

  // 端稳再开口。拼盘、撤单可以改变戏码，同一盘增减球和子代理更新都不重新抽词。
  function cast() {
    const { tray } = meal;
    const first = tray.items.find(item => !item.withdrawn);
    const kind = servingKind({
      source: first.source, followup: first.followup, count: tray.count,
      served: tray.served, overflow: meal.overflow && !tray.waiting.size,
      entryPort: meal.port, hasBandaid: meal.hasBandaid,
    });
    if (meal.kind === kind) return;
    meal.kind = kind;
    const encore = meal.encore && (kind === 'refill' || kind === 'logoMixed' || kind === 'logo');
    meal.script = meal.story ?? (encore ? meal.encore : draw(kind, meal.level, meal.preview));
    if (!meal.launched) meal.timing = biteTiming(tray.items.length, !!meal.story || meal.script.dialogue);
    meal.spoken = null;
  }

  function dragonSays(text, x, y, s, pressing = false) {
    prompt.hidden = meal.silent || !text;
    if (prompt.hidden) return;
    if (prompt.textContent !== text) prompt.textContent = text;
    // 退回端盘位时指向龙角。俯身硬塞时，留给达里奥左侧，龙龙在右侧接话。
    prompt.classList.toggle('at-hand', pressing);
    const half = prompt.offsetWidth * .5;
    const cx = Math.min(pressing ? x + 88 * s + half : x + 12, innerWidth - half - 8);
    const cy = pressing ? y - 24 * s : y - 92 * s - prompt.offsetHeight * .5 - 8;
    place(prompt, cx, Math.max(prompt.offsetHeight * .5 + 8, cy));
  }

  function answer(t) {
    const { script, timing, tray } = meal;
    if (!script || meal.silent || t < timing.protest) return;
    let text = script.protest;
    if (typeof script.impact === 'function' || tray.items.length > 1) {
      // 已经喊出来的那一声不因中途撤单倒退；未触碰过的球直接略过。
      const pressed = tray.items.filter((item, i) => {
        if (!item.withdrawn && t >= timing.presses[i]) item.pressed = true;
        return item.pressed;
      }).length;
      if (pressed) {
        if (typeof script.impact === 'function') text = script.impact(pressed);
        else text = t < timing.last ? (meal.port === 'logo' ? '嗷！' : '唔！').repeat(pressed) : script.impact;
      }
    } else if (t >= timing.first - 20) text = script.impact;
    if (text !== meal.spoken) {
      meal.spoken = text;
      say(text, 'sweat', timing.land - t + 410);
    }
  }

  function refill(now) {
    const { tray } = meal;
    seal();
    const next = tray.waiting.values().next().value;
    meal.encore = next?.entryPort === meal.port && !meal.landed && tray.count && meal.script?.encore?.(tray.count);
    meal.hits = 0;
    tray.next();
    meal.landed = false;
    meal.launched = false;
    meal.kind = null;
    meal.script = null;
    meal.start = now - 530;
    meal.offset = 0;
    describe();
  }

  function offer(task, level = 0, { preview = false, overflow = false, story, samples = 1, entryPort = renderer.resolveEntryPort(), onSwallowed, onIdle, allowAnyAgent = true } = {}) {
    const now = performance.now();
    const fresh = !meal || preview || meal.preview || meal.laughed
      || now - meal.start >= meal.timing.land + bowDuration;
    if (fresh) {
      hush();
      renderer.hooks.onSfx?.('dafeiyu_arrive');
      const silent = !preview && !maySpeak();
      meal = { start: now, level, preview, story, silent, hits: 0, tray: new DragonTray(), landed: false,
        samples: preview ? samples : 1, sampleIndex: 1, taskId: task?.id || null, onSwallowed, onIdle };
    } else if (now - meal.start >= meal.timing.jump) {
      meal.launched = true;
    }
    meal.tray.add(task, !meal.launched, entryPort, allowAnyAgent);
    meal.overflow = overflow;
    root.hidden = false;
    if (meal.landed && meal.tray.waiting.size) refill(now);
    else describe();
    frame(now);
  }

  function sync(running) {
    if (!meal) return;
    if (meal.preview) return stop();
    // 球已经咽下，任务结算也让她说完最后一句。
    if (meal.landed) return;
    const now = performance.now();
    const { tray } = meal;
    if (now - meal.start >= meal.timing.jump) meal.launched = true;
    tray.sync(running, !meal.launched);
    if (meal.overflow && running.length < renderer.blowout.threshold) meal.overflow = false;
    if (!tray.count) return tray.waiting.size ? refill(now) : stop();
    describe();
  }

  function react(model) {
    if (!meal || reducedMotion.matches || renderer.blowout.active) {
      logoApertureOverride = null;
      return;
    }
    const t = performance.now() - meal.start;
    const { jump, land, swallows } = meal.timing;
    if (t > land) {
      logoApertureOverride = null;
      return;
    }
    const shake = clamp((t - 390) / 1100);
    const open = ease((t - jump) / 360) * (1 - ease((t - swallows.at(-1)) / 270));
    const { push } = pressure(t, meal.timing);
    const gulp = Math.max(...swallows.map((at, i) => Math.sin(Math.PI * clamp((t - at) / (i === swallows.length - 1 ? 420 : 240)))));
    const logo = meal.port === 'logo';
    if (push > 0) {
      renderer.shakeOffset.x = -8 * push;
      renderer.shakeOffset.y = (logo ? -12 : 9) * push;
    }
    if (logo) {
      const ap = -.78 * shake * (1 - open) + 1.18 * open + .34 * push;
      logoApertureOverride = ap;
      renderer.logoAperture = ap;
      model.setParameterValueById('Param', Math.max(-0.95, Math.min(1.0, -ap * 0.68)));
    } else {
      logoApertureOverride = null;
    }
    // 扭头拒单、盯盘、被迫张嘴，手落下时缩脖子闭眼。不会把表情写回存档。
    model.setParameterValueById('ParamEyeBallX', .92 * (1 - open));
    model.setParameterValueById('ParamEyeBallY', logo ? -.95 + 2 * push : -.5 + open);
    model.setParameterValueById('ParamAngleX', Math.sin(shake * Math.PI * 6) * 29 + 5 * open);
    model.setParameterValueById('ParamAngleY', logo ? -18 * shake + 38 * push : 12 * open - 27 * push - 19 * gulp);
    model.addParameterValueById('ParamBodyAngleY', -8 * push);
    model.addParameterValueById('ParamAngleZ', 10 * push);
    model.setParameterValueById('ParamMouthOpenY', logo ? .15 + 1.25 * push : 2 * open + .14 * gulp);
    model.setParameterValueById('ParamMouthForm', -.64 + .88 * open);
    model.setParameterValueById('Param9', Math.max(shake, open));
    model.setParameterValueById('ParamBrowLY', -.9 * shake);
    model.setParameterValueById('ParamBrowRY', -.9 * shake);
    if (t > jump) {
      const eyes = logo ? 1.5 - 1.25 * gulp : 1.32 - 1.1 * push;
      model.setParameterValueById('ParamEyeLOpen', eyes);
      model.setParameterValueById('ParamEyeROpen', eyes);
    }
  }

  // 从银盘上的小山散成一列，前一颗刚挤进去，后一颗就沿着同一个入口顶上去。
  function serveBalls(t, s, trayX, trayY, bx, by, size, jump, arc, less, stack) {
    const { belly } = landmarks;
    const port = landmarks[meal.port];
    const { items } = meal.tray;
    const { swallows } = meal.timing;
    platter.hidden = items.length < 2 || jump > 0;
    if (!platter.hidden) place(platter, trayX - meal.offset * s, trayY + 2 * s, s);
    const spacing = Math.min(42 * s, (port.x - 24 * s) / Math.max(1, items.length - 1));
    let eaten = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.withdrawn || item.landed) { eaten++; continue; }
      const ball = balls[i];
      // 只在单颗特写时翻面。拼盘、静音和入肚后的球始终保留原来源。
      const faces = !meal.silent && items.length === 1 && meal.script?.faces;
      const flip = t - meal.timing.retort;
      const label = faces && t >= 535 ? faces[flip >= 0 ? 1 : 0] : (item.badge || marks[item.source]);
      if (ball.textContent !== label) ball.textContent = label;
      const turn = faces && !less ? Math.max(.06, clamp(Math.abs(flip) / 125)) : 1;
      if (t >= swallows[i]) {
        const travel = i === items.length - 1 ? 420 : 240;
        const fall = clamp((t - swallows[i]) / travel);
        eaten += ease((t - swallows[i]) / 170);
        if (fall >= 1) {
          item.landed = ball.hidden = true;
          if (!less) renderer.bellyJiggleVel += 3;
        } else {
          place(ball, mix(bx, belly.x, fall), mix(port.y, belly.y, fall), s * (.55 - .18 * fall));
        }
        continue;
      }
      const { slot, before } = item;
      const rank = i - eaten;
      const hop = less ? 0 : Math.sin(Math.PI * rank) * 8;
      const x = mix(trayX + mix(before.x, slot.x, stack) * s, bx - rank * spacing, ease(jump));
      const y = mix(trayY + mix(before.y, slot.y, stack) * s, by + (6 * rank - hop) * s, jump) - arc * (58 + 8 * i) * s;
      const scale = mix(mix(before.size, slot.size, stack) * s, mix(size, .9 * s, clamp(rank)), jump);
      place(ball, x, y, scale, { width: turn });
    }
  }

  // 按照原画里托盘和手套的位置反算人物坐标。按住时，手跟着摇动的嘴或星芒走。
  function serve(t, x, y, s, less) {
    const port = landmarks[meal.port];
    const { jump: jumpAt, first: firstPress, last: secondPress, swallows } = meal.timing;
    const enter = less ? 1 : ease(t / 530);
    const jump = clamp((t - jumpAt) / 435);
    const release = clamp((t - swallows.at(-1)) / 420);
    const { push, since } = pressure(t, meal.timing);
    const size = s * (1 - (t < secondPress - 150 ? .32 : .45) * push);
    // 满盘时向右挪半步，别把已经在肚子里的球盖住。
    const stack = less ? 1 : ease((meal.start + t - meal.restacked) / 180);
    const shift = mix(meal.previousOffset, meal.offset, stack);
    x += Math.min(innerWidth - 111 * s - x, shift * 1.75 * s) * (1 - release);
    // 双膝贴地滑入，刹住时盘子和人一起向前探，再收回膝前。
    const brake = less ? 0 : Math.sin(Math.PI * clamp((t - 250) / 400));
    const trayX = mix(window.innerWidth + 155 * s, x, enter) - 12 * brake * s;
    const trayY = y + 4 * brake * s;
    const pose = t < 475 ? 0 : t < jumpAt ? 1 : t < jumpAt + 240 ? 2 :
      t < firstPress - 105 ? 3 : t < secondPress - 150 ? 4 : 5;
    const bx = port.x + ((meal.port === 'mouth' ? 10 : 4) + 9 * (1 - push)) * s;
    const by = port.y - (11 - 13 * push) * s;
    const arc = less ? 0 : Math.sin(Math.PI * jump);
    const sliding = !less && pose === 0;
    serveBalls(t, s, trayX - (sliding ? 59 : 65) * s, trayY + (sliding ? 7 : 2) * s,
      bx, by, size, jump, arc, less, stack);
    let speechX = x, speechY = y, speechScale = s;
    if (pose < 2 || less) {
      drawDragon(actor, 'kneel', sliding ? 0 : 1, trayX, trayY, s);
    } else {
      // 塞嘴时从右侧斜着压下来，把达里奥的眼睛露出来。以掌心为轴，球始终压在手底。
      const reach = ease(jump) * (1 - release);
      const angle = meal.port === 'mouth' ? .48 * reach : 0;
      const cos = Math.cos(angle), sin = Math.sin(angle);
      const hands = pose === 3 ? 70 : 81;
      const palmX = 46 * cos + hands * sin;
      const palmY = hands * cos - 46 * sin;
      const gloveY = by - 13 * size;
      const top = 99 * (cos + sin);
      const fit = Math.min(s, (gloveY - 5) / (palmY + top));
      speechScale = mix(s, fit, reach);
      speechX = mix(x, bx + palmX * fit, reach) + 32 * s * arc;
      speechY = Math.max(top * speechScale + 3, mix(y, gloveY - palmY * fit, reach));
      drawDragon(actor, 'feed', release > .2 ? 2 : pose, speechX, speechY, speechScale, { angle });
    }
    smack.hidden = less || since < -35 || since > 225;
    if (!smack.hidden) {
      const multiple = swallows.length > 1;
      place(smack, bx - 72 * s, port.y - (multiple ? 56 : 8) * s - since * .055, s);
    }
    heart.hidden = t < 420 || t >= jumpAt;
    if (!heart.hidden) place(heart, trayX + 43 * s, trayY - (less ? 91 : 86 + 16 * Math.sin(t / 320)) * s, s);
    const pressing = !less && t >= jumpAt + 140 && release < .65;
    const line = t >= meal.timing.retort && meal.script?.jam ? meal.script.jam : meal.script?.offer;
    dragonSays(line, speechX, speechY, speechScale, pressing);
    answer(t);
  }

  function frame(now) {
    if (!meal) return;
    const t = now - meal.start;
    const less = reducedMotion.matches;
    // 试播逐单上盘，共用同一条时间线。Esc 或真实事件打断后没有定时器补单。
    const interval = meal.samples === 10 ? 140 : 340;
    while (meal.sampleIndex < meal.samples && t >= meal.sampleIndex * interval) {
      const index = meal.sampleIndex++;
      meal.tray.add({ id: 'preview-' + index, agent: sampleSources[index % sampleSources.length] }, true, renderer.resolveEntryPort());
      describe();
    }
    meal.silent = !meal.preview && !maySpeak();
    if (!meal.silent && !meal.landed && t >= 360 && (!meal.script || !meal.launched)) cast();
    const { jump: jumpAt, first: firstPress, last: secondPress, land: landedAt } = meal.timing;
    const leaveAt = landedAt + bowDuration;
    if (t >= jumpAt) meal.launched = true;
    if (!meal.landed) {
      if (meal.hasBandaid && !meal.peeled && t >= jumpAt && t < landedAt) {
        meal.peeled = renderer.blowout.triggerBandaidPeel((landedAt - t) / 1000 + .2);
      }
      const hits = meal.timing.presses.filter(at => at <= t).length;
      if (hits > meal.hits) {
        meal.hits = hits;
        renderer.hooks.onSfx?.(meal.port === 'logo' ? 'logo_stuff' : 'dafeiyu_poke');
      }
    }
    if (!meal.landed && t >= landedAt) {
      seal();
      renderer.hooks.onSfx?.('dafeiyu_gulp');
      balls.forEach(ball => { ball.hidden = true; });
      if (meal.tray.waiting.size) {
        refill(now);
        return frame(now);
      }
      meal.landed = true;
      logoApertureOverride = null;
      platter.hidden = heart.hidden = smack.hidden = prompt.hidden = true;
      if (!less) renderer.bellyJiggleVel += 6.8;
      const bow = meal.script?.bow;
      meal.parting = typeof bow === 'function' ? bow(meal.tray.count) : bow;
      const swCb = meal.onSwallowed;
      meal.onSwallowed = null;
      swCb?.();
      meal.laughed = (!meal.preview || meal.overflow) && Boolean(onLand?.(meal.preview, meal.script?.overload));
    }
    const { scale, floor } = stageSize(landmarks);
    const port = landmarks[meal.port];
    // 托盘不跟摇头一起甩动。满级时给龙角和气泡留出空间。
    if (!meal.seat || Math.abs(meal.seat.scale - scale) > .05 || meal.seat.width !== innerWidth) {
      const s = Math.min(1.09 * scale, Math.max(.68, (port.y - 9) / 172));
      const x = Math.min(innerWidth - 115 * s, port.x + 177 * s);
      const y = Math.min(floor - 126 * s, port.y + 102 * s);
      meal.seat = { x, y, s, width: innerWidth, scale };
    }
    const { x, y, s } = meal.seat;
    const beat = t < 475 ? 'enter' : t < jumpAt ? 'offer' : t < firstPress - 150 ? 'windup'
      : t < secondPress - 150 ? 'push' : t < secondPress + 100 ? 'push-again' : !meal.landed ? 'gulp'
      : meal.laughed ? 'oops' : t < leaveAt ? 'bow' : 'exit';
    if (root.dataset.beat !== beat) root.dataset.beat = beat;
    if (!meal.landed) {
      serve(t, x, y, s, less);
    } else if (meal.laughed) {
      // 看着真喷出来才笑，低帧率时也不提前离场。
      const { phase, phaseTime } = renderer.blowout;
      if (phase === 'idle' || (phase === 'aftermath' && !meal.script?.parting)) return stop();
      const laughing = phase === 'erupt' && phaseTime > .18 || phase === 'vacuum' && phaseTime > .48;
      const giggle = less || !laughing ? 0 : Math.sin(t / 53);
      drawDragon(actor, 'kneel', laughing ? 3 : 2, x, y - 2 * s * giggle, s, { angle: .036 * giggle });
      // 先让他喊出声，再接话。按实际喷出和倒吸的进度走，任务多少、帧率高低都不会抢词。
      const line = phase === 'erupt' && phaseTime >= .32 ? meal.script?.watch
        : phase === 'vacuum' && phaseTime >= .45 ? meal.script?.tease
        : phase === 'aftermath' ? meal.script.parting : null;
      dragonSays(line, x, y, s);
    } else if (t < leaveAt) {
      const elapsed = t - landedAt;
      const sit = less ? 1 : ease(elapsed / 380);
      const back = x + s * (14 * sit - 14);
      const nod = less ? 0 : Math.sin(Math.PI * clamp((elapsed - 140) / 460));
      drawDragon(actor, 'kneel', 2, back, y + nod * 4 * s, s, { angle: -.09 * nod });
      dragonSays(elapsed >= 220 && meal.parting, back, y, s);
    } else if (!less && t < leaveAt + 540) {
      prompt.hidden = true;
      const f = clamp((t - leaveAt) / 540);
      drawDragon(actor, 'run', Math.min(7, Math.floor(f * 8)), mix(x, window.innerWidth + 108 * s, f * f), y, s);
    } else stop();
  }

  return {
    offer, sync, stop, frame, react,
    getHeadAvoidRect() {
      if (!meal?.seat || meal.landed) return null;
      // 预留按下时头部所在的位置，避免跟着每一次叠掌来回挪动达里奥的气泡。
      const { s } = meal.seat;
      const target = landmarks[meal.port];
      // 双手落在入口正中，脸在入口右边。留出手套的宽度即可，长句不必跳到窗口顶端。
      return { left: target.x - 7 * s, top: target.y - 137 * s };
    },
    get active() { return !!meal; },
    get taskId() { return meal?.taskId || null; },
    get logoApertureOverride() { return logoApertureOverride; },
    get previewing() { return !!meal?.preview; },
    get previewingFeast() { return meal?.preview && meal.overflow; },
    get carrying() { return !!meal && !meal.landed; },
    get laughing() { return !!meal?.laughed; },
    carryingTask(id) { return !!meal && !meal.landed && !meal.preview && meal.tray.carries(id); },
  };
}
