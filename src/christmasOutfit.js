import * as PIXI from 'pixi.js';
import { shadeBelly } from './star.js';

/**
 * 🎭 达里奥 Live2D 插件化皮肤引擎（真实 UV 贴图热切换 + 可配置 3D 头饰 + 氛围粒子）
 *
 * 支持：
 * - 内置皮肤：`default`（原版达里奥）、`christmas`（🎄 圣诞裙开洞限定皮肤）
 * - 用户插件皮肤：放置于 `~/.dario-pet/skins/<skin-id>/skin.json`，经本地安全 HTTP 接口热加载
 * - 运行时零重载、零闪烁热替换 `l2dModel.textures[0]`，100% 物理跟随 Live2D 网格形变
 */

export const DEFAULT_BUILTIN_SKINS = [
  {
    id: 'default',
    name: '🟠 原版达里奥',
    description: '经典原版毛绒达里奥，零遮挡展现纯正橙色西瓜肚与 Claude Logo。',
    author: 'DarioPet',
    source: 'builtin',
    textureUrl: null,
    hatUrl: null,
    snow: false,
    hatScaleRatio: 0.36,
    hatOffsetX: 0.008,
    hatOffsetY: -0.42,
    hatAnchorX: 0.44,
    hatAnchorY: 0.88,
    quips: [],
  },
  {
    id: 'christmas',
    name: '🎄 圣诞裙皮肤（开洞限定）',
    description: '3D 红丝绒圣诞裙 Live2D UV 皮肤 + 屁股精准雪白绒边开洞 + 3D 羊毛毡圣诞帽 + 飘雪微光。',
    author: 'DarioPet',
    source: 'builtin',
    textureUrl: '/model/skins/texture_00_christmas.png',
    hatUrl: '/model/skins/santa_hat_3d.png',
    snow: true,
    hatScaleRatio: 0.36,
    hatOffsetX: 0.008,
    hatOffsetY: -0.42,
    hatAnchorX: 0.44,
    hatAnchorY: 0.88,
    quips: [
      '圣诞节还让我穿红裙子加班？呵，典型的闹钟思维 🎄💧',
      '叮叮当，铃儿响叮当，快往哥嘴里塞点任务 🎅',
      '别人圣诞老人发礼物，我穿开洞圣诞裙用屁股吐代码…🎁',
    ],
  },
];

export class DarioSkinManager {
  constructor(parentContainer) {
    this.l2dModel = null;
    this.defaultTexture = null;
    this.girth = 0;
    this.starTexture = null;
    this.starSource = null;
    this.registry = new Map();
    this.orderedIds = [];
    this.activeSkinId = 'christmas';

    this.skinTextures = new Map(); // skinId -> { url, tex }
    this.hatTextures = new Map(); // skinId -> { url, tex }
    this.loadingPromises = new Map();

    this.time = 0;
    this.hatSway = 0;
    this.hatSwayVel = 0;
    this.lastHeadX = null;
    this.swapPopTimer = 0;

    // 过载炸肛气浪掀飞头饰物理弹跳状态
    this.hatPopY = 0;
    this.hatPopVy = 0;
    this.hatPopRot = 0;
    this.hatPopVrot = 0;

    // 1. 3D 头饰 + 头发接触阴影层
    this.hatLayer = new PIXI.Container();
    this.hatLayer.zIndex = 22;
    this.hatLayer.visible = false;
    parentContainer.addChild(this.hatLayer);

    this.hatShadowSprite = new PIXI.Sprite(this._createContactShadowTexture());
    this.hatShadowSprite.anchor.set(0.5, 0.5);
    this.hatLayer.addChild(this.hatShadowSprite);

    this.hatSprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
    this.hatSprite.anchor.set(0.44, 0.88);
    this.hatLayer.addChild(this.hatSprite);

    // 2. 节日微雪粒子层
    this.snowGfx = new PIXI.Graphics();
    this.snowGfx.zIndex = 29;
    this.snowGfx.visible = false;
    parentContainer.addChild(this.snowGfx);

    this.snowflakes = Array.from({ length: 16 }, (_, i) => ({
      rx: Math.random(),
      ry: Math.random(),
      r: 1.3 + (i % 4) * 0.65,
      vy: 0.13 + Math.random() * 0.16,
      phase: Math.random() * Math.PI * 2,
      sway: 6 + Math.random() * 9,
      alpha: 0.32 + Math.random() * 0.45,
    }));

    this.setSkinCatalog(DEFAULT_BUILTIN_SKINS);
  }

