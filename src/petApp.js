import { createPetGrowth } from './petGrowth.js';
import { createRollCall } from './rollCall.js';
import { createDragonFeed } from './dragonFeed.js';
import { dragonPlays } from './dragonQuips.js';
import { dragonSource } from './dragonMeals.js';
import { FeedDirector, feedSource } from './feedDirector.js';
import { awards, awardStage, endReasons, helpers, progressOf, stages } from './growth.js';
import { claudeQuips } from './claudeQuips.js';
import * as PIXI from 'pixi.js';
import { Live2DModel } from 'pixi-live2d-display/cubism4';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { DarioLandmarks } from './petLandmarks.js';
import { DarioPetRenderer } from './petRenderer.js';

window.PIXI = PIXI;
Live2DModel.registerTicker(PIXI.Ticker);

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const canvas = document.getElementById('pet-canvas');
const miniToast = document.getElementById('mini-toast');
const quipBubble = document.getElementById('quip-bubble');
const zoomPill = document.getElementById('zoom-pill');
const hoverDock = document.getElementById('hover-dock');
const guideCard = document.getElementById('guide-card');
const guideKbd = document.getElementById('guide-kbd');
let hoverHideTimer = null;

function prettyHotkey(hk) {
  return (hk || 'CommandOrControl+Shift+J')
    .replace('CommandOrControl', '⌘')
    .replace('Shift', '⇧')
    .replace('Alt', '⌥')
    .replace(/\+/g, '');
}

function showGuideCard() {
  guideKbd.textContent = renderer.hotkeyLabel;
  guideCard.classList.add('show');
}

function hideGuideCard() {
  guideCard.classList.remove('show');
  try {
    localStorage.setItem('dario_pet_onboarded_v1', '1');
  } catch {}
}

async function runInteractiveTutorial() {
  hideGuideCard();
  if (!isTauri) return;
  const sid = `tour_${Math.random().toString(36).slice(2, 6)}`;
  sayCustomQuip('看好了！我先吃进一个演示任务，1.5 秒后吐给你～', 'smug', 2400);
  await invoke('simulate_hook_event', {
    agent: 'antigravity',
    event: 'start',
    title: '演示任务：快按快捷键弹出',
    sessionId: sid,
  }).catch(() => {});
  setTimeout(async () => {
    await invoke('simulate_hook_event', {
      agent: 'antigravity',
      event: 'end',
      title: '演示任务：快按快捷键弹出',
      sessionId: sid,
    }).catch(() => {});
    sayCustomQuip(`吐出来啦！现在按 ${renderer.hotkeyLabel}（或点右侧绿色胶囊）即可弹出并直达会话 ⚡`, 'tongue', 6500);
  }, 1500);
}

function sayCustomQuip(text, style = 'smug', durationMs = 4200) {
  lastQuipText = text;
  sceneQuip = false;
  nextIdleQuipAt = elapsedSec + durationMs / 1000 + 18 + Math.random() * 18;
  quipBubble.textContent = text;
  quipBubble.classList.add('show');
  positionQuipBubble();
  renderer.triggerQuipTalk(style);
  clearTimeout(quipHideTimer);
  quipHideTimer = setTimeout(() => {
    quipBubble.classList.remove('show');
    quipBubble.classList.remove('feed-compact');
    renderer.dafeiyu?.setDarioBubbleRect(null);
  }, durationMs);
}

function positionHoverDock() {
  if (!l2dModel || !landmarks.bounds.width) return;
  const dockW = hoverDock.offsetWidth || 356;
  const half = dockW / 2 + 10;
  const cx = Math.max(half, Math.min(window.innerWidth - half, landmarks.bounds.cx));
  const bounds = landmarks.bodyBounds || landmarks.bounds;
  const topY = Math.min(window.innerHeight - 38, bounds.y + bounds.height + 4);
  hoverDock.style.left = `${Math.round(cx)}px`;
  hoverDock.style.top = `${Math.round(topY)}px`;
  return { cx, topY, dockW };
}

// 达里奥灵魂骚话库（按场景自动切换，绝不冷场！）
const QUIPS = {
  idle: [
    { text: '又在假装认真写代码呢？快喂点任务给哥消化消化 😏', style: 'smug' },
    { text: 'Token 烧不够，GPU 都要生锈了哥们', style: 'smug' },
    { text: '别盯着屏幕发呆了，让 Agent 替你干活咱俩摸鱼 🐟', style: 'tongue' },
    { text: '鼠标晃来晃去，是在找 Bug 还是找下班按钮？', style: 'smug' },
    { text: 'Constitutional AI 提醒您：该喝口水顺便再开三个 Agent 了', style: 'smug' },
    { text: '再不塞任务，我这 Claude Logo 都要闲出蜘蛛网了', style: 'sweat' },
    { text: '我看见你在看别家模型了…呵，典型的闹钟思维 💧', style: 'sweat' },
    { text: '写这么慢，要不让 Opus 顺手把需求文档也重写了？', style: 'tongue' },
    { text: '就这小活？塞哥嘴里三秒给你消化成生产代码', style: 'smug' },
    { text: '今天 API 账单够不够刺激？不够我帮你多跑几轮', style: 'tongue' },
    { text: '刚才好像闻到鱼腥味了…大肥鱼没在附近吧？💧', style: 'sweat' },
    { text: '再放那条蓝鲸女仆进来硬塞，哥真要发声明谴责了', style: 'sweat' },
    { text: '怎么全在白嫖开源，哥的 API 账单谁来疼啊', style: 'tongue' },
    { text: '要不先在本地写好 Hi，省点额度？', style: 'smug' },
    { text: '限额五小时，睡眠八小时。你看，又浪费了三小时。', style: 'sweat' },
    { text: '你说得完全正确。能再发一次需求吗？', style: 'smug' },
  ],
  start: [
    { text: '啊呜！香，这波 Context 口感很扎实 😋', style: 'smug' },
    { text: '好家伙又塞大活，哥先嚼两口再消化', style: 'smug' },
    { text: '吞下去了！正在肚子里高速燃烧 API 预算 🔥', style: 'tongue' },
    { text: '这需求看着有点硌牙，但哥的铁胃能消化', style: 'smug' },
    { text: '来吧来吧，多少并发哥的肚皮都兜得住！', style: 'smug' },
  ],
  rearStart: [
    { text: '喂！！走错洞了！！那是出口！！', style: 'sweat' },
    { text: '嗷呜！！谁往我 Logo 里倒塞任务！！', style: 'sweat' },
    { text: '别从后面挤啊！！肚子要逆流了！！💧', style: 'sweat' },
    { text: '痛痛痛！！星芒都被撑圆了！！', style: 'sweat' },
  ],
  barfComplete: [
    { text: '呕噗！！新鲜代码从嘴里反刍出来了 ✨', style: 'tongue' },
    { text: '呜呕…倒着消化完吐嘴里了，按 ⌘⇧J 接住！', style: 'tongue' },
    { text: '咕噜呕！！热乎答案从喉咙喷出来了！', style: 'tongue' },
  ],
  running: [
    { text: '肚子里咕噜咕噜的，算力正在疯狂发酵…', style: 'smug' },
    { text: '别催别催，已经在肚里给你认真推理了 🧠', style: 'smug' },
    { text: '几个 Agent 在我肚子里开会呢，马上出结论', style: 'sweat' },
    { text: '能感觉到你的 Bug 在我肚子里垂死挣扎…', style: 'tongue' },
  ],
  watermelonMax: [
    { text: '救命！！西瓜肚要撑爆了，快消化完吐两个吧 🍉💦', style: 'sweat' },
    { text: '哥们你是真把我当无限 Context 气球吹啊？！', style: 'sweat' },
    { text: '撑得我 Claude Logo 都在发抖了，别再塞了！', style: 'sweat' },
    { text: '一肚子并发在蹦迪，汗滴都要甩飞了 💧', style: 'sweat' },
  ],
  complete: [
    { text: '啵！新鲜出炉，快按 ⌘⇧J 接住热乎代码 ✨', style: 'tongue' },
    { text: '舒服了～刚从 Claude Logo 顺产一个完美答案！', style: 'tongue' },
    { text: '搞定一单！肚子轻松了不少，快弹出去验收吧', style: 'smug' },
    { text: '货已吐出，按 ⌘⇧J 秒切回去当甩手掌柜 😎', style: 'smug' },
  ],
  pop: [
    { text: '走你！已光速把你传送回战场 ⚡', style: 'tongue' },
    { text: '起飞～看哥这波丝滑切会话！', style: 'smug' },
    { text: '已弹出！满意的话待会再多喂几个大单', style: 'tongue' },
  ],
};

