import * as PIXI from 'pixi.js';
import { computeFeederPlacement } from './feederAlign.js';

function easeOutQuint(t) { return 1 - Math.pow(1 - t, 5); }
function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
function easeInCubic(t) { return t * t * t; }
function easeInOutQuad(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }

const FALLBACK_LINES = {
  mouthArrive: ['……张嘴，上菜了。'],
  mouthDone: ['……咽下去了。'],
  logoArrive: ['……从下面进更快，别夹紧。'],
  logoDone: ['……塞严实了。'],
  bandaidArrive: ['……创可贴先掀半边。'],
  bandaidDone: ['……帮你贴回去了。'],
  overloadArrive: ['……装不下了？硬塞就进去了。'],
  blowoutWatch: ['……哦，炸了。'],
  blowoutFollowup: ['……慢慢吸，我看着。'],
  darioMouthPinned: ['喂！！别硬往哥嘴里怼！！'],
  darioMouthStuffed: ['唔唔！！噎住了！！'],
  darioLogoPinned: ['喂！！走错洞了！！那是出口！！'],
  darioLogoStuffed: ['嗷呜！！星芒都被撑圆了！！'],
};

/**
 * 通用自定义 Agent 投喂角色渲染器（支持 mode: "ram" 单图撞球 / "sprite4" 4 帧精绘 / "sheet" 精灵表）
 * 基于归一化发力锚点 (mouthPushAnchor / logoPushAnchor / ballAnchor / headBox) 自动对齐达里奥实时骨架点。
 */
export class CustomFeederRunner {
  constructor(parentContainer, hooks = {}) {
    this.hooks = hooks;
    this.root = new PIXI.Container();
    this.root.zIndex = 36;
    parentContainer.addChild(this.root);

    this.sprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
    this.sprite.anchor.set(0.5, 0.5);
    this.sprite.visible = false;
    this.root.addChild(this.sprite);

    this.ballGfx = new PIXI.Graphics();
    this.ballGfx.visible = false;
    this.root.addChild(this.ballGfx);

    this.bubbleSprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
    this.bubbleSprite.anchor.set(0.5, 1.0);
    this.bubbleSprite.visible = false;
    this.root.addChild(this.bubbleSprite);

    this.texCache = new Map();
    this.bubbleTexCache = new Map();

    this.active = false;
    this.taskId = null;
    this.targetPort = 'mouth';
    this.hadBandaid = false;
    this.willOverload = false;
    this.feeder = null;
    this.ballHex = 0x3b82f6;
    this.phase = 'idle';
    this.phaseTime = 0;
    this.jamHitFired = false;
    this.packFired = false;
    this.bandaidPeelFired = false;
    this.watchLineUpdated = false;
    this.onSwallowedCb = null;
    this.onIdleCb = null;

    this.logoApertureOverride = null;
    this.darioKick = { x: 0, y: 0 };
    this.darioKickVel = { x: 0, y: 0 };
    this.darioSquash = { sx: 1, sy: 1, dy: 0 };
    this._squashCur = 0;
    this._squashVel = 0;
    this._lastHeadRect = null;
    this._darioBubbleRect = null;
    this._frames = [];
    this._naturalW = 512;
    this._naturalH = 512;
  }

  setDarioBubbleRect(rect) {
    this._darioBubbleRect = rect || null;
  }

  getHeadAvoidRect() {
    if (!this.active || !this.sprite.visible || !this._lastHeadRect) return null;
    const r = this._lastHeadRect;
    return {
      left: r.x,
      right: r.x + r.w,
      top: r.y,
      bottom: r.y + r.h,
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
    };
  }

  _pickLine(key) {
    const custom = this.feeder?.lines?.[key];
    const pool = Array.isArray(custom) && custom.length > 0 ? custom : FALLBACK_LINES[key] || [];
    if (!pool.length) return '';
    return pool[Math.floor(Math.random() * pool.length)];
  }

  _loadTexture(url) {
    if (!url) return null;
    if (this.texCache.has(url)) return this.texCache.get(url);
    const tex = PIXI.Texture.from(url);
    this.texCache.set(url, tex);
    return tex;
  }

