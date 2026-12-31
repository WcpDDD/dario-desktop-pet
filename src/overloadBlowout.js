import * as PIXI from 'pixi.js';
import {
  getGrowthTier,
  resolveBandaidStyle,
  resolveBlowoutDebrisSpecs,
} from './growthCatalog.js';

/**
 * 💥 达里奥「过载炸肛 → 喷发 → 道歉倒吸 → 事后创可贴」四幕剧导演引擎
 *
 * 当运行中并发任务数达到过载阈值（默认 >= 6）时自动触发（带 12s 防连炸冷却），
 * 或通过压力测试按钮随时触发。完全不破坏真实的运行中任务队列！
 *
 * 4 幕节奏：
 * 1. charge    (0.00s - 1.15s): 西瓜肚超限充血颤抖 + 蒸汽冒烟 + Live2D 翻白眼吐舌阿黑颜 + 脸红
 * 2. erupt     (1.15s - 2.35s): 屁股 Claude Logo 撑开 1.92x 瞬间泄压炸肛 + 圣诞帽掀飞 + 任务球与 429/OOM 碎片喷满屏幕
 * 3. vacuum    (2.35s - 5.65s): 瞬间清醒鞠躬道歉 + 戴森级屁股旋涡引力倒吸，逐个把散落任务球吸回屁股、肚子重新鼓起
 * 4. aftermath (5.65s+):        屁股斜贴十字创可贴 + 淡淡过热青烟，直到运行任务降回阈值以下才脱落
 */

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}
function easeInCubic(t) {
  return t * t * t;
}
function easeInOutQuad(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

export class OverloadBlowoutDirector {
  constructor(parentContainer, { getOrbTexture, onQuip, onSfx, onLaunchHat, onBlowoutPhase, onBlowoutSurvived } = {}) {
    this.getOrbTexture = getOrbTexture;
    this.onQuip = onQuip;
    this.onSfx = onSfx;
    this.onLaunchHat = onLaunchHat;
    this.onBlowoutPhase = onBlowoutPhase;
    this.onBlowoutSurvived = onBlowoutSurvived;

    this.enabled = true;
    this.threshold = 6;
    this.cooldownSec = 14;
    this.bandaidEnabled = true;
    this.growthLevel = 1;
    this.bandaidTexCache = new Map();
    this._hadBandaidBeforeBlowout = false;
    this.demoBandaidHoldTimer = 0;
    this.cooldown = 0;
    this.lastRunCount = 0;

    // 当前演出状态
    this.active = false;
    this.phase = 'idle'; // 'idle' | 'charge' | 'erupt' | 'vacuum' | 'aftermath'
    this.phaseTime = 0;
    this.totalTime = 0;
    this.apologySecondFired = false;

    // 物理反作用力位移（主循环叠加到 l2dModel.position）
    this.recoilOffset = { x: 0, y: 0 };
    this.recoilVel = { x: 0, y: 0 };

    // 事后创可贴状态（运行任务数 >= threshold 时保持贴着，降下去后自动撕掉）
    this.bandaidAlpha = 0;
    this.showBandaid = false;
    this.forceBandaid = false;
    this.bandaidPeel = 0;
    this.bandaidPeelVel = 0;
    this.bandaidPeelTarget = 0;
    this.bandaidPeelTimer = 0;
    this.bandaidSlapRing = null;
    this.smokeTimer = 0;

    // 渲染层
    this.vortexGfx = new PIXI.Graphics();
    this.vortexGfx.zIndex = 19;
    parentContainer.addChild(this.vortexGfx);

    this.blushGfx = new PIXI.Graphics();
    this.blushGfx.zIndex = 21;
    parentContainer.addChild(this.blushGfx);

    this.bandaidSprite = new PIXI.Sprite(this._getBandaidTexture('flesh'));
    this.bandaidSprite.anchor.set(0.5, 0.5);
    this.bandaidSprite.zIndex = 23;
    this.bandaidSprite.visible = false;
    parentContainer.addChild(this.bandaidSprite);

    this.orbLayer = new PIXI.Container();
    this.orbLayer.zIndex = 27;
    parentContainer.addChild(this.orbLayer);

    this.debrisLayer = new PIXI.Container();
    this.debrisLayer.zIndex = 28;
    parentContainer.addChild(this.debrisLayer);

    this.fxTopGfx = new PIXI.Graphics();
    this.fxTopGfx.zIndex = 31;
    parentContainer.addChild(this.fxTopGfx);

    this.ejectedOrbs = []; // { task, sprite, x, y, vx, vy, restX, restY, state, suckDelay, suckT, sx, sy, cx, cy }
    this.debris = []; // 纸片 (429/OOM/TOKEN) & 绒毛团 & 蒸汽烟雾
    this.suckedCount = 0;
    this.totalEjected = 0;
    this.paperTexCache = new Map();
    this.steamParticles = [];
  }

  setConfig({ enabled, threshold, cooldownSec, bandaidEnabled } = {}) {
    if (typeof enabled === 'boolean') this.enabled = enabled;
    if (typeof threshold === 'number' && Number.isFinite(threshold)) {
      this.threshold = Math.max(3, Math.min(12, Math.round(threshold)));
    }
    if (typeof cooldownSec === 'number' && Number.isFinite(cooldownSec)) {
      this.cooldownSec = Math.max(3, Math.min(60, Math.round(cooldownSec)));
    }
    if (typeof bandaidEnabled === 'boolean') {
      this.bandaidEnabled = bandaidEnabled;
      if (!bandaidEnabled) {
        this.showBandaid = false;
      }
    }
    if (!this.enabled) {
      this.reset();
    }
  }

  /** 是否应该隐藏原有肚内光球（喷出和倒吸阶段，光球都在外面飞！） */
  isHidingBellyOrbs() {
    return this.active && (this.phase === 'erupt' || this.phase === 'vacuum');
  }

  /** 屁股塞入任务时掀开半边创可贴，露出 Claude Logo，塞完后自动「啪」弹回贴好！ */
  triggerBandaidPeel(holdSec = 0.72) {
    if (!this.showBandaid && !this.forceBandaid && this.bandaidAlpha < 0.2) return false;
    this.bandaidPeelTarget = 1.0;
    this.bandaidPeelTimer = Math.max(this.bandaidPeelTimer, holdSec);
    this.bandaidPeelVel += 7.5;
    return true;
  }

  snapBackBandaid() {
    if (this.bandaidPeel < 0.08 && this.bandaidPeelTarget <= 0) return;
    this.bandaidPeelTimer = 0;
    this.bandaidPeelTarget = 0;
    this.bandaidPeelVel -= 11.0;
    this.bandaidSlapRing = { r: 10, alpha: 0.9 };
    this.onSfx?.('bandaid_slap');
  }

  setForceBandaid(enabled) {
    this.forceBandaid = !!enabled;
    if (this.forceBandaid) {
      this.showBandaid = true;
      this.bandaidAlpha = Math.max(this.bandaidAlpha, 0.95);
    } else {
      this.showBandaid = false;
    }
  }

  hasVisibleBandaid() {
    return (this.showBandaid || this.forceBandaid) && this.bandaidAlpha > 0.15;
  }

  reset() {
    this.active = false;
    this.phase = 'idle';
    this.phaseTime = 0;
    this.totalTime = 0;
    this.cooldown = 0;
    this.bandaidPeel = 0;
    this.bandaidPeelVel = 0;
    this.bandaidPeelTarget = 0;
    this.bandaidPeelTimer = 0;
    this.bandaidSlapRing = null;
    this.lastRunCount = 0;
    this.showBandaid = false;
    this.bandaidAlpha = 0;
    this.bandaidSprite.visible = false;
    this.recoilOffset.x = 0;
    this.recoilOffset.y = 0;
    this.recoilVel.x = 0;
    this.recoilVel.y = 0;
    this._clearDynamicSprites();
    this.vortexGfx.clear();
    this.blushGfx.clear();
    this.fxTopGfx.clear();
    this.steamParticles = [];
  }

  _clearDynamicSprites() {
    for (const o of this.ejectedOrbs) {
      if (o.sprite?.parent) o.sprite.parent.removeChild(o.sprite);
      o.sprite?.destroy?.({ children: true, texture: false, baseTexture: false });
    }
    this.ejectedOrbs = [];
    for (const d of this.debris) {
      if (d.sprite?.parent) d.sprite.parent.removeChild(d.sprite);
      d.sprite?.destroy?.({ children: true, texture: false, baseTexture: false });
    }
    this.debris = [];
  }

  /** 同步最新运行中任务数（任务被移除/自动清理时立刻同步冷却与创可贴状态） */
  syncRunCount(n) {
    this.lastRunCount = n;
    if (!this.active && n < this.threshold) {
      this.showBandaid = false;
      this.cooldown = Math.min(this.cooldown, 1.0);
    }
  }

  /** 检查任务数是否跨越过载阈值 */
  checkAutoTrigger(runningTasks, landmarks) {
    const n = runningTasks.length;
    const prev = this.lastRunCount;
    this.lastRunCount = n;

    if (n < this.threshold && !this.active) {
      this.showBandaid = false;
    }

    if (!this.enabled || this.active || this.cooldown > 0) return false;
    if (n >= this.threshold && prev < this.threshold) {
      this.trigger(runningTasks, landmarks);
      return true;
    }
    return false;
  }

  setGrowthLevel(level) {
    const next = Math.max(1, Math.min(6, Math.round(Number(level) || 1)));
    this.growthLevel = next;
    const style = resolveBandaidStyle(next);
    const tex = this._getBandaidTexture(style);
    if (tex && this.bandaidSprite.texture !== tex) {
      this.bandaidSprite.texture = tex;
    }
  }

  /** 手动或自动启动整套 4 幕炸肛演出 */
  trigger(runningTasks, landmarks) {
    if (!landmarks || !landmarks.logo || !landmarks.logo.radius) return false;
    this._clearDynamicSprites();
    this._hadBandaidBeforeBlowout = this.hasVisibleBandaid();
    this.active = true;
    this.phase = 'charge';
    this.phaseTime = 0;
    this.totalTime = 0;
    this.apologySecondFired = false;
    this.cooldown = this.cooldownSec;
    this.suckedCount = 0;
    this.showBandaid = false;

    // 准备待喷出的任务快照（若不足 6 个则用当前全部运行任务，至少保证视觉丰满）
    this._pendingTasks = (runningTasks && runningTasks.length > 0 ? runningTasks : []).slice(0, 8);
    this.totalEjected = this._pendingTasks.length;

    const tier = getGrowthTier(this.growthLevel);
    this.onBlowoutPhase?.('charge', { level: this.growthLevel, logo: landmarks.logo });
    this.onQuip?.(tier.blowoutQuips.charge, 'sweat', 2100);
    this.onSfx?.('charge');
    return true;
  }

  _getBandaidTexture(style = 'flesh') {
    if (this.bandaidTexCache.has(style)) return this.bandaidTexCache.get(style);
    const tex = this._createBandaidTexture(style);
    this.bandaidTexCache.set(style, tex);
    return tex;
  }

  _createBandaidTexture(style = 'flesh') {
    const dpr = 2;
    const W = 88;
    const H = 88;
    const c = document.createElement('canvas');
    c.width = W * dpr;
    c.height = H * dpr;
    const ctx = c.getContext('2d');
    ctx.scale(dpr, dpr);

    const drawStrip = (angle) => {
      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.rotate(angle);

      ctx.shadowColor = 'rgba(40, 18, 8, 0.35)';
      ctx.shadowBlur = 5;
      ctx.shadowOffsetY = 2;

      if (style === 'duct') {
        // Lv.3–4：银灰工业电工胶布
        const g = ctx.createLinearGradient(-34, -10, 34, 10);
        g.addColorStop(0, '#94a3b8');
        g.addColorStop(0.45, '#e2e8f0');
        g.addColorStop(1, '#64748b');
        ctx.fillStyle = g;
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(-34, -10.5, 68, 21, 3);
        ctx.fill();
        ctx.stroke();

        ctx.shadowColor = 'transparent';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
        ctx.fillRect(-31, -7.5, 62, 4.5);
        ctx.strokeStyle = 'rgba(71, 85, 105, 0.35)';
        ctx.lineWidth = 1;
        for (let sx = -26; sx <= 26; sx += 7) {
          ctx.beginPath();
          ctx.moveTo(sx, -9);
          ctx.lineTo(sx, 9);
          ctx.stroke();
        }
      } else if (style === 'hazard') {
        // Lv.5–6：镶钻黄黑核危警示贴
        ctx.fillStyle = '#facc15';
        ctx.strokeStyle = '#18181b';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.roundRect(-34, -10.5, 68, 21, 4);
        ctx.fill();
        ctx.stroke();

        ctx.shadowColor = 'transparent';
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(-34, -10.5, 68, 21, 4);
        ctx.clip();
        ctx.fillStyle = '#18181b';
        for (let sx = -32; sx <= 30; sx += 12) {
          ctx.beginPath();
          ctx.moveTo(sx, -11);
          ctx.lineTo(sx + 5.5, -11);
          ctx.lineTo(sx + 10.5, 11);
          ctx.lineTo(sx + 5, 11);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();

        // 两端闪亮钻石铆钉
        for (const sx of [-26, 26]) {
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(sx, -4.4);
          ctx.lineTo(sx + 4.4, 0);
          ctx.lineTo(sx, 4.4);
          ctx.lineTo(sx - 4.4, 0);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      } else {
        // Lv.1–2：肉粉暖米色医用创可贴主体
        const g = ctx.createLinearGradient(-34, -10, 34, 10);
        g.addColorStop(0, '#f3d0b5');
        g.addColorStop(0.5, '#fae1cc');
        g.addColorStop(1, '#e8bc9b');
        ctx.fillStyle = g;
        ctx.strokeStyle = '#c49370';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.roundRect(-34, -10.5, 68, 21, 9);
        ctx.fill();
        ctx.stroke();

        ctx.shadowColor = 'transparent';
        ctx.fillStyle = '#fff5ec';
        ctx.strokeStyle = 'rgba(180, 128, 92, 0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(-13, -7.5, 26, 15, 3);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = 'rgba(165, 112, 78, 0.42)';
        for (const sx of [-26, -21, 21, 26]) {
          for (const sy of [-4.2, 0, 4.2]) {
            ctx.beginPath();
            ctx.arc(sx, sy, 1.05, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.restore();
    };

    drawStrip(-0.62);
    drawStrip(0.62);
    return PIXI.Texture.from(c, { resolution: dpr });
  }

  _getPaperTexture(label, bg = '#fffbeb', fg = '#b91c1c') {
    const key = `${label}:${bg}:${fg}`;
    if (this.paperTexCache.has(key)) return this.paperTexCache.get(key);
    const dpr = 2;
    const W = 54;
    const H = 26;
    const c = document.createElement('canvas');
    c.width = W * dpr;
    c.height = H * dpr;
    const ctx = c.getContext('2d');
    ctx.scale(dpr, dpr);

    ctx.fillStyle = bg;
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(2, 2, W - 4, H - 4, 5);
    ctx.fill();
    ctx.stroke();

    ctx.font = '800 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, W / 2, H / 2 + 0.5);

    const tex = PIXI.Texture.from(c, { resolution: dpr });
    this.paperTexCache.set(key, tex);
    return tex;
  }

  _spawnEruption(landmarks, screenW, screenH) {
    const cx = landmarks.logo.x;
    const cy = landmarks.logo.y;
    const b = landmarks.bounds;

    // 1. 强力左上方后坐力弹飞 + 同步通知成长视觉掀飞墨镜/403光环变502/甩飞旧创可贴！
    this.recoilVel.x = -260;
    this.recoilVel.y = -155;
    this.onLaunchHat?.();
    this.onBlowoutPhase?.('erupt', {
      level: this.growthLevel,
      hadBandaid: this._hadBandaidBeforeBlowout,
      logo: landmarks.logo,
    });
    const tier = getGrowthTier(this.growthLevel);
    if (this.growthLevel >= 3) {
      this.onQuip?.(tier.blowoutQuips.erupt, 'sweat', 1800);
    }
    this.onSfx?.('erupt');

    // 2. 喷出所有肚里运行中的任务光球，按扇形弹射并悬停散落在右侧桌面！
    const tasks = this._pendingTasks || [];
    const n = tasks.length;
    const rightMinX = Math.min(screenW - 90, b.x + b.width + 38);
    const rightMaxX = Math.max(rightMinX + 40, Math.min(screenW - 36, b.x + b.width + 215));
    const topY = Math.max(46, b.y - 10);
    const botY = Math.min(screenH - 64, b.y + b.height + 16);

    tasks.forEach((task, idx) => {
      const tex = this.getOrbTexture ? this.getOrbTexture(task) : PIXI.Texture.WHITE;
      const sp = new PIXI.Sprite(tex);
      sp.anchor.set(0.5);
      sp.position.set(cx, cy);
      sp.scale.set(0.25);
      this.orbLayer.addChild(sp);

      // 错落有致的扇形散落终点（避免重叠成一团）
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const rows = Math.max(1, Math.ceil(n / 2));
      const rowFrac = rows === 1 ? 0.5 : row / (rows - 1);
      const restX = rightMinX + (rightMaxX - rightMinX) * (col * 0.56 + 0.18 + (Math.random() - 0.5) * 0.14);
      const restY = topY + (botY - topY) * (0.14 + rowFrac * 0.72) + (col === 1 ? 14 : -10);

      const angle = -0.68 + (n <= 1 ? 0 : (idx / (n - 1)) * 1.36) + (Math.random() - 0.5) * 0.15;
      const speed = 380 + Math.random() * 190;

      this.ejectedOrbs.push({
        task,
        sprite: sp,
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 90,
        restX,
        restY,
        phase: Math.random() * Math.PI * 2,
        state: 'flying', // 'flying' | 'sucking' | 'done'
        suckDelay: 0.35 + idx * 0.42,
        suckT: 0,
        sx: restX,
        sy: restY,
        ctrlX: restX,
        ctrlY: restY,
        trail: [],
      });
    });

    // 3. 喷出当前成长段位专属抽象纸片/钞票/圣印（保留与真实运行任务光球同步飞出！）
    const tags = resolveBlowoutDebrisSpecs(this.growthLevel);
    tags.forEach(([label, bg, fg], i) => {
      const sp = new PIXI.Sprite(this._getPaperTexture(label, bg, fg));
      sp.anchor.set(0.5);
      sp.position.set(cx, cy);
      this.debrisLayer.addChild(sp);
      const a = -0.9 + (i / tags.length) * 1.7 + (Math.random() - 0.5) * 0.25;
      const spd = 290 + Math.random() * 240;
      this.debris.push({
        sprite: sp,
        x: cx,
        y: cy,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 120,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 14,
        age: 0,
        life: 1.55 + Math.random() * 0.45,
      });
    });

    // 4. 大量喷发蒸汽云 + 橙红绒毛粒子
    for (let i = 0; i < 36; i++) {
      const a = -1.05 + Math.random() * 2.1;
      const spd = 140 + Math.random() * 360;
      const isSteam = i % 3 === 0;
      this.steamParticles.push({
        x: cx + (Math.random() - 0.5) * 14,
        y: cy + (Math.random() - 0.5) * 14,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - (isSteam ? 50 : 20),
        r: isSteam ? 10 + Math.random() * 14 : 3 + Math.random() * 4.5,
        age: 0,
        life: isSteam ? 0.85 + Math.random() * 0.45 : 0.65 + Math.random() * 0.4,
        kind: isSteam ? 'steam' : 'fluff',
        color: isSteam ? 0xffffff : i % 2 === 0 ? 0xf97316 : 0xfacc15,
      });
    }
  }

  /**
   * 覆盖 Live2D 表情、西瓜肚、Claude Logo 张口度与抖动参数
   * 返回 { override: boolean, targetAperture, targetBulge, shakeAmp, jiggleImpulse }
   */
  applyModelReactions(coreModel, dtSec, queues, landmarks, screenW, screenH) {
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dtSec);

    // 弹簧衰减后坐力位移
    const rk = 180;
    const rd = 11.5;
    this.recoilVel.x += (-rk * this.recoilOffset.x - rd * this.recoilVel.x) * dtSec;
    this.recoilVel.y += (-rk * this.recoilOffset.y - rd * this.recoilVel.y) * dtSec;
    this.recoilOffset.x += this.recoilVel.x * dtSec;
    this.recoilOffset.y += this.recoilVel.y * dtSec;

    // 创可贴平滑显隐（每帧兜底校验：非测试保留期内，一旦运行任务数降回阈值以下且非强制预览，立即自动撕掉创可贴恢复原状！）
    if (this.demoBandaidHoldTimer > 0) {
      this.demoBandaidHoldTimer = Math.max(0, this.demoBandaidHoldTimer - dtSec);
    }
    if (!this.forceBandaid && !this.active && this.demoBandaidHoldTimer <= 0 && queues && queues.running.length < this.threshold) {
      this.showBandaid = false;
      if (queues.running.length === 0) {
        this.lastRunCount = 0;
      }
    }
    const targetBa = this.forceBandaid || this.showBandaid ? 1 : 0;
    this.bandaidAlpha += (targetBa - this.bandaidAlpha) * Math.min(1, dtSec * 5);

    // 创可贴半边掀开/弹回弹簧物理
    if (this.bandaidPeelTimer > 0) {
      this.bandaidPeelTimer = Math.max(0, this.bandaidPeelTimer - dtSec);
      if (this.bandaidPeelTimer === 0 && this.bandaidPeelTarget > 0) {
        this.snapBackBandaid();
      }
    }
    const peelStiff = this.bandaidPeelTarget > 0 ? 155 : 260;
    const peelDamp = this.bandaidPeelTarget > 0 ? 13 : 12.5;
    this.bandaidPeelVel += ((this.bandaidPeelTarget - this.bandaidPeel) * peelStiff - this.bandaidPeelVel * peelDamp) * dtSec;
    this.bandaidPeel = Math.max(-0.14, Math.min(1.22, this.bandaidPeel + this.bandaidPeelVel * dtSec));

    if (!this.active) {
      return { override: false, jiggleImpulse: 0 };
    }

    this.phaseTime += dtSec;
    this.totalTime += dtSec;
    let jiggleImpulse = 0;

    // ===== ACT 1: 阿黑颜临界蓄压 (0.00s - 1.50s) =====
    if (this.phase === 'charge') {
      const p = Math.min(1, this.phaseTime / 1.50);
      const e = easeInCubic(p);

      // Live2D 翻白眼 + 吐舌头 + 半眯眼 + 张大嘴 + 后仰抽搐！
      coreModel.setParameterValueById('ParamEyeBallY', 0.94 + 0.06 * Math.sin(this.totalTime * 22));
      coreModel.setParameterValueById('ParamEyeBallX', Math.sin(this.totalTime * 15) * 0.45);
      coreModel.setParameterValueById('ParamEyeLOpen', 0.54 + 0.14 * Math.sin(this.totalTime * 18));
      coreModel.setParameterValueById('ParamEyeROpen', 0.54 + 0.14 * Math.cos(this.totalTime * 18));
      coreModel.setParameterValueById('ParamEyeLSmile', 0.38 * p);
      coreModel.setParameterValueById('ParamEyeRSmile', 0.38 * p);
      coreModel.setParameterValueById('ParamBrowLY', -0.68 - 0.3 * p);
      coreModel.setParameterValueById('ParamBrowRY', -0.68 - 0.3 * p);
      coreModel.setParameterValueById('ParamMouthOpenY', 1.0 + 0.75 * p);
      coreModel.setParameterValueById('ParamMouthForm', 0.38);
      coreModel.setParameterValueById('Param10', Math.min(1, 0.42 + p * 0.85)); // 吐舌头！
      coreModel.setParameterValueById('Param9', 1.0); // 大汗滴！
      coreModel.setParameterValueById('Param', 1.0); // 死死憋紧准备炸开
      coreModel.addParameterValueById('ParamAngleY', 26 * p);
      coreModel.addParameterValueById('ParamAngleZ', Math.sin(this.totalTime * 34) * (5 + 12 * e));
      coreModel.addParameterValueById('ParamBodyAngleZ', Math.sin(this.totalTime * 26) * (4 + 8 * e));

      // 肚皮缝隙狂冒高压白蒸汽
      if (Math.random() < 0.52 && landmarks?.belly) {
        this.steamParticles.push({
          x: landmarks.belly.x + (Math.random() - 0.5) * (landmarks.belly.rx || 50) * 1.4,
          y: landmarks.belly.y - (landmarks.belly.ry || 30) * 0.4,
          vx: (Math.random() - 0.5) * 80,
          vy: -65 - Math.random() * 85,
          r: 6 + Math.random() * 9,
          age: 0,
          life: 0.58 + Math.random() * 0.25,
          kind: 'steam',
          color: 0xffffff,
        });
      }

      if (this.phaseTime >= 1.50) {
        this.phase = 'erupt';
        this.phaseTime = 0;
        this._spawnEruption(landmarks, screenW, screenH);
        jiggleImpulse = -16.5;
      }

      return {
        override: true,
        targetAperture: -0.88 * p,
        targetBulge: 1.0 + 0.34 * easeOutCubic(p), // 撑破正常极限到 1.34！
        shakeAmp: 2.4 + 9.0 * e,
        jiggleImpulse,
      };
    }

    // ===== ACT 2: 瞬间炸肛大喷发 (1.50s - 3.05s) =====
    if (this.phase === 'erupt') {
      const p = Math.min(1, this.phaseTime / 1.55);
      const shock = Math.exp(-p * 3.0);

      // 喷发瞬间翻白眼吐舌达到顶峰，随后慢慢回神震惊！
      coreModel.setParameterValueById('ParamEyeBallY', Math.max(0, 1.0 - p * 1.15));
      coreModel.setParameterValueById('ParamEyeBallX', Math.sin(this.totalTime * 20) * 0.32 * shock);
      coreModel.setParameterValueById('ParamEyeLOpen', p < 0.45 ? 0.52 : 1.25);
      coreModel.setParameterValueById('ParamEyeROpen', p < 0.45 ? 0.52 : 1.25);
      coreModel.setParameterValueById('ParamMouthOpenY', 1.70 * (1 - p * 0.35));
      coreModel.setParameterValueById('ParamMouthForm', p < 0.5 ? 0.42 : -0.52);
      coreModel.setParameterValueById('Param10', p < 0.58 ? 1.0 * (1 - p * 1.1) : 0);
      coreModel.setParameterValueById('Param9', 1.0);
      coreModel.setParameterValueById('Param', -1.0); // Claude Logo 彻底大张开！
      coreModel.addParameterValueById('ParamAngleY', 28 * shock - 8 * p);
      coreModel.addParameterValueById('ParamAngleZ', Math.sin(p * Math.PI * 3) * 15 * shock);

      if (this.phaseTime >= 1.55) {
        this.phase = 'vacuum';
        this.phaseTime = 0;
        this.onBlowoutPhase?.('vacuum', { level: this.growthLevel, logo: landmarks.logo });
        const tier = getGrowthTier(this.growthLevel);
        this.onQuip?.(tier.blowoutQuips.vacuum, 'sweat', 2200);
        // 锁定每个任务球开始倒吸时的起点
        for (const o of this.ejectedOrbs) {
          o.sx = o.x;
          o.sy = o.y;
          const midX = (o.x + landmarks.logo.x) * 0.5;
          const midY = (o.y + landmarks.logo.y) * 0.5 + (o.y < landmarks.logo.y ? -72 : 72);
          o.ctrlX = midX;
          o.ctrlY = midY;
        }
      }

      return {
        override: true,
        targetAperture: 1.95 * (0.74 + 0.26 * shock), // 极限炸肛张口！
        targetBulge: Math.max(0.05, 0.92 * Math.exp(-p * 9.0)), // 0.16s 极速泄压瘪肚！
        shakeAmp: 12.5 * shock,
        jiggleImpulse,
      };
    }

    // ===== ACT 3: 慌张鞠躬道歉 + 戴森级屁股倒吸 =====
    if (this.phase === 'vacuum') {
      if (!this.apologySecondFired && this.phaseTime >= 1.60) {
        this.apologySecondFired = true;
        this.onQuip?.('别封我号！我这就用 Claude Logo 全吸回去继续算！！', 'sweat', 2300);
      }

      // 疯狂上下点头鞠躬道歉 + 委屈流汗小表情！
      const bow = Math.abs(Math.sin(this.phaseTime * 7.8));
      coreModel.setParameterValueById('ParamEyeLOpen', 0.22);
      coreModel.setParameterValueById('ParamEyeROpen', 0.22);
      coreModel.setParameterValueById('ParamEyeLSmile', 0.92);
      coreModel.setParameterValueById('ParamEyeRSmile', 0.92);
      coreModel.setParameterValueById('ParamBrowLY', -0.92);
      coreModel.setParameterValueById('ParamBrowRY', -0.92);
      coreModel.setParameterValueById('ParamMouthOpenY', 0.45 + 0.35 * Math.abs(Math.sin(this.phaseTime * 14)));
      coreModel.setParameterValueById('ParamMouthForm', -0.82);
      coreModel.setParameterValueById('Param9', 1.0);
      coreModel.setParameterValueById('Param10', 0);
      coreModel.setParameterValueById('Param', -0.82);
      coreModel.addParameterValueById('ParamAngleY', -22 * bow);
      coreModel.addParameterValueById('ParamBodyAngleY', -10 * bow);
      coreModel.addParameterValueById('ParamAngleZ', Math.sin(this.phaseTime * 9.5) * 9);

      // 更新每个飞出去的任务球，逐个倒吸回屁股 Claude Logo！
      let allDone = true;
      for (let i = 0; i < this.ejectedOrbs.length; i++) {
        const o = this.ejectedOrbs[i];
        if (o.state === 'done') continue;
        allDone = false;
        if (o.state === 'flying' && this.phaseTime >= o.suckDelay) {
          o.state = 'sucking';
          o.suckT = 0;
          o.sx = o.x;
          o.sy = o.y;
          o.ctrlX = (o.x + landmarks.logo.x) * 0.5 + 24;
          o.ctrlY = (o.y + landmarks.logo.y) * 0.5 + (i % 2 === 0 ? -85 : 85);
        }
        if (o.state === 'sucking') {
          o.suckT += dtSec / 0.42;
          if (o.suckT >= 1) {
            o.state = 'done';
            o.sprite.visible = false;
            this.suckedCount += 1;
            jiggleImpulse += 6.2;
            // 每吸进屁股一个，微微往右后方顿一下 + 音效！
            this.recoilVel.x += 48;
            this.onSfx?.('suck', this.suckedCount);
            // 洞口吸入星光
            for (let k = 0; k < 7; k++) {
              const a = Math.random() * Math.PI * 2;
              this.steamParticles.push({
                x: landmarks.logo.x + Math.cos(a) * 18,
                y: landmarks.logo.y + Math.sin(a) * 18,
                vx: -Math.cos(a) * 75,
                vy: -Math.sin(a) * 75,
                r: 3 + Math.random() * 2.5,
                age: 0,
                life: 0.28,
                kind: 'spark',
                color: 0x38bdf8,
              });
            }
          }
        }
      }

      const refillRatio = this.totalEjected > 0 ? this.suckedCount / this.totalEjected : 1;
      if (allDone || this.phaseTime >= 4.4) {
        this.phase = 'aftermath';
        this.phaseTime = 0;
        this.showBandaid = this.bandaidEnabled;
        if (this.bandaidEnabled && (!queues || queues.running.length < this.threshold)) {
          this.demoBandaidHoldTimer = 4.5;
        }
        this._clearDynamicSprites();
        this.onBlowoutPhase?.('aftermath', { level: this.growthLevel, logo: landmarks.logo });
        this.onBlowoutSurvived?.();
        const tier = getGrowthTier(this.growthLevel);
        this.onQuip?.(tier.blowoutQuips.aftermath, 'sweat', 3400);
      }

      return {
        override: true,
        targetAperture: 1.28 + Math.sin(this.phaseTime * 16) * 0.14,
        targetBulge: 0.08 + refillRatio * 0.94, // 随着吸回屁股一颗颗重新鼓起西瓜肚！
        shakeAmp: 1.8,
        jiggleImpulse,
      };
    }

    // ===== ACT 4: 事后贤者收口 (aftermath, 1.1s) =====
    if (this.phase === 'aftermath') {
      const p = Math.min(1, this.phaseTime / 1.1);
      coreModel.setParameterValueById('Param9', 1.0 - p * 0.35);
      coreModel.setParameterValueById('ParamMouthForm', -0.4 * (1 - p));
      coreModel.addParameterValueById('ParamAngleY', -6 * (1 - p));
      if (this.phaseTime >= 1.1) {
        this.active = false;
        this.phase = 'idle';
        this.onBlowoutPhase?.('idle', { level: this.growthLevel, logo: landmarks.logo });
      }
      return {
        override: true,
        targetAperture: Math.max(0, 0.55 * (1 - easeOutCubic(p))),
        targetBulge: 1.0,
        shakeAmp: 0,
        jiggleImpulse: 0,
      };
    }

    return { override: false, jiggleImpulse: 0 };
  }

  /** 每帧渲染：脸红/晕眩星、戴森屁股旋涡、喷飞任务球、429/OOM纸片、事后创可贴 & 过热青烟 */
  render(dtSec, landmarks) {
    this.vortexGfx.clear();
    this.blushGfx.clear();
    this.fxTopGfx.clear();
    if (!landmarks || !landmarks.bounds.width) return;

    const lx = landmarks.logo.x;
    const ly = landmarks.logo.y;
    const lr = landmarks.logo.radius;
    const head = landmarks.head;

    // 1. 阿黑颜脸红双颊 + 晕眩小心心/汗闪光（charge & erupt 前半段）
    if (this.active && (this.phase === 'charge' || (this.phase === 'erupt' && this.phaseTime < 0.65))) {
      const intensity =
        this.phase === 'charge'
          ? Math.min(1, this.phaseTime / 0.85)
          : Math.max(0, 1 - this.phaseTime / 0.65);
      const hr = Math.max(24, head.radius || 46);
      const bg = this.blushGfx;

      // 左右爆红双颊
      for (const dir of [-1, 1]) {
        const cx = head.x + dir * hr * 0.44;
        const cy = head.y + hr * 0.24;
        bg.beginFill(0xff3b5c, 0.36 * intensity);
        bg.drawEllipse(cx, cy, hr * 0.28, hr * 0.16);
        bg.endFill();
        // 二次元羞耻斜红线
        bg.lineStyle(1.6, 0xff1e4d, 0.55 * intensity);
        for (let k = -1; k <= 1; k++) {
          bg.moveTo(cx + k * 5 - 3, cy + 4);
          bg.lineTo(cx + k * 5 + 3, cy - 4);
        }
        bg.lineStyle(0);
      }

      // 肚皮过载泛红光晕
      if (this.phase === 'charge' && landmarks.belly) {
        const pulse = 0.5 + 0.5 * Math.sin(this.totalTime * 22);
        bg.beginFill(0xef4444, (0.14 + 0.14 * pulse) * intensity);
        bg.drawEllipse(
          landmarks.belly.x,
          landmarks.belly.y,
          (landmarks.belly.baseRx || landmarks.belly.rx) * 1.05,
          (landmarks.belly.baseRy || landmarks.belly.ry) * 1.05
        );
        bg.endFill();
      }
    }

    // 2. 戴森级屁股逆向旋涡 + 吸入风线（vacuum 阶段）
    if (this.active && this.phase === 'vacuum') {
      const vg = this.vortexGfx;
      const t = this.phaseTime;
      // 3 层收缩引力波圆环
      for (let i = 0; i < 3; i++) {
        const u = (t * 2.4 + i / 3) % 1;
        const rr = lr * (2.6 - u * 2.1);
        const a = Math.sin(u * Math.PI) * 0.68;
        vg.lineStyle(2.4, i % 2 === 0 ? 0x38bdf8 : 0xfbbf24, a);
        vg.drawCircle(lx, ly, Math.max(4, rr));
      }
      // 6 条高速向心螺旋风线
      for (let k = 0; k < 6; k++) {
        const baseA = (k * Math.PI * 2) / 6 - t * 6.5;
        const r0 = lr * 2.45;
        const r1 = lr * 0.45;
        vg.lineStyle(2.0, 0x7dd3fc, 0.55);
        vg.moveTo(lx + Math.cos(baseA) * r0, ly + Math.sin(baseA) * r0);
        vg.quadraticCurveTo(
          lx + Math.cos(baseA + 0.45) * (lr * 1.4),
          ly + Math.sin(baseA + 0.45) * (lr * 1.4),
          lx + Math.cos(baseA + 0.9) * r1,
          ly + Math.sin(baseA + 0.9) * r1
        );
      }
      vg.lineStyle(0);
    }

    // 3. 更新并绘制飞出/倒吸中的任务光球 + 拖尾轨迹
    const tg = this.fxTopGfx;
    for (const o of this.ejectedOrbs) {
      if (o.state === 'done') continue;
      if (o.state === 'flying') {
        // 喷发后阻尼飞向散落悬停点，然后轻柔漂浮抖动
        if (this.phase === 'erupt' && this.phaseTime < 0.48) {
          o.x += o.vx * dtSec;
          o.y += o.vy * dtSec;
          o.vx *= Math.pow(0.08, dtSec);
          o.vy *= Math.pow(0.08, dtSec);
          o.x += (o.restX - o.x) * Math.min(1, dtSec * 4.5);
          o.y += (o.restY - o.y) * Math.min(1, dtSec * 4.5);
        } else {
          const jitter = this.phase === 'vacuum' ? Math.sin(this.totalTime * 28 + o.phase) * 4.5 : Math.sin(this.totalTime * 5 + o.phase) * 3;
          o.x += (o.restX + jitter - o.x) * Math.min(1, dtSec * 7);
          o.y += (o.restY + Math.cos(this.totalTime * 4.5 + o.phase) * 5 - o.y) * Math.min(1, dtSec * 7);
        }
        const s = Math.min(1.06, o.sprite.scale.x + dtSec * 3.8);
        o.sprite.scale.set(s);
        o.sprite.position.set(o.x, o.y);

        // 喷发初期金色轨迹尾线
        if (this.phase === 'erupt' && this.phaseTime < 0.55) {
          const a = Math.max(0, 1 - this.phaseTime / 0.55) * 0.65;
          tg.lineStyle(3.2, 0xfb923c, a);
          tg.moveTo(lx, ly);
          tg.lineTo(o.x, o.y);
          tg.lineStyle(0);
        }
      } else if (o.state === 'sucking') {
        const u = easeInCubic(Math.min(1, o.suckT));
        const mt = 1 - u;
        o.x = mt * mt * o.sx + 2 * mt * u * o.ctrlX + u * u * lx;
        o.y = mt * mt * o.sy + 2 * mt * u * o.ctrlY + u * u * ly;
        o.sprite.position.set(o.x, o.y);
        // 越接近洞口拉长缩小，吸力感炸裂！
        const sc = Math.max(0.18, 1.05 * (1 - u * 0.78));
        o.sprite.scale.set(sc * (1 + u * 0.45), sc * (1 - u * 0.25));
        o.sprite.rotation = Math.atan2(ly - o.y, lx - o.x);

        // 蓝色吸入牵引光束
        tg.lineStyle(2.6 * (1 - u * 0.5), 0x38bdf8, 0.78);
        tg.moveTo(o.x, o.y);
        tg.lineTo(lx, ly);
        tg.lineStyle(0);
      }
    }

    // 4. 更新飞舞的 429/OOM 纸片碎片
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i];
      d.age += dtSec;
      if (d.age >= d.life) {
        if (d.sprite.parent) d.sprite.parent.removeChild(d.sprite);
        d.sprite.destroy({ children: true, texture: false, baseTexture: false });
        this.debris.splice(i, 1);
        continue;
      }
      d.vy += 320 * dtSec;
      d.vx *= Math.pow(0.32, dtSec);
      d.x += d.vx * dtSec;
      d.y += d.vy * dtSec;
      d.rot += d.vrot * dtSec;
      d.sprite.position.set(d.x, d.y);
      d.sprite.rotation = d.rot;
      d.sprite.alpha = d.age > d.life * 0.65 ? Math.max(0, 1 - (d.age - d.life * 0.65) / (d.life * 0.35)) : 1;
    }

    // 5. 事后创可贴（正正好好贴在 Claude Logo 中心封住屁股！被从屁股硬塞时掀开半边再「啪」弹回贴好！）+ 淡淡过热青烟
    if (this.bandaidAlpha > 0.02) {
      this.bandaidSprite.visible = true;
      this.bandaidSprite.alpha = this.bandaidAlpha;
      const baScale = Math.max(0.64, (lr / 56) * 0.96);
      const p = Math.max(0, this.bandaidPeel);
      const slapSquish = this.bandaidPeel < 0 ? Math.abs(this.bandaidPeel) : 0;
      const flutter = p > 0.25 ? Math.sin(this.totalTime * 34) * 0.06 * p : 0;

      // 掀开半边效果：左半边仍粘在达里奥左侧屁股上，右半边向上向左卷起约 50° 露出中心 Logo！
      this.bandaidSprite.scale.set(
        baScale * (1 - p * 0.44 + slapSquish * 0.22),
        baScale * (1 + p * 0.08 - slapSquish * 0.14)
      );
      this.bandaidSprite.skew.set(0, -p * 0.36 + flutter * 0.5);
      this.bandaidSprite.position.set(
        lx - p * lr * 0.62,
        ly - p * lr * 0.38
      );
      this.bandaidSprite.rotation = 0.04 - p * 0.88 + flutter;

      // 弹回「啪！」的微型贴合冲击环
      if (this.bandaidSlapRing) {
        this.bandaidSlapRing.r += dtSec * 145;
        this.bandaidSlapRing.alpha -= dtSec * 3.8;
        if (this.bandaidSlapRing.alpha <= 0.02) {
          this.bandaidSlapRing = null;
        } else {
          tg.lineStyle(2.4, 0xfef3c7, this.bandaidSlapRing.alpha);
          tg.drawCircle(lx, ly, this.bandaidSlapRing.r);
          tg.lineStyle(0);
        }
      }

      this.smokeTimer += dtSec;
      if ((this.showBandaid || this.forceBandaid) && this.smokeTimer >= 0.28) {
        this.smokeTimer = 0;
        this.steamParticles.push({
          x: lx + (Math.random() - 0.5) * lr * 0.35,
          y: ly - lr * 0.12,
          vx: 8 + (Math.random() - 0.5) * 18,
          vy: -28 - Math.random() * 20,
          r: 5 + Math.random() * 6,
          age: 0,
          life: 1.15,
          kind: 'smoke',
          color: 0xd6d3d1,
        });
      }
    } else {
      this.bandaidSprite.visible = false;
    }

    // 6. 渲染蒸汽、绒毛与事后青烟粒子
    for (let i = this.steamParticles.length - 1; i >= 0; i--) {
      const p = this.steamParticles[i];
      p.age += dtSec;
      if (p.age >= p.life) {
        this.steamParticles.splice(i, 1);
        continue;
      }
      const u = p.age / p.life;
      if (p.kind === 'fluff') p.vy += 380 * dtSec;
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      const a = (1 - u) * (p.kind === 'smoke' ? 0.36 : p.kind === 'steam' ? 0.55 : 0.9);
      const r = p.kind === 'steam' || p.kind === 'smoke' ? p.r * (0.7 + u * 0.9) : p.r * (1 - u * 0.4);
      tg.beginFill(p.color, a);
      tg.drawCircle(p.x, p.y, Math.max(1.5, r));
      tg.endFill();
    }
  }
}
