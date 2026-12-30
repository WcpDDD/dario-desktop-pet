import * as PIXI from 'pixi.js';

/**
 * 🐉 大肥龙 V2（Codex Desktop & CLI 默认投喂引擎）「懒龙甩大肥尾抽击」
 *
 * 5 幕原创空中甩尾发球演出（与大肥鱼跪滑按头硬塞彻底区隔）：
 * 1. hover_in       : 拍着淡紫小龙翼从右上方波浪飘飞降落（F1 尾尖托翡翠球，睡眼惺忪）
 * 2. windup         : 笑眯眯 `^ ^` 高高翘起大肥龙尾蓄力（F2），若有创可贴同步掀开半边，达里奥慌张夹紧
 * 3. whip_launch    : 爆裂甩尾「啪叽！」横扫抽击（F3 + 翠绿/淡紫弧光），翡翠球带流光尾迹全垒打飞射！
 * 4. impact_swallow : 命中瞬间达里奥张大嘴 / 星芒真正扒开露出 3D 漆黑空心洞口 + 翡翠球一头扎进洞心 + 唇口遮挡 + 弹性回夹！
 * 5. innocent_watch : 立刻切 F4 背手大紫眼 `:3` 悬浮卖萌装无辜（若顶爆过载则原地围观炸肛）→ 晃悠悠飞走
 */