  _resolveFrames(feeder, portKind) {
    const sp = feeder.sprites || {};
    if (feeder.mode === 'sprite4') {
      const urls =
        portKind === 'logo' && sp.logoFrameUrls?.length ? sp.logoFrameUrls : sp.mouthFrameUrls;
      return urls.map((u) => this._loadTexture(u)).filter(Boolean);
    }
    if (feeder.mode === 'sheet' && sp.sheet?.url) {
      const baseTex = PIXI.BaseTexture.from(sp.sheet.url);
      const cols = Math.max(1, sp.sheet.cols || 1);
      const rows = Math.max(1, sp.sheet.rows || 1);
      const makeSheetFrames = () => {
        const fw = Math.max(1, Math.floor((baseTex.width || 512) / cols));
        const fh = Math.max(1, Math.floor((baseTex.height || 512) / rows));
        const arr = [];
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            arr.push(new PIXI.Texture(baseTex, new PIXI.Rectangle(c * fw, r * fh, fw, fh)));
          }
        }
        return arr;
      };
      if (baseTex.valid) {
        return makeSheetFrames();
      }
      const fallback = [this._loadTexture(sp.sheet.url)];
      baseTex.once('loaded', () => {
        if (this.active && this.feeder === feeder) {
          this._frames = makeSheetFrames();
        }
      });
      return fallback;
    }
    const url = sp.singleUrl || sp.mouthFrameUrls?.[0] || sp.sheet?.url;
    const tex = this._loadTexture(url);
    return tex ? [tex] : [];
  }

  _setFrame(oneBasedIdx) {
    if (!this._frames.length) return;
    const idx = Math.max(0, Math.min(this._frames.length - 1, oneBasedIdx - 1));
    const tex = this._frames[idx];
    if (tex) {
      this.sprite.texture = tex;
      if (tex.width > 1 && tex.height > 1) {
        this._naturalW = tex.width;
        this._naturalH = tex.height;
      }
    }
  }

  _setBubble(text) {
    if (!text) {
      this.bubbleSprite.visible = false;
      return;
    }
    const b = this.feeder?.bubble || { bg: '#f0f9ff', border: '#3b82f6', text: '#1e3a8a' };
    const key = `${b.bg}:${b.border}:${b.text}:${text}`;
    let tex = this.bubbleTexCache.get(key);
    if (!tex) {
      const dpr = 2;
      const font =
        '600 12px -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
      const c = document.createElement('canvas');
      const ctx = c.getContext('2d');
      ctx.font = font;
      const tw = Math.ceil(ctx.measureText(text).width);
      const w = tw + 24;
      const h = 28;
      const tail = 7;
      const m = 8;
      c.width = (w + m * 2) * dpr;
      c.height = (h + tail + m * 2) * dpr;
      ctx.scale(dpr, dpr);

      ctx.fillStyle = b.bg;
      ctx.strokeStyle = b.border;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(m, m, w, h, 14);
      ctx.fill();
      ctx.stroke();

      const cx = m + w * 0.5;
      ctx.beginPath();
      ctx.moveTo(cx - 5, m + h - 1);
      ctx.lineTo(cx, m + h + tail);
      ctx.lineTo(cx + 5, m + h - 1);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.font = font;
      ctx.fillStyle = b.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, m + w / 2, m + h / 2 + 0.5);

      tex = PIXI.Texture.from(c, { resolution: dpr });
      this.bubbleTexCache.set(key, tex);
    }
    this.bubbleSprite.texture = tex;
    this.bubbleSprite.visible = true;
  }

  _drawOrb(x, y, radius, alpha = 1) {
    const g = this.ballGfx;
    g.clear();
    if (alpha <= 0.02) {
      g.visible = false;
      return;
    }
    g.visible = true;
    g.beginFill(this.ballHex, 0.25 * alpha);
    g.drawCircle(x, y, radius * 1.42);
    g.endFill();
    g.beginFill(this.ballHex, 0.94 * alpha);
    g.drawCircle(x, y, radius);
    g.endFill();
    g.beginFill(0xffffff, 0.65 * alpha);
    g.drawEllipse(x - radius * 0.3, y - radius * 0.3, radius * 0.35, radius * 0.2);
    g.endFill();
  }

  trigger(task, feeder, landmarks, opts = {}) {
    this.feeder = feeder;
    this.taskId = task?.id || null;
    this.targetPort = opts.targetPort === 'logo' ? 'logo' : 'mouth';
    this.hadBandaid = Boolean(opts.hasBandaid && this.targetPort === 'logo');
    this.willOverload = Boolean(opts.willOverload);
    this.onSwallowedCb = opts.onSwallowed || null;
    this.onIdleCb = opts.onIdle || null;

    const hexStr = String(task?.visual?.hex || '#3b82f6').replace('#', '');
    const parsedHex = parseInt(hexStr, 16);
    this.ballHex = Number.isFinite(parsedHex) ? parsedHex : 0x3b82f6;

    this._frames = this._resolveFrames(feeder, this.targetPort);
    if (!this._frames.length) {
      // 安全降级：无可用贴图时立刻完成咽下并释放调度器
      this.onSwallowedCb?.();
      this.onIdleCb?.();
      return false;
    }

    this.active = true;
    this.phase = 'slide_in';
    this.phaseTime = 0;
    this.jamHitFired = false;
    this.packFired = false;
    this.bandaidPeelFired = false;
    this.watchLineUpdated = false;
    this.logoApertureOverride = null;
    this.sprite.visible = true;
    this.sprite.alpha = 1;
    this.sprite.rotation = 0;
    this._setFrame(1);

    const arriveKey = this.willOverload
      ? 'overloadArrive'
      : this.hadBandaid
        ? 'bandaidArrive'
        : this.targetPort === 'logo'
          ? 'logoArrive'
          : 'mouthArrive';
    this._setBubble(this._pickLine(arriveKey));
    this.hooks.onSfx?.('dafeiyu_arrive');
    return true;
  }

  reset() {
    const wasActive = this.active;
    this.active = false;
    this.taskId = null;
    this.phase = 'idle';
    this.sprite.visible = false;
    this.ballGfx.clear();
    this.ballGfx.visible = false;
    this.bubbleSprite.visible = false;
    this.logoApertureOverride = null;
    this._lastHeadRect = null;
    this.darioKick = { x: 0, y: 0 };
    this.darioKickVel = { x: 0, y: 0 };
    this.darioSquash = { sx: 1, sy: 1, dy: 0 };
    if (wasActive) {
      const cb = this.onIdleCb;
      this.onIdleCb = null;
      cb?.();
    }
  }

  applyModelReactions(coreModel, dtSec) {
    if (!this.active) {
      this.darioKick.x *= 0.8;
      this.darioKick.y *= 0.8;
      this.darioSquash = { sx: 1, sy: 1, dy: 0 };
      return;
    }
    this.darioKickVel.x += (-180 * this.darioKick.x - 16 * this.darioKickVel.x) * dtSec;
    this.darioKickVel.y += (-180 * this.darioKick.y - 16 * this.darioKickVel.y) * dtSec;
    this.darioKick.x += this.darioKickVel.x * dtSec;
    this.darioKick.y += this.darioKickVel.y * dtSec;

    this._squashVel += (-190 * this._squashCur - 15 * this._squashVel) * dtSec;
    this._squashCur += this._squashVel * dtSec;
    this.darioSquash = {
      sx: 1 + this._squashCur * 0.14,
      sy: 1 - this._squashCur * 0.12,
      dy: this._squashCur * 6,
    };

    if (this.phase === 'jam' || this.phase === 'pack') {
      if (this.targetPort === 'logo') {
        this.logoApertureOverride = this.phase === 'jam' ? 1.48 : 0.35;
        coreModel.setParameterValueById('ParamEyeLOpen', 1.35);
        coreModel.setParameterValueById('ParamEyeROpen', 1.35);
        coreModel.setParameterValueById('Param9', 1.0);
        coreModel.addParameterValueById('ParamAngleY', 14);
      } else {
        coreModel.setParameterValueById('ParamMouthOpenY', this.phase === 'jam' ? 1.85 : 0.45);
        coreModel.setParameterValueById('Param9', 0.95);
        coreModel.addParameterValueById('ParamAngleY', 10);
      }
    } else if (this.phase === 'windup' && this.targetPort === 'logo') {
      this.logoApertureOverride = -0.65;
      coreModel.setParameterValueById('Param9', 0.8);
    } else {
      this.logoApertureOverride = null;
    }
  }

  update(dtSec, landmarks, blowoutActive, screenW = 540) {
    if (!this.active || !this.feeder || !landmarks?.bounds?.width) return;
    this.phaseTime += dtSec;

    const port = this.targetPort === 'logo' ? landmarks.logo : landmarks.mouth;
    const place = computeFeederPlacement({
      port,
      bounds: landmarks.bounds,
      spriteNaturalW: this._naturalW,
      spriteNaturalH: this._naturalH,
      align: this.feeder.align,
      portKind: this.targetPort,
      flipX: this.feeder.flipX,
    });

    const isRam = this.feeder.mode === 'ram';
    const startX = Math.max(screenW + place.width * 0.55, place.cx + 210);
    const windupOffsetX = 34;
    const watchX = place.cx + (this.feeder.align.watchOffset?.[0] ?? 108) * 0.62;
    const watchY = place.cy + (this.feeder.align.watchOffset?.[1] ?? 16) * 0.4;

    let x = place.cx;
    let y = place.cy;
    let rot = 0;
    let alpha = 1;
    let showOrb = false;
    let orbX = place.ballX;
    let orbY = place.ballY;
    let orbR = Math.max(10, Math.min(16, place.height * 0.068));

    if (this.phase === 'slide_in') {
      const dur = 0.42;
      const p = Math.min(1, this.phaseTime / dur);
      const u = easeOutQuint(p);
      x = startX + (place.cx + windupOffsetX - startX) * u;
      y = place.cy;
      this._setFrame(1);
      if (isRam) {
        showOrb = true;
        orbX = place.ballX + (x - place.cx);
        orbY = place.ballY;
      }
      if (p >= 1) {
        this.phase = 'windup';
        this.phaseTime = 0;
        const pinKey = this.targetPort === 'logo' ? 'darioLogoPinned' : 'darioMouthPinned';
        this.hooks.onDarioQuip?.(this._pickLine(pinKey), 'sweat', 1800);
        if (this.hadBandaid && !this.bandaidPeelFired) {
          this.bandaidPeelFired = true;
          this.hooks.onPeelBandaid?.(0.95);
        }
      }
    } else if (this.phase === 'windup') {
      const dur = 0.28;
      const p = Math.min(1, this.phaseTime / dur);
      const u = easeInOutQuad(p);
      x = place.cx + windupOffsetX + 20 * u;
      y = place.cy - 4 * u;
      rot = isRam ? 0.16 * u : 0;
      this._setFrame(2);
      if (isRam) {
        showOrb = true;
        orbX = place.ballX + (x - place.cx);
        orbY = place.ballY + (y - place.cy);
      }
      if (p >= 1) {
        this.phase = 'jam';
        this.phaseTime = 0;
      }
    } else if (this.phase === 'jam') {
      const lungeDur = 0.085;
      const holdDur = 0.36;
      const total = lungeDur + holdDur;
      const p = Math.min(1, this.phaseTime / total);
      if (this.phaseTime <= lungeDur) {
        const u = easeInCubic(this.phaseTime / lungeDur);
        x = place.cx + (windupOffsetX + 20) * (1 - u);
        y = place.cy;
        rot = isRam ? 0.16 * (1 - u) - 0.22 * u : 0;
      } else {
        const jitter = Math.sin(this.phaseTime * 55) * 2.2;
        x = place.cx - 4 + jitter;
        y = place.cy + jitter * 0.4;
        rot = isRam ? -0.22 : 0;
      }
      this._setFrame(3);
      if (!this.jamHitFired && this.phaseTime >= lungeDur) {
        this.jamHitFired = true;
        this.darioKickVel.x -= 130;
        this._squashVel += 7.5;
        this.hooks.onSfx?.(this.targetPort === 'logo' ? 'logo_stuff' : 'dafeiyu_poke');
        const stKey = this.targetPort === 'logo' ? 'darioLogoStuffed' : 'darioMouthStuffed';
        this.hooks.onDarioQuip?.(this._pickLine(stKey), 'sweat', 2200);
      }
      if (isRam) {
        showOrb = true;
        const swallowU = Math.max(0, (this.phaseTime - lungeDur) / holdDur);
        orbX = port.x + (landmarks.belly.x - port.x) * swallowU * 0.65;
        orbY = port.y + (landmarks.belly.y - port.y) * swallowU * 0.65;
        orbR *= 1 - swallowU * 0.38;
      }
      if (p >= 1) {
        this.phase = 'pack';
        this.phaseTime = 0;
      }
    } else if (this.phase === 'pack') {
      const dur = 0.24;
      const p = Math.min(1, this.phaseTime / dur);
      const u = easeOutCubic(p);
      x = place.cx + 16 * u;
      y = place.cy;
      rot = isRam ? -0.22 * (1 - u) : 0;
      this._setFrame(4);
      if (!this.packFired) {
        this.packFired = true;
        this.hooks.onSfx?.('dafeiyu_gulp');
        if (this.hadBandaid) this.hooks.onSnapBandaid?.();
        const cb = this.onSwallowedCb;
        this.onSwallowedCb = null;
        cb?.();
      }
      if (p >= 1) {
        this.phase = 'watch';
        this.phaseTime = 0;
        const doneKey = this.hadBandaid
          ? 'bandaidDone'
          : this.targetPort === 'logo'
            ? 'logoDone'
            : 'mouthDone';
        this._setBubble(this._pickLine(doneKey));
      }
    } else if (this.phase === 'watch') {
      const u = easeOutCubic(Math.min(1, this.phaseTime / 0.32));
      x = place.cx + 16 + (watchX - (place.cx + 16)) * u;
      y = place.cy + (watchY - place.cy) * u;
      this._setFrame(4);
      if (blowoutActive && !this.watchLineUpdated) {
        this.watchLineUpdated = true;
        this._setBubble(this._pickLine('blowoutWatch'));
      }
      if (!blowoutActive && this.phaseTime >= (this.watchLineUpdated ? 1.8 : 1.15)) {
        this.phase = 'slide_out';
        this.phaseTime = 0;
        this._setBubble(null);
      }
    } else if (this.phase === 'slide_out') {
      const dur = 0.36;
      const p = Math.min(1, this.phaseTime / dur);
      const u = easeInCubic(p);
      x = watchX + (startX - watchX) * u;
      y = watchY;
      alpha = 1 - u;
      this._setFrame(1);
      if (p >= 1) {
        this.reset();
        return;
      }
    }

    this.sprite.position.set(x, y);
    this.sprite.scale.set(place.scaleX, place.scaleY);
    this.sprite.rotation = rot;
    this.sprite.alpha = alpha;

    const dx = x - place.cx;
    const dy = y - place.cy;
    this._lastHeadRect = {
      x: place.headRect.x + dx,
      y: place.headRect.y + dy,
      w: place.headRect.w,
      h: place.headRect.h,
    };

    if (showOrb) {
      this._drawOrb(orbX, orbY, orbR, alpha);
    } else {
      this.ballGfx.clear();
      this.ballGfx.visible = false;
    }

    if (this.bubbleSprite.visible) {
      const bw = this.bubbleSprite.width || 160;
      const bx = Math.max(bw * 0.5 + 8, Math.min(screenW - bw * 0.5 - 8, x));
      let by = Math.max(38, this._lastHeadRect.y - 6);
      if (this._darioBubbleRect) {
        const dbTop = this._darioBubbleRect.top ?? this._darioBubbleRect.y ?? 0;
        const dbBottom = this._darioBubbleRect.bottom ?? (dbTop + (this._darioBubbleRect.h ?? 36));
        if (by < dbBottom + 6) {
          by = Math.max(38, dbTop - 6);
        }
      }
      this.bubbleSprite.position.set(bx, by);
    }
  }
}
