import * as PIXI from 'pixi.js';

/**
 * 达里奥太鼓达人 · 实时受击物理与鼓槌动画引擎（桌宠集成极品版）
 *
 * 核心极品机制：
 * 1. Claude Logo 每次被击中都会剧烈「一张一合」：
 *    受击瞬间先猛然张开露出深邃内腔与星芒张力环（0.00~0.34s），再弹性猛缩紧闭合（-0.42），肉感拉满！
 * 2. 「趁张开不小心把鼓槌塞进去了！！」物理喜剧彩蛋：
 *    若敲击「咚 / 大咚 / 连打」时恰好赶上 Logo 正处于张开状态，有概率一槌直接捅进 Logo 内腔里！
 *    - 阶段 1 (slip_in)：木槌半截没入内腔、只剩红/蓝握柄翘在外面，Logo 瞬间收紧咬住槌杆，达里奥瞪大眼飙汗惊呼！
 *    - 阶段 2 (tug)：木槌卡住连拽 3 下拼命往外拔，每拽一下把屁股肉往外扯动，同时另一只手的鼓槌照常打歌不卡节奏！
 *    - 阶段 3 (pop_out)：「啵!!」香槟开塞声拔出，喷出白蒸汽与火星，加赠 +500 极品彩蛋分！
 */

export class TaikoAudioEngine {
  constructor() {
    this.ctx = null;
    this.sfxEnabled = true;
    this.musicEnabled = true;
    this.noiseBuffer = null;
  }

  ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.noiseBuffer) {
      const sr = this.ctx.sampleRate;
      const buf = this.ctx.createBuffer(1, Math.floor(sr * 0.45), sr);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;
    }
    return this.ctx;
  }

  playDon(big = false) {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(big ? 195 : 170, now);
    osc.frequency.exponentialRampToValueAtTime(big ? 52 : 62, now + (big ? 0.19 : 0.14));
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(big ? 0.56 : 0.42, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (big ? 0.27 : 0.20));
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.29);

    const body = ctx.createOscillator();
    const bg = ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(big ? 112 : 124, now);
    body.frequency.exponentialRampToValueAtTime(48, now + 0.15);
    bg.gain.setValueAtTime(big ? 0.28 : 0.18, now);
    bg.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    body.connect(bg).connect(ctx.destination);
    body.start(now);
    body.stop(now + 0.21);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.setValueAtTime(920, now);
    lp.Q.value = 1.2;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(big ? 0.24 : 0.15, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.042);
    src.connect(lp).connect(ng).connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.05);
  }

  playKa(big = false) {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    for (const [f0, f1, amp] of [
      [1180, 740, big ? 0.30 : 0.22],
      [1940, 1420, big ? 0.20 : 0.14],
    ]) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f0, now);
      osc.frequency.exponentialRampToValueAtTime(f1, now + 0.052);
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(amp, now + 0.002);
      g.gain.exponentialRampToValueAtTime(0.001, now + (big ? 0.09 : 0.065));
      osc.connect(g).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.095);
    }

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.setValueAtTime(2600, now);
    hp.Q.value = 2.0;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(big ? 0.28 : 0.19, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
    src.connect(hp).connect(ng).connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.038);
  }

  /** 鼓槌不小心滑进 Claude Logo 的滑溜挤入音（Shlurp-Squeeze!） */
  playStickSlipIn() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.09);
    osc.frequency.exponentialRampToValueAtTime(145, now + 0.22);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.38, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.25);

    const sq = ctx.createOscillator();
    const sg = ctx.createGain();
    sq.type = 'triangle';
    sq.frequency.setValueAtTime(520, now + 0.06);
    sq.frequency.exponentialRampToValueAtTime(310, now + 0.18);
    sg.gain.setValueAtTime(0.16, now + 0.06);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.20);
    sq.connect(sg).connect(ctx.destination);
    sq.start(now + 0.06);
    sq.stop(now + 0.21);
  }

  /** 卡住时往外拽的吱呀橡胶摩擦音 */
  playStickTug() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(540, now + 0.065);
    g.gain.setValueAtTime(0.14, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  /** 「啵!!」香槟开塞拔出音 */
  playStickPopOut() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(980, now + 0.075);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.46, now + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);

    if (this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1600, now);
      bp.Q.value = 1.4;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.28, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      src.connect(bp).connect(ng).connect(ctx.destination);
      src.start(now);
      src.stop(now + 0.08);
    }
  }

  playBalloonTick(progress) {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const base = 240 + progress * 460;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 1.48, now + 0.075);
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.088);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  playBalloonBurst() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + 0.25);
    g.gain.setValueAtTime(0.38, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.34);

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'lowpass';
    bp.frequency.setValueAtTime(3400, now);
    bp.frequency.exponentialRampToValueAtTime(380, now + 0.26);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.36, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    src.connect(bp).connect(ng).connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.30);
  }

  playMiss() {
    if (!this.sfxEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(115, now + 0.13);
    g.gain.setValueAtTime(0.20, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.17);
  }

  scheduleSynthBeat(time, freq, bassFreq, isKick, isHat, volume = 0.16) {
    if (!this.musicEnabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (freq > 0) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'square';
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2400, time);
      o.frequency.setValueAtTime(freq, time);
      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(volume * 0.55, time + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, time + 0.19);
      o.connect(lp).connect(g).connect(ctx.destination);
      o.start(time);
      o.stop(time + 0.21);
    }

    if (bassFreq > 0) {
      const b = ctx.createOscillator();
      const bg = ctx.createGain();
      b.type = 'triangle';
      b.frequency.setValueAtTime(bassFreq, time);
      bg.gain.setValueAtTime(0.001, time);
      bg.gain.linearRampToValueAtTime(volume * 0.85, time + 0.006);
      bg.gain.exponentialRampToValueAtTime(0.001, time + 0.22);
      b.connect(bg).connect(ctx.destination);
      b.start(time);
      b.stop(time + 0.24);
    }

    if (isKick) {
      const k = ctx.createOscillator();
      const kg = ctx.createGain();
      k.type = 'sine';
      k.frequency.setValueAtTime(118, time);
      k.frequency.exponentialRampToValueAtTime(42, time + 0.09);
      kg.gain.setValueAtTime(volume * 0.8, time);
      kg.gain.exponentialRampToValueAtTime(0.001, time + 0.11);
      k.connect(kg).connect(ctx.destination);
      k.start(time);
      k.stop(time + 0.12);
    }

    if (isHat && this.noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(6500, time);
      const hg = ctx.createGain();
      hg.gain.setValueAtTime(volume * 0.22, time);
      hg.gain.exponentialRampToValueAtTime(0.001, time + 0.032);
      src.connect(hp).connect(hg).connect(ctx.destination);
      src.start(time);
      src.stop(time + 0.04);
    }
  }
}

