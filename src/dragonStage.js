import feed from './dragonFeed.webp';
import kneel from './dragonKneel.webp';
import reset from './resetDragon.webp';
import run from './resetDragonRun.webp';
import './resetKey.css';

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
export const clamp = t => Math.max(0, Math.min(1, t));
export const ease = t => 1 - (1 - clamp(t)) ** 3;
export const mix = (a, b, t) => a + (b - a) * t;

const sheets = { feed, kneel, reset, run };
// 换动作时不等下一张贴图解码，尤其是炸肚一瞬间的捂嘴偷笑。
for (const src of Object.values(sheets)) {
  const image = new Image();
  image.src = src;
  image.decode().catch(() => {});
}

export function place(el, x, y, scale = 1, { flip, width = 1, angle = 0 } = {}) {
  el.style.transform = 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px) scale('
    + ((flip ? -scale : scale) * width).toFixed(3) + ',' + scale.toFixed(3) + ')'
    + (angle ? ' rotate(' + angle.toFixed(3) + 'rad)' : '') + ' translate(-50%,-50%)';
}

// 同一批原画供日常投喂和重置专场共用。动作按 Live2D 的嘴、星芒和桌宠脚底定位。
export function drawDragon(actor, sheet, frame, x, y, scale, options) {
  if (actor.dataset.sheet !== sheet || actor.dataset.frame !== String(frame)) {
    actor.dataset.sheet = sheet;
    actor.dataset.frame = frame;
    const [cols, rows] = sheet === 'run' ? [4, 3] : sheet === 'kneel' ? [2, 2] : [3, 2];
    actor.style.backgroundImage = 'url("' + sheets[sheet] + '")';
    actor.style.backgroundSize = (cols * 100) + '% ' + (rows * 100) + '%';
    actor.style.backgroundPosition = (100 * (frame % cols) / (cols - 1)) + '% '
      + (100 * Math.floor(frame / cols) / (rows - 1)) + '%';
  }
  place(actor, x, y, scale, options);
}

export function stageSize(landmarks) {
  const body = landmarks.bodyBounds || landmarks.bounds;
  const scale = Math.min(1.32, Math.max(.72, body.height / 325));
  const floor = Math.min(body.y + body.height, window.innerHeight - 52);
  return { scale, floor };
}