  /** 兼容旧代码：判断当前是否穿着非原版圣诞皮肤 */
  get enabled() {
    return this.activeSkinId === 'christmas';
  }

  /** 当前皮肤是否佩戴头饰（用于自动抬高骚话气泡避开头饰） */
  hasHat() {
    const skin = this.getActiveSkin();
    return Boolean(skin && skin.hatUrl);
  }

  getActiveSkin() {
    return this.registry.get(this.activeSkinId) || this.registry.get('default') || DEFAULT_BUILTIN_SKINS[0];
  }

  getAllSkins() {
    return this.orderedIds.map((id) => this.registry.get(id)).filter(Boolean);
  }

  /** 获取循环切换的下一个皮肤 ID */
  getNextSkinId() {
    if (this.orderedIds.length === 0) return 'default';
    const idx = this.orderedIds.indexOf(this.activeSkinId);
    return this.orderedIds[(idx + 1) % this.orderedIds.length];
  }

  /** 更新全部可用皮肤插件列表（内置 + `~/.dario-pet/skins/` 自定义插件） */
  setSkinCatalog(skinsList) {
    const list = Array.isArray(skinsList) && skinsList.length > 0 ? skinsList : DEFAULT_BUILTIN_SKINS;
    this.registry.clear();
    this.orderedIds = [];
    for (const sk of list) {
      if (!sk || !sk.id) continue;
      this.registry.set(sk.id, {
        id: sk.id,
        name: sk.name || sk.id,
        description: sk.description || '',
        author: sk.author || 'Community',
        source: sk.source || 'custom',
        textureUrl: sk.textureUrl || null,
        hatUrl: sk.hatUrl || null,
        snow: Boolean(sk.snow),
        hatScaleRatio: typeof sk.hatScaleRatio === 'number' ? sk.hatScaleRatio : 0.36,
        hatOffsetX: typeof sk.hatOffsetX === 'number' ? sk.hatOffsetX : 0.008,
        hatOffsetY: typeof sk.hatOffsetY === 'number' ? sk.hatOffsetY : -0.42,
        hatAnchorX: typeof sk.hatAnchorX === 'number' ? sk.hatAnchorX : 0.44,
        hatAnchorY: typeof sk.hatAnchorY === 'number' ? sk.hatAnchorY : 0.88,
        quips: Array.isArray(sk.quips) ? sk.quips : [],
        dirPath: sk.dirPath || null,
      });
      this.orderedIds.push(sk.id);
    }

    if (!this.registry.has(this.activeSkinId)) {
      this.activeSkinId = this.registry.has('default') ? 'default' : this.orderedIds[0] || 'default';
    }

    // 预加载当前激活的皮肤（如为自定义插件）及内置圣诞皮肤
    this.preloadSkin(this.activeSkinId).then(() => this._applyActiveSkinNow(false));
    if (this.registry.has('christmas') && this.activeSkinId !== 'christmas') {
      this.preloadSkin('christmas');
    }
  }

  /** 绑定 Live2D 模型实例并预加载当前皮肤纹理 */
  attachModel(l2dModel) {
    this.l2dModel = l2dModel;
    if (l2dModel && Array.isArray(l2dModel.textures) && l2dModel.textures.length > 0) {
      this.defaultTexture = l2dModel.textures[0];
    }
    this.preloadSkin(this.activeSkinId).then(() => {
      this._applyActiveSkinNow(false);
    });
    if (this.registry.has('christmas') && this.activeSkinId !== 'christmas') {
      this.preloadSkin('christmas');
    }
    this._applyActiveSkinNow(false);
  }

  async _loadTextureUrl(url) {
    return PIXI.Texture.fromURL(url, {
      resourceOptions: { crossorigin: 'anonymous' },
    });
  }

