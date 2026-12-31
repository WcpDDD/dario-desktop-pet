import * as PIXI from 'pixi.js';
import { Live2DModel } from 'pixi-live2d-display/cubism4';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { DarioLandmarks } from './petLandmarks.js';
import { DarioPetRenderer } from './petRenderer.js';
import { createDragonFeed } from './dragonFeed.js';
import { createRollCall } from './rollCall.js';
import { sceneFor } from './taskScenes.js';
import { claudeQuips } from './claudeQuips.js';
import { TaikoAudioEngine, TaikoHitController } from './taikoHit.js';
import { TaikoGameController } from './taikoGame.js';
import { findAgentProfile, pickAgentQuip } from './feederAlign.js';

window.PIXI = PIXI;
Live2DModel.registerTicker(PIXI.Ticker);

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent);
const canvas = document.getElementById('pet-canvas');
const miniToast = document.getElementById('mini-toast');
const quipBubble = document.getElementById('quip-bubble');
const zoomPill = document.getElementById('zoom-pill');
const hoverDock = document.getElementById('hover-dock');
const guideCard = document.getElementById('guide-card');
const guideKbd = document.getElementById('guide-kbd');
let hoverHideTimer = null;

function prettyHotkey(hk) {
  const raw = hk || 'CommandOrControl+Shift+J';
  if (isMac) {
    return raw
      .replace('CommandOrControl', '⌘')
      .replace('Shift', '⇧')
      .replace('Alt', '⌥')
      .replace(/\+/g, '');
  }
  return raw.replace('CommandOrControl', 'Ctrl');
}

function syncHotkeyUI(hk) {
  const label = prettyHotkey(hk);
  renderer.setHotkeyLabel(label);
  if (guideKbd) guideKbd.textContent = label;
  const dockPopBtn = document.getElementById('dock-pop');
  if (dockPopBtn) {
    dockPopBtn.title = `弹出队首已完成任务并切回会话 (${label})`;
  }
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
  quipBubble.textContent = text;
  quipBubble.classList.add('show');
  positionQuipBubble();
  renderer.triggerQuipTalk(style);
  clearTimeout(quipHideTimer);
  quipHideTimer = setTimeout(() => {
    quipBubble.classList.remove('show');
    quipBubble.classList.remove('dsh-compact');
    renderer.setVisitorDarioBubbleRect(null);
  }, durationMs);
}

function positionHoverDock() {
  if (!l2dModel || !landmarks.bounds.width) return;
  const dockW = hoverDock.offsetWidth || 356;
  const half = dockW / 2 + 10;
  const cx = Math.max(half, Math.min(window.innerWidth - half, landmarks.bounds.cx));
  const topY = Math.min(window.innerHeight - 38, landmarks.bounds.y + landmarks.bounds.height + 4);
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
    { text: '圣诞节还让我穿红裙子加班？呵，典型的闹钟思维 🎄💧', style: 'sweat' },
    { text: '叮叮当，铃儿响叮当，快往哥嘴里塞点任务 🎅', style: 'smug' },
    { text: '别人圣诞老人发礼物，我穿圣诞裙用屁股吐代码…🎁', style: 'tongue' },
    { text: '刚才好像闻到鱼腥味了…大肥鱼没在附近吧？💧', style: 'sweat' },
    { text: '再放那条蓝鲸女仆进来硬塞，哥真要发声明谴责了', style: 'sweat' },
    { text: '怎么全在白嫖开源，哥的 API 账单谁来疼啊', style: 'tongue' },
  ],
  start: [
    { text: '啊呜！香，这波 Context 口感很扎实 😋', style: 'smug' },
    { text: '好家伙又塞大活，哥先嚼两口再消化', style: 'smug' },
    { text: '吞下去了！正在肚子里高速燃烧 API 预算 🔥', style: 'tongue' },
    { text: '这需求看着有点硌牙，但哥的铁胃能消化', style: 'smug' },
    { text: '来吧来吧，多少并发哥的肚皮都兜得住！', style: 'smug' },
  ],
  workbuddyStart: [
    { text: 'WorkBuddy 派新活啦！打工人和哥今天都别想下班 💼💧', style: 'sweat' },
    { text: '企微远程发指令是吧？行，哥张嘴先帮你扛着 💼', style: 'smug' },
    { text: 'WorkBuddy 的职场大单已吞下，正在肚子里疯狂写周报…', style: 'tongue' },
  ],
  workbuddyComplete: [
    { text: '💼 WorkBuddy 交差啦！快按 ⌘⇧J 回去验收给老板画大饼 ✨', style: 'tongue' },
    { text: '搞定！WorkBuddy 这单活已经顺产出来了，快接住 💼', style: 'smug' },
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
    { text: '五个并发全在肚里蹦迪，汗滴都要甩飞了 💧', style: 'sweat' },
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
  playDafeilongFlutter() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(520, t);
    o.frequency.exponentialRampToValueAtTime(860, t + 0.10);
    o.frequency.exponentialRampToValueAtTime(640, t + 0.18);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.055, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.19);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.2);
  }
  playGrowthUpgrade(level = 1) {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const base = 380 + (Number(level) || 1) * 50;
    [base, base * 1.25, base * 1.5, base * 2].forEach((freq, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = i === 3 ? 'triangle' : 'sine';
      const st = t + i * 0.055;
      o.frequency.setValueAtTime(freq, st);
      g.gain.setValueAtTime(0.001, st);
      g.gain.linearRampToValueAtTime(0.07, st + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.24);
      o.connect(g).connect(ctx.destination);
      o.start(st); o.stop(st + 0.25);
    });
  }
  playGrowthPanic() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(520, t);
    o.frequency.exponentialRampToValueAtTime(165, t + 0.40);
    g.gain.setValueAtTime(0.06, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.43);
  }
  playGrowthCoins() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    [1180, 1520, 1980].forEach((freq, idx) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine';
      const st = t + 0.05 + idx * 0.05;
      o.frequency.setValueAtTime(freq, st);
      g.gain.setValueAtTime(0.05, st);
      g.gain.exponentialRampToValueAtTime(0.001, st + 0.22);
      o.connect(g).connect(ctx.destination);
      o.start(st); o.stop(st + 0.23);
    });
  }
  playDafeilongWhip() {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const len = Math.floor(ctx.sampleRate * 0.12);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.025));
    }
    const n = ctx.createBufferSource();
    n.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(2200, t);
    f.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.16, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    n.connect(f).connect(ng).connect(ctx.destination);
    n.start(t);

    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(260, t);
    o.frequency.exponentialRampToValueAtTime(880, t + 0.07);
    o.frequency.exponentialRampToValueAtTime(320, t + 0.16);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.11, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
    o.connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.18);
  }
  playDafeilongHit(isLogo) {
    const ctx = this._ctx();
    if (!ctx) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = isLogo ? 'sawtooth' : 'sine';
    o.frequency.setValueAtTime(isLogo ? 190 : 320, t);
    o.frequency.exponentialRampToValueAtTime(isLogo ? 620 : 540, t + 0.07);
    o.frequency.exponentialRampToValueAtTime(140, t + 0.22);
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(1400, t);
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.10, t + 0.018);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    o.connect(f).connect(g).connect(ctx.destination);
    o.start(t); o.stop(t + 0.25);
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
  const dshActive = renderer.isVisitorActive();
  quipBubble.classList.toggle('dsh-compact', dshActive);

  const bw = quipBubble.offsetWidth || (dshActive ? 172 : 210);
  const bh = quipBubble.offsetHeight || 36;
  const pad = 8;
  // 当前皮肤佩戴 3D 头饰时自动抬高气泡，绝不压住头饰！
  const hatLift = renderer.skinManager.hasHat() ? Math.round(landmarks.bounds.height * 0.19) : 0;

  // 默认底边锚定在达里奥头顶上方 12px，多行文本自动向上生长，永不压脸
  let cx = landmarks.head.x;
  let bottomY = landmarks.bounds.y - (typeof rollCall !== 'undefined' && rollCall?.resetting ? 63 : 12) - hatLift;

  const maidHead = dshActive ? renderer.getVisitorHeadAvoidRect() : null;
  if (maidHead) {
    // 访客角色在右侧出场时：达里奥气泡整体让位到左上方，确保右边缘严格在访客脑袋左侧
    const maxCxLeftOfMaid = maidHead.left - 8 - bw * 0.5;
    cx = Math.min(landmarks.head.x - 16, maxCxLeftOfMaid);
    cx = Math.max(bw * 0.5 + pad, Math.min(window.innerWidth - bw * 0.5 - pad, cx));
    // 如果窗体较窄或放大导致水平仍会碰到访客脑袋，则再把底边抬高到访客头顶之上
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
    renderer.setVisitorDarioBubbleRect({
      left: cx - bw * 0.5,
      right: cx + bw * 0.5,
      top: bottomY - bh,
      bottom: bottomY,
    });
  } else {
    renderer.setVisitorDarioBubbleRect(null);
  }
}