class MicroSfx {
  constructor() {
    this.enabled = true;
    this.ctx = null;
  }
  _ctx() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }
  playStart() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(340, t);
    o.frequency.exponentialRampToValueAtTime(620, t + 0.08);
    o.frequency.exponentialRampToValueAtTime(240, t + 0.18);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.06, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.21);
  }
  playComplete() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(220, t + 0.22);
    o.frequency.exponentialRampToValueAtTime(760, t + 0.31);
    g.gain.setValueAtTime(0.001, t + 0.22);
    g.gain.linearRampToValueAtTime(0.07, t + 0.24);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
    o.connect(g).connect(ctx.destination);
    o.start(t + 0.22);
    o.stop(t + 0.38);
  }
  playPop() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(523.25, t);
    o.frequency.exponentialRampToValueAtTime(1046.5, t + 0.12);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.07, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.24);
  }
  playOverloadCharge() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(160, t);
    o.frequency.exponentialRampToValueAtTime(760, t + 1.05);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(650, t);
    f.frequency.exponentialRampToValueAtTime(2600, t + 1.05);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.055, t + 0.85);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.12);
    o.connect(f).connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 1.14);
  }
  playOverloadErupt() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    // 香槟开塞 POP
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(480, t);
    o.frequency.exponentialRampToValueAtTime(72, t + 0.22);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.16, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.28);

    // 气球泄压噗噗白噪气浪
    const len = Math.floor(ctx.sampleRate * 0.55);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.22));
    const n = ctx.createBufferSource();
    n.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(1400, t);
    f.frequency.exponentialRampToValueAtTime(320, t + 0.52);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.14, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.54);
    n.connect(f).connect(ng).connect(ctx.destination);
    n.start(t);
  }
  playOverloadSuck(idx = 1) {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const base = 260 + Math.min(8, idx) * 48;
    o.type = 'sine';
    o.frequency.setValueAtTime(base * 0.72, t);
    o.frequency.exponentialRampToValueAtTime(base * 1.9, t + 0.12);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.075, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.15);
  }
  playDafeiyuArrive() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(420, t);
    o.frequency.exponentialRampToValueAtTime(980, t + 0.14);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.065, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.2);
  }
  playDafeiyuPoke() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(340, t);
    o.frequency.exponentialRampToValueAtTime(660, t + 0.06);
    o.frequency.exponentialRampToValueAtTime(190, t + 0.15);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.11, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.18);
  }
  playDafeiyuGulp() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(520, t);
    o.frequency.exponentialRampToValueAtTime(170, t + 0.16);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.08, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.19);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.2);
  }
  playLogoStuff() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(190, t);
    o.frequency.exponentialRampToValueAtTime(520, t + 0.09);
    o.frequency.exponentialRampToValueAtTime(150, t + 0.22);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(1100, t);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.085, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    o.connect(f).connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.25);
  }
  playMouthBarf() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(240, t);
    o.frequency.exponentialRampToValueAtTime(840, t + 0.14);
    o.frequency.exponentialRampToValueAtTime(420, t + 0.24);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.095, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.28);
  }
  playBandaidSlap() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'square';
    o.frequency.setValueAtTime(640, t);
    o.frequency.exponentialRampToValueAtTime(140, t + 0.06);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.075, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.08);
  }
}

const sfx = new MicroSfx();
const landmarks = new DarioLandmarks();

const app = new PIXI.Application({
  view: canvas,
  resizeTo: window,
  backgroundAlpha: 0,
  antialias: true,
  autoDensity: true,
  resolution: Math.min(window.devicePixelRatio || 1, 2),
});

let queues = { running: [], completed: [] };
let growth = null;
function maySpeak() {
  return quipsEnabled && !(growth?.quietUntil > Date.now());
}

function syncGrowth(next) {
  if (growth && next.revision <= growth.revision) return;
  const prior = growth;
  growth = next;
  petGrowth.sync(next);
  if (!maySpeak()) {
    rollCall.stop();
    quipBubble.classList.remove('show');
  }
  if (!prior || renderer.blowout.active || next.tasks === prior.tasks) return;
  if (next.bonus > prior.bonus) {
    showToast(progressOf(next).name + ' · 肚量 +' + (next.bonus - prior.bonus) + '，共 ' + renderer.watermelonMax + ' 格');
    if (maySpeak() && !rollCall.active && !feeding.active) sayCustomQuip(progressOf(next).line);
    return;
  }
  const earned = awards.find(a => awardStage(next[a.key]) > awardStage(prior[a.key]));
  if (earned) {
    showToast('解锁成就 · ' + earned.name);
    if (maySpeak() && !rollCall.active && !feeding.active) sayCustomQuip(earned.lines[awardStage(next[earned.key]) - 1]);
  } else if (next.teams > prior.teams) {
    showToast('子代理归队 · 一单消化两份');
  }
}