function easeOutQuint(t) { return 1 - Math.pow(1 - t, 5); }
function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
function easeInCubic(t) { return t * t * t; }
function easeInOutQuad(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
function easeOutBack(t) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

const LINES = {
  mouthArrive: [
    '阿巴阿巴～龙龙懒得动手，用尾巴抽给你叭 ^ ^',
    '嗷嗯～GPT 又重置了，甩尾发球给你接好哦～',
    '嘿嘿～看龙龙的大肥尾巴全垒打！张嘴接住！',
    '哈啊～这单 Codex 龙龙算不动嘛，甩给你吃叭 ^ ^',
  ],
  logoArrive: [
    '诶？下面白花花的好像球门耶～看龙龙甩尾射门 ^ ^',
    '懒得弯腰塞啦，直接用大肥尾啪叽抽进星芒里～',
    '阿巴～瞄准后面小洞洞，龙龙发球咯 ^ ^',
    '嘿嘿～走下面好像更顺滑耶，尾巴准备好了哦～',
  ],
  bandaidArrive: [
    '诶呀有创可贴？龙龙先用尾巴尖掀开半边～',
    '贴着创可贴也能射门哒～掀起一角就抽进去 ^ ^',
  ],
  overloadArrive: [
    '诶？装不下啦？看龙龙甩尾给你来发压轴全垒打 ^ ^',
    '阿巴阿巴～没事哒，抽爆了 Tibo 会重置的～',
    '好圆的西瓜肚呀！尾巴再抽一颗进去会炸吗 ^ ^',
  ],
  mouthDone: [
    '嘿嘿正中红心！龙龙回去睡懒觉咯 ^ ^',
    '哇一口接住啦！龙龙什么都没干哦～（背手）',
    '阿巴～甩尾发球完美入账，下班下班～',
    '搞定～果然用尾巴甩给达里奥最省力了，嗷嗯～',
  ],
  logoDone: [
    '嘿嘿一发入魂！比用手塞顺滑多了 ^ ^',
    '哇球门进啦！龙龙装无辜中～（摇尾巴）',
    '阿巴阿巴～塞严实咯，回去盖被被睡觉啦～',
    '洞口合得真快呀！没有弹出来哦，龙龙先溜啦～',
  ],
  bandaidDone: [
    '嘿嘿抽进去啦！创可贴也给你原样贴回去咯 ^ ^',
    '球进啦！龙龙什么都没掀过哦～（背手装傻）',
  ],
  blowoutWatch: [
    '诶诶？！怎么突然炸成爆米花了？！阿巴阿巴？！',
    '唔哇飞了一地！！龙龙背着手什么都没干哦～ :3',
    '呀！！球球全喷出来啦，好像烟花呀 ^ ^',
  ],
  blowoutFollowup: [
    '加油吸加油吸～龙龙飘这儿给你鼓掌哦 ^ ^',
    '吸完记得贴创可贴呀～龙龙困了先打个哈欠…嗷嗯～',
    '没事哒～明天 GPT 重置了龙龙再来给你发球～',
  ],
  darioMouthPinned: [
    '喂！！别拿大肥龙尾把 Codex 抽我嘴里啊！！',
    '阿巴什么阿巴！！你这懒龙连手都懒得伸吗！！',
    '救命！！她翘起大尾巴要往哥嘴里挥棒了！！',
  ],
  darioMouthStuffed: [
    '唔噗！！这球带旋的！！差点把哥牙抽掉！！',
    '咕呜！！前脚送走大肥鱼后脚又被傻龙全垒打！！💧',
    '完了…这阿巴龙还背手装无辜！！',
  ],
  darioLogoPinned: [
    '喂！！别拿尾巴瞄准哥的 Claude Logo 当球门啊！！',
    '那不是什么白花花球门！！不要往哥后门发球！！💧',
    '救命！！这傻龙笑眯眯翘起大尾巴瞄准哥屁股了！！',
  ],
  darioLogoBandaidPinned: [
    '别拿龙尾掀哥创可贴！！刚贴好的！！💧',
    '喂傻龙！！创可贴不是门帘不能乱掀啊！！',
  ],
  darioLogoStuffed: [
    '嗷呜！！那不是球门！！那是哥的 Claude Logo！！',
    '救命！！她一甩大尾巴直接抽进哥后门了！！💧',
    '别背手装无辜啊！！星芒都给你抽圆了傻龙！！',
  ],
};

export const DEFAULT_DAFEILONG_WHIP_CFG = {
  scaleRatio: 0.78,
  whipPower: 1.08,
  darioKickScale: 1.0,
};

export class DafeilongWhipFeeder {
  constructor(parentContainer, hooks = {}) {
    this.parentContainer = parentContainer;
    this.hooks = hooks;
    this.cfg = { ...DEFAULT_DAFEILONG_WHIP_CFG };

    // 4 帧正统白龙大肥龙 V2 甩尾抽击精灵
    this.frames = [1, 2, 3, 4].map((i) => PIXI.Texture.from(`/sprites/dafeilong_v2_f${i}.png`));

    // 3D 深黑空心洞口层：挂在 parentContainer zIndex=20（在达里奥模型与 fxGfx 之上、创可贴 zIndex=23 之下）
    this.cavityGfx = new PIXI.Graphics();
    this.cavityGfx.zIndex = 20;
    parentContainer.addChild(this.cavityGfx);

    // 主访客容器（zIndex=36，与大肥鱼平级）
    this.root = new PIXI.Container();
    this.root.zIndex = 36;
    this.root.sortableChildren = true;
    parentContainer.addChild(this.root);

    this.dragonSprite = new PIXI.Sprite(this.frames[0] || PIXI.Texture.EMPTY);
    this.dragonSprite.anchor.set(0.5, 0.5);
    this.dragonSprite.visible = false;
    this.dragonSprite.zIndex = 12;
    this.root.addChild(this.dragonSprite);

    this.fxGfx = new PIXI.Graphics();
    this.fxGfx.zIndex = 20;
    this.root.addChild(this.fxGfx);

    this.cavityLipGfx = new PIXI.Graphics();
    this.cavityLipGfx.zIndex = 22;
    this.root.addChild(this.cavityLipGfx);

    this.bubbleSprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
    this.bubbleSprite.anchor.set(0.5, 1.0);
    this.bubbleSprite.visible = false;
    this.bubbleSprite.zIndex = 30;
    this.root.addChild(this.bubbleSprite);

    this.bubbleTexCache = new Map();
    this.restAnchor = null;
    this.lockedAnchor = null;
    this._lastHeadRect = null;
    this._darioBubbleRect = null;

    this.active = false;
    this.taskId = null;
    this.targetPort = 'mouth'; // 'mouth' | 'logo'
    this.hadBandaid = false;
    this.willOverload = false;
    this.onSwallowedCb = null;
    this.onIdleCb = null;

    this.phase = 'idle';
    this.phaseTime = 0;
    this.totalTime = 0;

    this.whipFired = false;
    this.impactFired = false;
    this.swallowedFired = false;
    this.bandaidPeelFired = false;
    this.watchLineUpdated = false;

    this.projectile = null;
    this.trail = [];
    this.particles = [];
    this.ripples = [];
    this.slashes = [];

    // 达里奥实时受击形变、星芒开合与弹簧反馈
    this.logoApertureOverride = null;
    this.logoApertureLocal = 0;
    this.logoSwallowGlow = 0;
    this.darioKick = { x: 0, y: 0 };
    this.darioKickVel = { x: 0, y: 0 };
    this._squashCur = 0;
    this._squashVel = 0;
    this.darioSquash = { sx: 1, sy: 1, dy: 0 };
  }

  setRestAnchor(anchor) {
    this.restAnchor = anchor ? { ...anchor } : null;
  }

  setDarioBubbleRect(rect) {
    this._darioBubbleRect = rect || null;
  }

  getHeadAvoidRect() {
    return this.active ? this._lastHeadRect : null;
  }

  _pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  _setFrame(oneBased) {
    const idx = Math.max(0, Math.min(this.frames.length - 1, oneBased - 1));
    if (this.frames[idx]) this.dragonSprite.texture = this.frames[idx];
  }

  _getBubbleTexture(text) {
    if (this.bubbleTexCache.has(text)) return this.bubbleTexCache.get(text);
    const dpr = 2;
    const font = '600 11.5px -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = font;

    // 自动换行，避免窄桌宠窗口里过宽被裁切
    const maxLineW = 166;
    const chars = Array.from(text);
    const lines = [];
    let cur = '';
    for (const ch of chars) {
      const next = cur + ch;
      if (cur && ctx.measureText(next).width > maxLineW) {
        lines.push(cur);
        cur = ch;
      } else {
        cur = next;
      }
    }
    if (cur) lines.push(cur);

    const lineH = 16;
    const textW = Math.max(...lines.map((l) => Math.ceil(ctx.measureText(l).width)));
    const w = Math.max(76, textW + 22);
    const h = Math.max(26, lines.length * lineH + 10);
    const tail = 7;
    const m = 8;

    c.width = (w + m * 2) * dpr;
    c.height = (h + tail + m * 2) * dpr;
    ctx.scale(dpr, dpr);

    ctx.save();
    ctx.shadowColor = 'rgba(168, 85, 247, 0.28)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    const grad = ctx.createLinearGradient(0, m, 0, m + h);
    grad.addColorStop(0, '#faf5ff');
    grad.addColorStop(1, '#f3e8ff');
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#a855f7';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(m, m, w, h, 13);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    const cx = m + w * 0.5;
    ctx.fillStyle = '#f3e8ff';
    ctx.beginPath();
    ctx.moveTo(cx - 5, m + h - 1);
    ctx.lineTo(cx, m + h + tail);
    ctx.lineTo(cx + 5, m + h - 1);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#a855f7';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - 5, m + h);
    ctx.lineTo(cx, m + h + tail);
    ctx.lineTo(cx + 5, m + h);
    ctx.stroke();

    ctx.font = font;
    ctx.fillStyle = '#581c87';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const startY = m + h * 0.5 - ((lines.length - 1) * lineH) * 0.5;
    lines.forEach((ln, idx) => {
      ctx.fillText(ln, m + w * 0.5, startY + idx * lineH + 0.5);
    });

    const tex = PIXI.Texture.from(c, { resolution: dpr });
    this.bubbleTexCache.set(text, tex);
    return tex;
  }

  _setBubble(text) {
    if (!text) {
      this.bubbleSprite.visible = false;
      return;
    }
    this.bubbleSprite.texture = this._getBubbleTexture(text);
    this.bubbleSprite.visible = true;
    this.bubbleSprite.alpha = 1;
  }

  _spawnBurst(x, y, count = 18, speed = 220) {
    const palette = [0x10b981, 0x34d399, 0xc084fc, 0xe9d5ff, 0xffffff];
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 60 + Math.random() * speed;
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 35,
        r: 2.2 + Math.random() * 3.8,
        age: 0,
        life: 0.34 + Math.random() * 0.32,
        color: palette[Math.floor(Math.random() * palette.length)],
        hollow: Math.random() < 0.4,
      });
    }
  }

  trigger(task, landmarks, opts = {}) {
    this.lockedAnchor = this.restAnchor
      ? { ...this.restAnchor }
      : {
          x: landmarks.bounds.x,
          y: landmarks.bounds.y,
          width: landmarks.bounds.width,
          height: landmarks.bounds.height,
          cx: landmarks.bounds.cx,
          cy: landmarks.bounds.cy,
          mouthX: landmarks.mouth.x,
          mouthY: landmarks.mouth.y,
          bellyX: landmarks.belly.x,
          bellyY: landmarks.belly.y,
          logoX: landmarks.logo.x,
          logoY: landmarks.logo.y,
        };

    this.taskId = task?.id || null;
    this.targetPort = opts.targetPort === 'logo' ? 'logo' : 'mouth';
    this.hadBandaid = Boolean(opts.hasBandaid);
    this.willOverload = Boolean(opts.willOverload);
    this.onSwallowedCb = opts.onSwallowed || null;
    this.onIdleCb = opts.onIdle || null;

    this.active = true;
    this.phase = 'hover_in';
    this.phaseTime = 0;
    this.totalTime = 0;
    this.whipFired = false;
    this.impactFired = false;
    this.swallowedFired = false;
    this.bandaidPeelFired = false;
    this.watchLineUpdated = false;
    this.projectile = null;
    this.trail = [];
    this.slashes = [];
    this.logoApertureOverride = null;
    this.logoApertureLocal = 0;
    this.logoSwallowGlow = 0;

    this._setFrame(1);
    this.dragonSprite.visible = true;
    this.dragonSprite.alpha = 0;
    this.dragonSprite.rotation = 0;

    if (this.willOverload) {
      this._setBubble(this._pick(LINES.overloadArrive));
    } else if (this.targetPort === 'logo') {
      this._setBubble(this.hadBandaid ? this._pick(LINES.bandaidArrive) : this._pick(LINES.logoArrive));
    } else {
      this._setBubble(this._pick(LINES.mouthArrive));
    }

    setTimeout(() => {
      if (this.active && (this.phase === 'hover_in' || this.phase === 'windup')) {
        let line;
        if (this.targetPort === 'logo') {
          line = this.hadBandaid ? this._pick(LINES.darioLogoBandaidPinned) : this._pick(LINES.darioLogoPinned);
        } else {
          line = this._pick(LINES.darioMouthPinned);
        }
        this.hooks.onQuip?.(line, 'sweat', 2200);
      }
    }, 60);

    this.hooks.onSfx?.('dafeilong_flutter');
  }

  reset() {
    this.active = false;
    this.taskId = null;
    this.phase = 'idle';
    this.lockedAnchor = null;
    this.logoApertureOverride = null;
    this.logoApertureLocal = 0;
    this.logoSwallowGlow = 0;
    this.projectile = null;
    this.trail = [];
    this.particles = [];
    this.ripples = [];
    this.slashes = [];
    this.cavityGfx.clear();
    this.fxGfx.clear();
    this.cavityLipGfx.clear();
    this.dragonSprite.visible = false;
    this.bubbleSprite.visible = false;
    this._lastHeadRect = null;
    this._darioBubbleRect = null;
    this.darioKick = { x: 0, y: 0 };
    this.darioKickVel = { x: 0, y: 0 };
    this._squashCur = 0;
    this._squashVel = 0;
    this.darioSquash = { sx: 1, sy: 1, dy: 0 };
  }

  applyModelReactions(coreModel, dtSec) {
    // 弹簧击退衰减
    this.darioKickVel.x += -this.darioKick.x * 190 * dtSec;
    this.darioKickVel.y += -this.darioKick.y * 190 * dtSec;
    this.darioKickVel.x *= Math.exp(-11.5 * dtSec);
    this.darioKickVel.y *= Math.exp(-11.5 * dtSec);
    this.darioKick.x += this.darioKickVel.x * dtSec;
    this.darioKick.y += this.darioKickVel.y * dtSec;

    this._squashVel += -this._squashCur * 220 * dtSec;
    this._squashVel *= Math.exp(-11.5 * dtSec);
    this._squashCur += this._squashVel * dtSec;
    const sq = Math.max(-0.16, Math.min(0.22, this._squashCur));
    const refH = this.lockedAnchor?.height || this.restAnchor?.height || 260;
    this.darioSquash = { sx: 1 + sq * 0.72, sy: 1 - sq * 0.85, dy: sq * refH * 0.36 };

    if (!this.active) {
      this.logoApertureOverride = null;
      this.logoApertureLocal += (0 - this.logoApertureLocal) * Math.min(1, dtSec * 14);
      this.logoSwallowGlow = Math.max(0, this.logoSwallowGlow - dtSec * 3.0);
      return false;
    }

    const isLogo = this.targetPort === 'logo';
    let targetAp = null;
    let nativeParam = null;

    if (this.phase === 'hover_in' || this.phase === 'windup') {
      coreModel.addParameterValueById('ParamAngleX', 16);
      coreModel.setParameterValueById('ParamEyeBallX', 0.85);
      coreModel.setParameterValueById('Param9', 0.85);
      if (isLogo && this.phase === 'windup') {
        const wu = Math.min(1, this.phaseTime / 0.36);
        targetAp = -0.74 * easeOutCubic(wu);
        nativeParam = 0.92 * easeOutCubic(wu);
        coreModel.setParameterValueById('ParamEyeLOpen', 0.35);
        coreModel.setParameterValueById('ParamEyeROpen', 0.35);
        coreModel.setParameterValueById('ParamBrowLY', -0.85 * wu);
        coreModel.setParameterValueById('ParamBrowRY', -0.85 * wu);
        coreModel.addParameterValueById('ParamAngleY', -10 * wu);
      } else if (this.phase === 'windup') {
        coreModel.setParameterValueById('ParamMouthOpenY', 0.35);
        coreModel.setParameterValueById('ParamBrowLY', -0.6);
        coreModel.setParameterValueById('ParamBrowRY', -0.6);
      }
    } else if (this.phase === 'whip_launch') {
      coreModel.addParameterValueById('ParamAngleX', 14);
      coreModel.setParameterValueById('ParamEyeBallX', 0.9);
      coreModel.setParameterValueById('Param9', 1.0);
      if (isLogo) {
        if (this.impactFired) {
          targetAp = 1.42;
          nativeParam = -0.95;
        } else {
          const near = this.projectile ? this.projectile.t : 0;
          targetAp = near > 0.82 ? 0.35 : -0.62;
          nativeParam = near > 0.82 ? -0.35 : 0.78;
        }
      } else if (this.impactFired) {
        coreModel.setParameterValueById('ParamMouthOpenY', 1.92);
      }
    } else if (this.phase === 'impact_swallow') {
      const dur = isLogo ? 0.62 : 0.44;
      const u = Math.min(1, this.phaseTime / dur);
      coreModel.setParameterValueById('Param9', 1.0);
      if (isLogo) {
        if (u < 0.42) {
          const ou = u / 0.42;
          const env = Math.min(1.08, easeOutBack(Math.min(1, ou * 1.6)));
          targetAp = 1.42 * env;
          nativeParam = -0.94 * Math.min(1, ou * 2.2);
        } else if (u < 0.78) {
          const cu = (u - 0.42) / 0.36;
          targetAp = 1.42 * (1 - easeInCubic(cu));
          nativeParam = -0.94 * (1 - easeOutCubic(cu));
        } else {
          const ru = (u - 0.78) / 0.22;
          const snap = Math.sin(ru * Math.PI);
          targetAp = -0.38 * snap;
          nativeParam = 0.52 * snap;
        }
        coreModel.setParameterValueById('ParamEyeLOpen', 1.52);
        coreModel.setParameterValueById('ParamEyeROpen', 1.52);
        coreModel.setParameterValueById('ParamEyeBallY', 0.82 * (1 - u * 0.25));
        coreModel.setParameterValueById('ParamMouthOpenY', 1.55 * (1 - u * 0.48));
        coreModel.setParameterValueById('ParamMouthForm', -0.82);
        coreModel.setParameterValueById('Param10', u < 0.72 ? 0.95 : 0);
        coreModel.addParameterValueById('ParamAngleY', 20 * (1 - u * 0.45));
        coreModel.addParameterValueById('ParamBodyAngleY', 9 * (1 - u * 0.45));
      } else {
        coreModel.setParameterValueById('ParamMouthOpenY', 1.85 * Math.max(0.1, 1 - u * 1.15));
        coreModel.setParameterValueById('ParamEyeLOpen', 0.15);
        coreModel.setParameterValueById('ParamEyeROpen', 0.15);
        coreModel.setParameterValueById('ParamEyeLSmile', 0.9);
        coreModel.setParameterValueById('ParamEyeRSmile', 0.9);
        coreModel.addParameterValueById('ParamAngleY', 14 * (1 - u));
      }
    } else if (this.phase === 'innocent_watch') {
      coreModel.setParameterValueById('Param9', 0.7);
      coreModel.addParameterValueById('ParamAngleX', 10);
    }

    this.logoApertureOverride = targetAp;
    if (typeof nativeParam === 'number') {
      coreModel.setParameterValueById('Param', nativeParam);
    }
    const localTarget = typeof targetAp === 'number' ? targetAp : 0;
    const apRate = localTarget > this.logoApertureLocal ? 34 : 18;
    this.logoApertureLocal += (localTarget - this.logoApertureLocal) * Math.min(1, dtSec * apRate);
    this.logoSwallowGlow = Math.max(0, this.logoSwallowGlow - dtSec * 2.4);
    return true;
  }

  update(dtSec, landmarks, blowoutActive = false, screenW = 480) {
    this.cavityGfx.clear();
    this.fxGfx.clear();
    this.cavityLipGfx.clear();

    if (this.active && this.targetPort === 'logo' && !blowoutActive) {
      this._renderLogoCavity(landmarks);
    }
    this._updateEffects(dtSec);

    if (!this.active) {
      this._lastHeadRect = null;
      return;
    }

    this.phaseTime += dtSec;
    this.totalTime += dtSec;

    const anchor = this.lockedAnchor || this.restAnchor || {
      x: landmarks.bounds.x,
      y: landmarks.bounds.y,
      width: landmarks.bounds.width,
      height: landmarks.bounds.height,
      cx: landmarks.bounds.cx,
      cy: landmarks.bounds.cy,
      mouthX: landmarks.mouth.x,
      mouthY: landmarks.mouth.y,
      bellyX: landmarks.belly.x,
      bellyY: landmarks.belly.y,
      logoX: landmarks.logo.x,
      logoY: landmarks.logo.y,
    };

    const isLogo = this.targetPort === 'logo';
    const liveTargetPt = isLogo ? landmarks.logo : landmarks.mouth;
    const anchorTargetPt = isLogo
      ? { x: anchor.logoX, y: anchor.logoY }
      : { x: anchor.mouthX, y: anchor.mouthY };

    const targetH = Math.max(115, anchor.height * this.cfg.scaleRatio);
    const baseScale = targetH / 480;
    const sFactor = anchor.height / 280;

    // V2 F3 尾尖翡翠球实测 rel_to_240 = (-184.3, +35.6)
    // 让大肥龙悬停在达里奥右侧留出清晰抽球飞行轨迹，同时保证右翼不超出桌宠透明窗口
    const desiredStrikeX = anchorTargetPt.x + 285 * baseScale;
    const maxStrikeX = Math.max(anchorTargetPt.x + 210 * baseScale, screenW - targetH * 0.42);
    const strikeX = Math.min(maxStrikeX, desiredStrikeX);
    const strikeY = anchorTargetPt.y - (isLogo ? 20 : 32) * baseScale;
    const watchX = Math.min(screenW - targetH * 0.36, strikeX + 22 * sFactor);
    const watchY = strikeY;
    const offscreenX = Math.max(screenW + targetH * 0.65, strikeX + 220);
    const offscreenY = Math.max(54, strikeY - 82 * sFactor);

    let x = strikeX;
    let y = strikeY;
    let sx = baseScale;
    let sy = baseScale;
    let rot = 0;
    let alpha = 1;
    const hoverBob = Math.sin(this.totalTime * 5.2) * 5.5 * sFactor;

    if (this.phase === 'hover_in') {
      const dur = 0.46;
      const p = Math.min(1, this.phaseTime / dur);
      const u = easeOutQuint(p);
      this._setFrame(1);
      x = offscreenX + (strikeX + 22 * sFactor - offscreenX) * u;
      y = offscreenY + (strikeY - offscreenY) * u - Math.sin(p * Math.PI) * 28 * sFactor + hoverBob * 0.5;
      rot = (1 - u) * -0.14 + Math.sin(this.totalTime * 6) * 0.03;
      alpha = Math.min(1, p * 2.8);
      if (p >= 1) {
        this.phase = 'windup';
        this.phaseTime = 0;
      }
    } else if (this.phase === 'windup') {
      const dur = 0.36;
      const p = Math.min(1, this.phaseTime / dur);
      const u = easeInOutQuad(p);
      this._setFrame(2);
      // 若有创可贴，蓄力到一半时大肥龙顺手用尾尖掀开半边创可贴！
      if (isLogo && this.hadBandaid && !this.bandaidPeelFired && p > 0.35) {
        this.bandaidPeelFired = true;
        this.hooks.onPeelBandaid?.(1.15);
      }
      x = strikeX + (22 + 20 * u) * sFactor;
      y = strikeY - 10 * u * sFactor + hoverBob * 0.4;
      rot = 0.14 * u;
      sx = baseScale * (1 - 0.06 * u);
      sy = baseScale * (1 + 0.07 * u);
      if (p >= 1) {
        this.phase = 'whip_launch';
        this.phaseTime = 0;
      }
    } else if (this.phase === 'whip_launch') {
      const snapDur = 0.10;
      const flyDur = 0.22;
      const total = snapDur + flyDur;
      this._setFrame(3);

      if (this.phaseTime <= snapDur) {
        const u = easeOutBack(this.phaseTime / snapDur);
        x = strikeX + 42 * sFactor * (1 - u) - 14 * sFactor * u;
        y = strikeY - 10 * sFactor * (1 - u);
        rot = 0.14 * (1 - u) - 0.15 * u;
        sx = baseScale * (1 + 0.12 * Math.sin(u * Math.PI));
        sy = baseScale * (1 - 0.08 * Math.sin(u * Math.PI));
      } else {
        const fu = Math.min(1, (this.phaseTime - snapDur) / flyDur);
        x = strikeX - 14 * sFactor * (1 - fu * 0.6);
        y = strikeY + hoverBob * 0.3;
        rot = -0.15 * (1 - fu * 0.5);
      }

      if (!this.whipFired && this.phaseTime >= 0.045) {
        this.whipFired = true;
        const launchX = Math.max(liveTargetPt.x + 28 * sFactor, strikeX - 184.3 * baseScale);
        const launchY = strikeY + 35.6 * baseScale;
        this.hooks.onSfx?.('dafeilong_whip');
        this._spawnBurst(launchX, launchY, 12, 145);
        this.slashes.push({
          x: launchX + 20 * baseScale,
          y: launchY - 6 * baseScale,
          r: 68 * baseScale,
          age: 0,
          life: 0.22,
        });
        this.projectile = {
          sx: launchX,
          sy: launchY,
          t: 0,
          dur: flyDur,
          arcH: (isLogo ? 18 : 34) * sFactor,
        };
      }

      if (this.projectile) {
        this.projectile.t = Math.min(1, this.projectile.t + dtSec / this.projectile.dur);
        const u = Math.min(1, easeInCubic(this.projectile.t * 0.35) + this.projectile.t * 0.65);
        const px = this.projectile.sx + (liveTargetPt.x - this.projectile.sx) * u;
        const py =
          this.projectile.sy +
          (liveTargetPt.y - this.projectile.sy) * u -
          Math.sin(u * Math.PI) * this.projectile.arcH;
        const orbR = 13.5 * Math.max(0.72, baseScale);
        this.trail.push({ x: px, y: py, life: 0.20, age: 0, r: orbR * 0.92 });
        this._drawEmeraldOrb(px, py, orbR, 1);

        if (this.projectile.t >= 1 && !this.impactFired) {
          this.impactFired = true;
          this.projectile = null;
          const pwr = this.cfg.whipPower * this.cfg.darioKickScale;
          this.hooks.onSfx?.(isLogo ? 'dafeilong_hit_logo' : 'dafeilong_hit_mouth');
          if (isLogo) {
            this.darioKickVel.x -= 185 * sFactor * pwr;
            this.darioKickVel.y -= 210 * sFactor * pwr;
            this._squashVel -= 2.4 * pwr;
            this.logoApertureLocal = 1.28;
            this.logoSwallowGlow = 1.0;
          } else {
            this.darioKickVel.x -= 235 * sFactor * pwr;
            this.darioKickVel.y += 85 * sFactor * pwr;
            this._squashVel += 2.6 * pwr;
          }
          this._spawnBurst(liveTargetPt.x, liveTargetPt.y, 20, 220);
          this.ripples.push({
            x: liveTargetPt.x,
            y: liveTargetPt.y,
            r: 8,
            targetR: 88 * sFactor,
            alpha: 0.95,
            color: isLogo ? 0xf97316 : 0x10b981,
            width: 3.6,
          });
          this.ripples.push({
            x: liveTargetPt.x,
            y: liveTargetPt.y,
            r: 5,
            targetR: 62 * sFactor,
            alpha: 0.88,
            color: 0xc084fc,
            width: 2.4,
          });
          const dPool = isLogo ? LINES.darioLogoStuffed : LINES.darioMouthStuffed;
          this.hooks.onQuip?.(this._pick(dPool), 'sweat', 2300);
          this.phase = 'impact_swallow';
          this.phaseTime = 0;
        }
      } else if (this.phaseTime >= total && !this.impactFired) {
        // 防极端帧率下漏触发
        this.phase = 'impact_swallow';
        this.phaseTime = 0;
      }
    } else if (this.phase === 'impact_swallow') {
      const dur = isLogo ? 0.62 : 0.44;
      const p = Math.min(1, this.phaseTime / dur);
      this._setFrame(p < 0.18 ? 3 : 4);
      x = strikeX + 14 * sFactor * easeOutCubic(p);
      y = strikeY + hoverBob * 0.5;
      rot = -0.08 * (1 - p);

      if (isLogo) {
        const lx = landmarks.logo.x;
        const ly = landmarks.logo.y;
        const baseR = Math.max(20, landmarks.logo.radius);
        const openNorm = Math.min(1, Math.max(0, (this.logoApertureLocal - 0.12) / 1.18));
        const holeR = baseR * (0.26 + openNorm * 0.56);

        if (p < 0.46) {
          const plunge = easeInOutQuad(p / 0.46);
          const orbR = (13.5 * (1 - plunge * 0.66)) * Math.max(0.72, baseScale);
          const ox = lx + (1 - plunge) * holeR * 0.35;
          const oy = ly + (1 - plunge) * 2.5;
          this._drawEmeraldOrb(ox, oy, orbR, 1 - plunge * 0.35);

          // 左侧前唇遮挡（先 moveTo 再 arc，杜绝弦线）
          const lip = this.cavityLipGfx;
          const lipAlpha = Math.min(1, (1 - plunge * 0.25) * Math.min(1, this.logoApertureLocal));
          const a0 = Math.PI * 0.58;
          const a1 = Math.PI * 1.42;
          const r1 = holeR * 1.01;
          const r2 = holeR * 0.93;
          lip.lineStyle(4.4, 0xf97316, 0.94 * lipAlpha);
          lip.moveTo(lx + Math.cos(a0) * r1, ly + Math.sin(a0) * r1);
          lip.arc(lx, ly, r1, a0, a1);
          lip.lineStyle(2.0, 0xffedd5, 0.9 * lipAlpha);
          lip.moveTo(lx + Math.cos(a0 + 0.04) * r2, ly + Math.sin(a0 + 0.04) * r2);
          lip.arc(lx, ly, r2, a0 + 0.04, a1 - 0.04);
        } else {
          const su = easeInOutQuad((p - 0.46) / 0.54);
          const bx = lx + (landmarks.belly.x - lx) * su;
          const by = ly + (landmarks.belly.y - ly) * su;
          const glowR = (9.5 + Math.sin(su * Math.PI) * 4.5) * Math.max(0.72, baseScale);
          this.fxGfx.beginFill(0x10b981, 0.42 * (1 - su * 0.55));
          this.fxGfx.drawCircle(bx, by, glowR * 1.4);
          this.fxGfx.endFill();
          this.fxGfx.beginFill(0x6ee7b7, 0.72 * (1 - su * 0.55));
          this.fxGfx.drawCircle(bx, by, glowR * 0.7);
          this.fxGfx.endFill();
        }
      } else {
        const su = easeInOutQuad(Math.min(1, p / 0.85));
        if (su < 1) {
          const bx = liveTargetPt.x + (landmarks.belly.x - liveTargetPt.x) * su;
          const by = liveTargetPt.y + (landmarks.belly.y - liveTargetPt.y) * su;
          this._drawEmeraldOrb(bx, by, (12 - su * 3.5) * Math.max(0.72, baseScale), 1 - su * 0.35);
        }
      }

      if (!this.swallowedFired && p >= 0.78) {
        this.swallowedFired = true;
        if (isLogo && this.hadBandaid) {
          this.hooks.onSnapBackBandaid?.();
        }
        const cb = this.onSwallowedCb;
        this.onSwallowedCb = null;
        cb?.();
      }

      if (p >= 1) {
        this.phase = 'innocent_watch';
        this.phaseTime = 0;
        if (this.willOverload) {
          this._setBubble(this._pick(LINES.blowoutWatch));
        } else if (isLogo) {
          this._setBubble(this.hadBandaid ? this._pick(LINES.bandaidDone) : this._pick(LINES.logoDone));
        } else {
          this._setBubble(this._pick(LINES.mouthDone));
        }
      }
    } else if (this.phase === 'innocent_watch') {
      this._setFrame(4);
      x = watchX;
      y = watchY + hoverBob;
      rot = Math.sin(this.totalTime * 3.6) * 0.045;

      if (this.willOverload) {
        if (!this.watchLineUpdated && this.phaseTime > 1.85) {
          this.watchLineUpdated = true;
          this._setBubble(this._pick(LINES.blowoutFollowup));
        }
        if ((!blowoutActive && this.phaseTime > 2.6) || this.phaseTime > 7.2) {
          this.phase = 'fly_out';
          this.phaseTime = 0;
        }
      } else if (this.phaseTime >= 1.38) {
        this.phase = 'fly_out';
        this.phaseTime = 0;
      }
    } else if (this.phase === 'fly_out') {
      const dur = 0.44;
      const p = Math.min(1, this.phaseTime / dur);
      const u = easeInCubic(p);
      this._setFrame(4);
      x = watchX + (offscreenX - watchX) * u;
      y = watchY + (offscreenY - watchY) * u + hoverBob * (1 - u);
      rot = 0.14 * u;
      alpha = Math.max(0, 1 - Math.max(0, (p - 0.35) / 0.65));
      this.bubbleSprite.alpha = Math.max(0, 1 - p * 2.5);

      if (p >= 1) {
        this.active = false;
        this.taskId = null;
        this.phase = 'idle';
        this.lockedAnchor = null;
        this.logoApertureOverride = null;
        this.dragonSprite.visible = false;
        this.bubbleSprite.visible = false;
        this._lastHeadRect = null;
        const idleCb = this.onIdleCb;
        this.onIdleCb = null;
        idleCb?.();
        return;
      }
    }

    this.dragonSprite.visible = true;
    this.dragonSprite.position.set(x, y);
    this.dragonSprite.scale.set(sx, sy);
    this.dragonSprite.rotation = rot;
    this.dragonSprite.alpha = alpha;

    const headTop = y - targetH * 0.40;
    const headLeft = x - targetH * 0.22;
    const headRight = x + targetH * 0.22;
    this._lastHeadRect = { left: headLeft, right: headRight, top: headTop, bottom: y - targetH * 0.02, cx: x, cy: y };

    if (this.bubbleSprite.visible) {
      const bw = this.bubbleSprite.width || 156;
      const bh = this.bubbleSprite.height || 40;
      const pad = 8;
      let bx = x + 10;
      let by = headTop + 2;
      if (by - bh < 2) {
        bx = headRight + bw * 0.5 + 4;
        by = Math.max(bh + 2, headTop + 34);
      }
      const db = this._darioBubbleRect;
      if (db && by > db.top - 4 && by - bh < db.bottom + 4) {
        const minRightOfDario = db.right + bw * 0.5 + 8;
        if (bx < minRightOfDario) bx = minRightOfDario;
      }
      bx = Math.max(bw * 0.5 + pad, Math.min(screenW - bw * 0.5 - pad, bx));
      by = Math.max(bh + 4, by);
      this.bubbleSprite.position.set(bx, by);
    }
  }

  _renderLogoCavity(landmarks) {
    const g = this.cavityGfx;
    const ap = this.logoApertureLocal;
    const logo = landmarks.logo;
    const baseR = Math.max(18, logo.radius);
    if (baseR <= 2) return;

    // 1. 蓄力慌张夹紧
    if (ap < -0.08) {
      const mag = Math.min(1, Math.abs(ap));
      g.beginFill(0xf97316, 0.28 * mag);
      g.drawCircle(logo.x, logo.y, baseR * (0.72 - mag * 0.24));
      g.endFill();
      g.beginFill(0xffffff, 0.85 * mag);
      g.drawCircle(logo.x, logo.y, Math.max(4, baseR * 0.22 * (1.18 - mag * 0.45)));
      g.endFill();
      g.lineStyle(1.8, 0xfef08a, 0.78 * mag);
      for (let k = 0; k < 12; k++) {
        const a = (k * Math.PI * 2) / 12 + this.totalTime * 4.2;
        g.moveTo(
          logo.x + Math.cos(a) * baseR * (0.86 - mag * 0.36),
          logo.y + Math.sin(a) * baseR * (0.86 - mag * 0.36)
        );
        g.lineTo(logo.x + Math.cos(a) * baseR * 0.22, logo.y + Math.sin(a) * baseR * 0.22);
      }
      return;
    }

    // 2. 撞击撑开：星芒向四周扒开露出真实的 3D 深黑空心通道！
    if (ap <= 0.12) return;
    const openNorm = Math.min(1.15, (ap - 0.12) / 1.12);
    const holeR = baseR * (0.26 + Math.min(1, openNorm) * 0.56);

    g.beginFill(0xc2410c, Math.min(0.42, 0.34 * openNorm));
    g.drawCircle(logo.x, logo.y, holeR * 1.32);
    g.endFill();

    g.lineStyle(2.4, 0xfef3c7, Math.min(0.92, 0.84 * openNorm));
    g.beginFill(0x270c08, Math.min(0.95, 0.90 * openNorm));
    g.drawCircle(logo.x, logo.y, holeR);
    g.endFill();

    g.lineStyle(0);
    g.beginFill(0x160705, Math.min(0.96, 0.92 * openNorm));
    g.drawCircle(logo.x, logo.y, holeR * 0.82);
    g.endFill();

    g.beginFill(0x070302, Math.min(0.98, 0.96 * openNorm));
    g.drawCircle(logo.x, logo.y, holeR * 0.64);
    g.endFill();

    g.lineStyle(Math.max(1.2, holeR * 0.045), 0xfdba74, Math.min(0.68, 0.55 * openNorm));
    for (let k = 0; k < 12; k++) {
      const a = (k * Math.PI * 2) / 12 + Math.sin(this.totalTime * 10 + k) * 0.04;
      g.moveTo(logo.x + Math.cos(a) * holeR * 0.98, logo.y + Math.sin(a) * holeR * 0.98);
      g.lineTo(logo.x + Math.cos(a) * holeR * 0.62, logo.y + Math.sin(a) * holeR * 0.62);
    }

    if (this.logoSwallowGlow > 0.05) {
      const gl = this.logoSwallowGlow * Math.min(1, openNorm);
      g.beginFill(0x10b981, 0.42 * gl);
      g.drawCircle(logo.x, logo.y, holeR * 0.52);
      g.endFill();
      g.beginFill(0xa7f3d0, 0.58 * gl);
      g.drawCircle(logo.x, logo.y, holeR * 0.24);
      g.endFill();
    }
  }

  _drawEmeraldOrb(x, y, r, alpha = 1) {
    const g = this.fxGfx;
    g.beginFill(0x34d399, 0.35 * alpha);
    g.drawCircle(x, y, r * 1.6);
    g.endFill();
    g.beginFill(0x10b981, 0.95 * alpha);
    g.drawCircle(x, y, r);
    g.endFill();
    g.beginFill(0xd1fae5, 0.92 * alpha);
    g.drawCircle(x - r * 0.3, y - r * 0.3, r * 0.32);
    g.endFill();
  }

  _updateEffects(dtSec) {
    const g = this.fxGfx;

    for (let i = this.trail.length - 1; i >= 0; i--) {
      const tr = this.trail[i];
      tr.age += dtSec;
      if (tr.age >= tr.life) {
        this.trail.splice(i, 1);
        continue;
      }
      const p = 1 - tr.age / tr.life;
      g.beginFill(i % 2 === 0 ? 0x34d399 : 0xc084fc, 0.48 * p);
      g.drawCircle(tr.x, tr.y, tr.r * p * 0.9);
      g.endFill();
    }

    for (let i = this.slashes.length - 1; i >= 0; i--) {
      const sl = this.slashes[i];
      sl.age += dtSec;
      if (sl.age >= sl.life) {
        this.slashes.splice(i, 1);
        continue;
      }
      const p = 1 - sl.age / sl.life;
      const r1 = sl.r * (1 + (1 - p) * 0.25);
      const r2 = sl.r * 0.88 * (1 + (1 - p) * 0.2);
      const a1s = Math.PI * 0.65;
      const a1e = Math.PI * 1.38;
      const a2s = Math.PI * 0.72;
      const a2e = Math.PI * 1.32;
      g.lineStyle(5.2 * p, 0x34d399, 0.85 * p);
      g.moveTo(sl.x + Math.cos(a1s) * r1, sl.y + Math.sin(a1s) * r1);
      g.arc(sl.x, sl.y, r1, a1s, a1e);
      g.lineStyle(2.6 * p, 0xe9d5ff, 0.9 * p);
      g.moveTo(sl.x + Math.cos(a2s) * r2, sl.y + Math.sin(a2s) * r2);
      g.arc(sl.x, sl.y, r2, a2s, a2e);
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i];
      pt.age += dtSec;
      if (pt.age >= pt.life) {
        this.particles.splice(i, 1);
        continue;
      }
      pt.vy += 290 * dtSec;
      pt.x += pt.vx * dtSec;
      pt.y += pt.vy * dtSec;
      const p = 1 - pt.age / pt.life;
      if (pt.hollow) {
        g.lineStyle(1.6, pt.color, p);
        g.drawCircle(pt.x, pt.y, pt.r * (0.6 + (1 - p) * 0.6));
      } else {
        g.beginFill(pt.color, p);
        g.drawCircle(pt.x, pt.y, pt.r * p);
      }
      g.endFill();
    }

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += (rp.targetR - rp.r) * Math.min(1, dtSec * 14);
      rp.alpha -= dtSec * 2.8;
      if (rp.alpha <= 0.02) {
        this.ripples.splice(i, 1);
        continue;
      }
      g.lineStyle(rp.width * rp.alpha, rp.color, rp.alpha);
      g.drawCircle(rp.x, rp.y, rp.r);
    }
    g.lineStyle(0);
  }
}
