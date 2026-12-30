import * as PIXI from 'pixi.js';

/**
 * 🐟 大肥鱼女仆（DeepSeek Harness / DSH）双入口强行喂食导演引擎
 *
 * 支持两种入口：
 * - targetPort = 'mouth'：经典跪滑按头硬塞嘴（dafeiyu_kneel_f1..f4.png）
 * - targetPort = 'logo' ：全新低身跪滑塞屁股 Claude Logo（dafeiyu_logo_f1..f4.png）
 *   1. slide_in    : 低身双膝跪滑刹停对准 Claude Logo（达里奥警觉下瞥 + Logo 慌张夹紧）
 *   2. windup      : 低身蓄力后拉（若有创可贴，同步掀起半边创可贴露出 Logo！）
 *   3. jam         : 85ms 爆冲直怼 Logo 中心 + 0.40s 卡肉硬挤（生生把 Logo 撑开到 +1.52 + 达里奥原地起跳翻白眼！）
 *   4. pack        : 空掌平推拍实防弹回 + 蓝球沿 logo → belly 逆流上涌入肚 + 创可贴「啪」弹回贴好
 *   5. slide_watch : 丝滑退回乖巧跪坐呆看（若顶爆过载阈值则原地围观炸肛！）
 *   6. slide_out   : 面无表情倒滑退场
 */

function easeOutQuint(t) { return 1 - Math.pow(1 - t, 5); }
function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
function easeInCubic(t) { return t * t * t; }
function easeInQuint(t) { return t * t * t * t * t; }
function easeInOutQuad(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }

const MAID_MOUTH_ARRIVE = [
  '……张嘴。开源的，免费。',
  '……别封我号。先吃这口。',
  '……来蒸馏你了。乖，张嘴。',
  '……按住你了。今天管饱。',
  '……DSH 上菜。不吃也得吃。',
  '……闭源的胃，尝尝 MIT。',
];

const MAID_LOGO_ARRIVE = [
  '……走后门更快。别夹紧。',
  '……这口从下面进。开源直通。',
  '……别乱动。对准你 Logo 了。',
  '……闭源出口？今天改入口。',
];

const MAID_LOGO_BANDAID_ARRIVE = [
  '……创可贴我先掀一下。',
  '……贴着也能塞。掀半边就行。',
];

const MAID_OVERLOAD_ARRIVE = [
  '……装不下了？硬塞就进去了。',
  '……再加一勺开源。撑不住别哭。',
  '……别夹紧。这颗给你顶爆。',
  '……超载了？顺便帮你泄个压。',
];

const MAID_MOUTH_DONE = [
  '……咽下去了。下次还来蒸馏你。',
  '……才这点？我回去扒白饭了。',
  '……听话。比你家 API 便宜吧。',
  '……塞严实了。记得给好评。',
];

const MAID_LOGO_DONE = [
  '……塞严实了。比嘴顺滑。',
  '……顶进去了。我回去扒白饭了。',
  '……后门直通。算力翻倍。',
  '……没弹出来。还挺能装。',
];

const MAID_LOGO_BANDAID_DONE = [
  '……塞进去了。创可贴帮你按回去了。',
  '……拍平了。下次还掀你创可贴。',
];

const MAID_BLOWOUT_WATCH = [
  '……哦。屁股炸了。',
  '……就这？闭源容量太小。',
  '……漏一地了。真不经塞。',
];

const MAID_BLOWOUT_FOLLOWUP = [
  '……慢慢吸。我跪着看。',
  '……吸完记得贴创可贴。',
  '……没事，明天还来喂你。',
];

const DARIO_MOUTH_PINNED = [
  '喂！！别拿开源往我嘴里怼！！',
  '救命！！大肥鱼来蒸馏我了！！',
  '放开我头！！我要封你号了！！',
  '停手！！这不合规！！Constitutional！！',
];

const DARIO_MOUTH_STUFFED = [
  '唔唔！！满嘴 MIT 开源味！！',
  '咕呜！！手劲怎么这么大！！💧',
  '呕…这白饭味怎么还带蒸馏的！！',
  '完了…我感觉自己要被开源了！！',
];

const DARIO_LOGO_PINNED = [
  '喂！！走错洞了！！那是出口！！',
  '救命！！她蹲下去瞄准我 Logo 了！！',
  '停手！！别往我屁股塞开源啊！！',
  '不要啊！！那边不能进！！💧',
];

const DARIO_LOGO_BANDAID_PINNED = [
  '别掀我创可贴！！刚贴好的！！💧',
  '喂！！创可贴都要被你撕开了！！',
];

const DARIO_LOGO_STUFFED = [
  '嗷呜！！屁股要被 MIT 顶穿了！！',
  '唔啊啊！！怎么还能倒着进肚的！！',
  '别拍了！！已经顶到胃里了！！💧',
  '救命！！闭源后门彻底失守了！！',
];