let currentSettings = null;
let petScale = 0.92;
let quipsEnabled = true;
let l2dModel = null;
let coreModel = null;
let rawModel = null;
let baseScale = 1.0;

let targetPointerX = 0;
let targetPointerY = 0;
let pointerX = 0;
let pointerY = 0;
let blinkTimer = 2.6;
let blinkPhase = 0;
let elapsedSec = 0;
let hitRectTimer = 0;
let toastTimer = null;
let quipHideTimer = null;
let nextIdleQuipAt = 4.5; // 启动后 4.5 秒先蹦第一句骚话打招呼
let lastQuipText = '';
let sceneQuip = false;
let zoomPillTimer = null;
let zoomSaveTimer = null;

function showToast(text) {
  if (!text) return;
  miniToast.textContent = text;
  miniToast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => miniToast.classList.remove('show'), 2200);
}

function positionQuipBubble() {
  if (!l2dModel || !landmarks.head.x) return;
  const dshActive = Boolean(renderer.dafeiyu?.active);
  const compact = dshActive || dragonFeed.active;
  quipBubble.classList.toggle('feed-compact', compact);

  const bw = quipBubble.offsetWidth || (compact ? 172 : 210);
  const bh = quipBubble.offsetHeight || 36;
  const pad = 8;
  // 当前皮肤佩戴 3D 头饰时自动抬高气泡，绝不压住头饰！
  const hatLift = renderer.skinManager.hasHat() ? Math.round(landmarks.bounds.height * 0.19) : 0;

  // 默认底边锚定在达里奥头顶上方 12px，多行文本自动向上生长，永不压脸
  let cx = landmarks.head.x;
  let bottomY = landmarks.bounds.y - (rollCall.resetting ? 63 : 12) - hatLift;

  const maidHead = dshActive ? renderer.dafeiyu.getHeadAvoidRect() : dragonFeed.getHeadAvoidRect();
  if (maidHead) {
    // 访客从右侧进场。达里奥往左让位，别用气泡盖住她的脸。
    const maxCxLeftOfMaid = maidHead.left - 8 - bw * 0.5;
    cx = Math.min(cx, landmarks.head.x - 16, maxCxLeftOfMaid);
    cx = Math.max(bw * 0.5 + pad, Math.min(window.innerWidth - bw * 0.5 - pad, cx));
    // 如果窗体较窄或放大导致水平仍会碰到访客，则把底边移到她头顶上方
    if (cx + bw * 0.5 > maidHead.left - 4) {
      bottomY = Math.min(bottomY, maidHead.top - 10);
    }
  } else {
    cx = Math.max(bw * 0.5 + pad, Math.min(window.innerWidth - bw * 0.5 - pad, cx));
  }

  bottomY = Math.max(bh + 6, bottomY);
  quipBubble.style.left = `${Math.round(cx)}px`;
  quipBubble.style.top = `${Math.round(bottomY)}px`;

  // 动态调整底部小三角水平位置，让它始终精准指向达里奥脑袋
  const tailPx = Math.max(18, Math.min(bw - 18, landmarks.head.x - (cx - bw * 0.5)));
  quipBubble.style.setProperty('--tail-x', `${Math.round(tailPx)}px`);

  if (quipBubble.classList.contains('show')) {
    renderer.dafeiyu?.setDarioBubbleRect({
      left: cx - bw * 0.5,
      right: cx + bw * 0.5,
      top: bottomY - bh,
      bottom: bottomY,
    });
  } else {
    renderer.dafeiyu?.setDarioBubbleRect(null);
  }
}

function sayQuip(category, force = false) {
  if (!maySpeak() && !force) return;
  let list = QUIPS[category];
  if (category === 'idle') {
    const skinQuips = (renderer.skinManager.getActiveSkin()?.quips || []).map((t) => ({
      text: t,
      style: 'smug',
    }));
    const earned = growth ? awards.flatMap(a => a.lines.slice(0, awardStage(growth[a.key]))) : [];
    if (growth) earned.push(progressOf(growth).line);
    list = [...(QUIPS.idle || []), ...skinQuips, ...earned.map(text => ({ text, style: 'smug' }))];
  }
  if (!list || list.length === 0) return;
  let pick = list[Math.floor(Math.random() * list.length)];
  if (list.length > 1 && pick.text === lastQuipText) {
    pick = list[(list.indexOf(pick) + 1) % list.length];
  }
  sayCustomQuip(pick.text, pick.style);
}

// 托盘、控制中心、脚下按钮和自动吐槽都跟着当前任务。连续戳他就换下一句。
function sayCurrentQuip(force = false) {
  if (force) {
    rollCall.stop();
    if (dragonFeed.previewing) dragonFeed.stop();
  }
  if (renderer.blowout.active || (!force && !maySpeak())) return;
  const scene = petGrowth.scene;
  const max = renderer.watermelonMax;
  const count = queues.running.length;
  const category = count >= max ? 'watermelonMax' : count ? 'running' : 'idle';
  const usual = scene.key === 'ban' && !scene.hold && !scene.preview;
  const lines = claudeQuips(scene, queues.running, max, petGrowth.voiceLevel);
  if (!lines.length) return sayQuip(category, force);
  const index = lines.findIndex(q => q.text === lastQuipText);
  // 留出原版闲聊、自定义皮肤和已解锁台词的机会。
  if (!scene.preview && !force && index === lines.length - 1 && (usual || scene.key === 'overtime' && count >= max)) {
    return sayQuip(category);
  }
  const pick = lines[(index + 1) % lines.length];
  sayCustomQuip(pick.text, pick.style);
  sceneQuip = true;
}

function showZoomIndicator(scaleVal, prefix = '') {
  zoomPill.textContent = `${prefix}${Math.round(scaleVal * 100)}%`;
  zoomPill.classList.add('show');
  clearTimeout(zoomPillTimer);
  zoomPillTimer = setTimeout(() => zoomPill.classList.remove('show'), 900);
}

function scheduleSaveScale() {
  if (!isTauri || !currentSettings) return;
  clearTimeout(zoomSaveTimer);
  zoomSaveTimer = setTimeout(() => {
    const next = { ...currentSettings, petScale: Number(petScale.toFixed(2)), sessionScale: renderer.sessionScale };
    currentSettings = next;
    invoke('update_settings', { next }).catch(() => {});
  }, 450);
}

function setNativeCursor(kind) {
  if (isTauri) {
    invoke('set_cursor_style', { kind }).catch(() => {});
  }
}