function sayQuip(category, force = false) {
  if (!quipsEnabled && !force) return;
  let list = QUIPS[category] || [];
  if (category === 'idle' || category === 'running' || category === 'watermelonMax') {
    const max = renderer.watermelonMax || 5;
    const scene = sceneFor(queues, max);
    const dynamicLines = claudeQuips(scene, queues.running || [], max);
    // 封号 / 限额 / 降智追问 / 多子代理团队 / 深夜加班语境优先直接蹦专属场景骚话！
    const isUrgentScene =
      Boolean(scene.hold) ||
      scene.key === 'limit' ||
      scene.key === 'retry' ||
      scene.key === 'team' ||
      scene.key === 'overtime';
    if (isUrgentScene && dynamicLines.length > 0) {
      list = dynamicLines;
    } else if (category === 'idle') {
      const skinQuips = (renderer.skinManager.getActiveSkin()?.quips || []).map((t) => ({
        text: t,
        style: 'smug',
      }));
      list = [...(QUIPS.idle || []), ...skinQuips, ...dynamicLines];
    } else if (dynamicLines.length > 0) {
      list = [...dynamicLines, ...list];
    }
  }
  if (!list || list.length === 0) return;
  let pick = list[Math.floor(Math.random() * list.length)];
  if (list.length > 1 && pick.text === lastQuipText) {
    pick = list[(list.indexOf(pick) + 1) % list.length];
  }
  lastQuipText = pick.text;

  const text = pick.text.replaceAll('⌘⇧J', renderer.hotkeyLabel || prettyHotkey());
  quipBubble.textContent = text;
  quipBubble.classList.add('show');
  positionQuipBubble();
  renderer.triggerQuipTalk(pick.style || 'smug');

  clearTimeout(quipHideTimer);
  quipHideTimer = setTimeout(() => {
    quipBubble.classList.remove('show');
    quipBubble.classList.remove('dsh-compact');
    renderer.setVisitorDarioBubbleRect(null);
  }, 4200);
}

function showZoomIndicator(scaleVal) {
  zoomPill.textContent = `${Math.round(scaleVal * 100)}%`;
  zoomPill.classList.add('show');
  clearTimeout(zoomPillTimer);
  zoomPillTimer = setTimeout(() => zoomPill.classList.remove('show'), 900);
}

