import { clamp, drawDragon, ease, mix, place, reducedMotion, stageSize } from './dragonStage.js';

// 电量只属于小剧场。不读写账号、队列、成长或冷却。
const autoPress = 2700;
const impact = 530;
const receipt = 2130;

export function createResetKey({ landmarks, renderer, say }) {
  const root = document.createElement('div');
  root.id = 'reset-guest';
  root.className = 'dragon-stage';
  root.hidden = true;
  root.innerHTML = '<div class="dragon-actor">'
    + '<button type="button" aria-label="按下龙龙头上的 Tibo 重置键，只播放彩蛋" title="按一下，看看谁被重置了"></button></div>'
    + '<div class="reset-meter" aria-hidden="true"><b>Codex</b><span><i></i></span><em></em></div>'
    + '<div class="dragon-line" hidden></div>'
    + '<div class="reset-ticket" hidden><b>Claude</b><span></span><strong></strong></div>';
  document.body.append(root);
  const actor = root.querySelector('.dragon-actor');
  const button = root.querySelector('button');
  const meter = root.querySelector('.reset-meter');
  const pct = meter.querySelector('em');
  const bar = meter.querySelector('i');
  const ticket = root.querySelector('.reset-ticket');
  const clerk = root.querySelector('.dragon-line');
  let start, pressedAt, anchor, line;

  function begin(now, script) {
    start = now;
    line = script;
    pressedAt = start + autoPress;
    anchor = null;
    ticket.querySelector('span').textContent = line.label;
    ticket.querySelector('strong').textContent = line.value;
    clerk.textContent = line.clerk;
    ticket.hidden = true;
    button.disabled = true;
    root.hidden = false;
    root.dataset.beat = 'arrive';
    say(line.ask, 'smug', autoPress);
    frame(start);
  }
  button.onclick = () => {
    pressedAt = Math.min(pressedAt, performance.now());
    button.disabled = true;
  };

  function frame(now) {
    const age = now - pressedAt;
    if (age >= 5900) return false;
    const less = reducedMotion.matches;
    const enter = less ? 1 : clamp((now - start) / 480);
    const beat = enter < 1 ? 'arrive' : age < 0 ? 'ask' : age < impact ? 'press'
      : age < 1450 ? 'bump' : age < receipt ? 'offer' : age < 3120 ? 'receipt'
      : age < 5480 ? 'laugh' : 'leave';
    if (root.dataset.beat !== beat) {
      root.dataset.beat = beat;
      button.disabled = beat !== 'ask';
      if (beat === 'bump') {
        if (!less) renderer.bellyJiggleVel += 7;
        say('诶，满的是 Codex！\n哥的呢？', 'tongue', receipt - age);
      }
      if (age >= receipt && ticket.hidden) {
        ticket.hidden = false;
        say(line.reply, 'sweat', 3550);
      }
    }
    const fill = Math.round(100 * (less ? Number(age >= impact) : ease((age - impact) / 380)));
    if (pct.textContent !== fill + '%') {
      pct.textContent = fill + '%';
      bar.style.width = fill + '%';
    }

    const { logo } = landmarks;
    const { scale, floor } = stageSize(landmarks);
    const left = Math.max(96 * scale, logo.x - 165 * scale);
    const rest = floor - 100 * scale;
    // 按钮落地后不跟着呼吸抖动，缩放窗口或改变体型才重新落脚。
    if (!anchor || Math.abs(anchor.x - left) > 15 || Math.abs(anchor.y - rest) > 15 || Math.abs(anchor.s - scale) > .1) {
      anchor = { x: left, y: rest, s: scale };
    }
    const { x, y, s } = anchor;
    place(meter, x, y + 90 * s, Math.max(.88, s));
    clerk.hidden = age < 1450 || age > 5480;
    if (age >= 4100 && clerk.textContent !== line.parting) clerk.textContent = line.parting;
    if (!clerk.hidden) place(clerk, Math.max(x, 91), y - 115 * s, Math.max(.96, s));
    if (!ticket.hidden) {
      ticket.style.left = Math.round(logo.x) + 'px';
      ticket.style.top = Math.round(Math.min(logo.y, floor - 83 * s)) + 'px';
      ticket.style.setProperty('--size', Math.max(.86, s).toFixed(2));
    }

    if (beat === 'arrive' || (!less && beat === 'leave')) {
      const leave = beat === 'leave';
      const t = leave ? clamp((age - 5480) / 420) : enter;
      drawDragon(actor, 'run', Math.min(7, Math.floor(t * 8)),
        mix(-100 * s, x, leave ? 1 - t * t : 1 - (1 - t) ** 2), y, s, { flip: leave });
      return true;
    }
    // 红键朝前顶进星芒洞，落地后递票，等他读完才捂嘴笑。
    let pose = 1, dx = 0, dy = 0;
    if (age >= 0 && age < 280) pose = 2;
    else if (age >= 280 && age < 990) {
      pose = 3;
      if (!less) {
        const t = age < impact ? clamp((age - 280) / 250) : 1 - ease((age - 640) / 350);
        dx = (logo.x - 82 * s - x) * t;
        dy = (logo.y + 38 * s - y) * t - 48 * s * Math.sin(Math.PI * t);
      }
    } else if (age >= 990 && age < 1240) pose = 2;
    else if (age >= 1450 && age < 3120) {
      pose = 4;
      if (!less) dx = (logo.x - 116 * s - x) * ease((age - 1450) / 450);
    } else if (age >= 3120) {
      pose = 5;
      if (!less) dy = -6 * s * Math.abs(Math.sin((age - 3120) / 115));
    }
    drawDragon(actor, 'reset', pose, x + dx, y + dy, s);
    return true;
  }

  return {
    begin, frame,
    react(model) {
      if (root.hidden || reducedMotion.matches) return;
      const age = performance.now() - pressedAt;
      const hit = Math.sin(Math.PI * clamp((age - impact + 65) / 360));
      model.setParameterValueById('ParamEyeBallX', age < 1450 ? -.9 : -.25);
      model.setParameterValueById('ParamEyeBallY', -.9);
      if (hit > .01) {
        for (const eye of ['ParamEyeLOpen', 'ParamEyeROpen']) model.setParameterValueById(eye, 1 - hit);
        model.setParameterValueById('ParamMouthOpenY', hit * 1.6);
        model.addParameterValueById('ParamAngleZ', -17 * hit);
        model.addParameterValueById('ParamAngleY', 19 * hit);
        renderer.logoAperture = Math.max(renderer.logoAperture, 1.2 * hit);
      }
      if (age > receipt) model.addParameterValueById('Param9', .86);
    },
    stop() { root.hidden = true; button.disabled = true; },
    addHitRects(rects) {
      if (root.hidden || button.disabled) return;
      const { x, y, width: w, height: h } = button.getBoundingClientRect();
      rects.push({ x, y, w, h });
    },
  };
}