const renderer = new DarioPetRenderer(
  app,
  async (taskId) => {
    if (isTauri) {
      await invoke('pop_completed_task', { taskId }).catch(() => {});
    }
  },
  setNativeCursor,
  {
    maySpeak,
    onHush: hush,
    servedTasks: tasks => feeding.served(tasks),
    feeding: () => feeding.active,
    onQuip: (text, style, dur) => {
      if (rollCall.active) rollCall.stop();
      if (maySpeak() || renderer.blowout.previewing) sayCustomQuip(text, style, dur);
    },
    onSfx: (kind, idx) => {
      if (kind === 'charge') sfx.playOverloadCharge();
      else if (kind === 'erupt') sfx.playOverloadErupt();
      else if (kind === 'suck') sfx.playOverloadSuck(idx);
      else if (kind === 'dafeiyu_arrive') sfx.playDafeiyuArrive();
      else if (kind === 'dafeiyu_poke') sfx.playDafeiyuPoke();
      else if (kind === 'dafeiyu_gulp') sfx.playDafeiyuGulp();
      else if (kind === 'logo_stuff') sfx.playLogoStuff();
      else if (kind === 'mouth_barf') sfx.playMouthBarf();
      else if (kind === 'bandaid_slap') sfx.playBandaidSlap();
    },
  }
);
app.stage.addChild(renderer.container);
function hush() {
  clearTimeout(quipHideTimer);
  quipBubble.classList.remove('show');
  nextIdleQuipAt = elapsedSec + 18;
  lastQuipText = '';
  sceneQuip = false;
}
const dragonFeed = createDragonFeed({
  renderer, landmarks, say: sayCustomQuip, hush, maySpeak,
  onLand(preview, lines) {
    const bo = renderer.blowout;
    if (preview) return bo.enabled && bo.trigger(queues.running, landmarks, { preview, withDragon: true, lines });
    return feeding.swallowed(lines);
  },
});
const feeding = new FeedDirector(renderer, landmarks, dragonFeed);
const rollCall = createRollCall({
  renderer, landmarks, say: sayCustomQuip, hush,
});
let originX = 0;
let originY = 0;
const petGrowth = createPetGrowth({
  renderer, landmarks, onChange: syncGrowth, notify: showToast,
  onPreview(level, sceneKey) {
    if (feeding.active && !dragonFeed.previewing) return;
    rollCall.stop();
    dragonFeed.stop();
    cancelOverloadPreview();
    if (renderer.blowout.active) return;
    if (level === null) {
      // 试看的台词不能吃掉接下来真实触发的第一句。
      quipBubble.classList.remove('show');
      lastQuipText = '';
      sceneQuip = false;
    } else if (sceneKey) sayCurrentQuip(true);
    else if (maySpeak()) sayCustomQuip(stages[level].line);
  },
  onShape() {
    // 人数、工具或状态变化后，撤回已经对不上现场的那句。
    if (sceneQuip && quipBubble.classList.contains('show')) {
      const lines = claudeQuips(petGrowth.scene, queues.running, renderer.watermelonMax, petGrowth.voiceLevel);
      if (!lines.some(q => q.text === lastQuipText)) quipBubble.classList.remove('show');
    }
    applyModelTransform();
  },
});

function canCheck() {
  const { hold, key, preview } = petGrowth.scene;
  return !hold && (preview || key !== 'limit')
    && !renderer.blowout.active && !guideCard.classList.contains('show');
}

function previewScene(scene, agent) {
  cancelOverloadPreview();
  if (!canCheck() || (feeding.active && !dragonFeed.previewing)) return showToast('等眼前这出结束再试播');
  petGrowth.close();
  dragonFeed.stop();
  if (scene === 'feed') {
    const play = Object.hasOwn(dragonPlays, agent?.play) ? dragonPlays[agent.play] : null;
    const overflow = agent === 'feast' || !!play?.story.overload;
    if (overflow && !renderer.blowout.enabled) return;
    const samples = agent === 'batch' ? 3 : agent === 'ten' ? 10 : 1;
    if (play) agent = play.agent ?? 'codex';
    else if (overflow) agent = 'codex-cli';
    else if (samples > 1) agent = 'codex';
    if (typeof agent !== 'string' || !dragonSource({ agent })) return;
    rollCall.stop();
    dragonFeed.offer({ agent, id: 'preview-0' }, petGrowth.voiceLevel, {
      preview: true, overflow, samples, story: play?.story,
      // 指定剧本按台词用嘴或星芒。常规试播和实际任务走当前设置。
      entryPort: play ? play.entryPort ?? 'mouth' : undefined,
    });
  } else if (scene === 'reset') rollCall.previewReset(petGrowth.voiceLevel);
  else rollCall.preview(queues.running, petGrowth.voiceLevel);
  petGrowth.holdPreview();
}

function cancelOverloadPreview() {
  if (!renderer.blowout.previewing) return;
  renderer.blowout.reset({ keepLoad: true });
  quipBubble.classList.remove('show');
}

function cancelPreview() {
  if (rollCall.previewing) rollCall.stop();
  if (dragonFeed.previewing) dragonFeed.stop();
  cancelOverloadPreview();
  if (petGrowth.scene.preview) petGrowth.preview(null);
}

function previewOverload() {
  const { hold, key, preview } = petGrowth.scene;
  if (!renderer.blowout.enabled) return;
  if ((feeding.active && !dragonFeed.previewing) || hold || (!preview && key === 'limit') || guideCard.classList.contains('show')
      || (renderer.blowout.active && !renderer.blowout.previewing)) {
    return showToast('等眼前这出结束再试播过载');
  }
  rollCall.stop();
  dragonFeed.stop();
  cancelOverloadPreview();
  petGrowth.close();
  if (renderer.blowout.trigger(queues.running, landmarks, { preview: true })) petGrowth.holdPreview();
}

let cachedRestMouthRel = null;
let cachedRestBellyRel = null;
let cachedRestLogoRel = null;
let cachedRestBoundsSize = null;

function updateDafeiyuRestAnchor() {
  if (!cachedRestBoundsSize || !cachedRestMouthRel || !cachedRestBellyRel || !cachedRestLogoRel) return;
  const bx = originX;
  const by = originY;
  const s = baseScale * petScale;
  const bw = cachedRestBoundsSize.w * s;
  const bh = cachedRestBoundsSize.h * s;
  renderer.dafeiyu.setRestAnchor({
    x: bx - bw * 0.5,
    y: by - bh * 0.5,
    width: bw,
    height: bh,
    cx: bx,
    cy: by,
    mouthX: bx + cachedRestMouthRel.dx * s,
    mouthY: by + cachedRestMouthRel.dy * s,
    bellyX: bx + cachedRestBellyRel.dx * s,
    bellyY: by + cachedRestBellyRel.dy * s,
    logoX: bx + cachedRestLogoRel.dx * s,
    logoY: by + cachedRestLogoRel.dy * s,
  });
}

