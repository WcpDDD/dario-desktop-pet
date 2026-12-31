import * as PIXI from 'pixi.js';
import {
  classifyTemperature,
  getGrowthTier,
  OPEN_SOURCE_PANIC_LINES,
} from './growthCatalog.js';

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * 🏆 达里奥桌宠「零膨胀成长视觉引擎」
 *
 * 严格遵守：
 * - 0% 体型膨胀：永不修改达里奥外轮廓与西瓜肚尺寸（西瓜肚仅留给实时并发任务）
 * - 与皮肤系统无缝共存：原版皮肤 (`default`) 时自动合成 2048×1024 UV 贴图（工牌 + 星芒包浆 + 金缮），
 *   切换圣诞裙/自定义皮肤时不覆盖皮肤底图，仍保留镜片反光/墨镜/403光环/吸积环/热力粒子！
 * - 与过载炸肛四幕剧深度联动：蓄压飘红 → 炸肛掀飞墨镜 & 403 变红字 502 飞天 & 扯飞旧创可贴 → 倒吸辅助 → 事后归位！
 */
export class DarioGrowthVisuals {
  constructor(parentContainer, { onQuip, onSfx } = {}) {
    this.onQuip = onQuip || (() => {});
    this.onSfx = onSfx || (() => {});

    this.l2dModel = null;
    this.defaultTexture = null;
    this.baseImage = null;
    this.baseImageLoading = false;
    this.uvTextures = new Map(); // level -> PIXI.Texture

    this.enabled = true;
    this.level = 1; // effective_level (1..6)
    this.realLevel = 1;
    this.temperature = 58; // effective_temp (0..100)
    this.showLanyard = true;
    this.showGlassesFx = true;
    this.showHalo = true;

    this.time = 0;
    this.upgradeTimer = 0;
    this.panicTimer = 0;
    this.blowoutPhase = 'idle'; // synced from OverloadBlowoutDirector

    // Transient bounce/shake (strictly decays to 1.0 / 0)
    this.scaleX = 1;
    this.scaleY = 1;
    this.shakeOffset = { x: 0, y: 0 };

    // Halo spring & blowout flip physics
    this.haloSway = 0;
    this.haloSwayVel = 0;
    this.haloPopY = 0;
    this.haloPopVy = 0;
    this.haloSpin = 0;
    this.haloSpinVel = 0;
    this.haloErrorCode = null; // null => '403', blowout => '502'
    this.lastHeadX = null;

    // Boss sunglasses blowout physics (Lv.5–6)
    this.sunglassPopY = 0;
    this.sunglassPopVy = 0;
    this.sunglassTilt = 0;
    this.sunglassTiltVel = 0;

    // Particles
    this.sparks = [];
    this.steamPuffs = [];
    this.blownTapeStrips = [];
    this.frostFlakes = Array.from({ length: 12 }, (_, i) => ({
      rx: Math.random(),
      ry: Math.random(),
      r: 1.3 + (i % 3) * 0.75,
      vy: 14 + Math.random() * 12,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.34 + Math.random() * 0.42,
    }));

    // Main PIXI layer (zIndex=20: above Live2D & belly orbs, below blowout bandaid z=23 & hat z=22)
    this.layer = new PIXI.Container();
    this.layer.zIndex = 20;
    parentContainer.addChild(this.layer);

    // Top overlay layer for halo & sunglasses & particles (zIndex=24, cleanly visible above skin hat shadow)
    this.topLayer = new PIXI.Container();
    this.topLayer.zIndex = 24;
    parentContainer.addChild(this.topLayer);

    this.accretionGfx = new PIXI.Graphics();
    this.layer.addChild(this.accretionGfx);

    this.glassesGfx = new PIXI.Graphics();
    this.codeLayer = new PIXI.Container();
    this.codeMaskGfx = new PIXI.Graphics();
    this.codeTextGfx = new PIXI.Graphics();
    this.codeLayer.addChild(this.codeMaskGfx, this.codeTextGfx);
    this.codeTextGfx.mask = this.codeMaskGfx;

    this.haloContainer = new PIXI.Container();
    this.haloContainer.visible = false;
    this.haloGfx = new PIXI.Graphics();
    this.haloLabel = new PIXI.Text('403', {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 12,
      fontWeight: '900',
      fill: '#fffbeb',
      stroke: '#92400e',
      strokeThickness: 3,
      letterSpacing: 1,
    });
    this.haloLabel.anchor.set(0.5, 0.5);
    this.haloContainer.addChild(this.haloGfx, this.haloLabel);

    this.fxGfx = new PIXI.Graphics();

    this.topLayer.addChild(
      this.glassesGfx,
      this.codeLayer,
      this.haloContainer,
      this.fxGfx
    );
  }

  attachModel(l2dModel) {
    this.l2dModel = l2dModel;
    if (l2dModel && Array.isArray(l2dModel.textures) && l2dModel.textures.length > 0) {
      this.defaultTexture = l2dModel.textures[0];
    }
    this._ensureBaseImage();
  }