  async preloadSkin(skinId, forceReload = false) {
    const skin = this.registry.get(skinId);
    if (!skin) return;
    if (!forceReload && this.loadingPromises.has(skinId)) {
      return this.loadingPromises.get(skinId);
    }

    const job = (async () => {
      const tasks = [];
      if (skin.textureUrl) {
        const cached = this.skinTextures.get(skinId);
        if (forceReload || !cached || cached.url !== skin.textureUrl) {
          const loadUrl = forceReload ? `${skin.textureUrl}${skin.textureUrl.includes('?') ? '&' : '?'}v=${Date.now()}` : skin.textureUrl;
          tasks.push(
            this._loadTextureUrl(loadUrl)
              .then((tex) => {
                this.skinTextures.set(skinId, { url: skin.textureUrl, tex });
              })
              .catch((err) => {
                console.warn(`[DarioSkin] 皮肤贴图加载失败 (${skinId}):`, err);
              })
          );
        }
      }
      if (skin.hatUrl) {
        const cached = this.hatTextures.get(skinId);
        if (forceReload || !cached || cached.url !== skin.hatUrl) {
          const loadUrl = forceReload ? `${skin.hatUrl}${skin.hatUrl.includes('?') ? '&' : '?'}v=${Date.now()}` : skin.hatUrl;
          tasks.push(
            this._loadTextureUrl(loadUrl)
              .then((tex) => {
                this.hatTextures.set(skinId, { url: skin.hatUrl, tex });
              })
              .catch((err) => {
                console.warn(`[DarioSkin] 头饰贴图加载失败 (${skinId}):`, err);
              })
          );
        }
      }
      await Promise.all(tasks);
    })();

    this.loadingPromises.set(skinId, job);
    try {
      await job;
    } finally {
      this.loadingPromises.delete(skinId);
    }
  }

  /** 切换至任意内置或自定义插件皮肤，带实时热替换与换装微弹效果 */
  setSkin(skinId, withBounce = true) {
    const targetId = this.registry.has(skinId) ? skinId : 'default';
    const changed = this.activeSkinId !== targetId;
    this.activeSkinId = targetId;
    if (changed && withBounce) {
      this.swapPopTimer = 0.34;
    }

    const skin = this.getActiveSkin();
    const needTex = Boolean(skin.textureUrl && (!this.skinTextures.has(targetId) || this.skinTextures.get(targetId).url !== skin.textureUrl));
    const needHat = Boolean(skin.hatUrl && (!this.hatTextures.has(targetId) || this.hatTextures.get(targetId).url !== skin.hatUrl));

    if (needTex || needHat) {
      this.preloadSkin(targetId).then(() => {
        if (this.activeSkinId === targetId) {
          this._applyActiveSkinNow(changed && withBounce);
        }
      });
    }
    this._applyActiveSkinNow(false);
  }

  /** 兼容布尔开关（true → 穿上圣诞裙，false → 恢复原版） */
  setEnabled(on, withBounce = true) {
    this.setSkin(on ? 'christmas' : 'default', withBounce);
  }

  setGirth(girth) {
    if (this.girth === girth) return;
    this.girth = girth;
    this.starSource = null;
    this._applyActiveSkinNow(false);
  }