const BURST_TAGS = ['429', 'OOM', 'TOKEN!', '炸肛!', '502', '加速!'];
const MISS_WORDS = ['菜!', '断连啦~', '手滑了?'];
const STUCK_QUIPS = [
  '喂！！敲鼓归敲鼓，怎么把鼓槌捅进来了！！💧',
  '卡、卡住了！！趁我张开往里戳是吧！！',
  '好冰！！桧木鼓槌捅到 Context 里了！！快拔出去！！',
  '嗷呜！！鼓槌滑进 Claude Logo 里了！！别拽那么猛！！',
];

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export class TaikoHitController {
  constructor(app, landmarks, audio, hooks = {}) {
    this.app = app;
    this.landmarks = landmarks;
    this.audio = audio || new TaikoAudioEngine();
    this.hooks = hooks; // { onStickSlipIn, onStickPopOut, onQuip }
    this.l2dModel = null;
    this.rawModel = null;

    this.active = false;
    this.impactGain = 1.12;
    this.jellyBounce = 1.05;
    this.showSticks = true;
    this.showWords = true;
    this.slipChance = 0.34; // 击打时若 Logo 正好张开，不小心把鼓槌塞进去的概率

    this.fever = false;
    this.time = 0;

    // 身体弹簧物理状态
    this.scaleX = 1.0;
    this.scaleY = 1.0;
    this.squashY = 1.0;
    this.squashVel = 0.0;
    this.tiltAngle = 0.0;
    this.tiltVel = 0.0;
    this.hopY = 0.0;
    this.hopVel = 0.0;
    this.offsetX = 0.0;
    this.offsetY = 0.0;
    this.shakeOffset = { x: 0, y: 0 };
    this.shakeMag = 0.0;

    this.hitFlash = 0;
    this.hitType = 'none';
    this.hitSide = 0;

    // Claude Logo 一张一合（Open -> Clench 周期驱动器）
    this.logoDent = 0;
    this.logoDentVel = 0;
    this.logoAperture = 0;
    this.logoApertureVel = 0;
    this.logoCycleAge = 99; // 每次击中重置为 0，0..0.34s 张开，0.34..0.62s 猛缩紧闭合
    this.logoCycleAmp = 0;

    this.rimDentL = 0;
    this.rimDentLVel = 0;
    this.rimDentR = 0;
    this.rimDentRVel = 0;

    this.rendaTimer = 0;
    this.rendaHeat = 0;
    this.balloonActive = false;
    this.balloonProgress = 0;
    this.balloonInflate = 0;
    this.balloonInflateVel = 0;
    this.burstAfterglow = 0;

    // 「不小心把鼓槌塞进去了！！」状态机：phase = 'none' | 'slip_in' | 'tug' | 'pop_out'
    this.stuckStick = {
      phase: 'none',
      side: -1, // -1 左槌, +1 右槌
      age: 0,
      tugStep: 0,
      pullOutProgress: 0,
      cooldown: 0,
      slipCount: 0,
    };

    this.sticks = {
      left: { swing: 0, targetX: 0, targetY: 0, kind: 'don' },
      right: { swing: 0, targetX: 0, targetY: 0, kind: 'don' },
    };

    // 图层：bgContainer 背后光环，fgContainer 前景（内腔阴影 -> 发热红晕 -> 粒子 -> 鼓槌 -> 台词）
    this.bgContainer = new PIXI.Container();
    this.bgContainer.visible = false;
    this.bgGfx = new PIXI.Graphics();
    this.bgContainer.addChild(this.bgGfx);

    this.fgContainer = new PIXI.Container();
    this.fgContainer.visible = false;
    this.fgContainer.sortableChildren = true;

    // Claude Logo 张开时露出的深邃内腔 + 咬住鼓槌的前缘遮罩层！
    this.cavityGfx = new PIXI.Graphics();
    this.cavityGfx.zIndex = 4;
    this.fgContainer.addChild(this.cavityGfx);

    this.blushGfx = new PIXI.Graphics();
    this.blushGfx.zIndex = 6;
    this.fgContainer.addChild(this.blushGfx);

    this.fxGfx = new PIXI.Graphics();
    this.fxGfx.zIndex = 12;
    this.fgContainer.addChild(this.fxGfx);

    this.stickGfx = new PIXI.Graphics();
    this.stickGfx.zIndex = 20;
    this.fgContainer.addChild(this.stickGfx);

    // 咬住鼓槌的 Logo 边缘高亮环（画在鼓槌之上，营造「半截真的插进洞里被边缘咬住」的 3D 纵深感！）
    this.cavityLipGfx = new PIXI.Graphics();
    this.cavityLipGfx.zIndex = 23;
    this.fgContainer.addChild(this.cavityLipGfx);

    this.wordLayer = new PIXI.Container();
    this.wordLayer.zIndex = 30;
    this.fgContainer.addChild(this.wordLayer);

    this.shockwaves = [];
    this.particles = [];
    this.words = [];
    this.wordTexCache = new Map();
    this.rimVerticesL = [];
    this.rimVerticesR = [];
  }

  attachModel(l2dModel, rawModel) {
    this.l2dModel = l2dModel;
    this.rawModel = rawModel;
    this._scanRimVertices();
  }

  _scanRimVertices() {
    this.rimVerticesL = [];
    this.rimVerticesR = [];
    if (!this.rawModel || this.landmarks.bodyDrawableIdx < 0) return;

    const idx = this.landmarks.bodyDrawableIdx;
    const uvs = this.rawModel.drawables.vertexUvs[idx];
    const vCount = this.rawModel.drawables.vertexCounts[idx];
    const logoU = 0.2583;
    let sumV = 0;
    for (const vi of this.landmarks.logoVertexIndices) sumV += uvs[vi * 2 + 1];
    const logoV = this.landmarks.logoVertexIndices.length
      ? sumV / this.landmarks.logoVertexIndices.length
      : 0.3739;

    const ru = 0.0635;
    const rv = 0.1187;
    for (let i = 0; i < vCount; i++) {
      const du = (uvs[i * 2] - logoU) / ru;
      const dv = (uvs[i * 2 + 1] - logoV) / rv;
      const distL = Math.hypot(du + 1.95, dv * 0.85);
      const distR = Math.hypot(du - 1.95, dv * 0.85);
      if (distL < 1.35) this.rimVerticesL.push({ vi: i, weight: Math.cos((distL / 1.35) * Math.PI * 0.5) });
      if (distR < 1.35) this.rimVerticesR.push({ vi: i, weight: Math.cos((distR / 1.35) * Math.PI * 0.5) });
    }
  }

  setActive(enabled) {
    this.active = !!enabled;
    this.bgContainer.visible = this.active;
    this.fgContainer.visible = this.active;
    if (!this.active) this.resetVisuals();
  }

  resetVisuals() {
    this.fever = false;
    this.balloonActive = false;
    this.balloonProgress = 0;
    this.balloonInflate = 0;
    this.balloonInflateVel = 0;
    this.rendaTimer = 0;
    this.rendaHeat = 0;
    this.burstAfterglow = 0;
    this.logoCycleAge = 99;
    this.logoCycleAmp = 0;
    this.stuckStick.phase = 'none';
    this.stuckStick.age = 0;
    this.stuckStick.cooldown = 0;
    this.scaleX = 1.0;
    this.scaleY = 1.0;
    this.squashY = 1.0;
    this.squashVel = 0;
    this.tiltAngle = 0;
    this.tiltVel = 0;
    this.hopY = 0;
    this.hopVel = 0;
    this.offsetX = 0;
    this.offsetY = 0;
    this.shakeOffset.x = 0;
    this.shakeOffset.y = 0;
    this.shakeMag = 0;
    this.logoDent = 0;
    this.logoAperture = 0;
    this.rimDentL = 0;
    this.rimDentR = 0;
    this.shockwaves.length = 0;
    this.particles.length = 0;
    for (const w of this.words) this.wordLayer.removeChild(w.sprite);
    this.words.length = 0;
    this.bgGfx.clear();
    this.cavityGfx.clear();
    this.cavityLipGfx.clear();
    this.blushGfx.clear();
    this.fxGfx.clear();
    this.stickGfx.clear();
  }

  /** 当前 Claude Logo 是否正处于「张开」状态（可被趁机捅进鼓槌！） */
  isLogoWideOpen() {
    return this.logoAperture >= 0.36;
  }

  _getRimPoint(side) {
    const logo = this.landmarks.logo;
    const r = Math.max(24, logo.radius);
    return { x: logo.x + side * r * 1.95, y: logo.y - r * 0.14 };
  }

  _triggerStick(side, targetX, targetY, kind) {
    // 若该侧鼓槌正卡在 Logo 里，自动借用另一只空闲的手敲击（绝不打断玩家连击手感！）
    let useSide = side;
    if (this.stuckStick.phase !== 'none' && this.stuckStick.side === side) {
      // 同时帮卡住的鼓槌加速往外拔一点！
      this.stuckStick.age += 0.08;
      useSide = -side;
    }
    const st = useSide < 0 ? this.sticks.left : this.sticks.right;
    st.swing = 1.0;
    st.targetX = targetX;
    st.targetY = targetY;
    st.kind = kind;
  }

  /** 主动或概率触发「不小心把鼓槌塞进 Claude Logo 了！！」名场面 */
  triggerAccidentalStickSlip(side = -1) {
    if (!this.active || !this.showSticks) return false;
    if (this.stuckStick.phase !== 'none') return false;

    const logo = this.landmarks.logo;
    const r = Math.max(24, logo.radius);
    const useSide = side < 0 ? -1 : 1;

    this.stuckStick.phase = 'slip_in';
    this.stuckStick.side = useSide;
    this.stuckStick.age = 0;
    this.stuckStick.tugStep = 0;
    this.stuckStick.pullOutProgress = 0;
    this.stuckStick.cooldown = 3.2; // 冷却 3.2 秒避免连续刷屏，每次触发都超有惊喜感！
    this.stuckStick.slipCount += 1;

    this.hitType = 'stuck';
    this.hitFlash = 1.0;
    this.logoAperture = Math.max(this.logoAperture, 1.18);
    this.logoApertureVel = -3.5; // 张大后瞬间收紧夹住木槌！
    this.squashVel -= 6.2 * this.impactGain;
    this.tiltVel += -useSide * 3.8 * this.impactGain;
    this.shakeMag = Math.max(this.shakeMag, 11.0 * this.impactGain);

    this.audio.playStickSlipIn();
    this._spawnShockwave(logo.x, logo.y, r * 0.25, r * 2.55, 0xf43f5e, 5.2);
    this._spawnShockwave(logo.x, logo.y, r * 0.18, r * 1.85, 0xfef08a, 3.2);
    this._spawnSparks(logo.x, logo.y, 18, [0xf43f5e, 0xfb923c, 0xfde68a, 0xffffff], 240);
    this._spawnWord('⚠️ 塞进去了!!', logo.x, logo.y - r * 1.15, '#be123c', '#fef08a', '#ffffff', 1.12);

    const quip = STUCK_QUIPS[(this.stuckStick.slipCount - 1) % STUCK_QUIPS.length];
    this.hooks.onQuip?.(quip, 'sweat', 2800);
    this.hooks.onStickSlipIn?.({ side: useSide, count: this.stuckStick.slipCount });
    return true;
  }

  /**
   * 触发单次打击视觉 + 音效（每次击中自动驱动 Claude Logo「一张一合」，若击中时恰好张开还有概率把鼓槌塞进去！）
   */
  triggerVisualHit(type, side = 0, wordLabel = null, opts = {}) {
    if (!this.active) return { slippedIn: false };
    const g = this.impactGain;
    const b = this.jellyBounce;
    const logo = this.landmarks.logo;
    const r = Math.max(24, logo.radius);
    const useSide = side === 0 ? (Math.random() < 0.5 ? -1 : 1) : side;

    // 先在更新前检测：当前击打的一瞬间，Claude Logo 是不是刚好「张开」着！
    const wasWideOpen = this.isLogoWideOpen();
    const canSlip =
      this.showSticks &&
      !this.balloonActive &&
      this.stuckStick.phase === 'none' &&
      this.stuckStick.cooldown <= 0 &&
      (type === 'don' || type === 'big_don' || type === 'renda');

    if (canSlip && (opts.forceSlip || (wasWideOpen && Math.random() < (type === 'big_don' ? this.slipChance * 1.4 : this.slipChance)))) {
      const ok = this.triggerAccidentalStickSlip(useSide);
      if (ok) return { slippedIn: true };
    }

    this.hitFlash = 1.0;
    this.hitType = type;
    this.hitSide = type === 'big_don' || type === 'big_ka' ? 0 : useSide;

    if (type === 'miss') {
      this.tiltVel += (Math.random() < 0.5 ? -1 : 1) * 1.5 * g;
      this.squashVel += 0.65 * g;
      this.audio.playMiss();
      const w = wordLabel || MISS_WORDS[Math.floor(Math.random() * MISS_WORDS.length)];
      this._spawnWord(w, logo.x, this.landmarks.head.y - r * 0.9, '#334155', '#94a3b8', '#e2e8f0', 0.85);
      return { slippedIn: false };
    }

    // 每次有效击中都触发 Claude Logo「一张一合」弹性呼吸周期！
    if (type === 'don' || type === 'big_don' || type === 'renda') {
      this.logoCycleAge = 0;
      this.logoCycleAmp = type === 'big_don' ? 1.32 : type === 'renda' ? 0.96 : 1.04;
    } else if (type === 'ka' || type === 'big_ka') {
      // 敲鼓边也会激起一哆嗦小幅一张一合！
      this.logoCycleAge = 0;
      this.logoCycleAmp = type === 'big_ka' ? 0.82 : 0.62;
    }

    if (type === 'don') {
      this.logoDentVel += 18.0 * g;
      this.logoApertureVel += 14.5 * g;
      this.squashVel -= 4.0 * g * b;
      this.tiltVel += useSide * 1.1 * g;
      this.shakeMag = Math.max(this.shakeMag, 4.2 * g);
      this._triggerStick(useSide, logo.x + useSide * r * 0.14, logo.y, 'don');
      this._spawnShockwave(logo.x, logo.y, r * 0.3, r * 2.2, 0xf97316, 3.6);
      this._spawnSparks(logo.x, logo.y, 10, [0xf97316, 0xfb923c, 0xfef08a, 0xffffff], 180);
      this.audio.playDon(false);
      this._spawnWord(wordLabel || '咚!', logo.x + useSide * r * 0.5, logo.y - r * 0.85, '#dc2626', '#fef08a', '#ffffff', 0.86);
    } else if (type === 'ka') {
      const pt = this._getRimPoint(useSide);
      if (useSide < 0) this.rimDentLVel += 18.5 * g;
      else this.rimDentRVel += 18.5 * g;
      this.logoApertureVel += 8.2 * g;
      this.tiltVel += -useSide * 4.2 * g * b;
      this.squashVel += 2.1 * g;
      this.shakeMag = Math.max(this.shakeMag, 3.6 * g);
      this._triggerStick(useSide, pt.x, pt.y, 'ka');
      this._spawnShockwave(pt.x, pt.y, r * 0.22, r * 1.7, 0x38bdf8, 3.2);
      this._spawnSparks(pt.x, pt.y, 9, [0x0ea5e9, 0x38bdf8, 0xe0f2fe, 0xffffff], 200);
      this.audio.playKa(false);
      this._spawnWord(wordLabel || '咔!', pt.x + useSide * 10, pt.y - r * 0.75, '#0284c7', '#e0f2fe', '#ffffff', 0.86);
    } else if (type === 'big_don') {
      this.logoDentVel += 28.0 * g;
      this.logoApertureVel += 21.0 * g;
      this.squashVel -= 6.8 * g * b;
      this.hopVel = -210 * Math.min(1.35, g);
      this.shakeMag = Math.max(this.shakeMag, 9.5 * g);
      this._triggerStick(-1, logo.x - r * 0.22, logo.y, 'big_don');
      this._triggerStick(1, logo.x + r * 0.22, logo.y, 'big_don');
      this._spawnShockwave(logo.x, logo.y, r * 0.4, r * 3.0, 0xef4444, 5.2);
      this._spawnShockwave(logo.x, logo.y, r * 0.25, r * 2.3, 0xfacc15, 3.4);
      this._spawnSparks(logo.x, logo.y, 20, [0xef4444, 0xf97316, 0xfacc15, 0xffffff], 270);
      this.audio.playDon(true);
      this._spawnWord(wordLabel || '大咚!!', logo.x, logo.y - r * 1.1, '#b91c1c', '#fde047', '#fef08a', 1.08);
    } else if (type === 'big_ka') {
      const ptL = this._getRimPoint(-1);
      const ptR = this._getRimPoint(1);
      this.rimDentLVel += 24.0 * g;
      this.rimDentRVel += 24.0 * g;
      this.logoApertureVel += 11.5 * g;
      this.squashVel += 4.2 * g * b;
      this.hopVel = -180 * Math.min(1.35, g);
      this.shakeMag = Math.max(this.shakeMag, 8.2 * g);
      this._triggerStick(-1, ptL.x, ptL.y, 'big_ka');
      this._triggerStick(1, ptR.x, ptR.y, 'big_ka');
      this._spawnShockwave(ptL.x, ptL.y, r * 0.22, r * 2.0, 0x0ea5e9, 4.2);
      this._spawnShockwave(ptR.x, ptR.y, r * 0.22, r * 2.0, 0x38bdf8, 4.2);
      this._spawnSparks(ptL.x, ptL.y, 11, [0x0ea5e9, 0x38bdf8, 0xfef08a, 0xffffff], 250);
      this._spawnSparks(ptR.x, ptR.y, 11, [0x0ea5e9, 0x38bdf8, 0xfef08a, 0xffffff], 250);
      this.audio.playKa(true);
      this._spawnWord(wordLabel || '大咔!!', logo.x, this.landmarks.head.y - r * 0.85, '#0369a1', '#bae6fd', '#ffffff', 1.04);
    } else if (type === 'renda') {
      this.rendaTimer = 0.42;
      this.rendaHeat = Math.min(1.0, this.rendaHeat + 0.16);
      this.logoDentVel += 15.0 * g;
      this.logoApertureVel += 13.0 * g;
      this.squashVel -= 3.2 * g;
      this.tiltVel += useSide * 2.3 * g;
      this.shakeMag = Math.max(this.shakeMag, 4.8 * g);
      const jx = logo.x + useSide * r * (0.26 + Math.random() * 0.25);
      const jy = logo.y + (Math.random() - 0.5) * r * 0.4;
      this._triggerStick(useSide, jx, jy, 'renda');
      this._spawnShockwave(jx, jy, r * 0.18, r * 1.45, 0xfacc15, 2.8);
      this._spawnSparks(jx, jy, 7, [0xfacc15, 0xf97316, 0xfef08a], 200);
      if (useSide < 0) this.audio.playDon(false);
      else this.audio.playKa(false);
      if (wordLabel) {
        this._spawnWord(wordLabel, logo.x + useSide * r * 0.65, logo.y - r * 0.9, '#ca8a04', '#fef08a', '#ffffff', 0.88);
      }
    }
    return { slippedIn: false };
  }

  triggerBalloonTick(side, progress, leftCount) {
    const g = this.impactGain;
    const logo = this.landmarks.logo;
    const belly = this.landmarks.belly;
    const r = Math.max(24, logo.radius);
    this.balloonActive = true;
    this.balloonProgress = clamp(progress, 0, 1);
    this.hitFlash = 1.0;
    this.hitType = 'balloon';
    this.hitSide = side;
    this.logoCycleAge = 0;
    this.logoCycleAmp = 0.72 + progress * 0.48;
    this.logoDentVel += 13 * g;
    this.balloonInflateVel += (3.0 + progress * 2.4) * g;
    this.squashVel -= 2.5 * g;
    this.tiltVel += side * 2.0 * g;
    this.shakeMag = Math.max(this.shakeMag, (3.5 + progress * 6.5) * g);
    this._triggerStick(side, logo.x + side * r * 0.18, logo.y, 'don');
    this._spawnShockwave(belly.x, belly.y, r * 0.25, r * (1.1 + progress * 0.9), 0xf43f5e, 2.8);
    this._spawnSparks(belly.x, belly.y, 7, [0xfda4af, 0xf97316, 0xffffff], 150);
    this.audio.playBalloonTick(progress);
    this._spawnWord(`🎈 还差 ${leftCount}`, belly.x + side * 22, belly.y - 26, '#9f1239', '#fecdd3', '#ffffff', 0.82 + progress * 0.16);
  }

  triggerBalloonBurst() {
    const g = this.impactGain;
    const logo = this.landmarks.logo;
    const r = Math.max(24, logo.radius);
    this.balloonActive = false;
    this.balloonProgress = 0;
    this.hitType = 'burst';
    this.hitFlash = 1.0;
    this.burstAfterglow = 1.1;
    this.balloonInflate = 0;
    this.balloonInflateVel = -8.0;
    this.logoAperture = 1.62;
    this.logoApertureVel = 5.5;
    this.squashVel -= 8.8 * g;
    this.hopVel = -260 * Math.min(1.35, g);
    this.shakeMag = Math.max(this.shakeMag, 14.0 * g);

    this._triggerStick(-1, logo.x - r * 0.25, logo.y, 'big_don');
    this._triggerStick(1, logo.x + r * 0.25, logo.y, 'big_don');
    this._spawnShockwave(logo.x, logo.y, r * 0.35, r * 3.4, 0xef4444, 6.2);
    this._spawnShockwave(logo.x, logo.y, r * 0.2, r * 2.6, 0xfacc15, 4.2);
    this._spawnSparks(logo.x, logo.y, 34, [0xef4444, 0xf97316, 0xfacc15, 0x38bdf8, 0xa855f7, 0xffffff], 360);
    this.audio.playBalloonBurst();

    for (let i = 0; i < 5; i++) {
      const tag = BURST_TAGS[i % BURST_TAGS.length];
      const ang = -Math.PI * 0.85 + (i / 4) * Math.PI * 0.7;
      this._spawnWord(
        tag,
        logo.x + Math.cos(ang) * r * 0.8,
        logo.y + Math.sin(ang) * r * 0.45,
        i % 2 === 0 ? '#dc2626' : '#0f172a',
        '#fde047',
        '#ffffff',
        0.78,
        Math.cos(ang) * 210,
        -150 + Math.sin(ang) * 110
      );
    }
    this._spawnWord('💥 炸肛爆破!!', logo.x, this.landmarks.head.y - r * 0.9, '#b91c1c', '#fef08a', '#fef08a', 1.15);
  }

  clearBalloonState() {
    this.balloonActive = false;
    this.balloonProgress = 0;
  }

  _spawnShockwave(x, y, r0, r1, color, width = 3.5) {
    this.shockwaves.push({ x, y, r0, r1, color, width, age: 0, dur: 0.32 });
  }

  _spawnSparks(x, y, count, colors, speed) {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = speed * (0.45 + Math.random() * 0.85);
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 35,
        size: 3 + Math.random() * 4.5,
        color: colors[i % colors.length],
        age: 0,
        dur: 0.28 + Math.random() * 0.24,
        shape: Math.random() < 0.45 ? 'rect' : 'circle',
      });
    }
  }

  _getWordTexture(text, bg, border, color) {
    const key = `${text}|${bg}|${border}|${color}`;
    if (this.wordTexCache.has(key)) return this.wordTexCache.get(key);
    const dpr = 2;
    const font = '900 18px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = font;
    const tw = Math.ceil(ctx.measureText(text).width);
    const w = tw + 24;
    const h = 34;
    c.width = w * dpr;
    c.height = h * dpr;
    ctx.scale(dpr, dpr);

    ctx.beginPath();
    ctx.roundRect(2, 2, w - 4, h - 4, 12);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = border;
    ctx.stroke();

    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, h / 2 + 1);

    const tex = PIXI.Texture.from(c);
    if (this.wordTexCache.size > 60) {
      const firstKey = this.wordTexCache.keys().next().value;
      this.wordTexCache.get(firstKey)?.destroy(true);
      this.wordTexCache.delete(firstKey);
    }
    this.wordTexCache.set(key, tex);
    return tex;
  }

  _spawnWord(text, x, y, bg, border, color, scale = 1.0, vx = 0, vy = -76) {
    if (!this.showWords) return;
    const tex = this._getWordTexture(text, bg, border, color);
    const sp = new PIXI.Sprite(tex);
    sp.anchor.set(0.5);
    sp.position.set(x, y);
    sp.scale.set(0.28 * scale);
    sp.rotation = (Math.random() - 0.5) * 0.22;
    this.wordLayer.addChild(sp);
    this.words.push({
      sprite: sp,
      vx: vx || (Math.random() - 0.5) * 34,
      vy,
      targetScale: 0.5 * scale,
      age: 0,
      dur: 0.62,
    });
  }

  _updateStuckStick(dtSec) {
    const ss = this.stuckStick;
    if (ss.cooldown > 0) ss.cooldown = Math.max(0, ss.cooldown - dtSec);
    if (ss.phase === 'none') return;

    ss.age += dtSec;
    const logo = this.landmarks.logo;
    const r = Math.max(24, logo.radius);

    if (ss.phase === 'slip_in') {
      if (ss.age >= 0.28) {
        ss.phase = 'tug';
        ss.age = 0;
        ss.tugStep = 0;
      }
    } else if (ss.phase === 'tug') {
      // 0.58s 内连拽 3 下拼命往外拔！
      const step = Math.floor(ss.age / 0.19);
      if (step > ss.tugStep && step <= 3) {
        ss.tugStep = step;
        this.audio.playStickTug();
        this.shakeMag = Math.max(this.shakeMag, 6.0);
        this.tiltVel += ss.side * 2.4;
        this._spawnSparks(logo.x, logo.y, 6, [0xfef08a, 0xfda4af, 0xffffff], 140);
      }
      if (ss.age >= 0.58) {
        ss.phase = 'pop_out';
        ss.age = 0;
        this.audio.playStickPopOut();
        this.logoAperture = 1.45;
        this.logoApertureVel = -16.0; // 「啵」拔出后猛然合拢！
        this.logoCycleAge = 0.28;
        this.logoCycleAmp = 1.1;
        this.hopVel = -170;
        this.shakeMag = Math.max(this.shakeMag, 10.0);
        this._spawnShockwave(logo.x, logo.y, r * 0.22, r * 2.5, 0xfef08a, 4.6);
        this._spawnShockwave(logo.x, logo.y, r * 0.18, r * 1.9, 0x38bdf8, 3.0);
        this._spawnSparks(logo.x, logo.y, 22, [0xffffff, 0xfef08a, 0xfb923c, 0xf43f5e], 290);
        this._spawnWord('啵!! 拔出来了 +500', logo.x, logo.y - r * 1.1, '#059669', '#fef08a', '#ffffff', 1.05);
        this.hooks.onStickPopOut?.({ bonus: 500 });
      }
    } else if (ss.phase === 'pop_out') {
      if (ss.age >= 0.30) {
        ss.phase = 'none';
        ss.age = 0;
      }
    }
  }

  applyModelReactions(coreModel, dtSec) {
    if (!this.active) return;
    this.time += dtSec;
    this.logoCycleAge += dtSec;
    this.hitFlash = Math.max(0, this.hitFlash - dtSec * 3.8);
    this.rendaTimer = Math.max(0, this.rendaTimer - dtSec);
    this.rendaHeat = Math.max(0, this.rendaHeat - dtSec * (this.rendaTimer > 0 ? 0.15 : 0.85));
    this.burstAfterglow = Math.max(0, this.burstAfterglow - dtSec);

    this._updateStuckStick(dtSec);

    const stepSpring = (val, vel, target, stiff, damp) => {
      const a = (target - val) * stiff - vel * damp;
      const nv = vel + a * dtSec;
      return [val + nv * dtSec, nv];
    };

    const bounceStiff = 210 * this.jellyBounce;
    const bounceDamp = 13.5 / Math.sqrt(Math.max(0.4, this.jellyBounce));
    [this.squashY, this.squashVel] = stepSpring(this.squashY, this.squashVel, 1.0, bounceStiff, bounceDamp);
    this.squashY = clamp(this.squashY, 0.74, 1.22);
    this.scaleY = this.squashY;
    this.scaleX = 1.0 / Math.sqrt(this.squashY);

    [this.tiltAngle, this.tiltVel] = stepSpring(this.tiltAngle, this.tiltVel, 0.0, 175, 11.5);
    this.tiltAngle = clamp(this.tiltAngle, -0.25, 0.25);

    if (this.hopY < 0 || this.hopVel < 0) {
      this.hopVel += 1850 * dtSec;
      this.hopY += this.hopVel * dtSec;
      if (this.hopY >= 0) {
        this.hopY = 0;
        if (Math.abs(this.hopVel) > 110) this.squashVel -= 2.2 * this.jellyBounce;
        this.hopVel = 0;
      }
    }

    // 计算 Claude Logo 一张一合目标开合度：
    // 0.00..0.34s：猛然张大 (正值 0.85~1.30) -> 0.34..0.62s：弹性猛缩紧闭 (-0.42) -> 回正 0
    let apTarget = 0;
    if (this.burstAfterglow > 0) {
      apTarget = 0.85 * (this.burstAfterglow / 1.1);
    } else if (this.stuckStick.phase === 'slip_in') {
      apTarget = 0.92; // 刚塞进去被撑开！
    } else if (this.stuckStick.phase === 'tug') {
      // 咬紧鼓槌，每次往外拽被拉扯撑大一点
      apTarget = 0.62 + Math.abs(Math.sin(this.stuckStick.age * 16.5)) * 0.24;
    } else if (this.logoCycleAge < 0.34) {
      const u = this.logoCycleAge / 0.34;
      apTarget = this.logoCycleAmp * Math.sin(u * Math.PI); // 清晰的一「张」
    } else if (this.logoCycleAge < 0.62) {
      const u = (this.logoCycleAge - 0.34) / 0.28;
      apTarget = -0.42 * this.logoCycleAmp * Math.sin(u * Math.PI); // 弹性的一「合」紧缩！
    }

    [this.logoDent, this.logoDentVel] = stepSpring(this.logoDent, this.logoDentVel, 0.0, 290, 14.5);
    [this.logoAperture, this.logoApertureVel] = stepSpring(this.logoAperture, this.logoApertureVel, apTarget, 240, 13.5);
    this.logoAperture = clamp(this.logoAperture, -0.65, 1.75);

    [this.rimDentL, this.rimDentLVel] = stepSpring(this.rimDentL, this.rimDentLVel, 0.0, 270, 14.0);
    [this.rimDentR, this.rimDentRVel] = stepSpring(this.rimDentR, this.rimDentRVel, 0.0, 270, 14.0);

    const bTarget = this.balloonActive ? 0.16 + this.balloonProgress * 1.42 : 0;
    [this.balloonInflate, this.balloonInflateVel] = stepSpring(this.balloonInflate, this.balloonInflateVel, bTarget, 135, 10.5);
    this.balloonInflate = Math.max(0, this.balloonInflate);

    this.shakeMag = Math.max(0, this.shakeMag - dtSec * 42);
    if (this.shakeMag > 0.1) {
      this.shakeOffset.x = (Math.random() - 0.5) * 2 * this.shakeMag;
      this.shakeOffset.y = (Math.random() - 0.5) * 2 * this.shakeMag;
    } else {
      this.shakeOffset.x = 0;
      this.shakeOffset.y = 0;
    }

    this.offsetX = this.tiltAngle * 34;
    this.offsetY = this.hopY + (1 - this.squashY) * 90;

    const f = this.hitFlash;
    const g = this.impactGain;
    // 同步写入 Live2D 原生 Param（屁股收缩/扩张参数），和 ArtMesh 变形双管齐下！
    coreModel.setParameterValueById('Param', clamp(this.logoAperture * 0.85, -1.0, 1.0));

    if (this.stuckStick.phase !== 'none') {
      // 鼓槌卡进去了！！极致惊恐瞪眼 + 脸红发抖 + 吐舌飙汗！
      const vib = Math.sin(this.time * 48);
      coreModel.setParameterValueById('ParamEyeLOpen', 1.55);
      coreModel.setParameterValueById('ParamEyeROpen', 1.55);
      coreModel.setParameterValueById('ParamEyeBallY', this.stuckStick.phase === 'tug' ? 0.75 : 0.45);
      coreModel.setParameterValueById('ParamMouthOpenY', 1.18 + Math.abs(vib) * 0.2);
      coreModel.setParameterValueById('ParamMouthForm', -0.92);
      coreModel.setParameterValueById('Param10', this.stuckStick.phase === 'tug' ? 0.85 : 0.35);
      coreModel.setParameterValueById('Param9', 1.0);
      coreModel.addParameterValueById('ParamAngleX', vib * 16);
      coreModel.addParameterValueById('ParamAngleY', this.stuckStick.phase === 'slip_in' ? 18 : -10);
      coreModel.addParameterValueById('ParamAngleZ', -this.stuckStick.side * 14 + vib * 6);
    } else if (this.burstAfterglow > 0.05) {
      const p = this.burstAfterglow / 1.1;
      coreModel.setParameterValueById('ParamEyeLOpen', 1.45);
      coreModel.setParameterValueById('ParamEyeROpen', 1.45);
      coreModel.setParameterValueById('ParamEyeBallY', 0.92 * p);
      coreModel.setParameterValueById('ParamMouthOpenY', 1.15 * p);
      coreModel.setParameterValueById('ParamMouthForm', -0.8);
      coreModel.setParameterValueById('Param10', Math.min(1, p * 1.4));
      coreModel.setParameterValueById('Param9', 1.0);
      coreModel.addParameterValueById('ParamAngleZ', Math.sin(this.time * 36) * 15 * p);
      coreModel.addParameterValueById('ParamAngleY', 16 * p);
    } else if (this.balloonActive) {
      const prog = this.balloonProgress;
      coreModel.addParameterValueById('ParamAngleX', Math.sin(this.time * (26 + prog * 28)) * (4 + prog * 10));
      coreModel.addParameterValueById('ParamAngleY', -6 - prog * 11);
      coreModel.setParameterValueById('ParamEyeLOpen', 1.1 + prog * 0.42);
      coreModel.setParameterValueById('ParamEyeROpen', 1.1 + prog * 0.42);
      coreModel.setParameterValueById('ParamMouthOpenY', 0.25 + prog * 0.72);
      coreModel.setParameterValueById('ParamMouthForm', -0.55 - prog * 0.4);
      coreModel.setParameterValueById('Param9', 0.4 + prog * 0.6);
    } else if (this.rendaHeat > 0.15) {
      const h = this.rendaHeat;
      coreModel.addParameterValueById('ParamAngleX', Math.sin(this.time * 42) * 16 * h);
      coreModel.addParameterValueById('ParamAngleZ', Math.cos(this.time * 38) * 11 * h);
      coreModel.setParameterValueById('ParamMouthOpenY', 0.62 + 0.42 * Math.abs(Math.sin(this.time * 32)));
      coreModel.setParameterValueById('Param10', clamp(h * 1.1, 0, 1));
      coreModel.setParameterValueById('Param9', h);
    } else if (f > 0.02) {
      if (this.hitType === 'don' || this.hitType === 'big_don') {
        const big = this.hitType === 'big_don' ? 1.42 : 1.0;
        coreModel.addParameterValueById('ParamAngleY', -15 * f * g * big);
        coreModel.addParameterValueById('ParamBodyAngleY', -7 * f * g * big);
        coreModel.setParameterValueById('ParamEyeLOpen', 1.0 + 0.46 * f * big);
        coreModel.setParameterValueById('ParamEyeROpen', 1.0 + 0.46 * f * big);
        coreModel.setParameterValueById('ParamMouthOpenY', clamp(0.82 * f * big, 0, 1.3));
        coreModel.setParameterValueById('ParamMouthForm', -0.25 * f);
        coreModel.setParameterValueById('Param9', clamp(f * 0.8 * big, 0, 1));
      } else if (this.hitType === 'ka' || this.hitType === 'big_ka') {
        const big = this.hitType === 'big_ka' ? 1.32 : 1.0;
        const dir = this.hitSide === 0 ? Math.sin(this.time * 45) : -this.hitSide;
        coreModel.addParameterValueById('ParamAngleX', dir * 22 * f * g * big);
        coreModel.addParameterValueById('ParamAngleZ', dir * 14 * f * g * big);
        coreModel.addParameterValueById('ParamBodyAngleX', dir * 9 * f * g);
        coreModel.setParameterValueById('ParamEyeBallX', -dir * 0.82 * f);
        coreModel.setParameterValueById('ParamEyeLOpen', 1.0 - 0.52 * f);
        coreModel.setParameterValueById('ParamEyeROpen', 1.0 - 0.52 * f);
        coreModel.setParameterValueById('ParamMouthForm', -0.82 * f);
        coreModel.setParameterValueById('ParamMouthOpenY', 0.34 * f);
      } else if (this.hitType === 'miss') {
        coreModel.addParameterValueById('ParamAngleZ', 13 * f);
        coreModel.setParameterValueById('ParamEyeLOpen', 0.52);
        coreModel.setParameterValueById('ParamEyeROpen', 0.52);
        coreModel.setParameterValueById('ParamMouthForm', -0.75 * f);
        coreModel.setParameterValueById('Param9', 0.9 * f);
      }
    } else if (this.fever) {
      coreModel.addParameterValueById('ParamAngleZ', Math.sin(this.time * 8.0) * 6.5);
      coreModel.setParameterValueById('ParamMouthForm', 0.45);
    }
  }

  postCoreUpdate(dtSec) {
    if (!this.active || !this.l2dModel || !this.rawModel) return;
    this._applyDrumMeshDeform();
    this.landmarks.applyDeformationsAndUpdateCoords({
      logoAperture: 0,
      bellyBulge: 0,
      bellyChurn: 0,
      time: this.time,
    });
    this._renderBackgroundAura();
    this._renderLogoCavity();
    this._renderBlushAndHeat();
    this._renderParticlesAndWaves(dtSec);
    this._renderDrumsticks(dtSec);
    this._updateWords(dtSec);
  }

  _applyDrumMeshDeform() {
    const idx = this.landmarks.bodyDrawableIdx;
    if (idx < 0) return;
    const pos = this.rawModel.drawables.vertexPositions[idx];
    if (!pos) return;

    let lcx = 0;
    let lcy = 0;
    const lIndices = this.landmarks.logoVertexIndices;
    if (lIndices.length > 0) {
      for (const vi of lIndices) {
        lcx += pos[vi * 2];
        lcy += pos[vi * 2 + 1];
      }
      lcx /= lIndices.length;
      lcy /= lIndices.length;
    }

    let lrad = 0;
    for (const vi of lIndices) {
      lrad = Math.max(lrad, Math.hypot(pos[vi * 2] - lcx, pos[vi * 2 + 1] - lcy));
    }
    lrad = Math.max(0.06, lrad);

    // 拔鼓槌时把 Logo 区域朝鼓槌侧拉扯凸出！
    const tugPullX =
      this.stuckStick.phase === 'tug'
        ? this.stuckStick.side * Math.abs(Math.sin(this.stuckStick.age * 16.5)) * 0.26 * lrad
        : 0;

    const dent = this.logoDent;
    const ap = this.logoAperture;
    if (Math.abs(dent) > 0.002 || Math.abs(ap) > 0.002 || Math.abs(tugPullX) > 0.0005) {
      for (const { vi, normDist } of this.landmarks.logoAffected) {
        const vx = pos[vi * 2];
        const vy = pos[vi * 2 + 1];
        const dx = vx - lcx;
        const dy = vy - lcy;
        const d = Math.hypot(dx, dy);
        if (d < 1e-5) continue;
        const nx = dx / d;
        const ny = dy / d;
        let radialShift = 0;
        if (normDist < 1.15) {
          radialShift -= dent * 0.13 * lrad * Math.cos((normDist / 1.15) * Math.PI * 0.5);
        } else if (normDist < 2.4) {
          const u = (normDist - 1.15) / 1.25;
          radialShift += dent * 0.07 * lrad * Math.sin(u * Math.PI);
        }
        // 强化 Claude Logo「一张一合」物理幅度：张开时向外大幅撑开，缩紧时向圆心猛收！
        if (Math.abs(ap) > 0.002 && normDist < 2.35) {
          const w = Math.max(0, 1 - normDist / 2.35);
          const coreBoost = normDist < 1.12 ? 1.28 : 0.65;
          radialShift += ap * 0.54 * lrad * w * coreBoost;
        }
        const pullW = Math.max(0, 1 - normDist / 1.8);
        pos[vi * 2] = vx + nx * radialShift + tugPullX * pullW;
        pos[vi * 2 + 1] = vy + ny * radialShift;
      }
    }

    if (Math.abs(this.rimDentL) > 0.002) {
      const push = this.rimDentL * 0.18 * lrad;
      for (const { vi, weight } of this.rimVerticesL) pos[vi * 2] += push * weight;
    }
    if (Math.abs(this.rimDentR) > 0.002) {
      const push = this.rimDentR * 0.18 * lrad;
      for (const { vi, weight } of this.rimVerticesR) pos[vi * 2] -= push * weight;
    }

    const bellyPower = this.balloonInflate + this.rendaHeat * 0.28;
    if (bellyPower > 0.01 && this.landmarks.bellyVertexIndices.length > 0) {
      let bcx = 0;
      let bcy = 0;
      for (const vi of this.landmarks.bellyVertexIndices) {
        bcx += pos[vi * 2];
        bcy += pos[vi * 2 + 1];
      }
      bcx /= this.landmarks.bellyVertexIndices.length;
      bcy /= this.landmarks.bellyVertexIndices.length;
      const pulse = 1 + Math.sin(this.time * (this.balloonActive ? 32 : 44)) * 0.07;

      for (const { vi, normDist } of this.landmarks.bellyAffected) {
        const w = Math.max(0, Math.cos(Math.min(1, normDist / 1.38) * Math.PI * 0.5));
        const dx = pos[vi * 2] - bcx;
        const dy = pos[vi * 2 + 1] - bcy;
        const k = bellyPower * 0.34 * w * pulse;
        pos[vi * 2] += dx * k;
        pos[vi * 2 + 1] += dy * k * 1.12;
      }
    }
  }

  /** 绘制 Claude Logo 张开时露出的深邃内腔（肉眼一眼就能看到明显的「一张一合」！） */
  _renderLogoCavity() {
    this.cavityGfx.clear();
    this.cavityLipGfx.clear();

    const ap = this.logoAperture;
    if (ap <= 0.14) return;

    const logo = this.landmarks.logo;
    const baseR = Math.max(22, logo.radius);
    const openNorm = clamp((ap - 0.14) / 1.15, 0, 1);
    const holeR = baseR * (0.24 + openNorm * 0.54);

    // 1. 外圈暖红肉感扩张晕圈
    this.cavityGfx.beginFill(0xc2410c, 0.32 * openNorm);
    this.cavityGfx.drawCircle(logo.x, logo.y, holeR * 1.32);
    this.cavityGfx.endFill();

    // 2. 深色内腔洞口 + 内部暗红渐变纵深层
    this.cavityGfx.lineStyle(2.4, 0xfef3c7, 0.82 * openNorm);
    this.cavityGfx.beginFill(0x270c08, 0.90 * openNorm);
    this.cavityGfx.drawCircle(logo.x, logo.y, holeR);
    this.cavityGfx.endFill();

    this.cavityGfx.lineStyle(0);
    this.cavityGfx.beginFill(0x0b0403, 0.92 * openNorm);
    this.cavityGfx.drawCircle(logo.x, logo.y, holeR * 0.66);
    this.cavityGfx.endFill();

    // 3. 内部星芒张力线（随张合呼吸旋转缩放）
    this.cavityGfx.lineStyle(1.4, 0xfb923c, 0.45 * openNorm);
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2 + this.time * 0.6;
      this.cavityGfx.moveTo(logo.x + Math.cos(ang) * holeR * 0.42, logo.y + Math.sin(ang) * holeR * 0.42);
      this.cavityGfx.lineTo(logo.x + Math.cos(ang) * holeR * 0.96, logo.y + Math.sin(ang) * holeR * 0.96);
    }

    // 4. 若鼓槌正卡在里面，在鼓槌图层之上画一半紧咬住槌杆的前缘口唇弧线（超强 3D 插进去的真实遮挡感！）
    if (this.stuckStick.phase === 'slip_in' || this.stuckStick.phase === 'tug') {
      const dir = this.stuckStick.side;
      // 朝向鼓槌对侧的半圈盖在木槌插入端上，像被洞口紧紧含住（先 moveTo 避免弦线！）
      const startAng = dir < 0 ? -Math.PI * 0.55 : Math.PI * 0.45;
      const endAng = startAng + Math.PI * 1.1;
      const r1 = holeR * 1.02;
      const r2 = holeR * 0.94;
      this.cavityLipGfx.lineStyle(4.5, 0xf97316, 0.96);
      this.cavityLipGfx.moveTo(logo.x + Math.cos(startAng) * r1, logo.y + Math.sin(startAng) * r1);
      this.cavityLipGfx.arc(logo.x, logo.y, r1, startAng, endAng);
      this.cavityLipGfx.lineStyle(2.2, 0xffedd5, 0.92);
      this.cavityLipGfx.moveTo(logo.x + Math.cos(startAng) * r2, logo.y + Math.sin(startAng) * r2);
      this.cavityLipGfx.arc(logo.x, logo.y, r2, startAng, endAng);
    }
  }

  _renderBackgroundAura() {
    this.bgGfx.clear();
    const logo = this.landmarks.logo;
    const r = Math.max(28, logo.radius);

    if (this.fever) {
      const beat = 0.5 + 0.5 * Math.sin(this.time * 10.5);
      for (let i = 0; i < 3; i++) {
        const rr = r * (2.3 + i * 0.5 + beat * 0.25);
        this.bgGfx.lineStyle(3.5 - i * 0.8, i === 0 ? 0xfacc15 : 0xf97316, (0.38 - i * 0.1) * (0.7 + beat * 0.3));
        this.bgGfx.drawCircle(logo.x, logo.y, rr);
      }
    }
  }

  _renderBlushAndHeat() {
    this.blushGfx.clear();
    const logo = this.landmarks.logo;
    const belly = this.landmarks.belly;
    const r = Math.max(24, logo.radius);

    const stuckHeat = this.stuckStick.phase !== 'none' ? 0.95 : 0;
    const heat = Math.max(
      this.rendaHeat,
      stuckHeat,
      this.balloonActive ? this.balloonProgress * 0.9 : 0,
      this.burstAfterglow * 0.7
    );
    if (heat > 0.04) {
      this.blushGfx.beginFill(0xff3b30, 0.24 * heat);
      this.blushGfx.drawCircle(logo.x, logo.y, r * (1.25 + heat * 0.35));
      this.blushGfx.endFill();
      if (this.balloonActive) {
        this.blushGfx.lineStyle(3, 0xf43f5e, 0.75);
        this.blushGfx.drawEllipse(
          belly.x,
          belly.y,
          belly.rx * (0.95 + this.balloonProgress * 0.25),
          belly.ry * (0.95 + this.balloonProgress * 0.25)
        );
      }
    }
  }

  _renderParticlesAndWaves(dtSec) {
    this.fxGfx.clear();
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const s = this.shockwaves[i];
      s.age += dtSec;
      if (s.age >= s.dur) {
        this.shockwaves.splice(i, 1);
        continue;
      }
      const u = s.age / s.dur;
      const ease = 1 - Math.pow(1 - u, 3);
      const rad = s.r0 + (s.r1 - s.r0) * ease;
      this.fxGfx.lineStyle(Math.max(1, s.width * (1 - u * 0.6)), s.color, (1 - u) * 0.92);
      this.fxGfx.drawCircle(s.x, s.y, rad);
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dtSec;
      if (p.age >= p.dur) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy += 580 * dtSec;
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      const alpha = 1 - p.age / p.dur;
      this.fxGfx.beginFill(p.color, alpha);
      if (p.shape === 'rect') {
        const s = p.size * (0.6 + 0.5 * alpha);
        this.fxGfx.drawRect(p.x - s * 0.5, p.y - s * 0.35, s, s * 0.7);
      } else {
        this.fxGfx.drawCircle(p.x, p.y, p.size * 0.5 * alpha);
      }
      this.fxGfx.endFill();
    }
  }

  _drawOneStick(pivotX, pivotY, tipX, tipY, r, dir, drawTipCap = true) {
    const dx = tipX - pivotX;
    const dy = tipY - pivotY;
    const len = Math.max(1, Math.hypot(dx, dy));
    const nx = -dy / len;
    const ny = dx / len;
    const handleW = Math.max(5.5, r * 0.16);
    const tipW = Math.max(3.6, r * 0.105);

    this.stickGfx.beginFill(0x000000, 0.18);
    this.stickGfx.drawPolygon([
      pivotX + nx * handleW + 3, pivotY + ny * handleW + 4,
      pivotX - nx * handleW + 3, pivotY - ny * handleW + 4,
      tipX - nx * tipW + 3, tipY - ny * tipW + 4,
      tipX + nx * tipW + 3, tipY + ny * tipW + 4,
    ]);
    this.stickGfx.endFill();

    this.stickGfx.lineStyle(1.6, 0x92400e, 0.85);
    this.stickGfx.beginFill(0xfde68a, 1.0);
    this.stickGfx.drawPolygon([
      pivotX + nx * handleW, pivotY + ny * handleW,
      pivotX - nx * handleW, pivotY - ny * handleW,
      tipX - nx * tipW, tipY - ny * tipW,
      tipX + nx * tipW, tipY + ny * tipW,
    ]);
    this.stickGfx.endFill();

    const gripEndX = pivotX + dx * 0.42;
    const gripEndY = pivotY + dy * 0.42;
    const gripW = handleW * 0.92;
    this.stickGfx.lineStyle(0);
    this.stickGfx.beginFill(dir < 0 ? 0xef4444 : 0x0ea5e9, 0.96);
    this.stickGfx.drawPolygon([
      pivotX + nx * gripW, pivotY + ny * gripW,
      pivotX - nx * gripW, pivotY - ny * gripW,
      gripEndX - nx * (gripW * 0.85), gripEndY - ny * (gripW * 0.85),
      gripEndX + nx * (gripW * 0.85), gripEndY + ny * (gripW * 0.85),
    ]);
    this.stickGfx.endFill();

    if (drawTipCap) {
      this.stickGfx.lineStyle(1.6, 0x92400e, 0.85);
      this.stickGfx.beginFill(0xfef3c7, 1.0);
      this.stickGfx.drawCircle(tipX, tipY, tipW * 1.15);
      this.stickGfx.endFill();
    }
  }

  _renderDrumsticks(dtSec) {
    this.stickGfx.clear();
    if (!this.showSticks) return;

    const logo = this.landmarks.logo;
    const r = Math.max(26, logo.radius);
    const ss = this.stuckStick;

    for (const [sideKey, dir] of [
      ['left', -1],
      ['right', 1],
    ]) {
      const st = this.sticks[sideKey];
      if (st.swing > 0) st.swing = Math.max(0, st.swing - dtSec * 7.2);

      // 特殊喜剧分支：这根鼓槌正不小心捅进达里奥的 Claude Logo 里拔不出来！
      if (ss.phase !== 'none' && ss.side === dir) {
        if (ss.phase === 'slip_in') {
          const u = clamp(ss.age / 0.28, 0, 1);
          const ease = 1 - Math.pow(1 - u, 3);
          // 整根鼓槌沿斜下方向一头扎进洞心，前半截没入洞里（只画到洞口处，露出一半握柄！）
          const outLen = r * (2.55 - ease * 1.12);
          const pivotX = logo.x + dir * outLen * 0.92;
          const pivotY = logo.y + outLen * 0.48;
          const entryX = logo.x + dir * r * 0.08;
          const entryY = logo.y + r * 0.04;
          this._drawOneStick(pivotX, pivotY, entryX, entryY, r, dir, false);
        } else if (ss.phase === 'tug') {
          // 疯狂往外拽 3 下（每拽一下握柄向外拉出一点又被吸回去，伴随着颤抖！）
          const tugWave = Math.abs(Math.sin(ss.age * 16.5));
          const vibY = Math.sin(this.time * 55) * 3.5;
          const outLen = r * (1.42 + tugWave * 0.55);
          const pivotX = logo.x + dir * outLen * 0.94;
          const pivotY = logo.y + outLen * 0.44 + vibY;
          const entryX = logo.x + dir * r * (0.08 + tugWave * 0.14);
          const entryY = logo.y + r * 0.03 + vibY * 0.25;
          this._drawOneStick(pivotX, pivotY, entryX, entryY, r, dir, false);
        } else if (ss.phase === 'pop_out') {
          // 「啵!!」一声连根弹飞回待机位！
          const u = clamp(ss.age / 0.30, 0, 1);
          const ease = 1 - Math.pow(1 - u, 3);
          const pivotX = logo.x + dir * r * (2.2 + ease * 1.15);
          const pivotY = logo.y + r * (0.85 + ease * 0.55);
          const tipX = logo.x + dir * r * (0.65 + ease * 1.55);
          const tipY = logo.y - r * (0.15 + ease * 0.78);
          this._drawOneStick(pivotX, pivotY, tipX, tipY, r, dir, true);
        }
        continue;
      }

      const pivotX = logo.x + dir * r * 3.1;
      const pivotY = logo.y + r * 1.35;
      const restTipX = logo.x + dir * r * 2.1;
      const restTipY = logo.y - r * 0.9 + Math.sin(this.time * 5 + dir) * 3.5;

      const strikeBlend = st.swing > 0.52 ? 1.0 : Math.pow(st.swing / 0.52, 1.8);
      const tipX = restTipX + ((st.targetX || logo.x) - restTipX) * strikeBlend;
      const tipY = restTipY + ((st.targetY || logo.y) - restTipY) * strikeBlend;

      if (st.swing > 0.35) {
        const smearColor = st.kind === 'ka' || st.kind === 'big_ka' ? 0x38bdf8 : st.kind === 'renda' ? 0xfacc15 : 0xf97316;
        this.stickGfx.lineStyle(8 * st.swing, smearColor, 0.34 * st.swing);
        this.stickGfx.moveTo(restTipX, restTipY);
        this.stickGfx.lineTo(tipX, tipY);
      }

      this._drawOneStick(pivotX, pivotY, tipX, tipY, r, dir, true);
    }
  }

  _updateWords(dtSec) {
    for (let i = this.words.length - 1; i >= 0; i--) {
      const w = this.words[i];
      w.age += dtSec;
      if (w.age >= w.dur) {
        this.wordLayer.removeChild(w.sprite);
        this.words.splice(i, 1);
        continue;
      }
      const u = w.age / w.dur;
      w.sprite.x += w.vx * dtSec;
      w.sprite.y += w.vy * dtSec;
      w.vy += 110 * dtSec;
      const pop = u < 0.16 ? 0.55 + (u / 0.16) * 0.65 : 1.2 - Math.min(0.2, (u - 0.16) * 0.6);
      w.sprite.scale.set(w.targetScale * pop);
      w.sprite.alpha = u > 0.68 ? Math.max(0, 1 - (u - 0.68) / 0.32) : 1;
    }
  }
}