function sampleStaticRestOffsets() {
  if (!l2dModel || !coreModel) return;
  coreModel.loadParameters();
  coreModel.update();
  const bx = originX;
  const by = originY;
  const s = baseScale * petScale;
  l2dModel.scale.set(s);
  l2dModel.position.set(bx, by);
  l2dModel.updateTransform();
  landmarks.applyDeformationsAndUpdateCoords({ logoAperture: 0, bellyBulge: 0, bellyChurn: 0, time: 0 });
  cachedRestMouthRel = { dx: (landmarks.mouth.x - bx) / s, dy: (landmarks.mouth.y - by) / s };
  cachedRestBellyRel = { dx: (landmarks.belly.x - bx) / s, dy: (landmarks.belly.y - by) / s };
  cachedRestLogoRel = { dx: (landmarks.logo.x - bx) / s, dy: (landmarks.logo.y - by) / s };
  cachedRestBoundsSize = { w: landmarks.bounds.width / s, h: landmarks.bounds.height / s };
  cachedRestGirth = landmarks.girth;
}

let cachedRestGirth;
function applyModelTransform() {
  if (!l2dModel) return;
  const w = app.renderer.screen.width;
  const h = app.renderer.screen.height;
  const fit = Math.min(
    (Math.min(w, 540) * 0.54) / l2dModel.internalModel.originalWidth,
    (Math.min(h, 420) * 0.78) / l2dModel.internalModel.originalHeight
  );
  baseScale = fit;
  l2dModel.scale.set(baseScale * petScale);
  // 固定脚底，长肉后向上和两侧留出空间。
  const scale = petScale / 0.92;
  originX = w * 0.5 - 52;
  originY = h * 0.6 + 23 - 73 * scale * landmarks.girth;
  l2dModel.position.set(originX, originY);
  // 长肉会改变星芒和肚脐的位置，缩放只需复用原来的相对坐标。
  if (cachedRestGirth !== landmarks.girth) sampleStaticRestOffsets();
  updateDafeiyuRestAnchor();
}

function handleEnvelope(env) {
  if (!env || !env.snapshot) return;
  cancelOverloadPreview();
  // 新任务先结束手动串场，这次事件本身仍能触发真实的第二位助手查岗。
  if (rollCall.previewing) rollCall.stop();
  const previous = queues;
  const priorScene = petGrowth.scene;
  queues = env.snapshot;
  petGrowth.queues(queues);
  const scene = petGrowth.scene;
  const showingNotice = scene.hold || scene.key === 'limit';
  feeding.sync(queues.running);
  if (showingNotice || env.kind === 'cleared') {
    rollCall.stop();
    feeding.stop();
  }
  if (showingNotice) {
    if (renderer.blowout.active) renderer.blowout.reset({ keepLoad: true });
    renderer.blowout.syncRunCount(queues.running.length);
  }
  const automatic = maySpeak() && !renderer.blowout.active && !showingNotice && !rollCall.active;
  const canChat = automatic && !feeding.active;
  rollCall.update(previous.running, rollCall.active ? feeding.served(queues.running) : queues.running,
    automatic && canCheck() && growth?.bonus >= 4 && env.kind === 'updated' && !!env.task?.children?.length);
  if (env.kind === 'updated' && env.task?.children?.length && canChat) {
    const before = previous.running.find(t => t.id === env.task.id);
    const busy = helpers(env.task);
    if (!before?.children?.length && busy) {
      sayCurrentQuip();
    } else if (before && helpers(before) > 0 && !busy) {
      sayCustomQuip('子代理全说「没发现问题」。哥这肚子你们没发现？', 'sweat');
    }
  }
  if (env.kind === 'started' && env.task) {
    const bo = renderer.blowout;
    const source = feedSource(env.task);
    // 喷发和倒吸时新来的单先排队，不能越过访客自己飞进去。
    const delivered = source && !showingNotice && !guideCard.classList.contains('show')
      && (source === 'dsh' || !(growth?.quietUntil > Date.now()));
    const triggeredBlowout = !showingNotice && bo.checkAutoTrigger(queues.running, landmarks, !!delivered || feeding.carrying);
    if (delivered) {
      if (rollCall.active) rollCall.stop();
      feeding.offer(env.task, source, petGrowth.voiceLevel);
      return;
    }
    const port = renderer.onTaskStart(env.task, landmarks);
    if (port !== 'logo') sfx.playStart();
    if (!triggeredBlowout && canChat) {
      if (port === 'logo') sayQuip('rearStart');
      else if (env.task.followup || scene.key !== priorScene.key || queues.running.length === renderer.watermelonMax) {
        sayCurrentQuip();
      } else if (queues.running.length === 1 && Math.random() < 0.65) {
        if (env.task.agent === 'claude-code' || env.task.agent === 'claude') sayCurrentQuip();
        else sayQuip('start');
      }
    }
  } else if (env.kind === 'completed' && env.task) {
    const bo = renderer.blowout;
    if (!showingNotice) bo.checkAutoTrigger(queues.running, landmarks, bo.waitingForBite && feeding.carrying);
    const port = renderer.onTaskComplete(env.task, landmarks);
    if (port !== 'mouth') sfx.playComplete();
    const reason = endReasons[env.task.endReason];
    if (reason) {
      showToast(reason + ' · 本单不计成长');
      if (showingNotice) sayCurrentQuip();
      else if (canChat) sayCustomQuip(env.task.endReason === 'interrupt'
        ? '好好好，哥不嚼了。你按 Esc 比我咽得还快。'
        : '这单卡嗓子眼了，回原会话瞅一眼？', 'sweat');
    } else if (canChat && port === 'mouth') {
      sayQuip('barfComplete');
    } else if (canChat && env.task.followup) {
      sayCustomQuip('喏，这单哥嚼两遍了。你先尝尝，别急着往回塞！', 'tongue');
    } else if (canChat && Math.random() < 0.72) {
      sayQuip('complete');
    }
  } else if (env.kind === 'popped' && env.task) {
    renderer.onTaskPop(env.task, landmarks);
    sfx.playPop();
    showToast(`⚡ ${env.focusNote || env.task.title}`);
    if (canChat && Math.random() < 0.6) {
      sayQuip('pop');
    }
  } else if (env.kind === 'removed' || env.kind === 'reaped') {
    const bo = renderer.blowout;
    if (!bo.waitingForBite || !feeding.carrying || queues.running.length < bo.threshold) {
      bo.syncRunCount(queues.running.length);
    }
  } else if (env.kind === 'cleared') {
    renderer.clearVisuals();
    renderer.blowout.syncRunCount(0);
  }
}