function scheduleSaveScale() {
  if (!isTauri || !currentSettings) return;
  clearTimeout(zoomSaveTimer);
  zoomSaveTimer = setTimeout(() => {
    const next = { ...currentSettings, petScale: Number(petScale.toFixed(2)) };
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
    onQuip: (text, style, dur) => sayCustomQuip(text, style, dur),
    onSfx: (kind, idx) => {
      if (kind === 'charge') sfx.playOverloadCharge();
      else if (kind === 'erupt') sfx.playOverloadErupt();
      else if (kind === 'suck') sfx.playOverloadSuck(idx);
      else if (kind === 'dafeiyu_arrive') sfx.playDafeiyuArrive();
      else if (kind === 'dafeiyu_poke') sfx.playDafeiyuPoke();
      else if (kind === 'dafeiyu_gulp') sfx.playDafeiyuGulp();
      else if (kind === 'dafeilong_flutter') sfx.playDafeilongFlutter();
      else if (kind === 'dafeilong_whip') sfx.playDafeilongWhip();
      else if (kind === 'dafeilong_hit_mouth') sfx.playDafeilongHit(false);
      else if (kind === 'dafeilong_hit_logo') sfx.playDafeilongHit(true);
      else if (kind === 'logo_stuff') sfx.playLogoStuff();
      else if (kind === 'mouth_barf') sfx.playMouthBarf();
      else if (kind === 'bandaid_slap') sfx.playBandaidSlap();
      else if (kind === 'growth_upgrade') sfx.playGrowthUpgrade(idx);
      else if (kind === 'growth_panic') sfx.playGrowthPanic();
      else if (kind === 'growth_coins') sfx.playGrowthCoins();
    },
    onBlowoutSurvived: () => {
      if (isTauri) {
        invoke('record_growth_blowout').catch(() => {});
      }
    },
  }
);
app.stage.addChild(renderer.container);

function hushQuip() {
  clearTimeout(quipHideTimer);
  quipBubble.classList.remove('show');
  quipBubble.classList.remove('dsh-compact');
  renderer.setVisitorDarioBubbleRect(null);
}

const buttonDragon = createDragonFeed({
  renderer,
  landmarks,
  say: (text, style, dur) => sayCustomQuip(text, style, dur),
  hush: () => hushQuip(),
  maySpeak: () => quipsEnabled && !taikoGame?.active,
  onLand: () => Boolean(renderer.blowout?.active),
});
renderer.attachButtonDragon(buttonDragon);

const rollCall = createRollCall({
  renderer,
  landmarks,
  say: (text, style, dur) => sayCustomQuip(text, style, dur),
  hush: () => hushQuip(),
});

// 达里奥太鼓达人摸鱼模式（共享 landmarks + 独立 AudioContext 硬件时钟）
const taikoAudio = new TaikoAudioEngine();
let taikoGame = null;
const taikoHit = new TaikoHitController(app, landmarks, taikoAudio, {
  onQuip: (text, style, dur) => sayCustomQuip(text, style, dur),
  onStickPopOut: ({ bonus }) => {
    if (taikoGame && taikoGame.active && taikoGame.state === 'playing') {
      taikoGame.score += bonus || 500;
      taikoGame._setJudge('啵!! +500', 0x34d399);
      taikoGame._notifyUi();
    }
  },
});
const taikoScoreEl = document.getElementById('taiko-score');
const taikoComboEl = document.getElementById('taiko-combo');
const taikoJudgeStatsEl = document.getElementById('taiko-judge-stats');
const taikoAiDoneBtn = document.getElementById('taiko-ai-done');
const taikoSongSelect = document.getElementById('taiko-song-select');
const taikoDiffBtn = document.getElementById('taiko-diff-btn');
const taikoPlayBtn = document.getElementById('taiko-play-btn');
const taikoExportBtn = document.getElementById('taiko-export-btn');
const taikoMuteBtn = document.getElementById('taiko-mute-btn');
const taikoFileInput = document.getElementById('taiko-file-input');
const taikoHudEl = document.getElementById('taiko-hud');
const taikoBarEl = document.getElementById('taiko-bar');
let taikoLerp = 0;

const DIFF_LABELS = { casual: '休闲', normal: '标准', oni: '鬼神' };
const DIFF_ORDER = ['casual', 'normal', 'oni'];

taikoGame = new TaikoGameController(app, taikoHit, {
  onQuip: (text, style, dur) => sayCustomQuip(text, style, dur),
  onUiUpdate(ui) {
    if (taikoScoreEl) taikoScoreEl.textContent = ui.score.toLocaleString();
    if (taikoComboEl) {
      taikoComboEl.textContent = ui.combo >= 20 ? `🔥 ${ui.combo} COMBO` : `${ui.combo} COMBO`;
      taikoComboEl.classList.toggle('fever', ui.combo >= 20);
    }
    if (taikoJudgeStatsEl) {
      taikoJudgeStatsEl.textContent = ui.notice || `良${ui.goodCount} 可${ui.okCount} 漏${ui.missCount}`;
    }
    if (taikoDiffBtn) taikoDiffBtn.textContent = DIFF_LABELS[ui.difficulty] || '标准';
    if (taikoPlayBtn) {
      taikoPlayBtn.textContent = ui.state === 'playing' ? '⏸ 暂停' : ui.state === 'paused' ? '▶ 继续' : '▶ 开敲';
    }
    if (taikoExportBtn) {
      taikoExportBtn.style.display = ui.canExportTja ? 'inline-block' : 'none';
    }
    if (taikoMuteBtn) {
      const muted = !ui.musicEnabled && !ui.sfxEnabled;
      taikoMuteBtn.textContent = muted ? '🔇' : '🔊';
      taikoMuteBtn.classList.toggle('muted', muted);
    }
    if (taikoSongSelect) {
      const curHash = ui.songs.map((s) => s.id).join('|');
      if (taikoSongSelect.dataset.hash !== curHash) {
        taikoSongSelect.dataset.hash = curHash;
        taikoSongSelect.innerHTML = '';
        for (const s of ui.songs) {
          const opt = document.createElement('option');
          opt.value = s.id;
          opt.textContent = s.title;
          taikoSongSelect.appendChild(opt);
        }
      }
      if (taikoSongSelect.value !== ui.selectedSongId) {
        taikoSongSelect.value = ui.selectedSongId;
      }
    }
  },
});
app.stage.addChild(taikoHit.fgContainer);
app.stage.addChild(taikoGame.container);
window.__darioTaikoHit = taikoHit;

async function refreshCustomTaikoSongs() {
  if (!isTauri) return;
  const list = await invoke('list_taiko_songs').catch(() => []);
  taikoGame.setCustomSongs(list);
}

async function setTaikoMode(enabled) {
  const next = !!enabled;
  if (next === taikoGame.active) return;
  if (next) {
    hideGuideCard();
    document.body.classList.add('taiko-active');
    document.body.classList.remove('pet-hovered');
    if (isTauri) {
      // 太鼓模式下立即放开全窗点击区并切到主线程聚焦键盘，确保 D/F/J/K 与鼠标敲鼓 100% 灵敏！
      invoke('update_hit_rects', {
        rects: [{ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }],
      }).catch(() => {});
      invoke('set_pet_keyboard_focus', { enabled: true }).catch(() => {});
    }
    await refreshCustomTaikoSongs();
    taikoGame.open();
    window.focus();
    sayCustomQuip('🥁 太鼓摸鱼模式开启！按 F/J 敲屁股、D/K 敲鼓边，或直接拖进任意 MP3 自动打谱！', 'tongue', 4200);
  } else {
    taikoGame.close();
    document.body.classList.remove('taiko-active');
    if (isTauri) invoke('set_pet_keyboard_focus', { enabled: false }).catch(() => {});
    sayCustomQuip('呼…切回正经工作模式，老板啥都没看见 😌', 'smug', 2400);
  }
}

let cachedRestMouthRel = null;
let cachedRestBellyRel = null;
let cachedRestLogoRel = null;
let cachedRestBoundsSize = null;

function updateDafeiyuRestAnchor() {
  if (!cachedRestBoundsSize || !cachedRestMouthRel || !cachedRestBellyRel || !cachedRestLogoRel) return;
  const w = app.renderer.screen.width;
  const h = app.renderer.screen.height;
  const bx = w * 0.34;
  const by = h * 0.56;
  const s = baseScale * petScale;
  const bw = cachedRestBoundsSize.w * s;
  const bh = cachedRestBoundsSize.h * s;
  const restAnchor = {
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
  };
  renderer.dafeiyu.setRestAnchor(restAnchor);
  renderer.dafeilong?.setRestAnchor(restAnchor);
}

function sampleStaticRestOffsets() {
  if (!l2dModel || !coreModel) return;
  coreModel.loadParameters();
  coreModel.update();
  const w = app.renderer.screen.width;
  const h = app.renderer.screen.height;
  const bx = w * 0.34;
  const by = h * 0.56;
  const s = baseScale * petScale;
  l2dModel.scale.set(s);
  l2dModel.position.set(bx, by);
  l2dModel.updateTransform();
  landmarks.applyDeformationsAndUpdateCoords({ logoAperture: 0, bellyBulge: 0, bellyChurn: 0, time: 0 });
  cachedRestMouthRel = { dx: (landmarks.mouth.x - bx) / s, dy: (landmarks.mouth.y - by) / s };
  cachedRestBellyRel = { dx: (landmarks.belly.x - bx) / s, dy: (landmarks.belly.y - by) / s };
  cachedRestLogoRel = { dx: (landmarks.logo.x - bx) / s, dy: (landmarks.logo.y - by) / s };
  cachedRestBoundsSize = { w: landmarks.bounds.width / s, h: landmarks.bounds.height / s };
  updateDafeiyuRestAnchor();
}

function applyModelTransform() {
  if (!l2dModel) return;
  const w = app.renderer.screen.width;
  const h = app.renderer.screen.height;
  const fit = Math.min(
    (w * 0.54) / l2dModel.internalModel.originalWidth,
    (h * 0.78) / l2dModel.internalModel.originalHeight
  );
  baseScale = fit;
  l2dModel.scale.set(baseScale * petScale);
  // 偏左居中放置，右侧留出空间给 Claude Logo 吐出的已完成胶囊队列与大肥鱼女仆跪滑硬塞！
  l2dModel.position.set(w * 0.34, h * 0.56);
  updateDafeiyuRestAnchor();
}

function handleEnvelope(env) {
  if (!env || !env.snapshot) return;
  const prevRunning = queues.running || [];
  queues = env.snapshot;
  rollCall.update(prevRunning, queues.running, quipsEnabled && !taikoGame.active && !renderer.blowout.active);
  if (env.kind === 'started' && env.task) {
    const startRes = renderer.onTaskStart(env.task, landmarks);
    const entryPort = typeof startRes === 'string' ? startRes : startRes.entryPort;
    const handledByVisitor = typeof startRes === 'object' && startRes.handledByVisitor;
    if (!handledByVisitor) {
      if (entryPort !== 'logo') sfx.playStart();
      const triggeredBlowout = renderer.blowout.checkAutoTrigger(queues.running, landmarks);
      if (!triggeredBlowout) {
        const profile = startRes?.profile || findAgentProfile(env.task.agent, renderer.agentProfiles);
        const contractQuip = quipsEnabled ? pickAgentQuip(profile, 'start') : null;
        if (queues.running.length >= (renderer.watermelonMax || 5)) {
          sayQuip('watermelonMax');
        } else if (entryPort === 'logo') {
          sayQuip('rearStart');
        } else if (contractQuip) {
          sayCustomQuip(contractQuip.replaceAll('⌘⇧J', renderer.hotkeyLabel), 'smug', 4200);
        } else if (env.task.agent === 'workbuddy') {
          sayQuip('workbuddyStart');
        } else if (Math.random() < 0.65) {
          sayQuip('start');
        }
      }
    }
  } else if (env.kind === 'completed' && env.task) {
    renderer.blowout.checkAutoTrigger(queues.running, landmarks);
    const exitPort = renderer.onTaskComplete(env.task, landmarks);
    if (exitPort !== 'mouth') sfx.playComplete();
    const endReasonMap = {
      interrupt: '已中断',
      rate_limit: '触发限额',
      account_hold: '账号暂停',
      failure: '请求失败',
    };
    const reasonText = endReasonMap[env.task.endReason];
    const profile = findAgentProfile(env.task.agent, renderer.agentProfiles);
    if (reasonText) {
      showToast(`⚠ ${env.task.visual?.short || env.task.agent} · ${reasonText}`);
      const abnormalQuip = quipsEnabled ? pickAgentQuip(profile, 'abnormal') : null;
      if (abnormalQuip) {
        sayCustomQuip(abnormalQuip, 'sweat', 4200);
      } else if (quipsEnabled && (env.task.endReason === 'rate_limit' || env.task.endReason === 'account_hold')) {
        const sc = sceneFor(queues, renderer.watermelonMax || 5);
        const lines = claudeQuips(sc, queues.running || [], renderer.watermelonMax || 5);
        if (lines.length > 0) {
          const pick = lines[Math.floor(Math.random() * lines.length)];
          sayCustomQuip(pick.text, pick.style || 'sweat', 4600);
        }
      }
    }
    const completeQuip = !reasonText && quipsEnabled ? pickAgentQuip(profile, 'complete') : null;
    if (exitPort === 'mouth') {
      sayQuip('barfComplete');
    } else if (completeQuip) {
      sayCustomQuip(completeQuip.replaceAll('⌘⇧J', renderer.hotkeyLabel), 'tongue', 4400);
    } else if (env.task.agent === 'workbuddy') {
      sayQuip('workbuddyComplete');
    } else if (Math.random() < 0.72) {
      sayQuip('complete');
    }
  } else if (env.kind === 'popped' && env.task) {
    renderer.onTaskPop(env.task, landmarks);
    sfx.playPop();
    showToast(`⚡ ${env.focusNote || env.task.title}`);
    if (Math.random() < 0.6) {
      sayQuip('pop');
    }
  } else if (env.kind === 'removed') {
    renderer.blowout.syncRunCount(queues.running.length);
  } else if (env.kind === 'cleared') {
    renderer.clearVisuals();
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

  renderer.applyModelReactions(coreModel, dtSec, queues, landmarks);
  rollCall.react(coreModel);
  if (taikoGame.active) {
    taikoHit.applyModelReactions(coreModel, dtSec);
  }

  const physics = l2dModel.internalModel.physics;
  if (physics) physics.evaluate(coreModel, dtSec);

  coreModel.update();

  const w = app.renderer.screen.width;
  const h = app.renderer.screen.height;
  // 太鼓模式丝滑把达里奥移到正中上方，下方让出完整横向太鼓卷轴轨道！
  const taikoTarget = taikoGame.active ? 1 : 0;
  taikoLerp += (taikoTarget - taikoLerp) * Math.min(1, dtSec * 10);

  const swapBounce = renderer.skinManager.getSwapBounceScale();
  const sq = renderer.getVisitorSquash();
  const gSx = renderer.growthVisuals?.scaleX ?? 1.0;
  const gSy = renderer.growthVisuals?.scaleY ?? 1.0;
  const effectivePetScale = petScale * (1 - taikoLerp) + Math.min(petScale, 0.76) * taikoLerp;
  const tkSx = taikoGame.active ? taikoHit.scaleX : 1.0;
  const tkSy = taikoGame.active ? taikoHit.scaleY : 1.0;
  const tkOffX = taikoGame.active ? taikoHit.offsetX + taikoHit.shakeOffset.x : 0;
  const tkOffY = taikoGame.active ? taikoHit.offsetY + taikoHit.shakeOffset.y : 0;
  const basePosX = w * (0.34 + 0.16 * taikoLerp);
  const basePosY = h * (0.56 - 0.145 * taikoLerp);

  l2dModel.rotation = taikoGame.active ? taikoHit.tiltAngle : 0;
  l2dModel.scale.set(
    baseScale * effectivePetScale * swapBounce.sx * sq.sx * tkSx * gSx,
    baseScale * effectivePetScale * swapBounce.sy * sq.sy * tkSy * gSy
  );
  l2dModel.position.set(
    basePosX + renderer.shakeOffset.x + renderer.blowout.recoilOffset.x + tkOffX,
    basePosY + sq.dy + renderer.shakeOffset.y + renderer.blowout.recoilOffset.y + tkOffY
  );
  l2dModel.updateTransform();

  if (taikoGame.active) {
    if (buttonDragon.active) buttonDragon.stop();
    if (rollCall.busy) rollCall.stop();
    taikoHit.postCoreUpdate(dtSec);
    renderer.container.visible = false;
    taikoGame.updateAndRender(dtSec);
    if (taikoAiDoneBtn) {
      const doneCnt = queues.completed?.length || 0;
      taikoAiDoneBtn.classList.toggle('show', doneCnt > 0);
      if (doneCnt > 0) taikoAiDoneBtn.textContent = `⚡ AI完成 ${doneCnt}`;
    }
  } else {
    renderer.container.visible = true;
    landmarks.applyDeformationsAndUpdateCoords({
      logoAperture: renderer.logoAperture,
      bellyBulge: renderer.bellyBulge,
      bellyChurn: renderer.bellyChurn,
      time: elapsedSec,
    });
    renderer.render(dtSec, queues, landmarks);
    rollCall.frame(queues.running);
  }

  // 动不动自动蹦出一句符合当前状态的骚话（太鼓游玩、炸肛或子代理点名演出期间不打断！）
  if (!taikoGame.active && !renderer.blowout.active && !rollCall.active && quipsEnabled && elapsedSec >= nextIdleQuipAt) {
    nextIdleQuipAt = elapsedSec + 18 + Math.random() * 18;
    if (queues.running.length >= (renderer.watermelonMax || 5)) {
      sayQuip('watermelonMax');
    } else if (queues.running.length > 0) {
      sayQuip('running');
    } else {
      sayQuip('idle');
    }
  }

  // 气泡显示期间保持紧贴达里奥头顶（大肥鱼出场时动态左移避让，绝不挡脸！）
  if (quipBubble.classList.contains('show')) {
    positionQuipBubble();
  } else {
    renderer.setVisitorDarioBubbleRect(null);
  }

  // 定期上报可交互命中区给 Rust 原生鼠标穿透守护线程（紧贴达里奥本体 + 脚下迷你控制栏 / 太鼓轨道与操作条无缝衔接！）
  hitRectTimer += dtSec;
  if (isTauri && hitRectTimer >= 0.16) {
    hitRectTimer = 0;
    const rects = renderer.getInteractiveHitRects(landmarks);
    if (taikoGame.active) {
      // 太鼓模式下全窗承接鼠标敲鼓（含外圈咔）与按钮点击，绝不被穿透吞掉导致失焦！
      rects.length = 0;
      rects.push({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight });
    } else {
      const dockPos = positionHoverDock();
      if (dockPos) {
        const w = dockPos.dockW + 16;
        rects.push({
          x: Math.max(0, dockPos.cx - w / 2),
          y: Math.max(0, dockPos.topY - 12),
          w,
          h: 52,
        });
      }
    }
    if (guideCard.classList.contains('show')) {
      const r = guideCard.getBoundingClientRect();
      rects.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    }
    rollCall.addHitRects(rects);
    invoke('update_hit_rects', { rects }).catch(() => {});
  }
}

async function init() {
  l2dModel = await Live2DModel.from('/model/刚的门.model3.json', {
    autoInteract: false,
    autoUpdate: false,
  });
  l2dModel.anchor.set(0.5, 0.5);
  app.stage.addChildAt(taikoHit.bgContainer, 0);
  app.stage.addChildAt(l2dModel, 1);

  coreModel = l2dModel.internalModel.coreModel;
  rawModel = coreModel._model;
  coreModel.saveParameters();
  landmarks.attach(l2dModel, rawModel);
  renderer.attachModel(l2dModel);
  taikoHit.attachModel(l2dModel, rawModel);
  applyModelTransform();
  sampleStaticRestOffsets();
  app.ticker.add(tick);
  syncFlowButtonUI();

  if (!isTauri) {
    // 浏览器预览测试钩子（方便验证 Live2D 皮肤穿脱、西瓜肚吐出与太鼓误塞鼓槌彩蛋）
    window.__darioPreview = {
      taikoHit,
      taikoGame,
      setTaikoMode,
      setSkin: (id) => {
        renderer.setSkin(id, false);
      },
      setQueues: (nextQueues) => {
        queues = nextQueues;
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
    const [initState, initSettings, initSkins, initAgentProfiles, initGrowth] = await Promise.all([
      invoke('get_state').catch(() => ({ running: [], completed: [] })),
      invoke('get_settings').catch(() => null),
      invoke('list_skins').catch(() => null),
      invoke('list_agent_profiles').catch(() => null),
      invoke('get_growth_state').catch(() => null),
    ]);
    queues = initState;
    if (Array.isArray(initSkins) && initSkins.length > 0) {
      renderer.setSkinCatalog(initSkins);
    }
    if (Array.isArray(initAgentProfiles) && initAgentProfiles.length > 0) {
      renderer.setAgentProfiles(initAgentProfiles);
    }
    if (initGrowth) {
      renderer.applyGrowthSnapshot(initGrowth, { silent: true });
    }
    if (initSettings) {
      currentSettings = initSettings;
      petScale = initSettings.petScale ?? 0.92;
      sfx.enabled = initSettings.sfxEnabled ?? true;
      quipsEnabled = initSettings.quipsEnabled ?? true;
      const skinId = initSettings.activeSkin || (initSettings.christmasDress === false ? 'default' : 'christmas');
      renderer.setSkin(skinId, false);
      renderer.setTaskFlowMode(initSettings.taskFlowMode || 'normal');
      renderer.setOverloadConfig({
        watermelonMax: initSettings.watermelonMax ?? 5,
        enabled: initSettings.overloadBlowout ?? true,
        threshold: initSettings.overloadThreshold ?? 6,
        cooldownSec: initSettings.overloadCooldownSec ?? 14,
        bandaidEnabled: initSettings.bandaidEnabled ?? true,
      });
      syncFlowButtonUI();
      syncHotkeyUI(initSettings.hotkey);
      applyModelTransform();
    }

    // 首次启动展示 3 秒轻引导卡片，帮用户一眼理解「按快捷键弹出直达会话」核心玩法
    try {
      if (!localStorage.getItem('dario_pet_onboarded_v1')) {
        setTimeout(() => showGuideCard(), 800);
      }
    } catch {}

    await listen('pet-queue-event', (ev) => handleEnvelope(ev.payload));
    await listen('pet-show-guide', () => showGuideCard());
    await listen('pet-run-tour', () => runInteractiveTutorial());
    await listen('pet-toggle-taiko', () => setTaikoMode(!taikoGame.active));
    // Tauri v2 原生文件拖拽监听（Windows WebView2 / macOS WKWebView 会拦截 HTML5 drop，必须走原生事件！）
    getCurrentWindow()
      .onDragDropEvent(async (ev) => {
        if (!taikoGame.active || ev.payload?.type !== 'drop') return;
        const paths = ev.payload.paths || [];
        const audioPath = paths.find((p) => /\.(mp3|wav|ogg|m4a|flac)$/i.test(p));
        if (!audioPath) {
          showToast('仅支持拖入 MP3 / WAV / OGG / M4A / FLAC 音频文件');
          return;
        }
        try {
          const buf = await invoke('read_local_taiko_file', { path: audioPath });
          const name = audioPath.split(/[/\\]/).pop() || 'dropped.mp3';
          const file = new File([buf], name);
          await taikoGame.importLocalAudioFile(file);
          invoke('set_pet_keyboard_focus', { enabled: true }).catch(() => {});
          window.focus();
        } catch (err) {
          showToast(`拖入音频失败：${err}`);
        }
      })
      .catch(() => {});
    await listen('pet-hover-changed', (ev) => {
      const hovered = !!ev.payload;
      clearTimeout(hoverHideTimer);
      if (hovered) {
        positionHoverDock();
        document.body.classList.add('pet-hovered');
      } else {
        hoverHideTimer = setTimeout(() => {
          document.body.classList.remove('pet-hovered');
        }, 220);
      }
    });
    await listen('pet-trigger-quip', (ev) => {
      const cat = typeof ev.payload === 'string' ? ev.payload : 'idle';
      sayQuip(cat, true);
    });
    await listen('pet-trigger-rollcall', (ev) => {
      const mode = typeof ev.payload === 'string' ? ev.payload : 'rollcall';
      if (taikoGame.active) return;
      if (mode === 'reset') rollCall.previewReset();
      else rollCall.preview(queues.running);
    });
    await listen('pet-growth-changed', (ev) => {
      if (ev.payload) {
        renderer.applyGrowthSnapshot(ev.payload, { silent: false });
      }
    });
    await listen('pet-trigger-growth-effect', (ev) => {
      const eff = typeof ev.payload === 'string' ? ev.payload : 'upgrade';
      if (taikoGame.active) return;
      if (eff === 'panic') {
        renderer.growthVisuals.triggerOpenSourcePanic();
      } else if (eff === 'blowout') {
        renderer.blowout.cooldown = 0;
        const fakeTasks =
          queues.running && queues.running.length >= 3
            ? queues.running
            : Array.from({ length: Math.max(renderer.blowout.threshold || 6, 6) }, (_, i) => ({
                id: `growth_blowout_demo_${i}`,
                agent: ['claude-code', 'codex', 'cursor', 'antigravity', 'dsh', 'opencode'][i % 6],
                title: `炸肛压力测试 #${i + 1}`,
                visual: {
                  code: ['CC', 'CX', 'CU', 'AG', 'DS', 'OC'][i % 6],
                  short: ['Claude', 'Codex', 'Cursor', 'AGY', 'DSH', 'OC'][i % 6],
                  hex: ['#ea580c', '#10b981', '#3b82f6', '#8b5cf6', '#f59e0b', '#ec4899'][i % 6],
                },
              }));
        renderer.triggerOverloadBlowout(fakeTasks, landmarks);
      } else {
        renderer.growthVisuals.triggerUpgradeShow(true);
      }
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
    await listen('pet-agents-changed', async () => {
      const fresh = await invoke('list_agent_profiles').catch(() => null);
      if (Array.isArray(fresh) && fresh.length > 0) {
        renderer.setAgentProfiles(fresh);
      }
    });
    await listen('pet-settings-changed', (ev) => {
      const s = ev.payload;
      if (s) {
        currentSettings = s;
        petScale = s.petScale ?? petScale;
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
        renderer.setOverloadConfig({
          watermelonMax: s.watermelonMax,
          enabled: s.overloadBlowout,
          threshold: s.overloadThreshold,
          cooldownSec: s.overloadCooldownSec,
          bandaidEnabled: s.bandaidEnabled,
        });
        syncHotkeyUI(s.hotkey);
        if (!quipsEnabled) quipBubble.classList.remove('show');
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
  if (taikoGame.active) {
    // 太鼓模式：鼠标直接敲达里奥！左键点屁股中心 Logo=咚，点左右外圈或右键=咔（零拖拽干扰）
    const logo = landmarks.logo;
    const dx = e.clientX - logo.x;
    const dy = e.clientY - logo.y;
    const dist = Math.hypot(dx, dy);
    const side = dx < 0 ? -1 : 1;
    if (e.button === 2 || dist > Math.max(34, logo.radius * 1.42)) {
      taikoGame.handleInput('ka', side);
    } else {
      taikoGame.handleInput('don', side);
    }
    if (isTauri) invoke('set_pet_keyboard_focus', { enabled: true }).catch(() => {});
    return;
  }
  if (!isTauri) return;
  if (e.button === 2) {
    invoke('open_dashboard').catch(() => {});
    return;
  }
  if (e.button !== 0) return;
  // 若点击在已完成胶囊上，让 PixiJS 胶囊点击事件接管，不触发拖拽
  for (const entry of renderer.dockSprites.values()) {
    const sp = entry.sprite;
    if (
      sp.visible &&
      Math.abs(e.clientX - sp.x) <= sp.width * 0.52 &&
      Math.abs(e.clientY - sp.y) <= sp.height * 0.55
    ) {
      return;
    }
  }
  getCurrentWindow().startDragging().catch(() => {});
});

// 滚轮实时缩放达里奥（0.50x ~ 1.45x）并自动保存偏好
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const delta = e.deltaY;
    if (Math.abs(delta) < 0.5) return;
    const step = delta < 0 ? 1.06 : 0.94;
    petScale = Math.max(0.5, Math.min(1.45, petScale * step));
    applyModelTransform();
    showZoomIndicator(petScale);
    scheduleSaveScale();
  },
  { passive: false }
);

canvas.addEventListener('dblclick', () => {
  if (taikoGame.active) return;
  if (isTauri) invoke('open_dashboard').catch(() => {});
});

canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (taikoGame.active) return;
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
document.querySelectorAll('.dock-btn, .guide-btn, .t-btn, .taiko-ai-pill').forEach((btn) => {
  btn.addEventListener('pointerenter', () => setNativeCursor('pointer'));
  btn.addEventListener('pointerleave', () => setNativeCursor('default'));
});

// 太鼓模式键盘控制（D/K=咔，F/J=咚，Space=开始/暂停，Esc=老板键秒退）
window.addEventListener('keydown', (e) => {
  if (!taikoGame.active) return;
  if (e.target?.tagName === 'INPUT') return;
  if (e.code === 'Escape') {
    e.preventDefault();
    setTaikoMode(false);
    return;
  }
  if (e.code === 'Space') {
    e.preventDefault();
    if (document.activeElement?.blur) document.activeElement.blur();
    taikoGame.togglePause();
    return;
  }
  if (e.repeat) return;
  if (e.code === 'KeyF') {
    e.preventDefault();
    taikoGame.handleInput('don', -1);
  } else if (e.code === 'KeyJ') {
    e.preventDefault();
    taikoGame.handleInput('don', 1);
  } else if (e.code === 'KeyD') {
    e.preventDefault();
    taikoGame.handleInput('ka', -1);
  } else if (e.code === 'KeyK') {
    e.preventDefault();
    taikoGame.handleInput('ka', 1);
  }
});

// 支持直接把本地 MP3/WAV/OGG/M4A 拖进窗口自动打谱开敲！
window.addEventListener('dragover', (e) => {
  if (!taikoGame.active) return;
  e.preventDefault();
});
window.addEventListener('drop', (e) => {
  if (!taikoGame.active) return;
  e.preventDefault();
  const file = e.dataTransfer?.files?.[0];
  if (file) taikoGame.importLocalAudioFile(file);
});

// 太鼓顶部 HUD 拖拽支持（方便太鼓模式下随时挪动桌宠位置）
taikoHudEl?.addEventListener('pointerdown', (e) => {
  if (!isTauri || e.button !== 0 || e.target.closest('button')) return;
  getCurrentWindow().startDragging().catch(() => {});
});

document.getElementById('dock-taiko')?.addEventListener('click', (e) => {
  e.stopPropagation();
  setTaikoMode(true);
});
taikoSongSelect?.addEventListener('change', () => {
  taikoGame.setSelectedSong(taikoSongSelect.value);
  taikoSongSelect.blur();
  if (taikoGame.state === 'playing' || taikoGame.state === 'paused') {
    taikoGame.startSong(taikoSongSelect.value);
  }
});
taikoDiffBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  taikoDiffBtn.blur();
  const idx = DIFF_ORDER.indexOf(taikoGame.difficulty);
  const next = DIFF_ORDER[(idx + 1) % DIFF_ORDER.length];
  taikoGame.setDifficulty(next);
  if (taikoGame.state === 'playing') taikoGame.startSong();
});
taikoPlayBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  taikoPlayBtn.blur();
  taikoGame.togglePause();
  if (isTauri) invoke('set_pet_keyboard_focus', { enabled: true }).catch(() => {});
  window.focus();
});
document.getElementById('taiko-import-btn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  taikoFileInput?.click();
});
taikoFileInput?.addEventListener('change', async () => {
  const file = taikoFileInput.files?.[0];
  if (file) await taikoGame.importLocalAudioFile(file);
  taikoFileInput.value = '';
  if (isTauri && taikoGame.active) {
    invoke('set_pet_keyboard_focus', { enabled: true }).catch(() => {});
    window.focus();
  }
});
document.getElementById('taiko-dir-btn')?.addEventListener('click', async (e) => {
  e.stopPropagation();
  if (isTauri) {
    const dir = await invoke('open_taiko_dir').catch(() => '~/.dario-pet/taiko');
    setTimeout(() => refreshCustomTaikoSongs(), 1200);
    showToast(`📁 已打开 ${dir}，放进 MP3 或 .tja 曲包即可识别`);
  }
});
taikoExportBtn?.addEventListener('click', async (e) => {
  e.stopPropagation();
  const exp = taikoGame.buildCurrentTjaExport();
  if (!exp) return;
  if (isTauri) {
    const saved = await invoke('save_taiko_tja', { fileName: exp.fileName, content: exp.content }).catch(() => null);
    if (saved) {
      showToast(`💾 已导出谱面到 ${saved}`);
      refreshCustomTaikoSongs();
    }
  }
});
taikoMuteBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  const nextMuted = taikoAudio.musicEnabled || taikoAudio.sfxEnabled;
  taikoGame.setMusicEnabled(!nextMuted);
  taikoGame.setSfxEnabled(!nextMuted);
});
document.getElementById('taiko-exit-btn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  setTaikoMode(false);
});
taikoAiDoneBtn?.addEventListener('click', async (e) => {
  e.stopPropagation();
  await setTaikoMode(false);
  if (isTauri) invoke('pop_completed_task', { taskId: null }).catch(() => {});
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
document.getElementById('dock-quip')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const cat = queues.running.length >= 5 ? 'watermelonMax' : queues.running.length > 0 ? 'running' : 'idle';
  sayQuip(cat, true);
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
  sayCustomQuip(nextMeta.quip, nextMeta.style, 3200);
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
    sayQuip('idle', true);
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