  _ensureBaseImage() {
    if (this.baseImage || this.baseImageLoading) return;
    this.baseImageLoading = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      this.baseImage = img;
      this.baseImageLoading = false;
      this._uvDirty = true;
    };
    img.onerror = (err) => {
      console.warn('[DarioGrowth] Failed to load base texture_00.png:', err);
      this.baseImageLoading = false;
    };
    img.src = '/model/刚的门.2048/texture_00.png';
  }

  /** 应用来自 Rust 后端的 GrowthSnapshot */
  applySnapshot(snap, { silent = false } = {}) {
    if (!snap) return;
    const prevEffective = this.level;
    const cfg = snap.config || {};
    const prevLanyard = this.showLanyard;

    this.enabled = cfg.enabled !== false;
    this.realLevel = clamp(Math.round(snap.level || 1), 1, 6);
    this.level = clamp(Math.round(snap.effectiveLevel || snap.level || 1), 1, 6);
    this.temperature = clamp(Number(snap.effectiveTemp ?? snap.temperature ?? 58), 0, 100);
    this.showLanyard = cfg.showLanyard !== false;
    this.showGlassesFx = cfg.showGlassesFx !== false;
    this.showHalo = cfg.showHalo !== false;

    if (prevLanyard !== this.showLanyard) {
      // 清空缓存以重绘是否带工牌的 UV 贴图
      this.uvTextures.clear();
    }
    this._uvDirty = true;

    this.layer.visible = this.enabled;
    this.topLayer.visible = this.enabled;

    if (!silent && this.enabled) {
      const tier = getGrowthTier(this.level);
      if (snap.leveledUp || (this.level > prevEffective && snap.leveledUp !== false && prevEffective > 0 && snap.xp > 0)) {
        if (snap.leveledUp) {
          this.triggerUpgradeShow(true);
        }
      } else if (snap.reWarmed) {
        this.onQuip?.(tier.rewarmQuip, 'happy', 3800);
      }
    }
  }

  /**
   * 100% 与皮肤系统解耦的 UV 装饰器：
   * 接收当前任意激活皮肤（原版 / 圣诞裙 / 任意用户自定义皮肤）的底层 baseTex，
   * 直接在其上无损叠加对应段位的星芒包浆、历战金缮与肚皮工牌，按 skinId+uid+level 缓存！
   */
  decorateTexture(skinId, baseTex) {
    if (!this.enabled || this.level <= 1 || !baseTex || !baseTex.valid) {
      return baseTex;
    }
    const source = baseTex.baseTexture?.resource?.source || (skinId === 'default' ? this.baseImage : null);
    if (!source) {
      if (skinId === 'default') this._ensureBaseImage();
      return baseTex;
    }
    const sw = source.naturalWidth || source.videoWidth || source.width || 0;
    const sh = source.naturalHeight || source.videoHeight || source.height || 0;
    if (sw < 64 || sh < 64) return baseTex;

    const uid = baseTex.baseTexture?.uid ?? 'src';
    const cacheKey = `${skinId}:${uid}:${this.level}:${this.showLanyard ? 1 : 0}`;
    let tex = this.uvTextures.get(cacheKey);
    if (!tex) {
      tex = this._synthesizeUvTexture(source, sw, sh, this.level, this.showLanyard);
      this.uvTextures.set(cacheKey, tex);
    }
    return tex && tex.valid ? tex : baseTex;
  }

  /** 兼容旧调用：触发皮肤管理器刷新当前组合纹理 */
  syncTextureWithSkin(skinManager) {
    if (skinManager && typeof skinManager.refreshTexture === 'function') {
      skinManager.refreshTexture();
    }
    this._uvDirty = false;
  }

  triggerUpgradeShow(announce = true) {
    if (!this.enabled) return;
    this.upgradeTimer = 1.05;
    this.haloPopY = -6;
    this.haloPopVy = -210;
    this.onSfx?.('growth_upgrade', this.level);
    this._pendingSparkBurst = true;
    if (announce) {
      const tier = getGrowthTier(this.level);
      const tState = classifyTemperature(this.temperature);
      const line = tState.id === 'frost' ? tier.frostQuip : tier.quip;
      this.onQuip?.(`✨ 晋升 ${tier.code} · ${tier.title}！${line}`, 'happy', 4600);
    }
  }

  triggerOpenSourcePanic() {
    if (!this.enabled) return;
    this.panicTimer = 3.2;
    this.haloPopY = -4;
    this.haloPopVy = -140;
    this.onSfx?.('growth_panic');
    const line = OPEN_SOURCE_PANIC_LINES[Math.floor(Math.random() * OPEN_SOURCE_PANIC_LINES.length)];
    this.onQuip?.(line, 'sweat', 3800);
    this._pendingPanicSmoke = true;
  }

  /**
   * 与 OverloadBlowoutDirector 四幕剧深度联动：
   * - charge: 镜片代码飘红告警、Lv.6 吸积环急速收缩变红
   * - erupt: 炸飞墨镜 + 炸飞 Lv.6 403 光环并在空中翻成红字 502 + 若炸前有创可贴则甩飞断条
   * - vacuum: Lv.6 吸积环反向急转辅助倒吸真实任务球
   * - aftermath / idle: 502 重启回 403，墨镜摆正
   */
  onBlowoutPhase(phase, info = {}) {
    this.blowoutPhase = phase || 'idle';
    if (!this.enabled) return;

    if (phase === 'erupt') {
      if (this.level >= 6 && this.showHalo) {
        this.haloPopY = -8;
        this.haloPopVy = -390;
        this.haloSpin = 0;
        this.haloSpinVel = 10.8;
        this.haloErrorCode = '502';
      }
      if (this.level >= 5 && this.showGlassesFx) {
        this.sunglassPopY = -6;
        this.sunglassPopVy = -260;
        this.sunglassTilt = 0.08;
        this.sunglassTiltVel = 8.6;
      }
      if (info.hadBandaid && info.logo && info.logo.radius) {
        const cx = info.logo.x;
        const cy = info.logo.y;
        for (const dir of [-1, 1]) {
          this.blownTapeStrips.push({
            x: cx,
            y: cy,
            vx: dir * (185 + Math.random() * 115),
            vy: -210 - Math.random() * 95,
            rot: dir * 0.6,
            vrot: dir * (8.5 + Math.random() * 4.5),
            len: Math.max(54, info.logo.radius * 1.55),
            wid: Math.max(13, info.logo.radius * 0.36),
            age: 0,
            life: 1.05,
          });
        }
      }
      if (this.level >= 5) {
        this.onSfx?.('growth_coins');
      }
    } else if (phase === 'aftermath' || phase === 'idle') {
      this.haloErrorCode = null;
    }
  }

  /** 在 coreModel.update() 之前应用轻量表情与瞬时弹跳/抖动（炸肛期间自动让位给炸肛导演） */
  applyModelReactions(coreModel, dt, { blowoutActive = false } = {}) {
    if (!this.enabled || !coreModel) {
      this.scaleX = 1;
      this.scaleY = 1;
      this.shakeOffset.x = 0;
      this.shakeOffset.y = 0;
      return;
    }

    this.time += dt;

    if (this.upgradeTimer > 0) {
      this.upgradeTimer = Math.max(0, this.upgradeTimer - dt);
      const u = 1 - this.upgradeTimer / 1.05;
      const damp = Math.exp(-u * 5.2);
      const wave = Math.sin(u * Math.PI * 4.5) * damp * 0.07;
      this.scaleX = 1 + wave;
      this.scaleY = 1 - wave * 0.85;
      if (!blowoutActive) {
        coreModel.addParameterValueById('ParamAngleY', damp * 7);
      }
    } else {
      this.scaleX = 1;
      this.scaleY = 1;
    }

    if (blowoutActive) {
      this.shakeOffset.x = 0;
      this.shakeOffset.y = 0;
      return;
    }

    if (this.panicTimer > 0) {
      this.panicTimer = Math.max(0, this.panicTimer - dt);
      const intensity = clamp(this.panicTimer / 1.2, 0, 1);
      this.shakeOffset.x = Math.sin(this.time * 52) * 4.5 * intensity;
      this.shakeOffset.y = Math.cos(this.time * 43) * 2.5 * intensity;
      coreModel.addParameterValueById('ParamAngleZ', Math.sin(this.time * 26) * 12 * intensity);
      coreModel.setParameterValueById('ParamMouthOpenY', clamp(0.8 * intensity, 0, 1));
      coreModel.addParameterValueById('Param9', 0.9 * intensity);
      return;
    }
    this.shakeOffset.x = 0;
    this.shakeOffset.y = 0;

    // Axis B 温度微表情（温柔叠加，不干扰正在进行的喂食/对话动画）
    if (this.temperature <= 30) {
      const frostStrength = clamp((30 - this.temperature) / 25, 0.35, 1);
      const targetOpen = 1 - frostStrength * 0.38;
      const curL = coreModel.getParameterValueById('ParamEyeLOpen');
      const curR = coreModel.getParameterValueById('ParamEyeROpen');
      coreModel.setParameterValueById('ParamEyeLOpen', Math.min(curL, targetOpen));
      coreModel.setParameterValueById('ParamEyeROpen', Math.min(curR, targetOpen));
    } else if (this.temperature >= 75) {
      const hotStrength = clamp((this.temperature - 75) / 25, 0.25, 1);
      coreModel.addParameterValueById('ParamBreath', 0.2 * hotStrength * Math.sin(this.time * 7.5));
    }
  }

  /** 每帧渲染所有零膨胀成长视觉层 */
  update(dt, landmarks, { skinManager = null } = {}) {
    if (!this.enabled || !landmarks || !landmarks.bounds.width) {
      this.accretionGfx.clear();
      this.glassesGfx.clear();
      this.codeMaskGfx.clear();
      this.codeTextGfx.clear();
      this.fxGfx.clear();
      this.haloContainer.visible = false;
      return;
    }

    if (this._uvDirty && skinManager) {
      this.syncTextureWithSkin(skinManager);
    }

    if (this._pendingSparkBurst) {
      this._pendingSparkBurst = false;
      this._spawnUpgradeSparks(landmarks);
    }
    if (this._pendingPanicSmoke) {
      this._pendingPanicSmoke = false;
      const head = landmarks.head;
      for (let i = 0; i < 8; i++) {
        this.steamPuffs.push({
          x: head.x + (Math.random() - 0.5) * 56,
          y: head.y - 26 + (Math.random() - 0.5) * 14,
          vx: (Math.random() - 0.5) * 28,
          vy: -32 - Math.random() * 36,
          r: 5.5 + Math.random() * 6,
          age: 0,
          life: 0.85 + Math.random() * 0.5,
          kind: 'smoke',
        });
      }
    }

    // 光环惯性摇摆 + 炸飞弹跳物理
    const head = landmarks.head;
    if (this.lastHeadX !== null) {
      const dx = head.x - this.lastHeadX;
      this.haloSwayVel += clamp(-dx * 0.045, -1.6, 1.6);
    }
    this.lastHeadX = head.x;
    this.haloSwayVel += (-this.haloSway * 24 - this.haloSwayVel * 5.2) * dt;
    this.haloSway = clamp(this.haloSway + this.haloSwayVel * dt, -0.35, 0.35);

    if (this.haloPopY < 0 || Math.abs(this.haloPopVy) > 1) {
      this.haloPopVy += 860 * dt;
      this.haloPopY += this.haloPopVy * dt;
      this.haloSpin += this.haloSpinVel * dt;
      this.haloSpinVel *= Math.pow(0.28, dt);
      if (this.haloPopY > 0) {
        this.haloPopY = 0;
        this.haloPopVy = -this.haloPopVy * 0.35;
        if (Math.abs(this.haloPopVy) < 18) this.haloPopVy = 0;
      }
    } else if (Math.abs(this.haloSpin) > 0.005) {
      const target = Math.round(this.haloSpin / (Math.PI * 2)) * Math.PI * 2;
      this.haloSpin += (target - this.haloSpin) * Math.min(1, dt * 8);
      if (Math.abs(target - this.haloSpin) < 0.01) this.haloSpin = 0;
    }

    // 墨镜炸飞/落回物理
    if (this.sunglassPopY < 0 || Math.abs(this.sunglassPopVy) > 1) {
      this.sunglassPopVy += 900 * dt;
      this.sunglassPopY += this.sunglassPopVy * dt;
      this.sunglassTilt += this.sunglassTiltVel * dt;
      this.sunglassTiltVel *= Math.pow(0.22, dt);
      if (this.sunglassPopY > 0) {
        this.sunglassPopY = 0;
        this.sunglassPopVy = -this.sunglassPopVy * 0.32;
        if (Math.abs(this.sunglassPopVy) < 16) this.sunglassPopVy = 0;
      }
    } else if (Math.abs(this.sunglassTilt) > 0.005) {
      this.sunglassTilt *= Math.pow(0.06, dt);
    }

    const hasHat = Boolean(skinManager && skinManager.hasHat?.());
    this._renderAccretionAndLogoFx(landmarks);
    this._renderGlassesAndCode(landmarks);
    this._renderHalo403(landmarks, hasHat);
    this._renderParticlesAndThermal(dt, landmarks);
  }

  _synthesizeUvTexture(source, W, H, level, showLanyard) {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    ctx.drawImage(source, 0, 0, W, H);

    const lx = W * 0.2583;
    const ly = H * 0.3739;
    const lr = W * 0.0635;

    if (level >= 2) {
      ctx.save();
      const heatAlpha = level === 2 ? 0.24 : level === 3 ? 0.18 : 0.22;
      const g = ctx.createRadialGradient(lx, ly, lr * 0.35, lx, ly, lr * 1.4);
      g.addColorStop(0, `rgba(239, 68, 68, ${heatAlpha})`);
      g.addColorStop(0.55, `rgba(249, 115, 22, ${heatAlpha * 0.6})`);
      g.addColorStop(1, 'rgba(249, 115, 22, 0)');
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(lx, ly, lr * 1.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (level >= 3) {
      this._paintStarburstPatina(ctx, lx, ly, lr, level);
    }
    if (level >= 5) {
      this._paintKintsugiCracks(ctx, lx, ly, lr, level === 6);
    }
    if (level >= 4 && showLanyard) {
      this._paintBellyLanyardBadge(ctx, W, H, level);
    }

    return PIXI.Texture.from(c);
  }

  _paintStarburstPatina(ctx, lx, ly, lr, level) {
    const pad = Math.ceil(lr * 1.18);
    const sx = Math.max(0, Math.floor(lx - pad));
    const sy = Math.max(0, Math.floor(ly - pad));
    const sw = Math.min(ctx.canvas.width - sx, pad * 2);
    const sh = Math.min(ctx.canvas.height - sy, pad * 2);
    const imgData = ctx.getImageData(sx, sy, sw, sh);
    const data = imgData.data;

    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const idx = (y * sw + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const a = data[idx + 3];
        if (a < 20) continue;

        const minC = Math.min(r, g, b);
        const maxC = Math.max(r, g, b);
        const whiteness = clamp((minC - 175) / 65, 0, 1) * clamp(1 - (maxC - minC) / 95, 0, 1);
        if (whiteness <= 0.02) continue;

        const nx = (sx + x - lx) / lr;
        const ny = (sy + y - ly) / lr;
        const sheen = 0.5 + 0.5 * Math.sin((nx * 1.1 + ny * 0.9) * Math.PI * 1.35);
        const brush = (x + y * 2) % 5 === 0 ? 10 : -4;

        let tr = r;
        let tg = g;
        let tb = b;
        if (level === 3 || level === 4) {
          const baseV = level === 4 ? 214 : 222;
          const delta = sheen * 28 + brush * 0.6;
          tr = clamp(baseV + delta + (level === 4 ? -4 : 6), 0, 255);
          tg = clamp(baseV + delta + (level === 4 ? 6 : 2), 0, 255);
          tb = clamp(baseV + delta + (level === 4 ? 18 : -4), 0, 255);
        } else if (level === 5) {
          const delta = sheen * 26 + brush * 0.5;
          tr = clamp(244 + delta * 0.5, 0, 255);
          tg = clamp(224 + delta * 0.7, 0, 255);
          tb = clamp(174 + delta * 0.9, 0, 255);
        } else if (level === 6) {
          const rad = Math.hypot(nx, ny);
          const edge = clamp((rad - 0.25) / 0.75, 0, 1);
          tr = 255;
          tg = clamp(250 - edge * 28 + sheen * 16, 0, 255);
          tb = clamp(232 - edge * 102 + sheen * 22, 0, 255);
        }

        const mix = whiteness * (level >= 5 ? 0.92 : 0.84);
        data[idx] = Math.round(r * (1 - mix) + tr * mix);
        data[idx + 1] = Math.round(g * (1 - mix) + tg * mix);
        data[idx + 2] = Math.round(b * (1 - mix) + tb * mix);
      }
    }
    ctx.putImageData(imgData, sx, sy);
  }

  _paintKintsugiCracks(ctx, lx, ly, lr, isSupreme) {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const cracks = [
      { angle: -2.42, len: 1.44, bend: 0.16 },
      { angle: -1.68, len: 1.24, bend: -0.12 },
      { angle: -0.78, len: 1.48, bend: 0.20 },
      { angle: -0.12, len: 1.46, bend: -0.18 },
      { angle: 0.58, len: 1.56, bend: 0.16 },
      { angle: 1.38, len: 1.44, bend: -0.20 },
      { angle: 2.18, len: 1.50, bend: 0.15 },
      { angle: 2.86, len: 1.38, bend: -0.12 },
    ];
    for (const cr of cracks) {
      const pts = [];
      for (let i = 0; i <= 6; i++) {
        const t = i / 6;
        const r = lr * (0.42 + t * (cr.len - 0.42));
        const a = cr.angle + Math.sin(t * Math.PI * 2.5 + cr.angle * 3) * cr.bend * t;
        pts.push({ x: lx + Math.cos(a) * r, y: ly + Math.sin(a) * r });
      }
      const trace = (arr) => {
        ctx.beginPath();
        ctx.moveTo(arr[0].x, arr[0].y);
        for (let i = 1; i < arr.length; i++) ctx.lineTo(arr[i].x, arr[i].y);
      };
      trace(pts);
      ctx.strokeStyle = 'rgba(78, 32, 6, 0.72)';
      ctx.lineWidth = isSupreme ? 9.5 : 8;
      ctx.stroke();

      const grad = ctx.createLinearGradient(pts[0].x, pts[0].y, pts[6].x, pts[6].y);
      grad.addColorStop(0, '#fffbeb');
      grad.addColorStop(0.35, '#fde047');
      grad.addColorStop(0.75, '#f59e0b');
      grad.addColorStop(1, 'rgba(217, 119, 6, 0.35)');
      trace(pts);
      ctx.strokeStyle = grad;
      ctx.lineWidth = isSupreme ? 5.2 : 4.2;
      ctx.stroke();

      trace(pts);
      ctx.strokeStyle = 'rgba(255, 253, 232, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      const bp = pts[3];
      const ba = cr.angle + (cr.bend >= 0 ? 0.58 : -0.58);
      const bLen = lr * 0.44;
      const bPts = [
        bp,
        { x: bp.x + Math.cos(ba) * bLen * 0.55, y: bp.y + Math.sin(ba) * bLen * 0.55 },
        { x: bp.x + Math.cos(ba + 0.22) * bLen, y: bp.y + Math.sin(ba + 0.22) * bLen },
      ];
      trace(bPts);
      ctx.strokeStyle = 'rgba(78, 32, 6, 0.6)';
      ctx.lineWidth = 5.2;
      ctx.stroke();
      trace(bPts);
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2.6;
      ctx.stroke();
    }
    if (isSupreme) {
      ctx.beginPath();
      ctx.arc(lx, ly, lr * 1.12, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.45)';
      ctx.lineWidth = 3.2;
      ctx.setLineDash([14, 10, 4, 10]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  _paintBellyLanyardBadge(ctx, W, H, level) {
    const bx = W * 0.242;
    const by = H * 0.148;
    const cardW = 92;
    const cardH = 114;

    ctx.save();
    ctx.strokeStyle = level === 6 ? '#f59e0b' : level === 5 ? '#1e293b' : '#c2410c';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bx - 64, by - 126);
    ctx.quadraticCurveTo(bx - 22, by - 78, bx - 4, by - 54);
    ctx.moveTo(bx + 54, by - 128);
    ctx.quadraticCurveTo(bx + 20, by - 78, bx + 4, by - 54);
    ctx.stroke();

    ctx.strokeStyle = level >= 5 ? '#fde047' : 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(bx - 64, by - 126);
    ctx.quadraticCurveTo(bx - 22, by - 78, bx - 4, by - 54);
    ctx.moveTo(bx + 54, by - 128);
    ctx.quadraticCurveTo(bx + 20, by - 78, bx + 4, by - 54);
    ctx.stroke();

    ctx.translate(bx, by);
    ctx.rotate(-0.07);

    ctx.fillStyle = 'rgba(72, 34, 14, 0.28)';
    this._roundRect(ctx, -cardW * 0.5 + 5, -cardH * 0.5 + 7, cardW, cardH, 10);
    ctx.fill();

    ctx.fillStyle = level >= 5 ? '#fbbf24' : '#cbd5e1';
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2;
    this._roundRect(ctx, -11, -cardH * 0.5 - 12, 22, 16, 4);
    ctx.fill();
    ctx.stroke();

    const isDarkCard = level >= 5;
    ctx.fillStyle = isDarkCard ? '#18181b' : '#fffaf5';
    ctx.strokeStyle = level === 6 ? '#fde047' : level === 5 ? '#f59e0b' : '#cbd5e1';
    ctx.lineWidth = level >= 5 ? 3.5 : 2.5;
    this._roundRect(ctx, -cardW * 0.5, -cardH * 0.5, cardW, cardH, 9);
    ctx.fill();
    ctx.stroke();

    ctx.save();
    this._roundRect(ctx, -cardW * 0.5, -cardH * 0.5, cardW, cardH, 9);
    ctx.clip();
    ctx.fillStyle = level === 6 ? '#d97706' : level === 5 ? '#ca8a04' : '#d96b38';
    ctx.fillRect(-cardW * 0.5, -cardH * 0.5, cardW, 25);
    ctx.restore();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 11px ui-monospace, SFMono-Regular, Menlo, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(level === 6 ? 'CLOSED AI' : 'ANTHROPIC', 0, -cardH * 0.5 + 13);

    ctx.fillStyle = level >= 5 ? '#f59e0b' : '#ea580c';
    ctx.beginPath();
    ctx.arc(0, -10, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 3, -10 + Math.sin(a) * 3);
      ctx.lineTo(Math.cos(a) * 10, -10 + Math.sin(a) * 10);
      ctx.stroke();
    }

    ctx.fillStyle = level === 6 ? '#fde047' : level === 5 ? '#fcd34d' : '#1e293b';
    ctx.font = '900 13px ui-monospace, SFMono-Regular, Menlo, sans-serif';
    ctx.fillText(level === 6 ? 'POPE 403' : level === 5 ? 'MAX $200' : 'STAFF', 0, 18);

    ctx.fillStyle = isDarkCard ? '#a1a1aa' : '#64748b';
    ctx.font = 'bold 9.5px "PingFang SC", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
    ctx.fillText(level === 6 ? '闭源真神' : level === 5 ? '包工头 VIP' : '防蒸馏专员', 0, 33);

    ctx.fillStyle = isDarkCard ? 'rgba(253, 224, 71, 0.72)' : '#334155';
    let cx = -31;
    const widths = [3, 1.5, 4, 2, 1.5, 3, 2, 4, 1.5, 3, 2, 3.5, 1.5, 3];
    for (let i = 0; i < widths.length; i++) {
      ctx.fillRect(cx, 42, widths[i], 9);
      cx += widths[i] + 2.2;
    }
    ctx.restore();
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  _spawnUpgradeSparks(landmarks) {
    const logo = landmarks.logo;
    const head = landmarks.head;
    const palette =
      this.level >= 5
        ? [0xfde047, 0xf59e0b, 0xfffbeb, 0x38bdf8]
        : this.level >= 3
          ? [0x38bdf8, 0xe2e8f0, 0xfb923c, 0xfef08a]
          : [0xfb923c, 0xfef08a, 0xffffff];
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const sp = 75 + Math.random() * 115;
      const origin = i < 12 ? logo : { x: head.x, y: head.y - 18 };
      this.sparks.push({
        x: origin.x + Math.cos(a) * 14,
        y: origin.y + Math.sin(a) * 14,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp - 28,
        r: 2.2 + Math.random() * 2.8,
        color: palette[i % palette.length],
        age: 0,
        life: 0.52 + Math.random() * 0.36,
      });
    }
  }

  _renderAccretionAndLogoFx(landmarks) {
    const g = this.accretionGfx;
    g.clear();
    const logo = landmarks.logo;
    if (!logo || !logo.radius) return;

    const r = logo.radius;
    const isHot = this.temperature >= 75;
    const isFrost = this.temperature <= 30;
    const panicking = this.panicTimer > 0;

    if (this.level >= 2 || isHot) {
      const pulse = 0.5 + 0.5 * Math.sin(this.time * (isHot ? 5.2 : 2.2));
      const glowColor = isFrost ? 0xbae6fd : this.level >= 5 ? 0xfbbf24 : 0xf97316;
      const glowAlpha = (isHot ? 0.22 : isFrost ? 0.13 : 0.09) * (0.65 + 0.35 * pulse);
      g.beginFill(glowColor, glowAlpha);
      g.drawCircle(logo.x, logo.y, r * (1.06 + pulse * 0.05));
      g.endFill();
    }

    if (this.level >= 3 && !isFrost) {
      const cycle = (this.time * 0.55) % 2.6;
      if (cycle < 0.75) {
        const p = cycle / 0.75;
        const offset = (p - 0.5) * r * 1.85;
        const alpha = Math.sin(p * Math.PI) * (this.level >= 5 ? 0.52 : 0.36);
        const col = this.level >= 5 ? 0xfef08a : 0xf8fafc;
        g.lineStyle(2.6, col, alpha);
        g.moveTo(logo.x + offset - r * 0.3, logo.y - r * 0.52);
        g.lineTo(logo.x + offset + r * 0.3, logo.y + r * 0.52);
      }
    }

    if (this.level >= 5 && !panicking) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + this.time * 0.35;
        const tw = 0.5 + 0.5 * Math.sin(this.time * 4.5 + i * 1.7);
        g.beginFill(0xfef08a, 0.26 + 0.5 * tw);
        g.drawCircle(logo.x + Math.cos(a) * r * 1.12, logo.y + Math.sin(a) * r * 1.12, 1.3 + tw * 1.3);
        g.endFill();
      }
    }

    if (this.level >= 6) {
      const isBlowCharge = this.blowoutPhase === 'charge';
      const isBlowErupt = this.blowoutPhase === 'erupt';
      const isBlowVac = this.blowoutPhase === 'vacuum';
      const ringAlpha = panicking ? 0.22 : isFrost ? 0.45 : isBlowErupt ? 0.96 : 0.82;
      const goldCol = panicking ? 0x94a3b8 : isBlowCharge ? 0xef4444 : isFrost ? 0x7dd3fc : 0xfde047;
      const accentCol = panicking ? 0x64748b : isBlowErupt ? 0xf97316 : 0x38bdf8;
      const speed = panicking ? 0.4 : isBlowVac ? -4.8 : isBlowCharge ? 4.2 : isBlowErupt ? 6.0 : isFrost ? 0.35 : isHot ? 2.1 : 1.05;

      const rOuter = r * (isBlowCharge ? 1.04 : isBlowErupt ? 1.44 : 1.21);
      for (let i = 0; i < 4; i++) {
        const a0 = this.time * speed + (i * Math.PI) / 2;
        const a1 = a0 + 0.95;
        g.lineStyle(isBlowErupt ? 2.8 : 2.0, goldCol, ringAlpha * 0.88);
        g.moveTo(logo.x + Math.cos(a0) * rOuter, logo.y + Math.sin(a0) * rOuter);
        g.arc(logo.x, logo.y, rOuter, a0, a1);
      }

      const rInner = r * (isBlowCharge ? 0.92 : isBlowErupt ? 1.28 : 1.10);
      for (let i = 0; i < 3; i++) {
        const a0 = -this.time * speed * 1.3 + (i * Math.PI * 2) / 3;
        const a1 = a0 + 0.85;
        g.lineStyle(1.4, accentCol, ringAlpha * 0.65);
        g.moveTo(logo.x + Math.cos(a0) * rInner, logo.y + Math.sin(a0) * rInner);
        g.arc(logo.x, logo.y, rInner, a0, a1);
      }
    }

    if (this.upgradeTimer > 0) {
      const u = 1 - this.upgradeTimer / 1.05;
      const rr = r * (0.95 + u * 1.2);
      const col = this.level >= 5 ? 0xfde047 : this.level >= 4 ? 0x38bdf8 : 0xfb923c;
      g.lineStyle(2.8 * (1 - u), col, (1 - u) * 0.85);
      g.moveTo(logo.x + rr, logo.y);
      g.arc(logo.x, logo.y, rr, 0, Math.PI * 2);
    }
  }

  _renderGlassesAndCode(landmarks) {
    const g = this.glassesGfx;
    const mask = this.codeMaskGfx;
    const code = this.codeTextGfx;
    g.clear();
    mask.clear();
    code.clear();

    if (!this.showGlassesFx) return;
    const gl = landmarks.glasses;
    if (!gl || !gl.width) return;

    const isFrost = this.temperature <= 30;
    const isHot = this.temperature >= 75;
    const panicking = this.panicTimer > 0;
    const lenses = [gl.leftLens, gl.rightLens];

    if (this.level >= 2 && this.level <= 4) {
      const sheenAlpha = this.level === 2 ? 0.22 : this.level === 3 ? 0.26 : 0.30;
      const tintColor = isFrost ? 0x93c5fd : 0x818cf8;
      for (const lens of lenses) {
        g.beginFill(tintColor, sheenAlpha);
        g.drawEllipse(lens.x, lens.y, lens.rx * 0.92, lens.ry * 0.88);
        g.endFill();

        const sweep = Math.sin(this.time * 1.4) * lens.rx * 0.22;
        g.lineStyle(2.0, 0xe0e7ff, 0.45);
        g.moveTo(lens.x - lens.rx * 0.4 + sweep, lens.y - lens.ry * 0.55);
        g.lineTo(lens.x - lens.rx * 0.08 + sweep, lens.y + lens.ry * 0.52);
      }
    }

    if (this.level >= 5) {
      const slipY = (panicking ? gl.height * 0.28 : 0) + this.sunglassPopY;
      const slipTilt = (panicking ? 0.22 : 0) + this.sunglassTilt;
      const angle = gl.angle + slipTilt;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const cx = gl.x;
      const cy = gl.y + slipY;
      const halfSpan = Math.max(gl.width * 0.26, Math.hypot(gl.rightLens.x - gl.leftLens.x, gl.rightLens.y - gl.leftLens.y) * 0.5);

      const drawLensFrame = (sign) => {
        const lx = cx + sign * halfSpan * cos;
        const ly = cy + sign * halfSpan * sin;
        const rx = gl.leftLens.rx * 0.98;
        const ry = gl.leftLens.ry * 0.96;

        g.lineStyle(2.0, this.level === 6 ? 0xfde047 : 0xf59e0b, panicking ? 0.65 : 0.96);
        g.beginFill(isFrost ? 0x1e293b : 0x09090b, 0.90);
        g.drawEllipse(lx, ly, rx, ry);
        g.endFill();

        const glint = ((this.time * 0.85) % 2.4) < 0.7 ? ((this.time * 0.85) % 2.4) / 0.7 : 0.32;
        const gx = lx + (glint - 0.5) * rx * 0.8;
        g.lineStyle(2.4, 0xfffbeb, 0.42);
        g.moveTo(gx - rx * 0.22, ly - ry * 0.58);
        g.lineTo(gx + rx * 0.14, ly + ry * 0.58);
      };

      drawLensFrame(-1);
      drawLensFrame(1);

      g.lineStyle(2.0, 0xfacc15, 0.95);
      const bL = { x: cx - halfSpan * 0.34 * cos, y: cy - halfSpan * 0.34 * sin - 1.5 };
      const bR = { x: cx + halfSpan * 0.34 * cos, y: cy + halfSpan * 0.34 * sin - 1.5 };
      g.moveTo(bL.x, bL.y);
      g.lineTo(bR.x, bR.y);
    }

    if (this.level >= 4 && !panicking && Math.abs(this.sunglassPopY) < 6) {
      const isAlert = this.blowoutPhase === 'charge' || this.blowoutPhase === 'erupt';
      mask.beginFill(0xffffff, 1);
      for (const lens of lenses) {
        mask.drawEllipse(lens.x, lens.y, lens.rx * 0.84, lens.ry * 0.78);
      }
      mask.endFill();

      const scrollSpeed = isAlert ? 54 : isFrost ? 3 : isHot ? 34 : 15;
      const codeCol = isAlert ? 0xf87171 : isFrost ? 0x7dd3fc : this.level === 6 ? 0x4ade80 : 0x22d3ee;
      const codeAlpha = isAlert ? 0.92 : isFrost ? 0.35 : this.level >= 5 ? 0.72 : 0.65;

      for (const lens of lenses) {
        const lineSpacing = Math.max(3.4, lens.ry * 0.34);
        const scrollOff = (this.time * scrollSpeed) % lineSpacing;
        for (let r = -1; r <= 5; r++) {
          const y = lens.y - lens.ry + r * lineSpacing + scrollOff;
          const seed = (r * 13 + Math.floor(this.time * (scrollSpeed / lineSpacing))) % 7;
          const w1 = lens.rx * (0.45 + (seed % 4) * 0.2);
          const xStart = lens.x - lens.rx * 0.68;
          code.lineStyle(1.35, codeCol, codeAlpha);
          code.moveTo(xStart, y);
          code.lineTo(xStart + w1, y);
          if (seed % 2 === 0) {
            code.lineStyle(1.35, 0xfef08a, codeAlpha * 0.72);
            code.moveTo(xStart + w1 + 2.5, y);
            code.lineTo(xStart + w1 + 2.5 + lens.rx * 0.26, y);
          }
        }
      }
    }
  }

  _renderHalo403(landmarks, hasHat) {
    const visible = this.level >= 6 && this.showHalo;
    this.haloContainer.visible = visible;
    if (!visible) return;

    const head = landmarks.head;
    const gl = landmarks.glasses;
    const b = landmarks.bounds;
    const isFrost = this.temperature <= 30;
    const panicking = this.panicTimer > 0;
    const isBlowErr = Boolean(this.haloErrorCode);
    const bob = Math.sin(this.time * 2.5) * 2.8;

    const anchorX = (gl && gl.width ? gl.x : head.x) + this.haloSway * 14;
    const anchorY = gl && gl.width ? gl.y : head.y;
    const hatExtra = hasHat ? b.height * 0.085 : 0;
    const hx = anchorX;
    const hy = Math.max(22, anchorY - b.height * 0.135 - hatExtra + bob + this.haloPopY);
    const rx = Math.max(22, head.radius * 0.52);
    const ry = Math.max(7, rx * 0.28);

    this.haloContainer.position.set(hx, hy);
    this.haloContainer.rotation = (panicking ? -0.30 : 0) + this.haloSway * 0.45 + this.haloSpin;

    const g = this.haloGfx;
    g.clear();

    const ringCol = panicking ? 0x78716c : isBlowErr ? 0xf87171 : isFrost ? 0xbae6fd : 0xfde047;
    const glowCol = panicking ? 0x57534e : isBlowErr ? 0xdc2626 : isFrost ? 0x38bdf8 : 0xf59e0b;
    const glowAlpha = panicking ? 0.15 : 0.30 + 0.12 * Math.sin(this.time * 3.8);

    g.beginFill(glowCol, glowAlpha);
    g.drawEllipse(0, 0, rx * 1.28, ry * 1.72);
    g.endFill();

    g.lineStyle(4.2, glowCol, panicking ? 0.45 : 0.55);
    g.drawEllipse(0, 0, rx, ry);
    g.lineStyle(2.2, ringCol, panicking ? 0.65 : 0.98);
    g.drawEllipse(0, 0, rx, ry);

    if (!panicking) {
      const a = this.time * 1.6;
      g.beginFill(0xffffff, 0.95);
      g.drawCircle(Math.cos(a) * rx, Math.sin(a) * ry, 2.2);
      g.endFill();
    }

    this.haloLabel.text = this.haloErrorCode || '403';
    this.haloLabel.position.set(0, -ry - 6);
    this.haloLabel.alpha = panicking ? 0.55 : 0.98;
    this.haloLabel.style.fill = panicking ? '#d6d3d1' : isBlowErr ? '#fecaca' : isFrost ? '#e0f2fe' : '#fffbeb';
    this.haloLabel.style.stroke = isBlowErr ? '#991b1b' : '#92400e';
  }

  _renderParticlesAndThermal(dt, landmarks) {
    const g = this.fxGfx;
    g.clear();

    const head = landmarks.head;
    const logo = landmarks.logo;
    const b = landmarks.bounds;
    const isHot = this.temperature >= 75;
    const isFrost = this.temperature <= 30;

    // 1. 升级星芒粒子
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const sp = this.sparks[i];
      sp.age += dt;
      if (sp.age >= sp.life) {
        this.sparks.splice(i, 1);
        continue;
      }
      sp.vy += 220 * dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      const a = 1 - sp.age / sp.life;
      const r = sp.r * (0.4 + 0.6 * a);
      g.beginFill(sp.color, a);
      g.drawPolygon([sp.x, sp.y - r * 1.4, sp.x + r, sp.y, sp.x, sp.y + r * 1.4, sp.x - r, sp.y]);
      g.endFill();
    }

    // 2. 炸飞的段位创可贴断条
    for (let i = this.blownTapeStrips.length - 1; i >= 0; i--) {
      const st = this.blownTapeStrips[i];
      st.age += dt;
      if (st.age >= st.life) {
        this.blownTapeStrips.splice(i, 1);
        continue;
      }
      st.vy += 560 * dt;
      st.x += st.vx * dt;
      st.y += st.vy * dt;
      st.rot += st.vrot * dt;
      const a = 1 - st.age / st.life;
      const cos = Math.cos(st.rot);
      const sin = Math.sin(st.rot);
      const hw = st.len * 0.45;
      const hh = st.wid * 0.45;
      const pt = (lx, ly) => ({ x: st.x + lx * cos - ly * sin, y: st.y + lx * sin + ly * cos });
      const corners = [pt(-hw, -hh), pt(hw, -hh), pt(hw, hh), pt(-hw, hh)];
      const col = this.level >= 5 ? 0xfacc15 : this.level >= 3 ? 0xcbd5e1 : 0xf6ccb0;
      g.lineStyle(1.3, 0x18181b, a);
      g.beginFill(col, a * 0.95);
      g.drawPolygon(corners.flatMap((p) => [p.x, p.y]));
      g.endFill();
    }

    // 3. 高热红温蒸汽 & 开源破防黑烟
    if (isHot && this.blowoutPhase === 'idle' && Math.random() < dt * 5.5 && head.x) {
      const fromHead = Math.random() < 0.6;
      const src = fromHead ? { x: head.x, y: head.y - 26 } : { x: logo.x, y: logo.y - logo.radius * 0.55 };
      this.steamPuffs.push({
        x: src.x + (Math.random() - 0.5) * 40,
        y: src.y,
        vx: (Math.random() - 0.5) * 12,
        vy: -24 - Math.random() * 20,
        r: 3.8 + Math.random() * 4.2,
        age: 0,
        life: 0.9 + Math.random() * 0.45,
        kind: 'steam',
      });
    }
    if (this.panicTimer > 0 && Math.random() < dt * 8 && head.x) {
      this.steamPuffs.push({
        x: head.x + (Math.random() - 0.5) * 45,
        y: head.y - b.height * 0.13,
        vx: (Math.random() - 0.5) * 18,
        vy: -28 - Math.random() * 24,
        r: 5 + Math.random() * 5,
        age: 0,
        life: 0.8 + Math.random() * 0.4,
        kind: 'smoke',
      });
    }

    for (let i = this.steamPuffs.length - 1; i >= 0; i--) {
      const pf = this.steamPuffs[i];
      pf.age += dt;
      if (pf.age >= pf.life) {
        this.steamPuffs.splice(i, 1);
        continue;
      }
      pf.x += pf.vx * dt + Math.sin(this.time * 5 + i) * 7 * dt;
      pf.y += pf.vy * dt;
      const p = pf.age / pf.life;
      const alpha = (1 - p) * (pf.kind === 'smoke' ? 0.46 : 0.30);
      g.beginFill(pf.kind === 'smoke' ? 0x52525b : 0xfff7ed, alpha);
      g.drawCircle(pf.x, pf.y, pf.r * (0.7 + p * 0.9));
      g.endFill();
    }

    // 4. 离线返嫩微霜雪花（Axis B <= 30°C）
    if (isFrost && b.width > 0) {
      for (const fl of this.frostFlakes) {
        fl.ry += (fl.vy * dt) / Math.max(200, b.height);
        if (fl.ry > 1) {
          fl.ry = 0;
          fl.rx = Math.random();
        }
        const fx = b.x + fl.rx * b.width + Math.sin(this.time * 1.8 + fl.phase) * 8;
        const fy = b.y + fl.ry * b.height * 0.78;
        g.beginFill(0xe0f2fe, fl.alpha);
        g.drawCircle(fx, fy, fl.r);
        g.endFill();
        g.lineStyle(1, 0xbae6fd, fl.alpha * 0.82);
        g.moveTo(fx - fl.r * 1.5, fy);
        g.lineTo(fx + fl.r * 1.5, fy);
        g.moveTo(fx, fy - fl.r * 1.5);
        g.lineTo(fx, fy + fl.r * 1.5);
      }
    }
  }
}
