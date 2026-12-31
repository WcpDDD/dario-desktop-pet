import * as PIXI from 'pixi.js';
import { DarioSkinManager } from './christmasOutfit.js';
import { DarioGrowthVisuals } from './growthVisuals.js';
import { OverloadBlowoutDirector } from './overloadBlowout.js';
import { DafeiyuMaidFeeder } from './dafeiyuFeeder.js';
import { DafeilongWhipFeeder } from './dafeilongFeeder.js';
import { CustomFeederRunner } from './customFeeder.js';
import { FeedQueueDirector, resolveFeederForTask } from './feederAlign.js';

/**
 * 达里奥桌面宠物专属 Live2D 动画渲染引擎（方案 A 定稿版）
 * - 任务开始：任务胶囊飞入嘴巴 → 达里奥抬头张嘴「啊呜」咀嚼吞入肚子
 * - 运行中：外圈身体锚定不变大，米白肚皮 3D 向前鼓凸为毛绒西瓜肚（0→5 最大极限 + 底部投影 + 球面 3D 光球）
 * - 任务完成：蓄力微缩紧 → Claude Logo 12 根星芒大幅张开露出立体通道 → 吐出完成胶囊停泊右侧
 * - 快捷键/点击弹出：完成胶囊化作流光跃迁飞出，聚焦对应 Agent 会话
 */

const END_REASON_LABELS = {
  interrupt: '已中断',
  rate_limit: '触发限额',
  account_hold: '账号暂停',
  failure: '请求失败',
};

function activeHelpersCount(task) {
  return (task?.children || []).filter((c) => !c.done).length;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}
function easeInOutQuad(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}
function easeOutBack(t) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function hexToNum(hex) {
  if (!hex || typeof hex !== 'string') return 0xf97316;
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return Number.isFinite(n) ? n : 0xf97316;
}

export class DarioPetRenderer {
  constructor(app, onClickCompletedTask, onCursorChange, hooks = {}) {
    this.app = app;
    this.onClickCompletedTask = onClickCompletedTask;
    this.onCursorChange = onCursorChange;
    this.hooks = hooks;
    const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent);
    this.hotkeyLabel = isMac ? '⌘⇧J' : 'Ctrl+Shift+J';
    this.time = 0;

    this.container = new PIXI.Container();
    this.container.sortableChildren = true;

    this.skinManager = new DarioSkinManager(this.container);
    this.christmasOutfit = this.skinManager;
    this.growthVisuals = new DarioGrowthVisuals(this.container, {
      onQuip: (text, style, dur) => this.hooks.onQuip?.(text, style, dur),
      onSfx: (kind, idx) => this.hooks.onSfx?.(kind, idx),
    });
    this.skinManager.setTextureDecorator((skinId, baseTex) =>
      this.growthVisuals.decorateTexture(skinId, baseTex)
    );
    this.watermelonMax = 5;
    this.lastHeadAngleX = 0;
    this.lastHeadAngleY = 0;

    this.blowout = new OverloadBlowoutDirector(this.container, {
      getOrbTexture: (task) => this.getBellyOrbTexture(task),
      onQuip: (text, style, dur) => this.hooks.onQuip?.(text, style, dur),
      onSfx: (kind, idx) => this.hooks.onSfx?.(kind, idx),
      onLaunchHat: () => this.skinManager.launchHat(),
      onBlowoutPhase: (phase, info) => this.growthVisuals.onBlowoutPhase(phase, info),
      onBlowoutSurvived: () => this.hooks.onBlowoutSurvived?.(),
    });

    this.dafeiyu = new DafeiyuMaidFeeder(this.container, {
      onQuip: (text, style, dur) => this.hooks.onQuip?.(text, style, dur),
      onSfx: (kind) => this.hooks.onSfx?.(kind),
      onPeelBandaid: (holdSec) => this.blowout.triggerBandaidPeel(holdSec),
      onSnapBackBandaid: () => this.blowout.snapBackBandaid(),
    });
    this.dafeilong = new DafeilongWhipFeeder(this.container, {
      onQuip: (text, style, dur) => this.hooks.onQuip?.(text, style, dur),
      onSfx: (kind) => this.hooks.onSfx?.(kind),
      onPeelBandaid: (holdSec) => this.blowout.triggerBandaidPeel(holdSec),
      onSnapBackBandaid: () => this.blowout.snapBackBandaid(),
    });
    this.buttonDragon = null;
    this.customFeeder = new CustomFeederRunner(this.container, {
      onDarioQuip: (text, style, dur) => this.hooks.onQuip?.(text, style, dur),
      onSfx: (kind) => this.hooks.onSfx?.(kind),
      onPeelBandaid: (holdSec) => this.blowout.triggerBandaidPeel(holdSec),
      onSnapBandaid: () => this.blowout.snapBackBandaid(),
    });
    this.agentProfiles = [];
    this.taskFlowMode = 'normal'; // 'normal' | 'reverse' | 'logo_loop' | 'chaos'
    this._lastLandmarks = null;
    this.feedDirector = new FeedQueueDirector({
      isBusy: () => Boolean(this.dafeiyu.active || this.dafeilong.active || this.buttonDragon?.active || this.customFeeder.active),
      isBlowoutActive: () => Boolean(this.blowout.active),
      startJob: (job) => this._launchVisitorFeed(job),
      cancelActiveIfTaskId: (deadId) => {
        if (this.dafeilong.active && this.dafeilong.taskId === deadId) {
          this.dafeilong.reset();
        }
        if (this.buttonDragon?.active && this.buttonDragon.carryingTask?.(deadId)) {
          this.buttonDragon.stop();
        }
        if (this.customFeeder.active && this.customFeeder.taskId === deadId) {
          this.customFeeder.reset();
        }
      },
    });
    const origCheckAuto = this.blowout.checkAutoTrigger.bind(this.blowout);
    this.blowout.checkAutoTrigger = (runningTasks, landmarks) => {
      if (this.feedDirector.carryingIds.size > 0) return false;
      return origCheckAuto(runningTasks, landmarks);
    };

    this.bellyLayer = new PIXI.Container();
    this.bellyLayer.zIndex = 12;
    this.container.addChild(this.bellyLayer);

    this.bellyShadowSprite = new PIXI.Sprite(this._createBellyShadowTexture());
    this.bellyShadowSprite.anchor.set(0.5, 0.5);
    this.bellyShadowSprite.visible = false;
    this.bellyLayer.addChild(this.bellyShadowSprite);

    this.bellyDomeSprite = new PIXI.Sprite(this._createBellyDomeTexture());
    this.bellyDomeSprite.anchor.set(0.5, 0.5);
    this.bellyDomeSprite.visible = false;
    this.bellyLayer.addChild(this.bellyDomeSprite);

    this.bellyRimGfx = new PIXI.Graphics();
    this.bellyLayer.addChild(this.bellyRimGfx);

    this.bellyOrbLayer = new PIXI.Container();
    this.bellyLayer.addChild(this.bellyOrbLayer);

    this.bellyHighlightGfx = new PIXI.Graphics();
    this.bellyLayer.addChild(this.bellyHighlightGfx);

    this.fxGfx = new PIXI.Graphics();
    this.fxGfx.zIndex = 18;
    this.container.addChild(this.fxGfx);

    this.spriteLayer = new PIXI.Container();
    this.spriteLayer.zIndex = 24;
    this.container.addChild(this.spriteLayer);

    this.topGfx = new PIXI.Graphics();
    this.topGfx.zIndex = 30;
    this.container.addChild(this.topGfx);

    this.logoAperture = 0;
    this.bellyBulge = 0;
    this.bellyChurn = 0;
    this.bellyJiggle = 0;
    this.bellyJiggleVel = 0;
    this.shakeOffset = { x: 0, y: 0 };

    this.eatAnims = [];
    this.completeAnims = [];
    this.popAnims = [];
    this.particles = [];
    this.ripples = [];

    this.mood = {
      eatTimer: 0,
      eatTotal: 0.96,
      logoEatTimer: 0,
      logoEatTotal: 1.12,
      clenchTimer: 0,
      clenchTotal: 0.24,
      releaseTimer: 0,
      releaseTotal: 0.82,
      mouthBarfTimer: 0,
      mouthBarfTotal: 1.12,
      popJoyTimer: 0,
      popJoyTotal: 0.55,
      talkTimer: 0,
      talkTotal: 1.15,
      talkStyle: 'smug', // 'smug' | 'sweat' | 'tongue'
    };