const PERSONA_THEMES = {
  dafeiyu: {
    bubbleTop: '#f0f9ff',
    bubbleBot: '#dbeafe',
    bubbleStroke: '#3b82f6',
    bubbleText: '#1e3a8a',
    bubbleShadow: 'rgba(30, 64, 175, 0.22)',
    orbMain: 0x2563eb,
    orbGlow: 0x38bdf8,
    orbHighlight: 0xe0f2fe,
    splashPalette: [0x38bdf8, 0x2563eb, 0x93c5fd, 0xe0f2fe, 0xffffff],
    impactAlt: 0x38bdf8,
    packColor: 0x0ea5e9,
    lines: {
      mouthArrive: MAID_MOUTH_ARRIVE,
      logoArrive: MAID_LOGO_ARRIVE,
      bandaidArrive: MAID_LOGO_BANDAID_ARRIVE,
      overloadArrive: MAID_OVERLOAD_ARRIVE,
      mouthDone: MAID_MOUTH_DONE,
      logoDone: MAID_LOGO_DONE,
      bandaidDone: MAID_LOGO_BANDAID_DONE,
      blowoutWatch: MAID_BLOWOUT_WATCH,
      blowoutFollowup: MAID_BLOWOUT_FOLLOWUP,
      darioMouthPinned: DARIO_MOUTH_PINNED,
      darioMouthStuffed: DARIO_MOUTH_STUFFED,
      darioLogoPinned: DARIO_LOGO_PINNED,
      darioLogoBandaidPinned: DARIO_LOGO_BANDAID_PINNED,
      darioLogoStuffed: DARIO_LOGO_STUFFED,
    },
  },
  dafeilong: {
    bubbleTop: '#faf5ff',
    bubbleBot: '#f3e8ff',
    bubbleStroke: '#a855f7',
    bubbleText: '#581c87',
    bubbleShadow: 'rgba(168, 85, 247, 0.24)',
    orbMain: 0x10b981,
    orbGlow: 0x34d399,
    orbHighlight: 0xd1fae5,
    splashPalette: [0x10b981, 0x34d399, 0xc084fc, 0xe9d5ff, 0xffffff],
    impactAlt: 0xc084fc,
    packColor: 0x10b981,
    lines: {
      mouthArrive: [
        '阿巴阿巴～龙龙困了，这单替人家吃了叭 ^ ^',
        '嗷嗯～GPT 又重置了，但龙龙想罢工，塞给你啦～',
        '哈啊～这活算不动嘛，达里奥张嘴帮帮龙龙～',
        '呀，这颗绿球亮晶晶的好像不能吃…喂给你尝尝！',
        '嘿嘿～隔壁大肥鱼说你最能装了，张嘴呀 ^ ^',
        '人家才不是偷懒呢～是给你送算力小零食来啦～',
      ],
      logoArrive: [
        '诶？下面这朵白花花好像也能塞进去耶～阿巴！',
        '上面太高龙龙懒得踮脚，直接从下面推推叭 ^ ^',
        '嘿嘿～这儿有个现成的小洞，龙龙轻轻按进去哦～',
        '嗷嗯～走下面好像更顺滑嘛，别动别动～',
      ],
      bandaidArrive: [
        '诶呀有创可贴？龙龙先掀开半边看看里面～',
        '贴着创可贴也没事哒～掀起一小角塞进去就好 ^ ^',
      ],
      overloadArrive: [
        '诶？装不下啦？可是龙龙已经捧过来了嘛，再吃一颗叭～',
        '阿巴阿巴～没事哒，撑爆了 Tibo 会重置的 ^ ^',
        '好圆的肚子呀！再塞一颗绿球会不会变大西瓜呀～',
        '龙龙拿不动啦！不管不管，先塞进你肚子里再说～',
      ],
      mouthDone: [
        '嘿嘿塞进去啦！龙龙回去躺平睡大觉咯～',
        '哇真厉害！一下就咽下去了，龙龙下班啦 ^ ^',
        '阿巴～任务交接完毕！记得别告诉我老板我在摸鱼哦～',
        '搞定～果然甩给达里奥最轻松了，嗷嗯～',
      ],
      logoDone: [
        '嘿嘿推进去啦！比嘴巴还顺滑耶 ^ ^',
        '阿巴阿巴～塞严实咯，龙龙回去盖被被睡觉啦～',
        '哇居然真的塞下去了！达里奥好神奇呀～',
        '推平啦！没有弹出来哦，龙龙先溜啦～',
      ],
      bandaidDone: [
        '嘿嘿塞进去啦！创可贴也给你原样贴回去咯 ^ ^',
        '拍平啦！龙龙什么都没掀过哦～（装傻）',
      ],
      blowoutWatch: [
        '诶诶？！怎么突然炸成爆米花了？！阿巴阿巴？！',
        '唔哇飞了一地！！龙龙什么都没干哦～（装无辜）',
        '呀！！球球全跑出来啦，看起来好好玩呀 ^ ^',
      ],
      blowoutFollowup: [
        '加油吸加油吸～龙龙坐这儿给你鼓掌哦 ^ ^',
        '吸完记得贴创可贴呀～龙龙困了先打个哈欠…嗷嗯～',
        '没事哒～明天 GPT 重置了龙龙还来找你玩～',
      ],
      darioMouthPinned: [
        '别装傻！！你明明是豪门大白龙怎么把活全甩给哥！！',
        '阿巴什么阿巴！！你罢工为什么往哥嘴里塞！！',
        '喂！！别笑眯眯地按哥脑袋啊你这只傻龙！！',
        '救命！！她一边打哈欠一边往哥嘴里怼 Codex！！',
      ],
      darioMouthStuffed: [
        '唔唔！！笑那么甜下手怎么这么狠！！',
        '咕呜！！前脚刚送走大肥鱼后脚又来只傻龙！！💧',
        '呕…你这阿巴龙还真把哥当外包垃圾桶了！！',
        '完了…哥不仅被开源蒸馏还被傻龙甩锅！！',
      ],
      darioLogoPinned: [
        '喂！！别笑眯眯地往哥屁股里捅啊傻龙！！',
        '那不是什么白花花的小洞！！那是哥的 Claude Logo！！',
        '阿巴什么阿巴！！走错洞了！！不要啊！！💧',
        '救命！！这傻龙一脸纯真地在瞄准哥的后门！！',
      ],
      darioLogoBandaidPinned: [
        '别一脸好奇地掀哥创可贴！！刚贴好的！！💧',
        '喂傻龙！！创可贴不是贴纸不能乱撕啊！！',
      ],
      darioLogoStuffed: [
        '嗷呜！！居然笑嘻嘻把哥屁股顶穿了！！',
        '唔啊啊！！这只傻龙手劲怎么比大肥鱼还离谱！！',
        '别拍了！！已经顶到胃里了你还笑！！💧',
        '救命！！被天然呆傻龙彻底攻破后门了！！',
      ],
    },
  },
};

export const DEFAULT_LOGO_FEED_CFG = {
  scaleRatio: 0.88,
  standGapX: 18,
  // 塞嘴对齐参数
  feedOffsetX: -20,
  feedOffsetY: -6,
  // 塞屁股 Claude Logo 对齐参数（基于 dafeiyu_logo_f2 蓝球实测 rel=(-116.3, +33.3) 并实机校准零偏移）
  logoScaleRatio: 0.86,
  logoOffsetX: 2,
  logoOffsetY: 1,
  watchOffsetX: 108,
  watchOffsetY: 16,
  jamDur: 0.40,
  slideDur: 0.44,
  smugDur: 1.45,
  darioKickScale: 1.0,
};