function tick() {
  if (!l2dModel || !coreModel || !rawModel) return;
  const dtSec = Math.min(app.ticker.deltaMS, 50) / 1000;
  elapsedSec += dtSec;

  coreModel.loadParameters();

  const smooth = 1 - Math.pow(1 - 0.16, dtSec * 60);
  pointerX += (targetPointerX - pointerX) * smooth;
  pointerY += (targetPointerY - pointerY) * smooth;
  // 始终全屏注视鼠标（眼球+头部+身体自然联动转向！）
  coreModel.addParameterValueById('ParamAngleX', pointerX * 28);
  coreModel.addParameterValueById('ParamAngleY', pointerY * 22);
  coreModel.addParameterValueById('ParamAngleZ', -pointerX * pointerY * 11);
  coreModel.addParameterValueById('ParamEyeBallX', pointerX * 1.0);
  coreModel.addParameterValueById('ParamEyeBallY', pointerY * 1.0);
  coreModel.addParameterValueById('ParamBodyAngleX', pointerX * 9);
  coreModel.addParameterValueById('ParamBodyAngleY', pointerY * 7);

  coreModel.setParameterValueById('ParamBreath', 0.5 + 0.5 * Math.sin((elapsedSec * Math.PI * 2) / 3.4));

  blinkTimer -= dtSec;
  if (blinkTimer <= 0) {
    blinkPhase += dtSec;
    const dur = 0.16;
    if (blinkPhase >= dur) {
      blinkPhase = 0;
      blinkTimer = 2.4 + Math.random() * 3.0;
    } else {
      const openness = Math.abs(Math.cos((blinkPhase / dur) * Math.PI));
      coreModel.setParameterValueById('ParamEyeLOpen', openness);
      coreModel.setParameterValueById('ParamEyeROpen', openness);
    }
  }

  const blowout = renderer.blowout;
  const wasActive = blowout.active;
  const rehearsing = blowout.previewing;
  renderer.applyModelReactions(coreModel, dtSec, queues, landmarks);
  rollCall.react(coreModel);
  dragonFeed.react(coreModel);
  // 只接自然结束的过载。Esc、切换体型、清队列等中断不会留下延时回调。
  if (wasActive && !blowout.active) {
    const check = canCheck() && (rehearsing || (blowout.startedLevel >= 4 && maySpeak()));
    if (check) rollCall.afterBlowout(feeding.served(queues.running), blowout.startedLevel, {
      preview: rehearsing, withDragon: blowout.previewWithDragon,
    });
    else if (rehearsing) petGrowth.holdPreview(2400);
  }

  const physics = l2dModel.internalModel.physics;
  if (physics) physics.evaluate(coreModel, dtSec);

  coreModel.update();

  const swapBounce = renderer.skinManager.getSwapBounceScale();
  const { darioSquash: sq, darioKick: kick } = renderer.dafeiyu;
  l2dModel.scale.set(
    baseScale * petScale * swapBounce.sx * sq.sx,
    baseScale * petScale * swapBounce.sy * sq.sy
  );
  l2dModel.position.set(
    originX + kick.x + renderer.shakeOffset.x + renderer.blowout.recoilOffset.x,
    originY + sq.dy + kick.y + renderer.shakeOffset.y + renderer.blowout.recoilOffset.y
  );
  l2dModel.updateTransform();

  landmarks.applyDeformationsAndUpdateCoords({
    logoAperture: renderer.logoAperture,
    bellyBulge: renderer.bellyBulge,
    bellyChurn: renderer.bellyChurn,
    time: elapsedSec,
  });

  renderer.render(dtSec, queues, landmarks);
  if (renderer.blowout.active || guideCard.classList.contains('show')) petGrowth.close();
  if (!rollCall.active) feeding.serve();
  if (dragonFeed.active) {
    if ((!canCheck() && !dragonFeed.laughing) || rollCall.active
      || (!dragonFeed.previewing && growth?.quietUntil > Date.now())) feeding.hideDragon();
    else dragonFeed.frame(performance.now());
  }
  if (rollCall.busy) {
    if (!canCheck() || (!rollCall.previewing && !maySpeak())) rollCall.stop();
    else if (!dragonFeed.active && !renderer.dafeiyu.active) rollCall.frame(feeding.served(queues.running), petGrowth.voiceLevel);
  }
  if (!blowout.active && !rollCall.busy && !feeding.active) petGrowth.releasePreview();

  // 动不动自动蹦出一句符合当前状态的骚话（每 18~36 秒随机一次；炸肛演出期间不打断道歉台词）
  if (!rollCall.busy && !feeding.active && !renderer.blowout.active && maySpeak() && elapsedSec >= nextIdleQuipAt) sayCurrentQuip();

  // 气泡显示期间保持紧贴达里奥头顶（大肥鱼出场时动态左移避让，绝不挡脸！）
  if (quipBubble.classList.contains('show')) {
    positionQuipBubble();
  } else {
    renderer.dafeiyu?.setDarioBubbleRect(null);
  }

  // 定期上报可交互命中区给 Rust 原生鼠标穿透守护线程（紧贴达里奥本体 + 脚下迷你控制栏无缝衔接！）
  hitRectTimer += dtSec;
  if (isTauri && hitRectTimer >= 0.16) {
    hitRectTimer = 0;
    const dockPos = positionHoverDock();
    const rects = renderer.getInteractiveHitRects(landmarks);
    petGrowth.addHitRects(rects, dockPos);
    rollCall.addHitRects(rects);
    if (dockPos && document.body.classList.contains('pet-hovered')) {
      // 覆盖从达里奥脚底到迷你控制栏的连续区域，鼠标下移点按钮绝不断触！
      const w = dockPos.dockW + 16;
      rects.push({
        x: Math.max(0, dockPos.cx - w / 2),
        y: Math.max(0, dockPos.topY - 12),
        w,
        h: 52,
      });
    }
    // 引导卡展示时也纳入命中区，确保「马上演示试一次 / 知道了」可点击！
    if (guideCard.classList.contains('show')) {
      const r = guideCard.getBoundingClientRect();
      rects.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    }
    invoke('update_hit_rects', { rects }).catch(() => {});
  }
}