    this.pillTexCache = new Map();
    this.orbTexCache = new Map();
    this.hintTexCache = new Map();
    this.dockSprites = new Map(); // taskId -> { sprite, task, isHead }
    this.bellyOrbs = new Map();
    this.dockHintSprite = null;
  }

  attachModel(l2dModel) {
    this.skinManager.attachModel(l2dModel);
    this.growthVisuals.attachModel(l2dModel);
  }

  setSkinCatalog(skinsList) {
    this.skinManager.setSkinCatalog(skinsList);
  }

  setSkin(skinId, withBounce = true) {
    this.skinManager.setSkin(skinId, withBounce);
    this.growthVisuals.syncTextureWithSkin(this.skinManager);
  }

  applyGrowthSnapshot(snap, opts = {}) {
    if (!snap) return;
    this.growthVisuals.applySnapshot(snap, opts);
    this.blowout.setGrowthLevel(this.growthVisuals.enabled ? this.growthVisuals.level : 1);
    this.growthVisuals.syncTextureWithSkin(this.skinManager);
  }

  setChristmasDress(enabled, withBounce = true) {
    this.skinManager.setEnabled(!!enabled, withBounce);
  }

  setOverloadConfig(cfg = {}) {
    if (typeof cfg.watermelonMax === 'number' && Number.isFinite(cfg.watermelonMax)) {
      this.watermelonMax = Math.max(2, Math.min(8, Math.round(cfg.watermelonMax)));
    }
    this.blowout.setConfig(cfg);
  }

  triggerOverloadBlowout(runningTasks, landmarks) {
    return this.blowout.trigger(runningTasks, landmarks);
  }

  setHotkeyLabel(label) {
    const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent);
    const next = label || (isMac ? '⌘⇧J' : 'Ctrl+Shift+J');
    if (this.hotkeyLabel === next) return;
    this.hotkeyLabel = next;
    // 快捷键变化时刷新队首胶囊与提示贴图
    for (const entry of this.dockSprites.values()) {
      if (entry.isHead) {
        entry.sprite.texture = this.getTaskPillTexture(entry.task, 'completed', true);
      }
    }
    if (this.dockHintSprite) {
      this.dockHintSprite.texture = this.getDockHintTexture();
    }
  }

  getDockHintTexture() {
    const text = `点击胶囊或按 ${this.hotkeyLabel} 直达会话`;
    if (this.hintTexCache.has(text)) return this.hintTexCache.get(text);
    const dpr = 2;
    const font = '600 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = font;
    const tw = Math.ceil(ctx.measureText(text).width);
    const w = tw + 18;
    const h = 20;
    c.width = (w + 8) * dpr;
    c.height = (h + 8) * dpr;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = 'rgba(10, 22, 30, 0.88)';
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(4, 4, w, h, 10);
    ctx.fill();
    ctx.stroke();

    ctx.font = font;
    ctx.fillStyle = '#a7f3d0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 4 + w / 2, 4 + h / 2 + 0.5);

    const tex = PIXI.Texture.from(c, { resolution: dpr });
    this.hintTexCache.set(text, tex);
    return tex;
  }

  _createBellyShadowTexture() {
    const size = 256;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    const cx = size * 0.5;
    const cy = size * 0.54;
    const grad = ctx.createRadialGradient(cx, cy, size * 0.14, cx, cy, size * 0.46);
    grad.addColorStop(0, 'rgba(92, 24, 4, 0.58)');
    grad.addColorStop(0.58, 'rgba(115, 34, 8, 0.36)');
    grad.addColorStop(0.84, 'rgba(130, 42, 10, 0.12)');
    grad.addColorStop(1, 'rgba(130, 42, 10, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(cx, cy, size * 0.46, size * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();
    return PIXI.Texture.from(c, { resolution: 2 });
  }

  _createBellyDomeTexture() {
    const size = 320;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    const cx = size * 0.5;
    const cy = size * 0.5;
    const r = size * 0.45;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();

    const sphereGrad = ctx.createRadialGradient(
      cx - r * 0.2,
      cy - r * 0.26,
      r * 0.04,
      cx + r * 0.02,
      cy + r * 0.08,
      r * 1.04
    );
    sphereGrad.addColorStop(0.0, '#fff6ef');
    sphereGrad.addColorStop(0.32, '#fde4d2');
    sphereGrad.addColorStop(0.62, '#f5d2b8');
    sphereGrad.addColorStop(0.84, '#dfae8b');
    sphereGrad.addColorStop(1.0, '#c0825a');
    ctx.fillStyle = sphereGrad;
    ctx.fillRect(0, 0, size, size);

    const bounceGrad = ctx.createRadialGradient(cx, cy + r * 0.94, r * 0.04, cx, cy + r * 0.72, r * 0.62);
    bounceGrad.addColorStop(0, 'rgba(240, 108, 48, 0.38)');
    bounceGrad.addColorStop(0.65, 'rgba(240, 108, 48, 0.1)');
    bounceGrad.addColorStop(1, 'rgba(240, 108, 48, 0)');
    ctx.fillStyle = bounceGrad;
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 2200; i++) {
      const a = Math.random() * Math.PI * 2;
      const rr = Math.sqrt(Math.random()) * r;
      const px = cx + Math.cos(a) * rr;
      const py = cy + Math.sin(a) * rr;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.12)' : 'rgba(155,95,55,0.08)';
      ctx.fillRect(px, py, 1.4, 1.4);
    }

    const specGrad = ctx.createRadialGradient(cx - r * 0.22, cy - r * 0.3, 2, cx - r * 0.22, cy - r * 0.3, r * 0.42);
    specGrad.addColorStop(0, 'rgba(255, 252, 248, 0.55)');
    specGrad.addColorStop(0.6, 'rgba(255, 250, 244, 0.18)');
    specGrad.addColorStop(1, 'rgba(255, 250, 244, 0)');
    ctx.fillStyle = specGrad;
    ctx.fillRect(0, 0, size, size);

    ctx.restore();

    ctx.save();
    ctx.globalCompositeOperation = 'destination-in';
    const maskGrad = ctx.createRadialGradient(cx, cy + r * 0.06, r * 0.72, cx, cy, r);
    maskGrad.addColorStop(0, 'rgba(255,255,255,1)');
    maskGrad.addColorStop(0.84, 'rgba(255,255,255,0.96)');
    maskGrad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = maskGrad;
    ctx.fillRect(0, 0, size, size);
    ctx.restore();

    return PIXI.Texture.from(c, { resolution: 2 });
  }

  getTaskPillTexture(task, mode = 'running', isHead = false) {
    const v = task.visual || { short: task.agent, hex: '#f97316', code: 'AG' };
    const baseTitle = (task.title || task.sessionId || '任务').trim();
    const reason = mode === 'completed' ? END_REASON_LABELS[task.endReason] : null;
    const rawTitle = reason ? `${reason} · ${baseTitle}` : baseTitle;
    const hk = isHead && mode === 'completed' ? this.hotkeyLabel : '';
    const key = `pill:${mode}:${isHead ? 'head' : 'item'}:${hk}:${v.short}:${v.hex}:${reason || ''}:${baseTitle}`;
    if (this.pillTexCache.has(key)) return this.pillTexCache.get(key);

    const dpr = 2;
    const isDone = mode === 'completed';
    const font = '600 12px -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
    const kbdFont = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    const maxTextW = isHead && isDone ? 116 : 148;

    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = font;

    let label = `${v.short} · ${rawTitle}`;
    if (ctx.measureText(label).width > maxTextW) {
      let cut = label;
      while (cut.length > 2 && ctx.measureText(`${cut}…`).width > maxTextW) {
        cut = cut.slice(0, -1);
      }
      label = `${cut}…`;
    }

    const tw = Math.ceil(ctx.measureText(label).width);
    let kbdW = 0;
    const kbdText = hk ? `${hk} ↗` : '';
    if (kbdText) {
      ctx.font = kbdFont;
      kbdW = Math.ceil(ctx.measureText(kbdText).width) + 12;
    }

    const w = Math.max(92, tw + 36 + (kbdW > 0 ? kbdW + 8 : 0));
    const h = 28;
    c.width = (w + 16) * dpr;
    c.height = (h + 16) * dpr;
    ctx.scale(dpr, dpr);

    const x = 8;
    const y = 8;
    const r = 14;

    ctx.save();
    const isAbnormal = isDone && Boolean(reason);
    ctx.shadowColor = isAbnormal ? '#f59e0b' : isDone ? '#10b981' : v.hex;
    ctx.shadowBlur = isHead && isDone ? 13 : isDone ? 9 : 8;
    ctx.fillStyle = isAbnormal
      ? 'rgba(34, 21, 10, 0.95)'
      : isDone
        ? 'rgba(9, 26, 22, 0.95)'
        : 'rgba(17, 22, 34, 0.94)';
    ctx.strokeStyle = isAbnormal
      ? isHead
        ? '#fcd34d'
        : '#f59e0b'
      : isHead && isDone
        ? '#6ee7b7'
        : isDone
          ? '#34d399'
          : v.hex;
    ctx.lineWidth = isHead && isDone ? 2.2 : isDone ? 1.8 : 1.8;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(x + 14, y + h / 2, 5, 0, Math.PI * 2);
    ctx.fillStyle = v.hex;
    ctx.fill();

    if (isDone) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x + 11.4, y + h / 2);
      ctx.lineTo(x + 13.4, y + h / 2 + 2);
      ctx.lineTo(x + 16.8, y + h / 2 - 2.1);
      ctx.stroke();
    }

    ctx.font = font;
    ctx.fillStyle = isDone ? '#ecfdf5' : '#f8fafc';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 24, y + h / 2 + 0.5);

    // 队首胶囊右侧内嵌快捷键按键徽章（如 `⌘⇧J ↗`），一眼看懂按快捷键就能弹出直达！
    if (kbdText) {
      const kx = x + w - kbdW - 6;
      const ky = y + 5;
      const kh = h - 10;
      ctx.fillStyle = 'rgba(16, 185, 129, 0.28)';
      ctx.strokeStyle = 'rgba(110, 231, 183, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(kx, ky, kbdW, kh, 6);
      ctx.fill();
      ctx.stroke();

      ctx.font = kbdFont;
      ctx.fillStyle = '#d1fae5';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(kbdText, kx + kbdW / 2, ky + kh / 2 + 0.5);
    }

    const tex = PIXI.Texture.from(c, { resolution: dpr });
    // LRU 上限回收（最多保留 48 张胶囊纹理），防止挂机多天后 WebKit GPU 显存缓慢累积
    if (this.pillTexCache.size >= 48) {
      const inUse = new Set();
      for (const e of this.dockSprites.values()) inUse.add(e.sprite.texture);
      for (const a of this.eatAnims) inUse.add(a.sprite.texture);
      for (const a of this.completeAnims) inUse.add(a.sprite.texture);
      for (const a of this.popAnims) inUse.add(a.sprite.texture);
      for (const [oldKey, oldTex] of this.pillTexCache.entries()) {
        if (!inUse.has(oldTex)) {
          this.pillTexCache.delete(oldKey);
          try {
            oldTex.destroy(true);
          } catch {}
          if (this.pillTexCache.size < 40) break;
        }
      }
    }
    this.pillTexCache.set(key, tex);
    return tex;
  }

  getBellyOrbTexture(task) {
    const rawV = task?.visual || {};
    const v = {
      code: rawV.code || rawV.short || 'AG',
      hex: rawV.hex || rawV.color || '#f97316',
    };
    const children = activeHelpersCount(task);
    const badge = children > 9 ? '9+' : children;
    const key = `orb:${v.code}:${v.hex}:${badge}`;
    if (this.orbTexCache.has(key)) return this.orbTexCache.get(key);

    const dpr = 2;
    const size = 44;
    const c = document.createElement('canvas');
    c.width = size * dpr;
    c.height = size * dpr;
    const ctx = c.getContext('2d');
    ctx.scale(dpr, dpr);

    const cx = size / 2;
    const cy = size / 2;
    const r = 14;

    const grad = ctx.createRadialGradient(cx - 4, cy - 4, 2, cx, cy, r + 5);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.36, v.hex);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = v.hex;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.beginPath();
    ctx.ellipse(cx - 4, cy - 4.5, 3.8, 2.1, -0.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = '800 9.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(v.code, cx, cy + 0.8);

    if (badge) {
      ctx.fillStyle = '#202431';
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = '#ffefd3';
      ctx.beginPath();
      ctx.arc(32, 12, 7.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.font = '800 8.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      ctx.fillStyle = '#fff4cb';
      ctx.fillText(String(badge), 32, 12.5, 12);
    }

    const tex = PIXI.Texture.from(c, { resolution: dpr });
    this.orbTexCache.set(key, tex);
    return tex;
  }

  _destroySprite(sp) {
    if (!sp) return;
    if (sp.parent) sp.parent.removeChild(sp);
    sp.destroy();
  }

  triggerQuipTalk(style = 'smug') {
    this.mood.talkTimer = 1.25;
    this.mood.talkTotal = 1.25;
    this.mood.talkStyle = style;
  }

  setTaskFlowMode(mode) {
    if (['normal', 'reverse', 'logo_loop', 'chaos'].includes(mode)) {
      this.taskFlowMode = mode;
    }
  }

  resolveEntryPort() {
    if (this.taskFlowMode === 'reverse' || this.taskFlowMode === 'logo_loop') return 'logo';
    if (this.taskFlowMode === 'chaos') return Math.random() < 0.5 ? 'logo' : 'mouth';
    return 'mouth';
  }

  resolveExitPort() {
    if (this.taskFlowMode === 'reverse') return 'mouth';
    if (this.taskFlowMode === 'chaos') return Math.random() < 0.5 ? 'mouth' : 'logo';
    return 'logo';
  }

  setAgentProfiles(profiles) {
    this.agentProfiles = Array.isArray(profiles) ? profiles : [];
  }

  attachButtonDragon(ctrl) {
    this.buttonDragon = ctrl || null;
  }

  isVisitorActive() {
    return Boolean(this.dafeiyu?.active || this.dafeilong?.active || this.buttonDragon?.active || this.customFeeder?.active);
  }

  getVisitorHeadAvoidRect() {
    if (this.dafeiyu?.active) return this.dafeiyu.getHeadAvoidRect();
    if (this.dafeilong?.active) return this.dafeilong.getHeadAvoidRect();
    if (this.buttonDragon?.active) return this.buttonDragon.getHeadAvoidRect();
    if (this.customFeeder?.active) return this.customFeeder.getHeadAvoidRect();
    return null;
  }

  setVisitorDarioBubbleRect(rect) {
    this.dafeiyu?.setDarioBubbleRect(rect);
    this.dafeilong?.setDarioBubbleRect(rect);
    this.customFeeder?.setDarioBubbleRect(rect);
  }

  getVisitorSquash() {
    if (this.dafeiyu?.active) return this.dafeiyu.darioSquash;
    if (this.dafeilong?.active) return this.dafeilong.darioSquash;
    if (this.customFeeder?.active) return this.customFeeder.darioSquash;
    return { sx: 1, sy: 1, dy: 0 };
  }

  _launchVisitorFeed(job) {
    const { task, entryPort, resolved } = job;
    const landmarks = this._lastLandmarks;
    if (!landmarks) {
      this.feedDirector.markSwallowed(task.id);
      this.feedDirector.onVisitorIdle();
      return;
    }
    const servedNow = this.feedDirector.served(this._lastRawQueues?.running || []);
    const willOverload = this.blowout.enabled && servedNow.length + 1 >= this.blowout.threshold;
    const rippleHex = parseInt(String(task?.visual?.hex || '#2563eb').replace('#', ''), 16) || 0x2563eb;

    const onSwallowed = () => {
      this.feedDirector.markSwallowed(task.id);
      this.bellyJiggleVel += entryPort === 'logo' ? 10.5 : 8.5;
      this.ripples.push({
        x: landmarks.belly.x,
        y: landmarks.belly.y,
        r: 10,
        targetR: landmarks.belly.rx * 0.95,
        alpha: 0.85,
        color: rippleHex,
        width: 3.0,
        inward: false,
      });
      if (willOverload && this._lastRawQueues) {
        setTimeout(() => {
          this.blowout.checkAutoTrigger(
            this.feedDirector.served(this._lastRawQueues.running),
            landmarks
          );
        }, 180);
      }
    };

    if (resolved.preset === 'dafeiyu' && this.dafeiyu) {
      this.dafeiyu.trigger(task, landmarks, {
        persona: 'dafeiyu',
        targetPort: entryPort,
        hasBandaid: this.blowout.hasVisibleBandaid(),
        willOverload,
        onSwallowed,
      });
      return;
    }

    if (resolved.preset === 'dafeilong' && this.dafeilong) {
      this.dafeilong.trigger(task, landmarks, {
        targetPort: entryPort,
        hasBandaid: this.blowout.hasVisibleBandaid(),
        willOverload,
        onSwallowed,
        onIdle: () => this.feedDirector.onVisitorIdle(),
      });
      return;
    }

    if (resolved.preset === 'button-dragon' && this.buttonDragon) {
      this.buttonDragon.offer(task, Math.min(5, servedNow.length), {
        entryPort,
        overflow: willOverload,
        allowAnyAgent: true,
        onSwallowed: () => {
          this.feedDirector.markSwallowed(task.id);
          this.bellyJiggleVel += entryPort === 'logo' ? 10.5 : 8.5;
          this.ripples.push({
            x: landmarks.belly.x,
            y: landmarks.belly.y,
            r: 10,
            targetR: landmarks.belly.rx * 0.95,
            alpha: 0.85,
            color: rippleHex,
            width: 3.0,
            inward: false,
          });
          if (willOverload && this._lastRawQueues) {
            this.blowout.checkAutoTrigger(
              this.feedDirector.served(this._lastRawQueues.running),
              landmarks
            );
          }
        },
        onIdle: () => this.feedDirector.onVisitorIdle(),
      });
      return;
    }

    if (resolved.preset === 'custom' && this.customFeeder) {
      this.customFeeder.trigger(task, resolved.feeder, landmarks, {
        targetPort: entryPort,
        hasBandaid: this.blowout.hasVisibleBandaid(),
        willOverload,
        onSwallowed,
        onIdle: () => this.feedDirector.onVisitorIdle(),
      });
      return;
    }

    onSwallowed();
    this.feedDirector.onVisitorIdle();
  }

  onTaskStart(task, landmarks, opts = {}) {
    this._lastLandmarks = landmarks;
    const entryPort = opts.entryPort || this.resolveEntryPort();
    const resolved = resolveFeederForTask(task, this.agentProfiles);
    if (task && resolved.preset !== 'none') {
      this.feedDirector.enqueue(task, entryPort, resolved);
      return { entryPort, handledByVisitor: true, preset: resolved.preset, profile: resolved.profile };
    }

    if (entryPort === 'logo') {
      const sx = Math.min(this.app.renderer.screen.width - 42, landmarks.logo.x + landmarks.bounds.width * 0.68);
      const sy = landmarks.logo.y + 42;
      const sprite = new PIXI.Sprite(this.getTaskPillTexture(task, 'running'));
      sprite.anchor.set(0.5);
      sprite.position.set(sx, sy);
      this.spriteLayer.addChild(sprite);

      this.eatAnims.push({
        task,
        entryPort: 'logo',
        sprite,
        sx,
        sy,
        t: 0,
        duration: 1.12,
        peelFired: false,
        jamBurstDone: false,
        swallowBurstDone: false,
        bellySplashDone: false,
      });
      this.mood.logoEatTimer = 1.12;
      this.mood.logoEatTotal = 1.12;
      return { entryPort: 'logo', handledByVisitor: false, preset: 'none', profile: resolved.profile };
    }

    const sx = Math.max(18, landmarks.bounds.x - 36);
    const sy = Math.max(24, landmarks.mouth.y - 46);
    const sprite = new PIXI.Sprite(this.getTaskPillTexture(task, 'running'));
    sprite.anchor.set(0.5);
    sprite.position.set(sx, sy);
    this.spriteLayer.addChild(sprite);

    this.eatAnims.push({
      task,
      entryPort: 'mouth',
      sprite,
      sx,
      sy,
      t: 0,
      duration: 0.92,
      swallowBurstDone: false,
      bellySplashDone: false,
    });
    this.mood.eatTimer = 0.96;
    this.mood.eatTotal = 0.96;
    return { entryPort: 'mouth', handledByVisitor: false, preset: 'none', profile: resolved.profile };
  }

  onTaskComplete(task, landmarks, opts = {}) {
    const exitPort = opts.exitPort || this.resolveExitPort();
    if (this.bellyOrbs.has(task.id)) {
      this._destroySprite(this.bellyOrbs.get(task.id).sprite);
      this.bellyOrbs.delete(task.id);
    }

    const sprite = new PIXI.Sprite(this.getTaskPillTexture(task, 'completed'));
    sprite.anchor.set(0.5);
    sprite.alpha = 0;
    this.spriteLayer.addChild(sprite);

    if (exitPort === 'mouth') {
      this.completeAnims.push({
        task,
        exitPort: 'mouth',
        sprite,
        t: 0,
        clenchTime: 0.34,
        duration: 1.16,
        popped: false,
        startX: landmarks.belly.x,
        startY: landmarks.belly.y,
      });
      this.mood.mouthBarfTimer = 1.12;
      this.mood.mouthBarfTotal = 1.12;
      return 'mouth';
    }

    this.completeAnims.push({
      task,
      exitPort: 'logo',
      sprite,
      t: 0,
      clenchTime: 0.24,
      duration: 1.05,
      popped: false,
      startX: landmarks.belly.x,
      startY: landmarks.belly.y,
    });

    this.mood.clenchTimer = 0.24;
    this.mood.clenchTotal = 0.24;

    this.ripples.push({
      x: landmarks.logo.x,
      y: landmarks.logo.y,
      r: landmarks.logo.radius * 1.85,
      targetR: landmarks.logo.radius * 0.15,
      alpha: 0.9,
      color: hexToNum(task.visual?.hex),
      width: 3.5,
      inward: true,
    });
    return 'logo';
  }

  onTaskPop(task, landmarks) {
    let sx = landmarks.logo.x + 80;
    let sy = landmarks.logo.y;
    if (this.dockSprites.has(task.id)) {
      const entry = this.dockSprites.get(task.id);
      sx = entry.sprite.x;
      sy = entry.sprite.y;
      this._destroySprite(entry.sprite);
      this.dockSprites.delete(task.id);
    }

    const sprite = new PIXI.Sprite(this.getTaskPillTexture(task, 'completed'));
    sprite.anchor.set(0.5);
    sprite.position.set(sx, sy);
    this.spriteLayer.addChild(sprite);

    this.popAnims.push({
      task,
      sprite,
      sx,
      sy,
      tx: Math.min(this.app.renderer.screen.width - 20, sx + 140),
      ty: Math.max(24, sy - 110),
      t: 0,
      duration: 0.52,
    });

    this.mood.popJoyTimer = 0.55;
    this.mood.popJoyTotal = 0.55;
    this.ripples.push({
      x: sx,
      y: sy,
      r: 8,
      targetR: 74,
      alpha: 0.95,
      color: 0x34d399,
      width: 3.2,
      inward: false,
    });
    this._spawnSparks(sx, sy, 16, 0x34d399, 220);
  }

  clearVisuals() {
    for (const e of this.dockSprites.values()) this._destroySprite(e.sprite);
    this.dockSprites.clear();
    if (this.dockHintSprite) {
      this.dockHintSprite.visible = false;
    }
    for (const ob of this.bellyOrbs.values()) this._destroySprite(ob.sprite);
    this.bellyOrbs.clear();
    this.eatAnims.forEach((a) => this._destroySprite(a.sprite));
    this.completeAnims.forEach((a) => this._destroySprite(a.sprite));
    this.popAnims.forEach((a) => this._destroySprite(a.sprite));
    this.eatAnims = [];
    this.completeAnims = [];
    this.popAnims = [];
    this.particles = [];
    this.ripples = [];
    this.bellyBulge = 0;
    this.logoAperture = 0;
    this.bellyChurn = 0;
    this.bellyJiggle = 0;
    this.bellyJiggleVel = 0;
    this.bellyShadowSprite.visible = false;
    this.bellyDomeSprite.visible = false;
    this.blowout.reset();
    this.feedDirector.clear();
    this.dafeiyu.reset();
    this.customFeeder.reset();
  }

  _spawnSparks(x, y, count, color, speedMax = 220) {
    const palette = [color, 0xffffff, 0x34d399, 0xfacc15];
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 60 + Math.random() * speedMax;
      this.particles.push({
        kind: 'spark',
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 40,
        gravity: 320,
        r: 2.2 + Math.random() * 3.2,
        age: 0,
        life: 0.4 + Math.random() * 0.32,
        color: palette[Math.floor(Math.random() * palette.length)],
      });
    }
  }

  applyModelReactions(coreModel, dtSec, queues, landmarks) {
    this.time += dtSec;
    this._lastRawQueues = queues;
    this._lastLandmarks = landmarks;
    this.feedDirector.syncRunning(queues.running);
    const effRunning = this.feedDirector.served(queues.running);
    const effQueues = { running: effRunning, completed: queues.completed };
    const runCount = effRunning.length;

    if (this.mood.eatTimer > 0) this.mood.eatTimer = Math.max(0, this.mood.eatTimer - dtSec);
    if (this.mood.logoEatTimer > 0) this.mood.logoEatTimer = Math.max(0, this.mood.logoEatTimer - dtSec);
    if (this.mood.clenchTimer > 0) {
      this.mood.clenchTimer = Math.max(0, this.mood.clenchTimer - dtSec);
      if (this.mood.clenchTimer === 0 && this.mood.releaseTimer === 0) {
        this.mood.releaseTimer = 0.82;
        this.mood.releaseTotal = 0.82;
      }
    }
    if (this.mood.releaseTimer > 0) this.mood.releaseTimer = Math.max(0, this.mood.releaseTimer - dtSec);
    if (this.mood.mouthBarfTimer > 0) this.mood.mouthBarfTimer = Math.max(0, this.mood.mouthBarfTimer - dtSec);
    if (this.mood.popJoyTimer > 0) this.mood.popJoyTimer = Math.max(0, this.mood.popJoyTimer - dtSec);
    if (this.mood.talkTimer > 0) this.mood.talkTimer = Math.max(0, this.mood.talkTimer - dtSec);

    let targetAperture = 0;
    const wmMax = Math.max(2, this.watermelonMax || 5);
    let targetBulge = runCount <= 0 ? 0 : Math.min(1.0, Math.pow(runCount / wmMax, 0.92));
    const targetChurn = runCount > 0 ? Math.min(1.0, 0.3 + runCount * 0.16) : 0;
    const wmLoad = targetBulge;
    let shakeAmp = 0;

    if (runCount > 0) {
      const bFreq = 2.2 + wmLoad * 4.4;
      coreModel.setParameterValueById('ParamBreath', 0.5 + 0.5 * Math.sin(this.time * bFreq));
      coreModel.addParameterValueById('ParamBodyAngleZ', Math.sin(this.time * (1.7 + wmLoad * 2.2)) * (3 + wmLoad * 6));
      coreModel.addParameterValueById('ParamAngleZ', Math.sin(this.time * (1.7 + wmLoad * 2.2) - 0.5) * (4 + wmLoad * 6));
      coreModel.addParameterValueById('ParamAngleY', wmLoad * 8.5);
      coreModel.addParameterValueById('ParamBodyAngleY', wmLoad * 4.0);

      if (wmLoad >= 0.55) {
        const strain = Math.min(1, (wmLoad - 0.45) / 0.55);
        coreModel.addParameterValueById('Param9', Math.min(1, 0.45 + strain * 0.55));
        coreModel.addParameterValueById('ParamBrowLY', -0.25 - strain * 0.45);
        coreModel.addParameterValueById('ParamBrowRY', -0.25 - strain * 0.45);
        if (runCount >= wmMax) {
          coreModel.setParameterValueById('ParamMouthOpenY', 0.22 + 0.16 * Math.abs(Math.sin(this.time * 4.5)));
          coreModel.setParameterValueById('ParamMouthForm', -0.35);
          shakeAmp = Math.max(shakeAmp, 1.2);
        }
      }
    }

    if (this.mood.eatTimer > 0) {
      const p = 1 - this.mood.eatTimer / this.mood.eatTotal;
      if (p < 0.48) {
        const openEase = easeOutCubic(p / 0.48);
        coreModel.setParameterValueById('ParamMouthOpenY', 1.85 * openEase);
        coreModel.setParameterValueById('ParamMouthForm', 0.55);
        coreModel.addParameterValueById('ParamAngleY', 16 * openEase);
        coreModel.setParameterValueById('ParamEyeLOpen', 1.35);
        coreModel.setParameterValueById('ParamEyeROpen', 1.35);
        coreModel.addParameterValueById('ParamBrowLY', 0.6 * openEase);
        coreModel.addParameterValueById('ParamBrowRY', 0.6 * openEase);
      } else if (p < 0.82) {
        const cp = (p - 0.48) / 0.34;
        const chew = Math.abs(Math.sin(cp * Math.PI * 2));
        coreModel.setParameterValueById('ParamMouthOpenY', 0.15 + chew * 0.72);
        coreModel.setParameterValueById('ParamMouthForm', 0.35);
        coreModel.addParameterValueById('ParamAngleY', 6 - cp * 16);
        coreModel.addParameterValueById('ParamAngleZ', Math.sin(cp * Math.PI * 4) * 7);
        coreModel.setParameterValueById('ParamEyeLSmile', 0.65);
        coreModel.setParameterValueById('ParamEyeRSmile', 0.65);
      } else {
        const gp = (p - 0.82) / 0.18;
        const gulp = Math.sin(gp * Math.PI);
        coreModel.setParameterValueById('ParamMouthOpenY', 0.08);
        coreModel.addParameterValueById('ParamAngleY', -10 * gulp);
        coreModel.addParameterValueById('ParamBodyAngleY', -6 * gulp);
        targetBulge += 0.15 * gulp;
      }
    }

    // 🍑 常规任务「屁股（Claude Logo）硬塞入」Live2D 反应：警觉夹紧 → 生撑惨叫仰头 → 弹性回夹
    if (this.mood.logoEatTimer > 0) {
      const p = 1 - this.mood.logoEatTimer / this.mood.logoEatTotal;
      if (p < 0.28) {
        const u = easeOutCubic(p / 0.28);
        targetAperture = Math.min(targetAperture, -0.72 * u);
        coreModel.setParameterValueById('Param', 0.9 * u);
        coreModel.setParameterValueById('ParamEyeBallY', -0.95 * u);
        coreModel.setParameterValueById('ParamEyeBallX', 0.55 * u);
        coreModel.setParameterValueById('ParamEyeLOpen', 1.45);
        coreModel.setParameterValueById('ParamEyeROpen', 1.45);
        coreModel.setParameterValueById('ParamBrowLY', -0.85 * u);
        coreModel.setParameterValueById('ParamBrowRY', -0.85 * u);
        coreModel.setParameterValueById('Param9', 0.95);
        coreModel.addParameterValueById('ParamAngleY', -10 * u);
        shakeAmp = Math.max(shakeAmp, 2.2 * u);
      } else if (p < 0.62) {
        const u = (p - 0.28) / 0.34;
        const openE = easeOutBack(Math.min(1, u * 1.25));
        targetAperture = -0.72 + (1.44 + 0.72) * Math.min(1.05, openE);
        coreModel.setParameterValueById('Param', -0.92 * Math.min(1, u * 1.4));
        coreModel.setParameterValueById('ParamEyeBallY', 0.72 * Math.min(1, u * 1.6));
        coreModel.setParameterValueById('ParamEyeLOpen', 1.55);
        coreModel.setParameterValueById('ParamEyeROpen', 1.55);
        coreModel.setParameterValueById('ParamBrowLY', -1.0);
        coreModel.setParameterValueById('ParamBrowRY', -1.0);
        coreModel.setParameterValueById('ParamMouthOpenY', 1.52 * Math.min(1, u * 1.5));
        coreModel.setParameterValueById('ParamMouthForm', -0.88);
        coreModel.setParameterValueById('Param9', 1.0);
        coreModel.addParameterValueById('ParamAngleY', 22 * Math.min(1, u * 1.4));
        coreModel.addParameterValueById('ParamBodyAngleY', 10 * Math.min(1, u * 1.4));
        coreModel.addParameterValueById('ParamAngleZ', Math.sin(u * Math.PI * 5) * 9);
        shakeAmp = Math.max(shakeAmp, 6.2);
      } else {
        const u = (p - 0.62) / 0.38;
        const snap = 1 - easeOutCubic(u);
        targetAperture = u < 0.45 ? 1.44 * (1 - u / 0.45) : -0.26 * Math.sin(((u - 0.45) / 0.55) * Math.PI);
        coreModel.setParameterValueById('Param', -0.4 * snap);
        coreModel.setParameterValueById('ParamMouthOpenY', 0.95 * snap);
        coreModel.setParameterValueById('ParamMouthForm', -0.55 * snap);
        coreModel.setParameterValueById('Param10', u < 0.5 ? 0.75 * snap : 0);
        coreModel.setParameterValueById('Param9', 0.9 * snap);
        coreModel.addParameterValueById('ParamAngleY', 14 * snap);
        targetBulge += 0.16 * Math.sin(u * Math.PI);
        shakeAmp = Math.max(shakeAmp, 3.0 * snap);
      }
    }

    // 🤮 倒车模式「嘴巴反胃吐出完成任务」Live2D 反应：前倾干呕蓄力 → 张大嘴吐舌呕噗喷出 → 虚脱松口气
    if (this.mood.mouthBarfTimer > 0) {
      const p = 1 - this.mood.mouthBarfTimer / this.mood.mouthBarfTotal;
      if (p < 0.32) {
        const u = p / 0.32;
        const heave = Math.sin(u * Math.PI * 2.5);
        coreModel.setParameterValueById('ParamEyeLOpen', 0.22);
        coreModel.setParameterValueById('ParamEyeROpen', 0.22);
        coreModel.setParameterValueById('ParamEyeLSmile', 0.85 * u);
        coreModel.setParameterValueById('ParamEyeRSmile', 0.85 * u);
        coreModel.setParameterValueById('ParamBrowLY', -0.92);
        coreModel.setParameterValueById('ParamBrowRY', -0.92);
        coreModel.setParameterValueById('ParamMouthOpenY', 0.15 + Math.abs(heave) * 0.25);
        coreModel.setParameterValueById('ParamMouthForm', -0.9);
        coreModel.setParameterValueById('Param9', 1.0);
        coreModel.addParameterValueById('ParamAngleY', -16 * u + heave * 5);
        coreModel.addParameterValueById('ParamBodyAngleY', -9 * u);
        targetBulge = Math.max(0, targetBulge - 0.14 * u);
        shakeAmp = Math.max(shakeAmp, 4.4 * u);
      } else if (p < 0.68) {
        const u = (p - 0.32) / 0.36;
        const env = Math.sin(Math.min(1, u * 1.15) * Math.PI);
        coreModel.setParameterValueById('ParamMouthOpenY', 1.92 * Math.max(0.35, env));
        coreModel.setParameterValueById('ParamMouthForm', 0.72);
        coreModel.setParameterValueById('Param10', u < 0.78 ? 1.0 * (1 - u * 0.3) : 0);
        coreModel.setParameterValueById('ParamEyeLOpen', 1.42);
        coreModel.setParameterValueById('ParamEyeROpen', 1.42);
        coreModel.setParameterValueById('ParamEyeBallY', -0.35 * env);
        coreModel.setParameterValueById('Param9', 0.95 * (1 - u * 0.4));
        coreModel.addParameterValueById('ParamAngleY', 16 * env);
        coreModel.addParameterValueById('ParamAngleZ', Math.sin(u * Math.PI * 2) * 10);
        shakeAmp = Math.max(shakeAmp, 5.2 * (1 - u));
      } else {
        const u = (p - 0.68) / 0.32;
        const decay = 1 - u;
        coreModel.setParameterValueById('ParamEyeLSmile', 0.85 * decay);
        coreModel.setParameterValueById('ParamEyeRSmile', 0.85 * decay);
        coreModel.setParameterValueById('ParamMouthOpenY', 0.28 * decay);
        coreModel.setParameterValueById('ParamMouthForm', 0.65 * decay);
        coreModel.addParameterValueById('ParamAngleY', -6 * Math.sin(u * Math.PI));
      }
    }

    if (this.mood.clenchTimer > 0) {
      const c = 1 - this.mood.clenchTimer / this.mood.clenchTotal;
      const snap = Math.sin(Math.min(1, c * 1.4) * Math.PI * 0.5);
      targetAperture = -0.78 * snap;
      coreModel.setParameterValueById('Param', 1.0);
      coreModel.setParameterValueById('ParamEyeLOpen', 0.05);
      coreModel.setParameterValueById('ParamEyeROpen', 0.05);
      coreModel.setParameterValueById('ParamEyeLSmile', 1.0);
      coreModel.setParameterValueById('ParamEyeRSmile', 1.0);
      coreModel.setParameterValueById('ParamBrowLY', -0.85);
      coreModel.setParameterValueById('ParamBrowRY', -0.85);
      coreModel.setParameterValueById('ParamMouthOpenY', 0.1);
      coreModel.setParameterValueById('ParamMouthForm', -0.85);
      coreModel.addParameterValueById('ParamAngleY', 15 * snap);
      shakeAmp = Math.max(shakeAmp, 5.0 * snap);
    }

    if (this.mood.releaseTimer > 0) {
      const r = 1 - this.mood.releaseTimer / this.mood.releaseTotal;
      const env = Math.sin(Math.min(1, r * 1.15) * Math.PI);
      const decay = 1 - r;
      let openEnv = 0;
      if (r < 0.14) openEnv = easeOutCubic(r / 0.14);
      else if (r < 0.6) openEnv = 1.0 + Math.sin(((r - 0.14) / 0.46) * Math.PI * 2) * 0.08;
      else {
        const closeU = (r - 0.6) / 0.4;
        openEnv = Math.max(-0.08, 1 - easeInOutQuad(closeU) - Math.sin(closeU * Math.PI) * 0.08);
      }
      targetAperture = openEnv >= 0 ? Math.max(targetAperture, 1.55 * openEnv) : openEnv;
      coreModel.setParameterValueById('Param', -0.88 * Math.max(0, openEnv));
      coreModel.setParameterValueById('ParamEyeLSmile', 0.95 * decay);
      coreModel.setParameterValueById('ParamEyeRSmile', 0.95 * decay);
      coreModel.setParameterValueById('ParamMouthOpenY', 1.25 * env);
      coreModel.setParameterValueById('ParamMouthForm', 1.0);
      coreModel.setParameterValueById('Param10', r < 0.65 ? 0.95 * decay : 0);
      coreModel.addParameterValueById('ParamAngleY', 14 * env);
      coreModel.addParameterValueById('ParamAngleZ', Math.sin(r * Math.PI * 2) * 10 * decay);
      shakeAmp = Math.max(shakeAmp, 5.5 * Math.max(0, 1 - r * 1.6));
    }

    if (this.mood.popJoyTimer > 0) {
      const j = 1 - this.mood.popJoyTimer / this.mood.popJoyTotal;
      const bounce = Math.sin(j * Math.PI);
      coreModel.setParameterValueById('ParamEyeLSmile', 0.85 * bounce);
      coreModel.setParameterValueById('ParamEyeRSmile', 0.85 * bounce);
      coreModel.setParameterValueById('ParamMouthForm', 0.9 * bounce);
      coreModel.addParameterValueById('ParamAngleZ', 12 * bounce);
      coreModel.addParameterValueById('ParamAngleY', -8 * bounce);
    }

    // 蹦骚话时的嘴部吧唧动画 + 贱贱小表情（不干扰正在张嘴吞咽或缩紧吐出）
    if (
      this.mood.talkTimer > 0 &&
      this.mood.eatTimer <= 0 &&
      this.mood.logoEatTimer <= 0 &&
      this.mood.clenchTimer <= 0 &&
      this.mood.releaseTimer <= 0 &&
      this.mood.mouthBarfTimer <= 0
    ) {
      const tp = 1 - this.mood.talkTimer / this.mood.talkTotal;
      const env = Math.sin(tp * Math.PI);
      const flap = Math.abs(Math.sin(this.time * 17)) * 0.72 * env;
      coreModel.setParameterValueById('ParamMouthOpenY', Math.max(flap, coreModel.getParameterValueById('ParamMouthOpenY')));
      coreModel.setParameterValueById('ParamMouthForm', this.mood.talkStyle === 'sweat' ? -0.5 * env : 0.75 * env);
      coreModel.addParameterValueById('ParamAngleZ', Math.sin(tp * Math.PI * 2) * 8);
      if (this.mood.talkStyle === 'tongue') {
        coreModel.setParameterValueById('Param10', tp < 0.75 ? 0.85 * env : 0);
        coreModel.setParameterValueById('ParamEyeLSmile', 0.75 * env);
        coreModel.setParameterValueById('ParamEyeRSmile', 0.75 * env);
      } else if (this.mood.talkStyle === 'sweat') {
        coreModel.addParameterValueById('Param9', 0.85 * env);
        coreModel.addParameterValueById('ParamBrowLY', -0.45 * env);
        coreModel.addParameterValueById('ParamBrowRY', -0.45 * env);
      } else {
        coreModel.setParameterValueById('ParamEyeLSmile', 0.65 * env);
        coreModel.setParameterValueById('ParamEyeRSmile', 0.65 * env);
      }
    }

    if (this.eatAnims.length > 0 && landmarks.bounds.width > 0) {
      const latest = this.eatAnims[this.eatAnims.length - 1];
      const dx = (latest.sprite.x - landmarks.head.x) / (landmarks.bounds.width * 0.6);
      const dy = (landmarks.head.y - latest.sprite.y) / (landmarks.bounds.height * 0.5);
      coreModel.setParameterValueById('ParamEyeBallX', Math.max(-1, Math.min(1, dx)));
      coreModel.setParameterValueById('ParamEyeBallY', Math.max(-1, Math.min(1, dy)));
    }

    if (this.dafeiyu && !this.blowout.active) {
      this.dafeiyu.applyModelReactions(coreModel, dtSec);
      if (typeof this.dafeiyu.logoApertureOverride === 'number') {
        targetAperture = this.dafeiyu.logoApertureOverride;
      }
    }
    if (this.dafeilong && !this.blowout.active) {
      this.dafeilong.applyModelReactions(coreModel, dtSec);
      if (typeof this.dafeilong.logoApertureOverride === 'number') {
        targetAperture = this.dafeilong.logoApertureOverride;
      }
    }
    if (this.buttonDragon && !this.blowout.active) {
      this.buttonDragon.react(coreModel);
      if (typeof this.buttonDragon.logoApertureOverride === 'number') {
        targetAperture = this.buttonDragon.logoApertureOverride;
      }
    }
    if (this.customFeeder && !this.blowout.active) {
      this.customFeeder.applyModelReactions(coreModel, dtSec);
      if (typeof this.customFeeder.logoApertureOverride === 'number') {
        targetAperture = this.customFeeder.logoApertureOverride;
      }
    }

    // 💥 过载炸肛四幕剧覆盖（蓄压阿黑颜 → 瞬间喷发 → 鞠躬道歉屁股倒吸 → 事后创可贴）
    const bo = this.blowout.applyModelReactions(
      coreModel,
      dtSec,
      effQueues,
      landmarks,
      this.app.renderer.screen.width,
      this.app.renderer.screen.height
    );
    this.growthVisuals.applyModelReactions(coreModel, dtSec, { blowoutActive: Boolean(this.blowout.active) });
    if (bo.override) {
      targetAperture = bo.targetAperture;
      targetBulge = bo.targetBulge;
      shakeAmp = Math.max(shakeAmp, bo.shakeAmp);
      if (bo.jiggleImpulse) this.bellyJiggleVel += bo.jiggleImpulse;
    }

    const apRate =
      bo.override ||
      this.mood.clenchTimer > 0 ||
      this.mood.releaseTimer > 0 ||
      this.mood.logoEatTimer > 0 ||
      typeof this.dafeiyu?.logoApertureOverride === 'number' ||
      typeof this.dafeilong?.logoApertureOverride === 'number' ||
      typeof this.buttonDragon?.logoApertureOverride === 'number' ||
      typeof this.customFeeder?.logoApertureOverride === 'number'
        ? 30
        : 9;
    const bulgeRate = bo.override ? 12 : 2.6;
    this.logoAperture += (targetAperture - this.logoAperture) * Math.min(1, dtSec * apRate);
    this.bellyBulge += (targetBulge - this.bellyBulge) * Math.min(1, dtSec * bulgeRate);
    this.bellyChurn += (targetChurn - this.bellyChurn) * Math.min(1, dtSec * 4.5);

    if (shakeAmp > 0.1) {
      this.shakeOffset.x = (Math.random() - 0.5) * shakeAmp * 2;
      this.shakeOffset.y = (Math.random() - 0.5) * shakeAmp * 2;
    } else {
      this.shakeOffset.x *= 0.78;
      this.shakeOffset.y *= 0.78;
    }
    if (this.dafeiyu) {
      this.shakeOffset.x += this.dafeiyu.darioKick.x;
      this.shakeOffset.y += this.dafeiyu.darioKick.y;
    }
    if (this.dafeilong) {
      this.shakeOffset.x += this.dafeilong.darioKick.x;
      this.shakeOffset.y += this.dafeilong.darioKick.y;
    }
    if (this.customFeeder) {
      this.shakeOffset.x += this.customFeeder.darioKick.x;
      this.shakeOffset.y += this.customFeeder.darioKick.y;
    }
    if (this.growthVisuals) {
      this.shakeOffset.x += this.growthVisuals.shakeOffset.x;
      this.shakeOffset.y += this.growthVisuals.shakeOffset.y;
    }
    this.lastHeadAngleX = coreModel.getParameterValueById('ParamAngleX') || 0;
    this.lastHeadAngleY = coreModel.getParameterValueById('ParamAngleY') || 0;
  }

  render(dtSec, queues, landmarks) {
    this.fxGfx.clear();
    this.topGfx.clear();

    this.skinManager.update(dtSec, landmarks, {
      bellyJiggle: this.bellyJiggle,
      headAngleX: this.lastHeadAngleX,
      headAngleY: this.lastHeadAngleY,
    });
    this.growthVisuals.update(dtSec, landmarks, { skinManager: this.skinManager });
    const effRunRender = this.feedDirector.served(queues.running);
    this._renderBellyDigestion(dtSec, effRunRender, landmarks);
    this._renderSideCompletedDock(dtSec, queues.completed, landmarks);
    // 大肥龙抽屁股期间由专属 3D 深黑空心洞口接管渲染，避免叠画绿光盖住黑洞
    if (!(this.dafeilong?.active && this.dafeilong.targetPort === 'logo' && !this.blowout.active)) {
      this._renderLogoPortalGlow(landmarks);
    }
    this._updateEatAnims(dtSec, landmarks);
    this._updateCompleteAnims(dtSec, queues, landmarks);
    this._updatePopAnims(dtSec, landmarks);
    this._renderParticlesAndRipples(dtSec);
    this.blowout.render(dtSec, landmarks);
    const wasDafeiyuActive = this.dafeiyu.active;
    this.dafeiyu.update(dtSec, landmarks, this.blowout.active, this.app.renderer.screen.width);
    if (wasDafeiyuActive && !this.dafeiyu.active) {
      this.feedDirector.onVisitorIdle();
    }
    const wasDafeilongActive = this.dafeilong.active;
    this.dafeilong.update(dtSec, landmarks, this.blowout.active, this.app.renderer.screen.width);
    if (wasDafeilongActive && !this.dafeilong.active) {
      this.feedDirector.onVisitorIdle();
    }
    if (this.buttonDragon?.active) {
      this.buttonDragon.frame(performance.now());
    }
    this.customFeeder.update(dtSec, landmarks, this.blowout.active, this.app.renderer.screen.width);
    this.feedDirector.pump();
  }

  /** 返回当前窗口内可交互的矩形列表（达里奥本体 + 右侧已完成胶囊），供 macOS 透明点击穿透使用 */
  getInteractiveHitRects(landmarks) {
    const b = landmarks.bounds;
    const rects = [
      {
        x: Math.max(0, b.x - 6),
        y: Math.max(0, b.y - 6),
        w: Math.max(120, b.width + 12),
        h: Math.max(120, b.height + 12),
      },
    ];
    for (const entry of this.dockSprites.values()) {
      const sp = entry.sprite;
      if (!sp.visible) continue;
      rects.push({
        x: sp.x - sp.width * 0.52,
        y: sp.y - sp.height * 0.55,
        w: sp.width * 1.04,
        h: sp.height * 1.1,
      });
    }
    return rects;
  }

  _renderBellyDigestion(dtSec, runningTasks, landmarks) {
    this.bellyRimGfx.clear();
    this.bellyHighlightGfx.clear();

    const activeIds = new Set(runningTasks.map((t) => t.id));
    for (const [id, ob] of this.bellyOrbs.entries()) {
      if (!activeIds.has(id)) {
        this._destroySprite(ob.sprite);
        this.bellyOrbs.delete(id);
      }
    }

    const springK = 140;
    const damp = 8.5;
    this.bellyJiggleVel += (-springK * this.bellyJiggle - damp * this.bellyJiggleVel) * dtSec;
    this.bellyJiggle += this.bellyJiggleVel * dtSec;

    const wm = Math.min(1, Math.max(0, this.bellyBulge));
    if (runningTasks.length === 0 && wm < 0.02) {
      this.bellyShadowSprite.visible = false;
      this.bellyDomeSprite.visible = false;
      return;
    }

    const baseRx = landmarks.belly.baseRx || landmarks.belly.rx;
    const baseRy = landmarks.belly.baseRy || landmarks.belly.ry;
    const isMaxWatermelon = runningTasks.length >= Math.max(2, this.watermelonMax || 5);
    const pulse = 0.5 + 0.5 * Math.sin(this.time * (isMaxWatermelon ? 6.5 : 3.4));
    const breathLift = Math.sin(this.time * (2.4 + wm * 3.8)) * (1.5 + wm * 2.6);

    const topSafeY = landmarks.mouth.y + Math.max(14, landmarks.mouth.radius * 0.92);
    const bottomSafeY = landmarks.logo.y - landmarks.logo.radius * 1.02;
    const availH = Math.max(baseRy * 1.25, bottomSafeY - topSafeY);

    const jiggleX = 1 + this.bellyJiggle * 0.14;
    const jiggleY = 1 - this.bellyJiggle * 0.14;
    const domeRx = baseRx * (0.86 + wm * 0.24) * jiggleX;
    const maxDomeRy = Math.min(availH * 0.54, baseRx * 0.88);
    const minDomeRy = Math.min(baseRy * 0.56, maxDomeRy * 0.52);
    const domeRy = (minDomeRy + (maxDomeRy - minDomeRy) * Math.pow(wm, 0.88)) * jiggleY;

    const idealBy = topSafeY + domeRy * 0.92 + wm * Math.max(0, availH - domeRy * 1.84) * 0.48;
    const bx = landmarks.belly.x;
    const by = Math.min(bottomSafeY - domeRy * 0.86, Math.max(topSafeY + domeRy * 0.86, idealBy)) + breathLift * 0.35;

    this.bellyShadowSprite.visible = wm > 0.04;
    this.bellyShadowSprite.position.set(bx + 2, by + domeRy * 0.34 + wm * 6);
    this.bellyShadowSprite.width = domeRx * 2.12;
    this.bellyShadowSprite.height = domeRy * 1.56;
    this.bellyShadowSprite.alpha = Math.min(0.92, wm * 1.15);

    this.bellyDomeSprite.visible = wm > 0.03;
    this.bellyDomeSprite.position.set(bx, by);
    this.bellyDomeSprite.width = domeRx * 2.22;
    this.bellyDomeSprite.height = domeRy * 2.22;
    this.bellyDomeSprite.alpha = Math.min(0.98, Math.pow(wm, 0.5) * 1.05);

    const rg = this.bellyRimGfx;
    rg.beginFill(isMaxWatermelon ? 0xfb923c : 0xffedd5, 0.08 + wm * 0.12 + pulse * 0.05);
    rg.drawEllipse(bx, by, domeRx * 0.86, domeRy * 0.82);
    rg.endFill();

    if (runningTasks.length > 0 && Math.random() < 0.07 * Math.min(3, runningTasks.length)) {
      this.particles.push({
        kind: 'bubble',
        x: bx + (Math.random() - 0.5) * domeRx * 0.95,
        y: by + domeRy * 0.28,
        vx: (Math.random() - 0.5) * 12,
        vy: -22 - Math.random() * 20,
        gravity: -8,
        r: 2 + Math.random() * 2.6,
        age: 0,
        life: 0.7 + Math.random() * 0.4,
        color: 0xffffff,
      });
    }

    const n = runningTasks.length;
    runningTasks.forEach((task, idx) => {
      const stillEntering = this.eatAnims.some((a) => a.task.id === task.id && a.t < 0.78);
      const children = activeHelpersCount(task);
      const badgeKey = children > 9 ? '9+' : children;
      let ob = this.bellyOrbs.get(task.id);
      if (!ob) {
        const sp = new PIXI.Sprite(this.getBellyOrbTexture(task));
        sp.anchor.set(0.5);
        sp.position.set(bx, by);
        sp.scale.set(0.15);
        this.bellyOrbLayer.addChild(sp);
        ob = {
          sprite: sp,
          phase: idx * 2.1 + Math.random() * 1.5,
          speed: 0.95 + (idx % 3) * 0.32,
          badgeKey,
        };
        this.bellyOrbs.set(task.id, ob);
      } else if (ob.badgeKey !== badgeKey) {
        if (children > (typeof ob.badgeKey === 'number' ? ob.badgeKey : 9)) {
          this.bellyJiggleVel += 1.4;
        }
        ob.badgeKey = badgeKey;
        ob.sprite.texture = this.getBellyOrbTexture(task);
      }

      if (stillEntering || this.blowout.isHidingBellyOrbs()) {
        ob.sprite.alpha = 0;
        ob.sprite.position.set(bx, by);
        return;
      }

      const ang = this.time * ob.speed + (idx * Math.PI * 2) / Math.max(1, n) + ob.phase * 0.2;
      const spread = n === 1 ? 0.18 : Math.min(0.64, 0.36 + n * 0.055);
      const u = Math.cos(ang) * spread;
      const v = Math.sin(ang * 1.2) * spread * 0.82;
      const zDepth = Math.sqrt(Math.max(0.15, 1 - u * u - v * v));

      const tx = bx + u * domeRx * 0.92;
      const ty = by + v * domeRy * 0.85;
      ob.sprite.x += (tx - ob.sprite.x) * Math.min(1, dtSec * 8);
      ob.sprite.y += (ty - ob.sprite.y) * Math.min(1, dtSec * 8);

      const baseScale = n <= 2 ? 0.94 : Math.max(0.68, 0.98 - n * 0.05);
      const perspScale = baseScale * (0.78 + zDepth * 0.32);
      const s = ob.sprite.scale.x + (perspScale - ob.sprite.scale.x) * Math.min(1, dtSec * 8);
      const squish = 1 + Math.sin(this.time * 4.2 + ob.phase) * 0.05;
      ob.sprite.scale.set(s * squish, s / squish);
      ob.sprite.alpha = Math.min(0.65 + zDepth * 0.32, ob.sprite.alpha + dtSec * 4);
    });

    const hg = this.bellyHighlightGfx;
    if (wm > 0.16) {
      hg.beginFill(0xffffff, 0.14 + wm * 0.22 + (isMaxWatermelon ? pulse * 0.08 : 0));
      hg.drawEllipse(bx - domeRx * 0.22, by - domeRy * 0.3, domeRx * 0.32, domeRy * 0.16);
      hg.endFill();
    }
    if (isMaxWatermelon) {
      hg.beginFill(0xfb923c, 0.08 + pulse * 0.08);
      hg.drawEllipse(bx, by, domeRx * 0.85, domeRy * 0.82);
      hg.endFill();
    }
  }

  _renderSideCompletedDock(dtSec, completedTasks, landmarks) {
    const activeIds = new Set(completedTasks.map((t) => t.id));
    for (const [id, entry] of this.dockSprites.entries()) {
      if (!activeIds.has(id)) {
        this._destroySprite(entry.sprite);
        this.dockSprites.delete(id);
      }
    }

    const w = this.app.renderer.screen.width;
    const baseX = Math.min(w - 108, landmarks.bounds.x + landmarks.bounds.width + 84);
    const baseY = landmarks.logo.y - Math.min(54, (completedTasks.length - 1) * 18);
    let headSprite = null;

    completedTasks.forEach((task, idx) => {
      const isHead = idx === 0;
      const stillFlying = this.completeAnims.some((a) => a.task.id === task.id);
      let entry = this.dockSprites.get(task.id);
      if (!entry) {
        const sp = new PIXI.Sprite(this.getTaskPillTexture(task, 'completed', isHead));
        sp.anchor.set(0.5);
        sp.position.set(landmarks.logo.x, landmarks.logo.y);
        sp.interactive = true;
        sp.buttonMode = true;
        sp.on('pointerover', () => {
          if (this.onCursorChange) this.onCursorChange('pointer');
        });
        sp.on('pointerout', () => {
          if (this.onCursorChange) this.onCursorChange('default');
        });
        sp.on('pointerdown', (ev) => {
          ev.stopPropagation();
          if (this.onCursorChange) this.onCursorChange('default');
          if (this.onClickCompletedTask) this.onClickCompletedTask(task.id);
        });
        this.spriteLayer.addChild(sp);
        entry = { sprite: sp, task, isHead };
        this.dockSprites.set(task.id, entry);
      } else if (entry.isHead !== isHead) {
        entry.isHead = isHead;
        entry.sprite.texture = this.getTaskPillTexture(task, 'completed', isHead);
      }

      const sp = entry.sprite;
      if (stillFlying) {
        sp.visible = false;
        return;
      }
      sp.visible = true;
      if (isHead) headSprite = sp;

      const bob = Math.sin(this.time * 3 + idx * 0.9) * 3;
      const tx = Math.min(w - sp.width * 0.52 - 6, baseX + (isHead ? -4 : 0));
      const ty = baseY + idx * 38 + bob;
      sp.x += (tx - sp.x) * Math.min(1, dtSec * 10);
      sp.y += (ty - sp.y) * Math.min(1, dtSec * 10);
      sp.scale.set(isHead ? 1.02 + Math.sin(this.time * 5) * 0.02 : 0.92);
      sp.alpha = isHead ? 1 : 0.86;

      if (isHead) {
        const g = this.fxGfx;
        g.lineStyle(1.4, 0x34d399, 0.35 + 0.25 * Math.sin(this.time * 5));
        g.moveTo(landmarks.logo.x + landmarks.logo.radius * 0.78, landmarks.logo.y);
        g.quadraticCurveTo(
          (landmarks.logo.x + sp.x) * 0.5,
          landmarks.logo.y - 18,
          sp.x - sp.width * 0.44,
          sp.y
        );
      }
    });

    // 在队首已完成胶囊正上方显示轻提示标签「点击胶囊或按 ⌘⇧J 直达会话」，让功能一目了然！
    if (headSprite) {
      if (!this.dockHintSprite) {
        this.dockHintSprite = new PIXI.Sprite(this.getDockHintTexture());
        this.dockHintSprite.anchor.set(0.5);
        this.spriteLayer.addChild(this.dockHintSprite);
      }
      this.dockHintSprite.visible = !this.isVisitorActive();
      const hx = Math.min(w - this.dockHintSprite.width * 0.5 - 6, headSprite.x);
      const hy = Math.max(16, headSprite.y - 26);
      this.dockHintSprite.position.set(hx, hy);
      this.dockHintSprite.alpha = 0.88 + Math.sin(this.time * 3.2) * 0.12;
    } else if (this.dockHintSprite) {
      this.dockHintSprite.visible = false;
    }
  }

  _renderLogoPortalGlow(landmarks) {
    const g = this.fxGfx;
    const cx = landmarks.logo.x;
    const cy = landmarks.logo.y;
    const r = landmarks.logo.radius;
    if (r <= 2) return;

    if (this.logoAperture < -0.08) {
      const mag = Math.min(1, Math.abs(this.logoAperture));
      g.beginFill(0xf97316, 0.32 * mag);
      g.drawCircle(cx, cy, r * (0.72 - mag * 0.25));
      g.endFill();
      g.beginFill(0xffffff, 0.9 * mag);
      g.drawCircle(cx, cy, Math.max(5, r * 0.24 * (1.2 - mag * 0.5)));
      g.endFill();
      g.lineStyle(2, 0xfef08a, 0.75 * mag);
      for (let k = 0; k < 12; k++) {
        const a = (k * Math.PI * 2) / 12 + this.time * 4;
        g.moveTo(cx + Math.cos(a) * r * (0.85 - mag * 0.35), cy + Math.sin(a) * r * (0.85 - mag * 0.35));
        g.lineTo(cx + Math.cos(a) * r * 0.22, cy + Math.sin(a) * r * 0.22);
      }
    } else if (this.logoAperture > 0.12) {
      const open = Math.min(1.65, this.logoAperture);
      const holeR = r * (0.48 * open);

      g.beginFill(0x34d399, Math.min(0.36, 0.26 * open));
      g.drawCircle(cx, cy, holeR * 1.48);
      g.endFill();

      g.beginFill(0xf97316, Math.min(0.82, 0.65 * open));
      g.drawCircle(cx, cy, holeR * 1.12);
      g.endFill();

      g.beginFill(0x1f0b06, Math.min(0.92, 0.85 * open));
      g.drawCircle(cx, cy, holeR * 0.92);
      g.endFill();

      g.beginFill(0x10b981, Math.min(0.78, 0.58 * open));
      g.drawCircle(cx, cy, holeR * 0.64);
      g.endFill();

      g.beginFill(0xecfdf5, Math.min(0.95, 0.78 * open));
      g.drawCircle(cx, cy, holeR * 0.36);
      g.endFill();

      const spin = -this.time * 3.8;
      g.lineStyle(Math.max(1.8, holeR * 0.055), 0x6ee7b7, Math.min(0.9, 0.7 * open));
      for (let k = 0; k < 12; k++) {
        const a = spin + (k * Math.PI * 2) / 12;
        g.moveTo(cx + Math.cos(a) * holeR * 0.28, cy + Math.sin(a) * holeR * 0.28);
        g.lineTo(cx + Math.cos(a) * holeR * 1.32, cy + Math.sin(a) * holeR * 1.32);
      }

      g.lineStyle(2.2, 0xffffff, Math.min(0.85, 0.65 * open));
      g.drawCircle(cx, cy, holeR * 0.96);
    }
  }

  _updateEatAnims(dtSec, landmarks) {
    for (let i = this.eatAnims.length - 1; i >= 0; i--) {
      const a = this.eatAnims[i];
      a.t += dtSec / a.duration;
      if (a.t >= 1) {
        this._destroySprite(a.sprite);
        this.eatAnims.splice(i, 1);
        continue;
      }
      const color = hexToNum(a.task.visual?.hex);

      // 🍑 常规任务「从屁股（Claude Logo）硬塞入」四段动画
      if (a.entryPort === 'logo') {
        const lx = landmarks.logo.x;
        const ly = landmarks.logo.y;
        if (a.t < 0.28) {
          const u = easeInOutQuad(a.t / 0.28);
          if (!a.peelFired && u > 0.55) {
            a.peelFired = true;
            this.blowout.triggerBandaidPeel(0.76);
          }
          const ctrlX = (a.sx + lx) * 0.5 + 16;
          const ctrlY = Math.max(a.sy, ly) + 28;
          const inv = 1 - u;
          const x = inv * inv * a.sx + 2 * inv * u * ctrlX + u * u * (lx + 18);
          const y = inv * inv * a.sy + 2 * inv * u * ctrlY + u * u * (ly + 4);
          a.sprite.position.set(x, y);
          a.sprite.scale.set(1.0);
          a.sprite.rotation = -0.14 * u;
          a.sprite.alpha = 1;
        } else if (a.t < 0.62) {
          const u = (a.t - 0.28) / 0.34;
          if (!a.jamBurstDone) {
            a.jamBurstDone = true;
            this.hooks.onSfx?.('logo_stuff');
            this.blowout.triggerBandaidPeel(0.62);
            this._spawnSparks(lx, ly, 14, color, 175);
            this.ripples.push({
              x: lx,
              y: ly,
              r: 10,
              targetR: landmarks.logo.radius * 1.9,
              alpha: 0.92,
              color,
              width: 3.6,
              inward: false,
            });
          }
          const vibX = Math.sin(a.t * 82) * 3.4 * (1 - u * 0.35);
          const vibY = Math.cos(a.t * 68) * 2.2;
          const pushIn = easeInOutQuad(u);
          a.sprite.position.set(lx + 18 * (1 - pushIn) + vibX, ly + 4 * (1 - pushIn) + vibY);
          const shrink = 1 - pushIn * 0.68;
          a.sprite.scale.set(shrink * 0.86, shrink * 1.14);
          a.sprite.rotation = Math.sin(a.t * 48) * 0.08;
          a.sprite.alpha = 1 - Math.max(0, (u - 0.72) / 0.28);
        } else {
          if (!a.swallowBurstDone) {
            a.swallowBurstDone = true;
            this._spawnSparks(lx, ly, 12, 0xf97316, 140);
            this.blowout.snapBackBandaid();
          }
          a.sprite.alpha = 0;
          const u = easeInOutQuad((a.t - 0.62) / 0.38);
          const gx = lx + (landmarks.belly.x - lx) * u;
          const gy = ly + (landmarks.belly.y - ly) * u;
          const rad = 11 + Math.sin(u * Math.PI) * 4.5;
          this.topGfx.beginFill(color, 0.9 * (1 - u * 0.25));
          this.topGfx.drawCircle(gx, gy, rad);
          this.topGfx.endFill();
          if (u > 0.84 && !a.bellySplashDone) {
            a.bellySplashDone = true;
            this.bellyJiggleVel += 7.8;
            this.ripples.push({
              x: landmarks.belly.x,
              y: landmarks.belly.y,
              r: 8,
              targetR: landmarks.belly.rx * 0.88,
              alpha: 0.78,
              color,
              width: 2.5,
              inward: false,
            });
          }
        }
        continue;
      }

      if (a.t < 0.52) {
        const u = easeInOutQuad(a.t / 0.52);
        const ctrlX = (a.sx + landmarks.mouth.x) * 0.5;
        const ctrlY = Math.min(a.sy, landmarks.mouth.y) - 45;
        const inv = 1 - u;
        const x = inv * inv * a.sx + 2 * inv * u * ctrlX + u * u * landmarks.mouth.x;
        const y = inv * inv * a.sy + 2 * inv * u * ctrlY + u * u * landmarks.mouth.y;
        a.sprite.position.set(x, y);
        const shrink = u < 0.65 ? 1 : 1 - ((u - 0.65) / 0.35) * 0.72;
        a.sprite.scale.set(shrink);
        a.sprite.alpha = 1;
      } else {
        if (!a.swallowBurstDone) {
          a.swallowBurstDone = true;
          this._spawnSparks(landmarks.mouth.x, landmarks.mouth.y, 10, color, 110);
        }
        a.sprite.alpha = 0;
        const u = easeInOutQuad((a.t - 0.52) / 0.48);
        const gx = landmarks.mouth.x + (landmarks.belly.x - landmarks.mouth.x) * u;
        const gy = landmarks.mouth.y + (landmarks.belly.y - landmarks.mouth.y) * u;
        const rad = 10 + Math.sin(u * Math.PI) * 4;
        this.topGfx.beginFill(color, 0.85 * (1 - u * 0.3));
        this.topGfx.drawCircle(gx, gy, rad);
        this.topGfx.endFill();
        if (u > 0.86 && !a.bellySplashDone) {
          a.bellySplashDone = true;
          this.bellyJiggleVel += 6.2;
          this.ripples.push({
            x: landmarks.belly.x,
            y: landmarks.belly.y,
            r: 8,
            targetR: landmarks.belly.rx * 0.82,
            alpha: 0.7,
            color,
            width: 2.2,
            inward: false,
          });
        }
      }
    }
  }

  _updateCompleteAnims(dtSec, queues, landmarks) {
    for (let i = this.completeAnims.length - 1; i >= 0; i--) {
      const a = this.completeAnims[i];
      a.t += dtSec;
      if (a.t >= a.duration) {
        this._destroySprite(a.sprite);
        this.completeAnims.splice(i, 1);
        continue;
      }

      // 🤮 倒车模式「从嘴巴反胃吐出完成任务」动画
      if (a.exitPort === 'mouth') {
        const mx = landmarks.mouth.x;
        const my = landmarks.mouth.y;
        if (a.t < a.clenchTime) {
          const u = easeInOutQuad(a.t / a.clenchTime);
          const gx = a.startX + (mx - a.startX) * u;
          const gy = a.startY + (my - a.startY) * u;
          this.topGfx.beginFill(0x34d399, 0.92);
          this.topGfx.drawCircle(gx, gy, 11 * (0.85 + Math.sin(u * Math.PI) * 0.35));
          this.topGfx.endFill();
          a.sprite.alpha = 0;
          continue;
        }
        if (!a.popped) {
          a.popped = true;
          this.bellyJiggleVel -= 8.0;
          this.hooks.onSfx?.('mouth_barf');
          this.ripples.push({
            x: mx,
            y: my,
            r: 8,
            targetR: 72,
            alpha: 0.96,
            color: 0x34d399,
            width: 3.6,
            inward: false,
          });
          this._spawnSparks(mx, my, 18, 0x34d399, 210);
        }
        const u = Math.min(1, (a.t - a.clenchTime) / (a.duration - a.clenchTime));
        const idx = Math.max(0, queues.completed.findIndex((t) => t.id === a.task.id));
        const destX = Math.min(this.app.renderer.screen.width - 94, landmarks.bounds.x + landmarks.bounds.width + 78);
        const destY = landmarks.logo.y - Math.min(54, (queues.completed.length - 1) * 18) + idx * 38;
        if (u < 0.24) {
          const em = easeOutBack(u / 0.24);
          a.sprite.position.set(mx + 22 * (u / 0.24), my - 10 * (u / 0.24));
          a.sprite.scale.set(0.16 + 0.96 * em);
          a.sprite.alpha = Math.min(1, (u / 0.24) * 2.4);
        } else {
          const flyU = (u - 0.24) / 0.76;
          const e = easeOutBack(Math.min(1, flyU));
          const sx = mx + 22;
          const sy = my - 10;
          a.sprite.position.set(
            sx + (destX - sx) * e,
            sy + (destY - sy) * e - Math.sin(flyU * Math.PI) * 58
          );
          a.sprite.scale.set(1.08 - 0.06 * flyU);
          a.sprite.alpha = 1;
        }
        continue;
      }

      if (a.t < a.clenchTime) {
        const u = easeInOutQuad(a.t / a.clenchTime);
        const gx = a.startX + (landmarks.logo.x - a.startX) * u;
        const gy = a.startY + (landmarks.logo.y - a.startY) * u;
        this.topGfx.beginFill(0x34d399, 0.88);
        this.topGfx.drawCircle(gx, gy, 10 * (1 - u * 0.35));
        this.topGfx.endFill();
        a.sprite.alpha = 0;
        continue;
      }
      if (!a.popped) {
        a.popped = true;
        this.bellyJiggleVel -= 7.0;
        this.ripples.push({
          x: landmarks.logo.x,
          y: landmarks.logo.y,
          r: landmarks.logo.radius * 0.15,
          targetR: landmarks.logo.radius * 2.1,
          alpha: 0.95,
          color: 0x34d399,
          width: 4,
          inward: false,
        });
        this._spawnSparks(landmarks.logo.x, landmarks.logo.y, 16, hexToNum(a.task.visual?.hex), 220);
      }

      const u = Math.min(1, (a.t - a.clenchTime) / (a.duration - a.clenchTime));
      const idx = Math.max(0, queues.completed.findIndex((t) => t.id === a.task.id));
      const destX = Math.min(this.app.renderer.screen.width - 94, landmarks.bounds.x + landmarks.bounds.width + 78);
      const destY = landmarks.logo.y - Math.min(54, (queues.completed.length - 1) * 18) + idx * 38;

      if (u < 0.26) {
        const emerge = easeOutBack(u / 0.26);
        a.sprite.position.set(
          landmarks.logo.x + (destX - landmarks.logo.x) * 0.08 * (u / 0.26),
          landmarks.logo.y - 6 * (u / 0.26)
        );
        a.sprite.scale.set(0.14 + 0.94 * emerge);
        a.sprite.alpha = Math.min(1, (u / 0.26) * 2.2);
      } else {
        const flyU = (u - 0.26) / 0.74;
        const e = easeOutBack(Math.min(1, flyU));
        const sx = landmarks.logo.x + (destX - landmarks.logo.x) * 0.08;
        const sy = landmarks.logo.y - 6;
        a.sprite.position.set(
          sx + (destX - sx) * e,
          sy + (destY - sy) * e - Math.sin(flyU * Math.PI) * 52
        );
        a.sprite.scale.set(1.08 - 0.06 * flyU);
        a.sprite.alpha = 1;
      }
    }
  }

  _updatePopAnims(dtSec) {
    for (let i = this.popAnims.length - 1; i >= 0; i--) {
      const a = this.popAnims[i];
      a.t += dtSec / a.duration;
      if (a.t >= 1) {
        this._destroySprite(a.sprite);
        this.popAnims.splice(i, 1);
        continue;
      }
      const u = easeOutCubic(a.t);
      const x = a.sx + (a.tx - a.sx) * u;
      const y = a.sy + (a.ty - a.sy) * u - Math.sin(u * Math.PI) * 35;
      this.topGfx.lineStyle(3.5 * (1 - u), hexToNum(a.task.visual?.hex), (1 - u) * 0.75);
      this.topGfx.moveTo(a.sx + (x - a.sx) * 0.35, a.sy + (y - a.sy) * 0.35);
      this.topGfx.lineTo(x, y);
      a.sprite.position.set(x, y);
      a.sprite.scale.set(1 + u * 0.38);
      a.sprite.alpha = a.t > 0.65 ? Math.max(0, (1 - a.t) / 0.35) : 1;
    }
  }

  _renderParticlesAndRipples(dtSec) {
    const g = this.topGfx;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dtSec;
      if (p.age >= p.life) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy += p.gravity * dtSec;
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      const alpha = 1 - p.age / p.life;
      if (p.kind === 'bubble') {
        g.lineStyle(1.3, p.color, alpha * 0.72);
        g.drawCircle(p.x, p.y, p.r);
      } else {
        g.beginFill(p.color, alpha);
        g.drawCircle(p.x, p.y, p.r * (0.35 + 0.65 * alpha));
        g.endFill();
      }
    }
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const sw = this.ripples[i];
      sw.r += (sw.targetR - sw.r) * Math.min(1, dtSec * 10);
      sw.alpha -= dtSec * 2.3;
      if (sw.alpha <= 0.02) {
        this.ripples.splice(i, 1);
        continue;
      }
      g.lineStyle(sw.width, sw.color, sw.alpha);
      g.drawCircle(sw.x, sw.y, Math.max(2, sw.r));
    }
  }
}