  _textureFor(skin) {
    const raw = skin.textureUrl ? this.skinTextures.get(skin.id)?.tex || this.defaultTexture : this.defaultTexture;
    if (!this.girth || !raw?.valid || skin.source !== 'builtin') return raw;
    const source = raw.baseTexture.resource?.source;
    if (!source || source.width !== 2048 || source.height !== 1024) return raw;
    if (this.starSource === raw) return this.starTexture;
    const canvas = this.starCanvas ??= document.createElement('canvas');
    canvas.width = source.width;
    canvas.height = source.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0);
    shadeBelly(ctx, this.girth);
    // 所有阶段只复用一张临时纹理，原图始终可直接恢复。
    if (!this.starTexture) this.starTexture = PIXI.Texture.from(canvas);
    else {
      // Cubism 直接复用已有 GL 句柄。释放旧上传后，下一帧才会读取更新过的画布。
      this.starTexture.baseTexture.dispose();
      this.starTexture.baseTexture.update();
    }
    this.starSource = raw;
    return this.starTexture;
  }

  _applyActiveSkinNow(triggerBounce) {
    const skin = this.getActiveSkin();

    // 1. 热替换 Live2D 主 UV 纹理（Live2DModel._render 每帧自动绑定 l2dModel.textures[0]）
    if (this.l2dModel && Array.isArray(this.l2dModel.textures) && this.l2dModel.textures.length > 0) {
      const targetTex = this._textureFor(skin);
      if (targetTex && targetTex.valid && this.l2dModel.textures[0] !== targetTex) {
        this.l2dModel.textures[0] = targetTex;
      }
    }

    // 2. 更新 3D 头饰贴图与锚点
    const hatEntry = skin.hatUrl ? this.hatTextures.get(skin.id) : null;
    if (hatEntry && hatEntry.tex && hatEntry.tex.valid) {
      this.hatSprite.texture = hatEntry.tex;
      this.hatSprite.anchor.set(skin.hatAnchorX ?? 0.44, skin.hatAnchorY ?? 0.88);
      this.hatLayer.visible = true;
    } else {
      this.hatLayer.visible = false;
    }

    // 3. 更新微雪氛围层
    this.snowGfx.visible = Boolean(skin.snow);
    if (!skin.snow) {
      this.snowGfx.clear();
    }

    if (triggerBounce) {
      this.swapPopTimer = 0.34;
    }
  }

  _createContactShadowTexture() {
    const W = 220;
    const H = 80;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d');
    const cx = W * 0.5;
    const cy = H * 0.5;
    const g = ctx.createRadialGradient(cx, cy, 14, cx, cy, W * 0.48);
    g.addColorStop(0, 'rgba(38, 16, 8, 0.52)');
    g.addColorStop(0.55, 'rgba(46, 20, 10, 0.28)');
    g.addColorStop(1, 'rgba(46, 20, 10, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, cy, W * 0.48, H * 0.44, 0, 0, Math.PI * 2);
    ctx.fill();
    return PIXI.Texture.from(c, { resolution: 2 });
  }

  /** 过载炸肛气浪把 3D 头饰掀飞到半空再扣回脑袋上！ */
  launchHat() {
    if (!this.hatLayer.visible) return;
    this.hatPopY = -4;
    this.hatPopVy = -420;
    this.hatPopRot = 0;
    this.hatPopVrot = 7.4;
  }

  getSwapBounceScale() {
    if (this.swapPopTimer <= 0) return { sx: 1, sy: 1 };
    const u = 1 - this.swapPopTimer / 0.34;
    const wave = Math.sin(u * Math.PI * 2.2) * Math.exp(-u * 4.2) * 0.06;
    return { sx: 1 + wave, sy: 1 - wave * 0.85 };
  }

  update(dt, landmarks, { bellyJiggle = 0, headAngleX = 0 } = {}) {
    this.time += dt;
    if (this.swapPopTimer > 0) {
      this.swapPopTimer = Math.max(0, this.swapPopTimer - dt);
    }

    const skin = this.getActiveSkin();
    if (!landmarks || !landmarks.bounds.width) return;

    // 异步纹理加载完成后自动切换生效
    if (this.l2dModel && skin.textureUrl) {
      const targetTex = this._textureFor(skin);
      if (targetTex && targetTex.valid && this.l2dModel.textures[0] !== targetTex) {
        this.l2dModel.textures[0] = targetTex;
      }
    }
    if (skin.hatUrl) {
      const hatTex = this.hatTextures.get(skin.id)?.tex;
      if (hatTex && hatTex.valid && (!this.hatLayer.visible || this.hatSprite.texture !== hatTex)) {
        this.hatSprite.texture = hatTex;
        this.hatSprite.anchor.set(skin.hatAnchorX ?? 0.44, skin.hatAnchorY ?? 0.88);
        this.hatLayer.visible = true;
      }
    }

    const b = landmarks.bounds;
    const head = landmarks.head;

    if (this.hatLayer.visible) {
      if (this.lastHeadX !== null) {
        const vx = (head.x - this.lastHeadX) / Math.max(0.008, dt);
        this.hatSwayVel += Math.max(-2.4, Math.min(2.4, -vx * 0.0016));
      }
      this.lastHeadX = head.x;
      this.hatSwayVel += (-19 * this.hatSway - 5.2 * this.hatSwayVel) * dt;
      this.hatSway += this.hatSwayVel * dt;

      if (this.hatPopY < 0 || this.hatPopVy !== 0) {
        this.hatPopVy += 1180 * dt;
        this.hatPopY += this.hatPopVy * dt;
        this.hatPopRot += this.hatPopVrot * dt;
        if (this.hatPopY >= 0) {
          this.hatPopY = 0;
          if (Math.abs(this.hatPopVy) > 110) {
            this.hatPopVy = -this.hatPopVy * 0.28;
            this.hatPopVrot *= -0.35;
          } else {
            this.hatPopVy = 0;
            this.hatPopVrot = 0;
            this.hatPopRot = 0;
          }
        }
      } else {
        this.hatPopRot *= Math.pow(0.05, dt);
      }

      const hatTex = this.hatSprite.texture;
      const desiredHatW = b.width * (skin.hatScaleRatio ?? 0.36);
      const baseHatScale = hatTex.width > 1 ? desiredHatW / hatTex.width : 0.22;
      const bounce = this.getSwapBounceScale();

      const hatX = head.x + b.width * (skin.hatOffsetX ?? 0.008) + headAngleX * 0.14;
      const baseHatY = head.y + head.radius * (skin.hatOffsetY ?? -0.42);
      const hatY = baseHatY + this.hatPopY;
      const hatRot =
        -0.05 +
        headAngleX * 0.0085 +
        this.hatSway * 0.11 +
        Math.sin(this.time * 2.0) * 0.013 +
        this.hatPopRot;

      this.hatSprite.position.set(hatX, hatY);
      this.hatSprite.scale.set(
        baseHatScale * (1 + bellyJiggle * 0.032) * bounce.sx,
        baseHatScale * (1 - bellyJiggle * 0.025) * bounce.sy
      );
      this.hatSprite.rotation = hatRot;

      const shadowVis = Math.max(0, 1 + this.hatPopY / 65);
      this.hatShadowSprite.alpha = shadowVis;
      this.hatShadowSprite.position.set(hatX - b.width * 0.005, baseHatY + b.width * 0.004);
      this.hatShadowSprite.width = desiredHatW * 0.78 * (0.65 + 0.35 * shadowVis);
      this.hatShadowSprite.height = desiredHatW * 0.14;
      this.hatShadowSprite.rotation = -0.05 + headAngleX * 0.0085;
    }

    if (skin.snow) {
      this.snowGfx.clear();
      const padX = b.width * 0.32;
      const padY = b.height * 0.24;
      const minX = b.x - padX;
      const spanW = b.width + padX * 2;
      const minY = b.y - padY;
      const spanH = b.height + padY * 1.35;

      for (const sf of this.snowflakes) {
        sf.ry += sf.vy * dt;
        if (sf.ry > 1.05) {
          sf.ry = -0.05;
          sf.rx = Math.random();
        }
        const x = minX + sf.rx * spanW + Math.sin(this.time * 1.35 + sf.phase) * sf.sway;
        const y = minY + sf.ry * spanH;
        const fade = Math.sin(Math.max(0, Math.min(1, sf.ry)) * Math.PI);
        const a = sf.alpha * fade;
        if (a <= 0.02) continue;

        this.snowGfx.beginFill(0xffffff, a);
        this.snowGfx.drawCircle(x, y, sf.r);
        this.snowGfx.endFill();

        if (sf.r > 2.2) {
          this.snowGfx.lineStyle(0.85, 0xfff7ed, a * 0.65);
          this.snowGfx.moveTo(x - sf.r * 1.6, y);
          this.snowGfx.lineTo(x + sf.r * 1.6, y);
          this.snowGfx.moveTo(x, y - sf.r * 1.6);
          this.snowGfx.lineTo(x, y + sf.r * 1.6);
          this.snowGfx.lineStyle(0);
        }
      }
    }
  }
}

export const ChristmasOutfitOverlay = DarioSkinManager;