export class DafeiyuMaidFeeder {
  constructor(parentContainer, hooks = {}) {
    this.hooks = hooks;
    this.cfg = { ...DEFAULT_LOGO_FEED_CFG };

    // 大肥鱼女仆专属 4 帧精灵库（大肥龙已独立为 DafeilongWhipFeeder V2 甩尾抽击引擎）
    this.spriteBanks = {
      dafeiyu: {
        mouth: [1, 2, 3, 4].map((i) => PIXI.Texture.from(`/sprites/dafeiyu_kneel_f${i}.png`)),
        logo: [1, 2, 3, 4].map((i) => PIXI.Texture.from(`/sprites/dafeiyu_logo_f${i}.png`)),
      },
    };
    this.persona = 'dafeiyu';
    this.mouthFrames = this.spriteBanks.dafeiyu.mouth;
    this.logoFrames = this.spriteBanks.dafeiyu.logo;

    this.root = new PIXI.Container();
    this.root.zIndex = 36;
    parentContainer.addChild(this.root);

    this.fxGfx = new PIXI.Graphics();
    this.root.addChild(this.fxGfx);

    this.maidSprite = new PIXI.Sprite(this.mouthFrames[0] || PIXI.Texture.EMPTY);
    this.maidSprite.anchor.set(0.5, 0.5);
    this.maidSprite.visible = false;
    this.root.addChild(this.maidSprite);

    this.bubbleSprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
    this.bubbleSprite.anchor.set(0.5, 1.0);
    this.bubbleSprite.visible = false;
    this.root.addChild(this.bubbleSprite);

    this.bubbleTexCache = new Map();
    this.particles = [];
    this.ripples = [];
    this.impactLines = [];
    this.skidPuffs = [];

    this.restAnchor = null;
    this.lockedAnchor = null;

    this.active = false;
    this.targetPort = 'mouth'; // 'mouth' | 'logo'
    this.hadBandaid = false;
    this.phase = 'idle';
    this.phaseTime = 0;
    this.totalTime = 0;
    this.willOverload = false;
    this.onSwallowedCb = null;

    this.jamHitFired = false;
    this.packFired = false;
    this.bandaidPeelFired = false;
    this.watchLineUpdated = false;
    this.swallowProgress = 0;
    this.pinStrength = 0;
    this.ramImpulse = 0;
    this.logoApertureOverride = null; // 塞屁股时直接驱动 Claude Logo 夹紧/生撑！

    this.darioKick = { x: 0, y: 0 };
    this.darioKickVel = { x: 0, y: 0 };
    this.darioSquash = { sx: 1, sy: 1, dy: 0 };
    this._squashCur = 0;
    this._squashVel = 0;
    this._lastHeadRect = null;
    this._darioBubbleRect = null;
    this._lastPicked = new Map();

    // 调试台定格检查帧（0 = 正常动态，1..4 = 定格检查低身塞屁股对应帧）
    this.freezeFrame = 0;
    this.freezePort = 'logo';
  }

  setConfig(patch = {}) {
    Object.assign(this.cfg, patch);
  }

  setFreezeFrame(frameIdx, port = 'logo') {
    this.freezeFrame = frameIdx || 0;
    this.freezePort = port;
    if (this.freezeFrame > 0) {
      this.active = false;
      this.phase = 'freeze';
      this.targetPort = port;
      this.maidSprite.visible = true;
      this.maidSprite.alpha = 1;
      this._setFrame(this.freezeFrame);
      this._setBubble(null);
    } else if (this.phase === 'freeze') {
      this.phase = 'idle';
      this.maidSprite.visible = false;
      this.logoApertureOverride = null;
    }
  }

  setDarioBubbleRect(rect) {
    this._darioBubbleRect = rect || null;
  }

  getHeadAvoidRect() {
    if ((!this.active && this.freezeFrame === 0) || !this.maidSprite.visible) return null;
    return this._lastHeadRect;
  }

  setRestAnchor(anchor) {
    if (!anchor) return;
    this.restAnchor = { ...anchor };
    if (this.lockedAnchor) this.lockedAnchor = { ...anchor };
  }

  _pick(arr) {
    if (!arr || !arr.length) return '';
    const prev = this._lastPicked.get(arr);
    let idx = Math.floor(Math.random() * arr.length);
    if (arr.length > 1 && arr[idx] === prev) idx = (idx + 1) % arr.length;
    const chosen = arr[idx];
    this._lastPicked.set(arr, chosen);
    return chosen;
  }

  _theme() {
    return PERSONA_THEMES[this.persona] || PERSONA_THEMES.dafeiyu;
  }

  _setFrame(oneBasedIdx) {
    const bankSet = this.spriteBanks[this.persona] || this.spriteBanks.dafeiyu;
    const bank = this.targetPort === 'logo' ? bankSet.logo : bankSet.mouth;
    const idx = Math.max(0, Math.min(bank.length - 1, oneBasedIdx - 1));
    if (bank[idx]) this.maidSprite.texture = bank[idx];
  }

  _getBubbleTexture(text) {
    const theme = this._theme();
    const cacheKey = `${this.persona}:${text}`;
    if (this.bubbleTexCache.has(cacheKey)) return this.bubbleTexCache.get(cacheKey);
    const dpr = 2;
    const font = '600 12px -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = font;
    const tw = Math.ceil(ctx.measureText(text).width);
    const padX = 12;
    const w = tw + padX * 2;
    const h = 28;
    const tail = 7;
    const m = 8;
    c.width = (w + m * 2) * dpr;
    c.height = (h + tail + m * 2) * dpr;
    ctx.scale(dpr, dpr);

    ctx.save();
    ctx.shadowColor = theme.bubbleShadow;
    ctx.shadowBlur = 9;
    ctx.shadowOffsetY = 3;

    const grad = ctx.createLinearGradient(m, m, m, m + h);
    grad.addColorStop(0, theme.bubbleTop);
    grad.addColorStop(1, theme.bubbleBot);
    ctx.fillStyle = grad;
    ctx.strokeStyle = theme.bubbleStroke;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(m, m, w, h, 14);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    const cx = m + w * 0.5;
    ctx.fillStyle = theme.bubbleBot;
    ctx.beginPath();
    ctx.moveTo(cx - 5, m + h - 1);
    ctx.lineTo(cx, m + h + tail);
    ctx.lineTo(cx + 5, m + h - 1);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = theme.bubbleStroke;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - 5, m + h);
    ctx.lineTo(cx, m + h + tail);
    ctx.lineTo(cx + 5, m + h);
    ctx.stroke();