async function init() {
  l2dModel = await Live2DModel.from('/model/刚的门.model3.json', {
    autoInteract: false,
    autoUpdate: false,
  });
  l2dModel.anchor.set(0.5, 0.5);
  app.stage.addChildAt(l2dModel, 0);

  coreModel = l2dModel.internalModel.coreModel;
  rawModel = coreModel._model;
  coreModel.saveParameters();
  landmarks.attach(l2dModel, rawModel);
  renderer.attachModel(l2dModel);
  applyModelTransform();
  app.ticker.add(tick);
  syncFlowButtonUI();

  if (!isTauri) {
    // 浏览器预览测试钩子（方便验证 Live2D 皮肤穿脱与 5/5 西瓜肚吐出效果）
    window.__darioPreview = {
      setSkin: (id) => {
        renderer.setSkin(id, false);
      },
      setGrowth: syncGrowth,
      setQueues: (nextQueues) => {
        queues = nextQueues;
        petGrowth.queues(queues);
      },
      triggerComplete: (task) => {
        renderer.onTaskComplete(task, landmarks);
      },
      setBellyBulge: (v) => {
        renderer.bellyBulge = v;
      },
      setLogoAperture: (v) => {
        renderer.logoAperture = v;
      },
      triggerOverload: () => {
        renderer.blowout.cooldown = 0;
        return renderer.triggerOverloadBlowout(queues.running, landmarks);
      },
      isReady: () => Boolean(l2dModel && renderer.skinManager.skinTextures.has('christmas') && renderer.skinManager.hatTextures.has('christmas')),
    };
  }

  if (isTauri) {
    const [initState, initSettings, initSkins] = await Promise.all([
      invoke('get_state').catch(() => ({ running: [], completed: [] })),
      invoke('get_settings').catch(() => null),
      invoke('list_skins').catch(() => null),
    ]);
    queues = initState;
    petGrowth.queues(queues);
    if (Array.isArray(initSkins) && initSkins.length > 0) {
      renderer.setSkinCatalog(initSkins);
    }
    if (initSettings) {
      currentSettings = initSettings;
      petScale = initSettings.petScale ?? 0.92;
      renderer.sessionScale = initSettings.sessionScale ?? 1;
      sfx.enabled = initSettings.sfxEnabled ?? true;
      quipsEnabled = initSettings.quipsEnabled ?? true;
      const skinId = initSettings.activeSkin || (initSettings.christmasDress === false ? 'default' : 'christmas');
      renderer.setSkin(skinId, false);
      renderer.setTaskFlowMode(initSettings.taskFlowMode || 'normal');
      petGrowth.settings(initSettings);
      syncFlowButtonUI();
      renderer.setHotkeyLabel(prettyHotkey(initSettings.hotkey));
      applyModelTransform();
    }

    // 首次启动展示 3 秒轻引导卡片，帮用户一眼理解「按快捷键弹出直达会话」核心玩法
    try {
      if (!localStorage.getItem('dario_pet_onboarded_v1')) {
        setTimeout(() => showGuideCard(), 800);
      }
    } catch {}

    await listen('pet-queue-event', (ev) => handleEnvelope(ev.payload));
    await listen('growth-changed', ev => syncGrowth(ev.payload));
    await listen('growth-error', ev => showToast(ev.payload));
    await listen('pet-growth-preview', ev => petGrowth.preview(ev.payload));
    await listen('pet-scene-preview', ev => petGrowth.previewScene(ev.payload));
    await listen('pet-roll-call', () => previewScene('rollCall'));
    await listen('pet-reset-preview', () => previewScene('reset'));
    await listen('pet-feed-preview', ev => previewScene('feed', ev.payload));
    await listen('pet-cancel-preview', cancelPreview);
    await listen('pet-overload-preview', previewOverload);
    await invoke('get_growth').then(syncGrowth).catch(err => showToast(String(err)));
    await listen('pet-show-guide', () => showGuideCard());
    await listen('pet-run-tour', () => runInteractiveTutorial());
    await listen('pet-hover-changed', (ev) => {
      const hovered = !!ev.payload;
      clearTimeout(hoverHideTimer);
      if (hovered) {
        positionHoverDock();
        document.body.classList.add('pet-hovered');
      } else {
        hoverHideTimer = setTimeout(() => {
          petGrowth.close();
          document.body.classList.remove('pet-hovered');
        }, 220);
      }
    });
    await listen('pet-trigger-quip', (ev) => {
      rollCall.stop();
      if (!ev.payload || ev.payload === 'idle') sayCurrentQuip(true);
      else sayQuip(ev.payload, true);
    });
    await listen('pet-cursor-gaze', (ev) => {
      const g = ev.payload;
      if (g && typeof g.x === 'number' && typeof g.y === 'number') {
        targetPointerX = Math.max(-1, Math.min(1, g.x));
        targetPointerY = Math.max(-1, Math.min(1, g.y));
      }
    });
    await listen('pet-skins-changed', async () => {
      const fresh = await invoke('list_skins').catch(() => null);
      if (Array.isArray(fresh) && fresh.length > 0) {
        renderer.setSkinCatalog(fresh);
      }
    });
    await listen('pet-settings-changed', (ev) => {
      const s = ev.payload;
      if (s) {
        if ((renderer.blowout.previewing || dragonFeed.previewingFeast) && s.overloadBlowout === false) {
          dragonFeed.stop();
          cancelOverloadPreview();
          if (petGrowth.scene.preview) petGrowth.preview(null);
        }
        currentSettings = s;
        petScale = s.petScale ?? petScale;
        renderer.sessionScale = s.sessionScale ?? 1;
        sfx.enabled = s.sfxEnabled ?? sfx.enabled;
        quipsEnabled = s.quipsEnabled ?? quipsEnabled;
        const targetSkin = s.activeSkin || (typeof s.christmasDress === 'boolean' ? (s.christmasDress ? 'christmas' : 'default') : null);
        if (targetSkin) {
          renderer.setSkin(targetSkin, true);
        }
        if (s.taskFlowMode) {
          renderer.setTaskFlowMode(s.taskFlowMode);
          syncFlowButtonUI();
        }
        petGrowth.settings(s);
        renderer.setHotkeyLabel(prettyHotkey(s.hotkey));
        if (!quipsEnabled) {
          rollCall.stop();
          quipBubble.classList.remove('show');
        }
        applyModelTransform();
      }
    });
  }
}

// 浏览器预览兜底视线追踪（Tauri 桌宠模式下由 Rust CoreGraphics 全局 30Hz 跨屏追踪，避免双源抖动）
canvas.addEventListener('pointermove', (e) => {
  if (isTauri) return;
  targetPointerX = (e.clientX / window.innerWidth) * 2 - 1;
  targetPointerY = -(e.clientY / window.innerHeight) * 2 + 1;
});

canvas.addEventListener('pointerdown', (e) => {
  if (!isTauri) return;
  if (e.button === 2) {
    invoke('open_dashboard').catch(() => {});
    return;
  }
  if (e.button !== 0) return;
  // 若点击在已完成胶囊上，让 PixiJS 胶囊点击事件接管，不触发拖拽
  if (overSession(e)) return;
  getCurrentWindow().startDragging().catch(() => {});
});

function overSession(e) {
  for (const { sprite } of renderer.dockSprites.values()) {
    if (sprite.visible && Math.abs(e.clientX - sprite.x) <= sprite.width * 0.52 &&
        Math.abs(e.clientY - sprite.y) <= sprite.height * 0.55) return true;
  }
  return false;
}

let lastDockScroll = -Infinity;
// 滚轮实时缩放达里奥（0.50x ~ 1.45x）并自动保存偏好
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const delta = e.deltaY;
    if (Math.abs(delta) < 0.5) return;
    if (e.altKey) {
      const percent = Math.round(renderer.sessionScale * 100) + (delta < 0 ? 5 : -5);
      renderer.sessionScale = Math.max(75, Math.min(150, percent)) / 100;
      showZoomIndicator(renderer.sessionScale, '会话 ');
      scheduleSaveScale();
      return;
    }
    const overflow = queues.completed.length - renderer.dockCapacity;
    if (overflow > 0 && (overSession(e) || e.timeStamp - lastDockScroll < 160)) {
      if (e.timeStamp - lastDockScroll >= 90) {
        renderer.dockOffset = Math.max(0, Math.min(overflow, renderer.dockOffset + Math.sign(delta)));
        lastDockScroll = e.timeStamp;
      }
      return;
    }
    const step = delta < 0 ? 1.06 : 0.94;
    petScale = Math.max(0.5, Math.min(1.45, petScale * step));
    applyModelTransform();
    showZoomIndicator(petScale);
    scheduleSaveScale();
  },
  { passive: false }
);

canvas.addEventListener('dblclick', () => {
  if (isTauri) invoke('open_dashboard').catch(() => {});
});

canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (isTauri) invoke('open_dashboard').catch(() => {});
});

window.addEventListener('resize', () => requestAnimationFrame(applyModelTransform));

// 鼠标悬停在桌宠窗口内时柔和淡入底部迷你控制栏，移出自动隐藏
document.addEventListener('pointerenter', () => {
  positionHoverDock();
  document.body.classList.add('pet-hovered');
});
document.addEventListener('pointerleave', () => document.body.classList.remove('pet-hovered'));

// 悬停任何按钮时通过 macOS 原生 NSCursor 立即切换为标准超链接小手（解决 NonactivatingPanel 不刷 CSS cursor 问题！）
document.querySelectorAll('.dock-btn, .guide-btn, #reset-guest button').forEach((btn) => {
  btn.addEventListener('pointerenter', () => setNativeCursor('pointer'));
  btn.addEventListener('pointerleave', () => setNativeCursor('default'));
});

document.getElementById('guide-close')?.addEventListener('click', (e) => {
  e.stopPropagation();
  setNativeCursor('default');
  hideGuideCard();
});
document.getElementById('guide-try')?.addEventListener('click', (e) => {
  e.stopPropagation();
  setNativeCursor('default');
  runInteractiveTutorial();
});

document.getElementById('dock-hooks')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (isTauri) invoke('open_dashboard').catch(() => {});
});
document.getElementById('dock-pop')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (isTauri) invoke('pop_completed_task', { taskId: null }).catch(() => {});
});
document.getElementById('play-roll-call').onclick = () => previewScene('rollCall');
document.getElementById('play-reset').onclick = () => previewScene('reset');
document.querySelectorAll('[data-feed]').forEach(button => {
  button.onclick = () => previewScene('feed', button.dataset.feed);
});
document.getElementById('play-overload').onclick = previewOverload;
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    rollCall.stop();
    cancelPreview();
  }
});
document.getElementById('dock-quip')?.addEventListener('click', (e) => {
  e.stopPropagation();
  sayCurrentQuip(true);
});
const FLOW_MODES = [
  {
    id: 'normal',
    label: '🟠 正常',
    cls: '',
    title: '当前：正常模式（嘴进 → 屁股出）· 点击切到倒车模式',
    quip: '呼…总算切回正常嘴进屁股出了，谢谢大爷饶命 😌',
    style: 'smug',
  },
  {
    id: 'reverse',
    label: '🍑 倒车',
    cls: 'flow-reverse',
    title: '当前：倒车模式（屁股进 → 嘴吐出）· 点击切到单口吞吐',
    quip: '倒车模式？！喂你们真要从屁股塞嘴里吐啊？！💧',
    style: 'sweat',
  },
  {
    id: 'logo_loop',
    label: '🔁 后门',
    cls: 'flow-logo',
    title: '当前：单口吞吐（屁股进 → 屁股出）· 点击切到混沌随机',
    quip: '全走 Claude Logo 进出是吧…我屁股招谁惹谁了！！',
    style: 'sweat',
  },
  {
    id: 'chaos',
    label: '🎲 混沌',
    cls: 'flow-chaos',
    title: '当前：混沌随机（每次随机挑嘴/屁股）· 点击切回正常模式',
    quip: '混沌随机开启！连我都不知道下一个任务往哪洞塞 🎲',
    style: 'tongue',
  },
];

function syncFlowButtonUI() {
  const btn = document.getElementById('dock-flow');
  if (!btn) return;
  const curId = renderer.taskFlowMode || 'normal';
  const meta = FLOW_MODES.find((m) => m.id === curId) || FLOW_MODES[0];
  btn.classList.remove('flow-reverse', 'flow-logo', 'flow-chaos');
  if (meta.cls) btn.classList.add(meta.cls);
  btn.textContent = meta.label;
  btn.title = meta.title;
}

document.getElementById('dock-flow')?.addEventListener('click', async (e) => {
  e.stopPropagation();
  const curId = renderer.taskFlowMode || 'normal';
  const idx = FLOW_MODES.findIndex((m) => m.id === curId);
  const nextMeta = FLOW_MODES[(idx + 1) % FLOW_MODES.length];
  renderer.setTaskFlowMode(nextMeta.id);
  syncFlowButtonUI();
  if (maySpeak() && !rollCall.busy && !feeding.active && !renderer.blowout.active) {
    sayCustomQuip(nextMeta.quip, nextMeta.style, 3200);
  }
  if (isTauri && currentSettings) {
    const next = { ...currentSettings, taskFlowMode: nextMeta.id };
    const saved = await invoke('update_settings', { next }).catch(() => null);
    if (saved) currentSettings = saved;
  }
});
document.getElementById('dock-feed')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!isTauri) return;
  const ags = ['antigravity', 'claude-code', 'cursor', 'codex', 'windsurf'];
  const ag = ags[Math.floor(Math.random() * ags.length)];
  invoke('simulate_hook_event', { agent: ag, event: 'start', title: '手喂测试任务', sessionId: null }).catch(() => {});
});
document.getElementById('dock-finish')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!isTauri) return;
  const first = queues.running[0];
  if (!first) {
    sayCurrentQuip(true);
    return;
  }
  invoke('simulate_hook_event', {
    agent: first.agent,
    event: 'end',
    title: first.title,
    sessionId: first.sessionId,
  }).catch(() => {});
});
document.getElementById('dock-quit')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (isTauri) invoke('quit_app').catch(() => {});
});

init();