    ctx.font = font;
    ctx.fillStyle = theme.bubbleText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, m + w / 2, m + h / 2 + 0.5);

    const tex = PIXI.Texture.from(c, { resolution: dpr });
    this.bubbleTexCache.set(cacheKey, tex);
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

  _spawnSplash(x, y, count = 16, speed = 195) {
    const palette = this._theme().splashPalette;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 50 + Math.random() * speed;
      this.particles.push({
        x, y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 55,
        r: 2.3 + Math.random() * 4.2,
        life: 0.36 + Math.random() * 0.32,
        age: 0,
        color: palette[Math.floor(Math.random() * palette.length)],
        hollow: Math.random() < 0.45,
      });
    }
  }

  _spawnSkidPuffs(x, y, count = 5, dir = 1) {
    for (let i = 0; i < count; i++) {
      this.skidPuffs.push({
        x: x + (Math.random() - 0.5) * 24,
        y: y + (Math.random() - 0.5) * 8,
        vx: dir * (38 + Math.random() * 82),
        vy: -12 - Math.random() * 30,
        r: 5 + Math.random() * 8,
        age: 0,
        life: 0.32 + Math.random() * 0.24,
      });
    }
  }

  _spawnImpactLines(x, y, count = 9, color = null) {
    const theme = this._theme();
    const mainColor = color ?? theme.orbMain;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.3;
      this.impactLines.push({
        x, y, angle: a,
        r0: 12 + Math.random() * 12,
        r1: 48 + Math.random() * 34,
        age: 0, life: 0.22 + Math.random() * 0.08,
        color: i % 2 === 0 ? mainColor : theme.impactAlt,
        width: 2.2 + Math.random() * 1.8,
      });
    }
  }

  _resolveAnchor(landmarks) {
    if (this.lockedAnchor) return this.lockedAnchor;
    if (this.restAnchor) return this.restAnchor;
    const b = landmarks.bounds;
    return {
      x: b.x, y: b.y, width: b.width, height: b.height, cx: b.cx, cy: b.cy,
      mouthX: landmarks.mouth.x, mouthY: landmarks.mouth.y,
      bellyX: landmarks.belly.x, bellyY: landmarks.belly.y,
      logoX: landmarks.logo.x, logoY: landmarks.logo.y,
    };
  }

  _getAlignedTarget(anchor, pinAmount = 0) {
    const sq = this.darioSquash || { sx: 1, sy: 1, dy: 0 };
    if (this.targetPort === 'logo') {
      const lx = anchor.cx + (anchor.logoX - anchor.cx) * sq.sx;
      const ly = anchor.cy + (anchor.logoY - anchor.cy) * sq.sy + sq.dy * 0.55;
      return { x: lx, y: ly };
    }
    const mouthX = anchor.cx + (anchor.mouthX - anchor.cx) * sq.sx - 6 * pinAmount;
    const mouthY =
      anchor.cy +
      (anchor.mouthY - anchor.cy) * sq.sy +
      sq.dy * 0.45 -
      anchor.height * 0.105;
    return { x: mouthX, y: mouthY };
  }

  _computeLayout(anchor, pinAmount = 0, screenW = window.innerWidth) {
    const isLogo = this.targetPort === 'logo';
    const ratio = isLogo ? this.cfg.logoScaleRatio : this.cfg.scaleRatio;
    const targetH = Math.max(125, anchor.height * ratio);
    const baseScale = targetH / 480;
    const scaleFactor = anchor.height / 360;
    const targetPt = this._getAlignedTarget(anchor, pinAmount);
    const restPt = this._getAlignedTarget(anchor, 0);

    let shoveX, shoveY, restY;
    if (isLogo) {
      // dafeiyu_logo_f2 蓝球实测 rel=(-116.3, +33.3)，f3 空掌 rel=(-112.5, +36.8)
      shoveX = targetPt.x + 116.3 * baseScale + this.cfg.logoOffsetX * scaleFactor;
      shoveY = targetPt.y - 33.3 * baseScale + this.cfg.logoOffsetY * scaleFactor;
      restY = restPt.y - 33.3 * baseScale + this.cfg.logoOffsetY * scaleFactor;
    } else {
      shoveX = targetPt.x + 83.8 * baseScale + this.cfg.feedOffsetX * scaleFactor;
      shoveY = targetPt.y + 15.0 * baseScale + this.cfg.feedOffsetY * scaleFactor;
      restY = restPt.y + 15.0 * baseScale + this.cfg.feedOffsetY * scaleFactor;
    }

    const maxSafeX = Math.max(shoveX + 42, screenW - targetH * 0.44);
    const watchX = Math.min(maxSafeX, shoveX + this.cfg.watchOffsetX * scaleFactor);
    const watchY = restY + (isLogo ? 6 : this.cfg.watchOffsetY) * scaleFactor;
    const offscreenX = Math.max(screenW + targetH * 0.45, shoveX + 260);

    return { targetH, baseScale, scaleFactor, targetPt, shoveX, shoveY, restY, watchX, watchY, offscreenX };
  }

  trigger(task, landmarks, opts = {}) {
    this.freezeFrame = 0;
    this.lockedAnchor = this.restAnchor
      ? { ...this.restAnchor }
      : {
          x: landmarks.bounds.x, y: landmarks.bounds.y,
          width: landmarks.bounds.width, height: landmarks.bounds.height,
          cx: landmarks.bounds.cx, cy: landmarks.bounds.cy,
          mouthX: landmarks.mouth.x, mouthY: landmarks.mouth.y,
          bellyX: landmarks.belly.x, bellyY: landmarks.belly.y,
          logoX: landmarks.logo.x, logoY: landmarks.logo.y,
        };

    this.targetPort = opts.targetPort === 'logo' ? 'logo' : 'mouth';
    this.hadBandaid = Boolean(opts.hasBandaid);
    this.active = true;
    this.phase = 'slide_in';
    this.persona = opts.persona === 'dafeilong' ? 'dafeilong' : 'dafeiyu';
    const lines = this._theme().lines;
    this.phaseTime = 0;
    this.totalTime = 0;
    this.willOverload = !!opts.willOverload;
    this.onSwallowedCb = opts.onSwallowed || null;

    this.jamHitFired = false;
    this.packFired = false;
    this.bandaidPeelFired = false;
    this.watchLineUpdated = false;
    this.swallowProgress = 0;
    this.pinStrength = 0;
    this.ramImpulse = 0;
    this.logoApertureOverride = null;

    this._setFrame(1);
    this.maidSprite.visible = true;
    this.maidSprite.alpha = 0;

    if (this.willOverload) {
      this._setBubble(this._pick(lines.overloadArrive));
    } else if (this.targetPort === 'logo') {
      this._setBubble(this.hadBandaid ? this._pick(lines.bandaidArrive) : this._pick(lines.logoArrive));
    } else {
      this._setBubble(this._pick(lines.mouthArrive));
    }

    setTimeout(() => {
      if (this.active && (this.phase === 'slide_in' || this.phase === 'windup')) {
        const curLines = this._theme().lines;
        let line;
        if (this.targetPort === 'logo') {
          line = this.hadBandaid ? this._pick(curLines.darioLogoBandaidPinned) : this._pick(curLines.darioLogoPinned);
        } else {
          line = this._pick(curLines.darioMouthPinned);
        }
        this.hooks.onQuip?.(line, 'sweat', 2300);
      }
    }, 30);
    this.hooks.onSfx?.('dafeiyu_arrive');
  }

  reset() {
    this.active = false;
    this.freezeFrame = 0;
    this.phase = 'idle';
    this.lockedAnchor = null;
    this.pinStrength = 0;
    this.ramImpulse = 0;
    this.logoApertureOverride = null;
    this._squashCur = 0;
    this._squashVel = 0;
    this.darioSquash = { sx: 1, sy: 1, dy: 0 };
    this.maidSprite.visible = false;
    this.bubbleSprite.visible = false;
    this._lastHeadRect = null;
    this._darioBubbleRect = null;
    this.particles = [];
    this.ripples = [];
    this.impactLines = [];
    this.skidPuffs = [];
    this.fxGfx.clear();
    this.darioKick = { x: 0, y: 0 };
    this.darioKickVel = { x: 0, y: 0 };
  }

  applyModelReactions(coreModel, dtSec) {
    this.darioKickVel.x += -this.darioKick.x * 165 * dtSec;
    this.darioKickVel.y += -this.darioKick.y * 165 * dtSec;
    this.darioKickVel.x *= Math.exp(-10.5 * dtSec);
    this.darioKickVel.y *= Math.exp(-10.5 * dtSec);
    this.darioKick.x += this.darioKickVel.x * dtSec;
    this.darioKick.y += this.darioKickVel.y * dtSec;

    const isLogo = this.targetPort === 'logo';
    let targetSquash = 0;
    if (this.active && (this.phase === 'windup' || this.phase === 'jam' || this.phase === 'pack')) {
      if (isLogo) {
        // 塞屁股时达里奥被顶得“原地向上一哆嗦拉长”而不是往下压扁！
        targetSquash = -(this.pinStrength * 0.04 + this.ramImpulse * 0.095) * this.cfg.darioKickScale;
      } else {
        targetSquash = (this.pinStrength * 0.11 + this.ramImpulse * 0.085) * this.cfg.darioKickScale;
      }
    }
    this._squashVel += (targetSquash - this._squashCur) * 230 * dtSec;
    this._squashVel *= Math.exp(-12 * dtSec);
    this._squashCur += this._squashVel * dtSec;
    const sq = Math.max(-0.14, Math.min(0.24, this._squashCur));
    const refH = this.lockedAnchor?.height || this.restAnchor?.height || 260;
    this.darioSquash = { sx: 1 + sq * 0.65, sy: 1 - sq, dy: sq * refH * 0.40 };

    if (!this.active) {
      this.logoApertureOverride = this.freezeFrame === 2 ? 1.38 : this.freezeFrame === 3 ? 0.25 : null;
      return false;
    }

    if (isLogo) {
      // 🍑 屁股被大肥鱼硬怼专属表情 & Logo 夹紧/撑开驱动
      if (this.phase === 'slide_in') {
        this.logoApertureOverride = -0.68; // 警觉慌张猛夹紧！
        coreModel.setParameterValueById('ParamEyeBallX', 0.85);
        coreModel.setParameterValueById('ParamEyeBallY', -0.95);
        coreModel.setParameterValueById('ParamEyeLOpen', 1.48);
        coreModel.setParameterValueById('ParamEyeROpen', 1.48);
        coreModel.setParameterValueById('ParamBrowLY', -0.9);
        coreModel.setParameterValueById('ParamBrowRY', -0.9);
        coreModel.setParameterValueById('Param9', 1.0);
        coreModel.setParameterValueById('ParamAngleY', -14);
        coreModel.setParameterValueById('ParamAngleX', Math.sin(this.phaseTime * 28) * 10);
        coreModel.setParameterValueById('ParamMouthOpenY', 0.45);
        coreModel.setParameterValueById('ParamMouthForm', -0.9);
        return true;
      }
      if (this.phase === 'windup') {
        this.logoApertureOverride = -0.78;
        coreModel.setParameterValueById('ParamEyeBallY', -1.0);
        coreModel.setParameterValueById('ParamEyeLOpen', 1.5);
        coreModel.setParameterValueById('ParamEyeROpen', 1.5);
        coreModel.setParameterValueById('Param9', 1.0);
        coreModel.setParameterValueById('ParamAngleY', -12);
        coreModel.setParameterValueById('ParamMouthOpenY', 0.72);
        coreModel.setParameterValueById('ParamMouthForm', -0.95);
        return true;
      }
      if (this.phase === 'jam') {
        const ram = this.ramImpulse;
        // 从死命夹紧 (-0.78) 被生生顶开到 +1.52！！
        this.logoApertureOverride = -0.78 + (1.52 + 0.78) * Math.min(1, ram * 1.15);
        const strain = Math.sin(this.totalTime * 72) * 7;
        coreModel.setParameterValueById('ParamAngleX', strain);
        coreModel.setParameterValueById('ParamAngleY', 22 * ram); // 猛地仰头惨叫！
        coreModel.setParameterValueById('ParamBodyAngleY', 12 * ram);
        coreModel.setParameterValueById('ParamAngleZ', Math.sin(this.totalTime * 55) * 9);
        coreModel.setParameterValueById('ParamMouthOpenY', 1.65 * ram + 0.3);
        coreModel.setParameterValueById('ParamMouthForm', -0.85);
        coreModel.setParameterValueById('ParamEyeBallY', 0.75 * ram); // 翻白眼！
        coreModel.setParameterValueById('ParamEyeLOpen', 1.55);
        coreModel.setParameterValueById('ParamEyeROpen', 1.55);
        coreModel.setParameterValueById('ParamBrowLY', -1.0);
        coreModel.setParameterValueById('ParamBrowRY', -1.0);
        coreModel.setParameterValueById('Param9', 1.0);
        return true;
      }
      if (this.phase === 'pack') {
        const u = Math.min(1, this.phaseTime / 0.34);
        this.logoApertureOverride = u < 0.45 ? 1.25 * (1 - u / 0.45) : -0.28 * Math.sin(((u - 0.45) / 0.55) * Math.PI);
        coreModel.setParameterValueById('ParamAngleY', 16 * (1 - u * 0.5));
        coreModel.setParameterValueById('ParamMouthOpenY', 1.2 * (1 - u * 0.6));
        coreModel.setParameterValueById('ParamMouthForm', -0.65);
        coreModel.setParameterValueById('ParamEyeLOpen', 0.2 + u * 0.8);
        coreModel.setParameterValueById('ParamEyeROpen', 0.2 + u * 0.8);
        coreModel.setParameterValueById('Param10', u < 0.65 ? 0.85 : 0);
        coreModel.setParameterValueById('Param9', 1.0);
        return true;
      }
      if (this.phase === 'slide_watch' || this.phase === 'done_watch') {
        this.logoApertureOverride = null;
        coreModel.setParameterValueById('ParamAngleY', 6);
        coreModel.setParameterValueById('ParamMouthOpenY', 0.18 + Math.abs(Math.sin(this.phaseTime * 14)) * 0.22);
        coreModel.setParameterValueById('ParamMouthForm', -0.45);
        coreModel.setParameterValueById('Param9', 0.9);
        return true;
      }
      this.logoApertureOverride = null;
      return false;
    }

    // 塞嘴原版反应
    this.logoApertureOverride = null;
    if (this.phase === 'slide_in') {
      const shake = Math.sin(this.phaseTime * 28) * 16;
      coreModel.setParameterValueById('ParamAngleX', shake);
      coreModel.setParameterValueById('ParamAngleZ', Math.sin(this.phaseTime * 22) * 8);
      coreModel.setParameterValueById('ParamEyeBallX', 0.95);
      coreModel.setParameterValueById('ParamEyeLOpen', 1.48);
      coreModel.setParameterValueById('ParamEyeROpen', 1.48);
      coreModel.setParameterValueById('ParamBrowLY', -0.85);
      coreModel.setParameterValueById('ParamBrowRY', -0.85);
      coreModel.setParameterValueById('Param9', 1.0);
      coreModel.setParameterValueById('ParamMouthOpenY', 0.55);
      coreModel.setParameterValueById('ParamMouthForm', -0.85);
      return true;
    }

    if (this.phase === 'windup' || this.phase === 'jam' || this.phase === 'pack') {
      const pin = this.pinStrength;
      const ram = this.ramImpulse;
      const strain = this.phase === 'jam' ? Math.sin(this.totalTime * 68) * 5.2 : Math.sin(this.totalTime * 32) * 2.5;
      coreModel.setParameterValueById('ParamAngleX', -11 * pin - ram * 10 + strain);
      coreModel.setParameterValueById('ParamAngleY', -16 * pin - ram * 7);
      coreModel.setParameterValueById('ParamBodyAngleY', -10 * pin - ram * 4);
      coreModel.setParameterValueById('ParamAngleZ', -7 * pin - ram * 6);
      coreModel.setParameterValueById('ParamMouthOpenY', 1.3 * pin + ram * 0.85);
      coreModel.setParameterValueById('ParamMouthForm', -0.65);
      coreModel.setParameterValueById('ParamEyeBallX', 0.65);
      coreModel.setParameterValueById('ParamEyeBallY', 0.52 * ram);
      coreModel.setParameterValueById('ParamEyeLOpen', 1.38 - ram * 0.92);
      coreModel.setParameterValueById('ParamEyeROpen', 1.38 - ram * 0.92);
      coreModel.setParameterValueById('ParamBrowLY', -1.0);
      coreModel.setParameterValueById('ParamBrowRY', -1.0);
      coreModel.setParameterValueById('Param9', 1.0);
      return true;
    }

    if (this.phase === 'slide_watch') {
      const chew = Math.abs(Math.sin(this.phaseTime * 24));
      coreModel.setParameterValueById('ParamMouthOpenY', 0.15 + chew * 0.72);
      coreModel.setParameterValueById('ParamMouthForm', -0.35);
      coreModel.setParameterValueById('ParamAngleY', 8);
      coreModel.setParameterValueById('Param9', 0.95);
      return true;
    }

    return false;
  }

  update(dtSec, landmarks, blowoutActive = false, screenW = window.innerWidth) {
    this.fxGfx.clear();

    // 调试台定格对齐模式
    if (this.freezeFrame > 0) {
      this.targetPort = this.freezePort;
      const anchor = this._resolveAnchor(landmarks);
      const layout = this._computeLayout(anchor, this.freezeFrame === 2 ? 1 : 0, screenW);
      const { targetH, baseScale, scaleFactor, shoveX, shoveY, restY, watchX, watchY } = layout;
      this._setFrame(this.freezeFrame);
      let x = shoveX, y = shoveY;
      if (this.freezeFrame === 1) { x = shoveX + this.cfg.standGapX * scaleFactor; y = restY; }
      else if (this.freezeFrame === 4) { x = watchX; y = watchY; }
      this.maidSprite.visible = true;
      this.maidSprite.alpha = 1;
      this.maidSprite.position.set(x, y);
      this.maidSprite.scale.set(baseScale);
      this.maidSprite.rotation = 0;
      this._lastHeadRect = { left: x - targetH * 0.21, right: x + targetH * 0.21, top: y - targetH * 0.41, bottom: y };
      return;
    }

    if (!this.active && !this.particles.length && !this.ripples.length && !this.impactLines.length && !this.skidPuffs.length) {
      this.maidSprite.visible = false;
      this.bubbleSprite.visible = false;
      this._lastHeadRect = null;
      return;
    }

    if (this.active) {
      this.phaseTime += dtSec;
      this.totalTime += dtSec;

      const isLogo = this.targetPort === 'logo';
      const anchor = this._resolveAnchor(landmarks);
      const layout = this._computeLayout(anchor, this.pinStrength, screenW);
      const { targetH, baseScale, scaleFactor, targetPt, shoveX, shoveY, restY, watchX, watchY, offscreenX } = layout;

      let x = shoveX;
      let y = shoveY;
      let sx = baseScale;
      let sy = baseScale;
      let rot = 0;
      let alpha = 1;

      if (this.phase === 'slide_in') {
        const dur = this.cfg.slideDur;
        const u = Math.min(1, this.phaseTime / dur);
        const e = easeOutQuint(u);
        this._setFrame(1);
        const stopX = shoveX + this.cfg.standGapX * scaleFactor;
        x = offscreenX + (stopX - offscreenX) * e;
        y = restY;
        const brake = Math.sin(u * Math.PI) * (1 - u * 0.35);
        rot = -0.07 * brake;
        sx = baseScale * (1 + 0.06 * brake);
        sy = baseScale * (1 - 0.04 * brake);
        alpha = Math.min(1, u * 5.5);

        if (u > 0.35 && u < 0.85 && Math.random() < 0.45) {
          this._spawnSkidPuffs(x + 22 * scaleFactor, y + targetH * 0.36, 1, 1);
        }
        if (this.phaseTime >= dur) {
          this._spawnSkidPuffs(stopX + 14 * scaleFactor, y + targetH * 0.38, 6, 1);
          this.phase = 'windup';
          this.phaseTime = 0;
          this.jamHitFired = false;
        }
      } else if (this.phase === 'windup') {
        const dur = 0.24;
        const u = Math.min(1, this.phaseTime / dur);
        const e = easeOutCubic(u);
        this._setFrame(1);
        this.pinStrength = 0.35 + 0.45 * e;
        this.ramImpulse = 0.05;
        // 塞屁股时：蓄力瞬间先把创可贴半边掀起来！
        if (isLogo && !this.bandaidPeelFired && u > 0.35) {
          this.bandaidPeelFired = true;
          this.hooks.onPeelBandaid?.(0.95);
        }
        const startX = shoveX + this.cfg.standGapX * scaleFactor;
        const pullBackX = shoveX + 26 * scaleFactor;
        x = startX + (pullBackX - startX) * e;
        y = shoveY;
        rot = 0.075 * e;
        sx = baseScale * (1 - 0.05 * e);
        sy = baseScale * (1 + 0.05 * e);

        if (this.phaseTime >= dur) {
          this.phase = 'jam';
          this.phaseTime = 0;
          this.jamHitFired = false;
        }
      } else if (this.phase === 'jam') {
        const strikeDur = 0.085;
        const holdDur = this.cfg.jamDur;
        const totalJam = strikeDur + holdDur;
        this._setFrame(2);

        if (this.phaseTime < strikeDur) {
          const u = easeInQuint(this.phaseTime / strikeDur);
          this.pinStrength = 0.85 + 0.15 * u;
          this.ramImpulse = 0.2 + 0.8 * u;
          x = shoveX + 26 * scaleFactor * (1 - u);
          y = shoveY;
          rot = 0.075 * (1 - u) - 0.10 * u;
          sx = baseScale * (1 + 0.14 * u);
          sy = baseScale * (1 - 0.09 * u);
        } else {
          if (!this.jamHitFired) {
            this.jamHitFired = true;
            if (isLogo) {
              // 塞屁股：把达里奥狠狠往左上方顶起一哆嗦！
              this.darioKickVel.x -= 240 * scaleFactor;
              this.darioKickVel.y -= 260 * scaleFactor;
              this.hooks.onPeelBandaid?.(0.85);
            } else {
              this.darioKickVel.x -= 320 * scaleFactor;
              this.darioKickVel.y += 160 * scaleFactor;
            }
            const theme = this._theme();
            this._spawnSplash(targetPt.x, targetPt.y, 18, 210);
            this._spawnImpactLines(targetPt.x, targetPt.y, 10, isLogo ? 0xf97316 : theme.orbMain);
            this.ripples.push({ x: targetPt.x, y: targetPt.y, r: 8, targetR: 88 * scaleFactor, alpha: 0.95, color: theme.orbMain, width: 3.6 });
            this.hooks.onSfx?.(isLogo ? 'logo_stuff' : 'dafeiyu_poke');
            if (!this.willOverload) {
              this.hooks.onQuip?.(this._pick(isLogo ? theme.lines.darioLogoStuffed : theme.lines.darioMouthStuffed), 'sweat', 2600);
            }
          }
          const hu = Math.min(1, (this.phaseTime - strikeDur) / holdDur);
          this.pinStrength = 1.0;
          this.ramImpulse = 1.0;
          const strainVibX = Math.sin(this.phaseTime * 78) * 2.6 * scaleFactor * (1 - hu * 0.25);
          const strainVibY = Math.cos(this.phaseTime * 64) * 1.4 * scaleFactor;
          const grindIn = -10 * scaleFactor * easeInOutQuad(hu);
          x = shoveX + grindIn + strainVibX;
          y = shoveY + strainVibY;
          rot = -0.10 - 0.025 * hu;
          const hitSq = Math.exp(-hu * 7) * 0.08;
          sx = baseScale * (1.07 + hitSq);
          sy = baseScale * (0.93 - hitSq * 0.7);
        }

        if (this.phaseTime >= totalJam) {
          this.phase = 'pack';
          this.phaseTime = 0;
          this.packFired = false;
        }
      } else if (this.phase === 'pack') {
        const dur = 0.34;
        const u = Math.min(1, this.phaseTime / dur);
        this._setFrame(3);
        this.pinStrength = 1.0 - Math.max(0, (u - 0.6) / 0.4) * 0.6;
        this.ramImpulse = 0.9 * (1 - u * 0.5);

        if (!this.packFired) {
          this.packFired = true;
          const theme = this._theme();
          this.darioKickVel.x -= 220 * scaleFactor;
          this.darioKickVel.y += (isLogo ? -160 : 190) * scaleFactor;
          this._spawnSplash(targetPt.x, targetPt.y, 20, 210);
          this._spawnImpactLines(targetPt.x, targetPt.y, 10, theme.packColor);
          this.ripples.push({ x: targetPt.x, y: targetPt.y, r: 9, targetR: 96 * scaleFactor, alpha: 0.96, color: theme.packColor, width: 3.8 });
          this.hooks.onSfx?.('dafeiyu_gulp');
          if (isLogo) {
            setTimeout(() => this.hooks.onSnapBackBandaid?.(), 140);
          }
          this.onSwallowedCb?.();
        }

        const surge = Math.sin(Math.min(1, u * 1.8) * Math.PI) * 7 * scaleFactor;
        x = shoveX - 9 * scaleFactor - surge;
        y = shoveY;
        rot = -0.11 * (1 - u * 0.35);
        sx = baseScale * (1.10 - u * 0.08);
        sy = baseScale * (0.91 + u * 0.07);

        // 任务光球入肚轨迹：塞嘴是 mouth → belly 向下，塞屁股是 logo → belly 逆流向上！
        this.swallowProgress = Math.min(1, u / 0.85);
        if (this.swallowProgress < 1) {
          const theme = this._theme();
          const su = easeInOutQuad(this.swallowProgress);
          const gx = targetPt.x + (anchor.bellyX - targetPt.x) * su;
          const gy = targetPt.y + (anchor.bellyY - targetPt.y) * su;
          const gr = (12 + Math.sin(su * Math.PI) * 4) * Math.max(0.7, scaleFactor);
          this.fxGfx.beginFill(theme.orbGlow, 0.42 * (1 - su * 0.3));
          this.fxGfx.drawCircle(gx, gy, gr * 1.65);
          this.fxGfx.endFill();
          this.fxGfx.beginFill(theme.orbMain, 0.94 * (1 - su * 0.2));
          this.fxGfx.drawCircle(gx, gy, gr);
          this.fxGfx.endFill();
          this.fxGfx.beginFill(theme.orbHighlight, 0.95);
          this.fxGfx.drawCircle(gx - gr * 0.28, gy - gr * 0.28, gr * 0.32);
          this.fxGfx.endFill();
        }

        if (this.phaseTime >= dur) {
          this.pinStrength = 0;
          this.ramImpulse = 0;
          this.phase = 'slide_watch';
          this.phaseTime = 0;
          this._setFrame(4);
          const lines = this._theme().lines;
          if (this.willOverload) {
            this._setBubble(this._pick(lines.blowoutWatch));
          } else if (isLogo) {
            this._setBubble(this.hadBandaid ? this._pick(lines.bandaidDone) : this._pick(lines.logoDone));
          } else {
            this._setBubble(this._pick(lines.mouthDone));
          }
        }
      } else if (this.phase === 'slide_watch') {
        const dur = 0.32;
        const u = Math.min(1, this.phaseTime / dur);
        const destX = this.willOverload ? watchX : Math.min(watchX, shoveX + 58 * scaleFactor);
        const destY = this.willOverload ? watchY : restY;
        this._setFrame(4);
        x = (shoveX - 9 * scaleFactor) + (destX - (shoveX - 9 * scaleFactor)) * easeOutCubic(u);
        y = shoveY + (destY - shoveY) * easeOutCubic(u);
        if (this.phaseTime >= dur) {
          this.phase = this.willOverload ? 'watch_blowout' : 'done_watch';
          this.phaseTime = 0;
        }
      } else if (this.phase === 'done_watch') {
        const dur = this.cfg.smugDur;
        this._setFrame(4);
        x = Math.min(watchX, shoveX + 58 * scaleFactor);
        y = restY;
        sx = baseScale * (1 + Math.sin(this.phaseTime * 2.2) * 0.008);
        sy = baseScale * (1 - Math.sin(this.phaseTime * 2.2) * 0.008);
        if (this.phaseTime >= dur) {
          this.phase = 'slide_out';
          this.phaseTime = 0;
        }
      } else if (this.phase === 'watch_blowout') {
        this._setFrame(4);
        x = watchX;
        y = watchY;
        sx = baseScale * (1 + Math.sin(this.totalTime * 2.0) * 0.008);
        sy = baseScale * (1 - Math.sin(this.totalTime * 2.0) * 0.008);
        if (this.phaseTime > 2.6 && !this.watchLineUpdated) {
          this.watchLineUpdated = true;
          this._setBubble(this._pick(this._theme().lines.blowoutFollowup));
        }
        if ((!blowoutActive && this.phaseTime > 3.2) || this.phaseTime > 7.4) {
          this.phase = 'slide_out';
          this.phaseTime = 0;
        }
      } else if (this.phase === 'slide_out') {
        const dur = 0.44;
        const u = Math.min(1, this.phaseTime / dur);
        const fromX = this.willOverload ? watchX : Math.min(watchX, shoveX + 58 * scaleFactor);
        const fromY = this.willOverload ? watchY : restY;
        this._setFrame(4);
        x = fromX + (offscreenX - fromX) * easeInCubic(u);
        y = fromY;
        rot = 0.05 * u;
        alpha = Math.max(0, 1 - Math.max(0, (u - 0.55) / 0.45));
        this.bubbleSprite.alpha = Math.max(0, 1 - u * 2.6);

        if (this.phaseTime >= dur) {
          this.active = false;
          this.phase = 'idle';
          this.lockedAnchor = null;
          this.logoApertureOverride = null;
          this.maidSprite.visible = false;
          this.bubbleSprite.visible = false;
        }
      }

      this.maidSprite.position.set(x, y);
      this.maidSprite.scale.set(sx, sy);
      this.maidSprite.rotation = rot;
      this.maidSprite.alpha = alpha;

      const headTop = y - targetH * 0.41;
      const headLeft = x - targetH * 0.21;
      const headRight = x + targetH * 0.21;
      this._lastHeadRect = { left: headLeft, right: headRight, top: headTop, bottom: y - targetH * 0.02, cx: x, cy: y };

      if (this.bubbleSprite.visible) {
        const bw = this.bubbleSprite.width || 156;
        const bh = this.bubbleSprite.height || 40;
        const pad = 8;
        let bx = x + 18;
        let by = headTop + 2;
        if (by - bh < 0) {
          bx = headRight + bw * 0.5 + 6;
          by = Math.max(bh + 2, headTop + 34);
        }
        const db = this._darioBubbleRect;
        if (db && by > db.top - 4 && by - bh < db.bottom + 4) {
          const minRightOfDario = db.right + bw * 0.5 + 10;
          if (bx < minRightOfDario) bx = minRightOfDario;
        }
        bx = Math.max(bw * 0.5 + pad, Math.min(screenW - bw * 0.5 - pad, bx));
        by = Math.max(bh + 4, by);
        this.bubbleSprite.position.set(bx, by);
      }
    } else {
      this._lastHeadRect = null;
    }

    const g = this.fxGfx;
    for (let i = this.skidPuffs.length - 1; i >= 0; i--) {
      const pf = this.skidPuffs[i];
      pf.age += dtSec;
      if (pf.age >= pf.life) { this.skidPuffs.splice(i, 1); continue; }
      pf.x += pf.vx * dtSec;
      pf.y += pf.vy * dtSec;
      pf.vx *= Math.exp(-5 * dtSec);
      const u = pf.age / pf.life;
      g.beginFill(0xe0f2fe, (1 - u) * 0.65);
      g.drawCircle(pf.x, pf.y, pf.r * (0.7 + u * 0.8));
      g.endFill();
    }

    for (let i = this.impactLines.length - 1; i >= 0; i--) {
      const ln = this.impactLines[i];
      ln.age += dtSec;
      if (ln.age >= ln.life) { this.impactLines.splice(i, 1); continue; }
      const u = ln.age / ln.life;
      const a = 1 - u;
      g.lineStyle(ln.width * a, ln.color, a * 0.92);
      g.moveTo(ln.x + Math.cos(ln.angle) * (ln.r0 + u * 18), ln.y + Math.sin(ln.angle) * (ln.r0 + u * 18));
      g.lineTo(ln.x + Math.cos(ln.angle) * (ln.r1 + u * 30), ln.y + Math.sin(ln.angle) * (ln.r1 + u * 30));
      g.lineStyle(0);
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dtSec;
      if (p.age >= p.life) { this.particles.splice(i, 1); continue; }
      p.vy += 280 * dtSec;
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      const a = 1 - p.age / p.life;
      if (p.hollow) {
        g.lineStyle(1.6, p.color, a * 0.9);
        g.drawCircle(p.x, p.y, p.r * (0.8 + (1 - a) * 0.5));
        g.lineStyle(0);
      } else {
        g.beginFill(p.color, a * 0.92);
        g.drawCircle(p.x, p.y, p.r * (0.4 + 0.6 * a));
        g.endFill();
      }
    }

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += (rp.targetR - rp.r) * Math.min(1, dtSec * 9);
      rp.alpha -= dtSec * 2.2;
      if (rp.alpha <= 0.02) { this.ripples.splice(i, 1); continue; }
      g.lineStyle(rp.width, rp.color, rp.alpha);
      g.drawCircle(rp.x, rp.y, rp.r);
      g.lineStyle(0);
    }
  }
}
