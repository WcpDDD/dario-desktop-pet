/**
 * 统一 Agent 投喂插件对齐数学、配置解析与多访客排队调度器（纯逻辑模块，零 DOM / PIXI 依赖，供前端渲染与 BDD 单测直接复用）。
 */

export const DEFAULT_FEEDER_ALIGN = Object.freeze({
  scaleRatio: 0.85,
  logoScaleRatio: 0.82,
  mouthPushAnchor: [0.14, 0.52],
  logoPushAnchor: [0.14, 0.60],
  ballAnchor: [0.08, 0.54],
  headBox: [0.20, 0.04, 0.60, 0.34],
  watchOffset: [108, 16],
});

export const DEFAULT_FEEDER_BUBBLE = Object.freeze({
  bg: '#f0f9ff',
  border: '#3b82f6',
  text: '#1e3a8a',
});

function clamp01(v, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

function normPair(pair, fallback) {
  if (!Array.isArray(pair) || pair.length < 2) return [...fallback];
  return [clamp01(pair[0], fallback[0]), clamp01(pair[1], fallback[1])];
}

function normBox(box, fallback) {
  if (!Array.isArray(box) || box.length < 4) return [...fallback];
  const x = clamp01(box[0], fallback[0]);
  const y = clamp01(box[1], fallback[1]);
  const w = Math.max(0.05, Math.min(1 - x, clamp01(box[2], fallback[2])));
  const h = Math.max(0.05, Math.min(1 - y, clamp01(box[3], fallback[3])));
  return [x, y, w, h];
}

export function normalizeFeederConfig(feeder = {}) {
  const alignRaw = feeder?.align || {};
  const facing = String(feeder?.facing || 'left').toLowerCase() === 'right' ? 'right' : 'left';
  const flipX = Boolean(feeder?.flipX) !== (facing === 'right');

  return {
    preset: String(feeder?.preset || 'none').toLowerCase(),
    mode: String(feeder?.mode || 'ram').toLowerCase(),
    facing,
    flipX,
    sprites: {
      singleUrl: feeder?.sprites?.singleUrl || null,
      mouthFrameUrls: Array.isArray(feeder?.sprites?.mouthFrameUrls) ? feeder.sprites.mouthFrameUrls : [],
      logoFrameUrls: Array.isArray(feeder?.sprites?.logoFrameUrls) ? feeder.sprites.logoFrameUrls : [],
      sheet: feeder?.sprites?.sheet?.url ? feeder.sprites.sheet : null,
    },
    align: {
      scaleRatio: Math.max(0.35, Math.min(1.6, Number(alignRaw.scaleRatio) || DEFAULT_FEEDER_ALIGN.scaleRatio)),
      logoScaleRatio: Math.max(
        0.35,
        Math.min(1.6, Number(alignRaw.logoScaleRatio) || DEFAULT_FEEDER_ALIGN.logoScaleRatio)
      ),
      mouthPushAnchor: normPair(alignRaw.mouthPushAnchor, DEFAULT_FEEDER_ALIGN.mouthPushAnchor),
      logoPushAnchor: normPair(alignRaw.logoPushAnchor, DEFAULT_FEEDER_ALIGN.logoPushAnchor),
      ballAnchor: normPair(alignRaw.ballAnchor, DEFAULT_FEEDER_ALIGN.ballAnchor),
      headBox: normBox(alignRaw.headBox, DEFAULT_FEEDER_ALIGN.headBox),
      watchOffset:
        Array.isArray(alignRaw.watchOffset) && alignRaw.watchOffset.length >= 2
          ? [Number(alignRaw.watchOffset[0]) || 108, Number(alignRaw.watchOffset[1]) || 16]
          : [...DEFAULT_FEEDER_ALIGN.watchOffset],
    },
    bubble: {
      bg: feeder?.bubble?.bg || DEFAULT_FEEDER_BUBBLE.bg,
      border: feeder?.bubble?.border || DEFAULT_FEEDER_BUBBLE.border,
      text: feeder?.bubble?.text || DEFAULT_FEEDER_BUBBLE.text,
    },
    lines: feeder?.lines || {},
  };
}

/**
 * 归一化锚点强锁公式：
 * 将角色图上的发力锚点 (ax, ay) 精准锁定到达里奥实时骨架点 (port.x, port.y)，
 * 自动处理水平镜像 (flipX / facing="right")、不同贴图纵横比与 50%–145% 任意桌宠缩放！
 */
export function computeFeederPlacement({
  port,
  bounds,
  spriteNaturalW = 512,
  spriteNaturalH = 512,
  align = DEFAULT_FEEDER_ALIGN,
  portKind = 'mouth',
  flipX = false,
}) {
  const safeNatW = Math.max(1, Number(spriteNaturalW) || 512);
  const safeNatH = Math.max(1, Number(spriteNaturalH) || 512);
  const bodyH = Math.max(40, Number(bounds?.height) || 260);
  const ratio = portKind === 'logo'
    ? (Number(align.logoScaleRatio) || DEFAULT_FEEDER_ALIGN.logoScaleRatio)
    : (Number(align.scaleRatio) || DEFAULT_FEEDER_ALIGN.scaleRatio);

  const height = bodyH * ratio;
  const width = height * (safeNatW / safeNatH);
  const absScaleX = width / safeNatW;
  const absScaleY = height / safeNatH;

  const rawAnchor = portKind === 'logo'
    ? (align.logoPushAnchor || DEFAULT_FEEDER_ALIGN.logoPushAnchor)
    : (align.mouthPushAnchor || DEFAULT_FEEDER_ALIGN.mouthPushAnchor);
  const ax = flipX ? 1 - rawAnchor[0] : rawAnchor[0];
  const ay = rawAnchor[1];

  // 中心点满足：cx + (ax - 0.5) * width === port.x  &&  cy + (ay - 0.5) * height === port.y
  const cx = port.x + (0.5 - ax) * width;
  const cy = port.y + (0.5 - ay) * height;

  const rawBall = align.ballAnchor || rawAnchor;
  const bxNorm = flipX ? 1 - rawBall[0] : rawBall[0];
  const byNorm = rawBall[1];
  const ballX = cx + (bxNorm - 0.5) * width;
  const ballY = cy + (byNorm - 0.5) * height;

  const hb = align.headBox || DEFAULT_FEEDER_ALIGN.headBox;
  const hbX = flipX ? 1 - (hb[0] + hb[2]) : hb[0];
  const headRect = {
    x: cx - width * 0.5 + hbX * width,
    y: cy - height * 0.5 + hb[1] * height,
    w: hb[2] * width,
    h: hb[3] * height,
  };

  return {
    cx,
    cy,
    width,
    height,
    scaleX: flipX ? -absScaleX : absScaleX,
    scaleY: absScaleY,
    anchorScreenX: cx + (ax - 0.5) * width,
    anchorScreenY: cy + (ay - 0.5) * height,
    ballX,
    ballY,
    headRect,
  };
}

export function hasPlayableCustomAssets(feeder) {
  if (!feeder || !feeder.sprites) return false;
  const sp = feeder.sprites;
  if (feeder.mode === 'sprite4') {
    return Array.isArray(sp.mouthFrameUrls) && sp.mouthFrameUrls.length > 0;
  }
  if (feeder.mode === 'sheet') {
    return Boolean(sp.sheet && sp.sheet.url && sp.sheet.cols > 0 && sp.sheet.rows > 0);
  }
  // ram mode: accept singleUrl, or gracefully fall back to first mouthFrameUrl / sheet
  return Boolean(
    sp.singleUrl ||
      (Array.isArray(sp.mouthFrameUrls) && sp.mouthFrameUrls.length > 0) ||
      (sp.sheet && sp.sheet.url)
  );
}

export function findAgentProfile(agentId, profiles = []) {
  const low = String(agentId || '').trim().toLowerCase();
  if (!low || !Array.isArray(profiles)) return null;
  for (const p of profiles) {
    if (String(p.id || '').toLowerCase() === low) return p;
    if (Array.isArray(p.aliases) && p.aliases.some((a) => String(a).toLowerCase() === low)) {
      return p;
    }
  }
  return null;
}

/**
 * 依据统一 Agent 契约解析某个任务应触发的投喂角色：
 * 若自定义贴图缺失或配置异常，自动静默降级为 preset="none"（绝不阻断或丢弃任务）。
 */
export function resolveFeederForTask(task, profiles = []) {
  const profile = findAgentProfile(task?.agent, profiles);
  if (!profile) {
    // 浏览器无 Tauri 预览兜底：保持 DSH 默认走大肥鱼，Codex/ChatGPT 默认走大肥龙
    const low = String(task?.agent || '').toLowerCase();
    if (low === 'dsh' || low === 'deepseek' || low === 'deepseek-harness') {
      return { preset: 'dafeiyu', profile: null, feeder: normalizeFeederConfig({ preset: 'dafeiyu' }) };
    }
    if (low === 'codex' || low === 'codex-cli' || low === 'chatgpt') {
      return { preset: 'dafeilong', profile: null, feeder: normalizeFeederConfig({ preset: 'dafeilong' }) };
    }
    return { preset: 'none', profile: null, feeder: normalizeFeederConfig({ preset: 'none' }) };
  }

  const feeder = normalizeFeederConfig(profile.feeder);
  if (feeder.preset === 'dafeiyu' || feeder.preset === 'dafeilong' || feeder.preset === 'button-dragon') {
    return { preset: feeder.preset, profile, feeder };
  }
  if (feeder.preset === 'custom') {
    if (hasPlayableCustomAssets(feeder)) {
      return { preset: 'custom', profile, feeder };
    }
    return { preset: 'none', profile, feeder: normalizeFeederConfig({ preset: 'none' }) };
  }
  return { preset: 'none', profile, feeder: normalizeFeederConfig({ preset: 'none' }) };
}

export function pickAgentQuip(profile, category = 'start') {
  const list = profile?.quips?.[category];
  if (!Array.isArray(list) || list.length === 0) return null;
  return list[Math.floor(Math.random() * list.length)];
}

/**
 * 统一多访客排队调度器：
 * - 不同 Agent 的访客角色自动排队轮流上场，绝不叠画面撞车
 * - 若任务在访客咽下前已结束，自动撤单不留悬空状态
 * - 通过 served(running) 过滤在途任务，保证过载炸肛只在真正咽下瞬间核对
 */
export class FeedQueueDirector {
  constructor({ isBusy, isBlowoutActive, startJob, cancelActiveIfTaskId }) {
    this._isBusy = isBusy;
    this._isBlowoutActive = isBlowoutActive;
    this._startJob = startJob;
    this._cancelActiveIfTaskId = cancelActiveIfTaskId;
    this.pending = []; // Array<{ task, entryPort, resolved }>
    this.carryingIds = new Set();
    this.activeTaskId = null;
  }

  get active() {
    return this.pending.length > 0 || this.activeTaskId !== null || Boolean(this._isBusy());
  }

  carryingTask(taskId) {
    return this.carryingIds.has(taskId);
  }

  served(running = []) {
    if (this.carryingIds.size === 0) return running;
    return running.filter((t) => !this.carryingIds.has(t.id));
  }

  enqueue(task, entryPort, resolved) {
    if (!task || !task.id || this.carryingIds.has(task.id)) return false;
    this.carryingIds.add(task.id);
    this.pending.push({ task, entryPort, resolved });
    this.pump();
    return true;
  }

  markSwallowed(taskId) {
    this.carryingIds.delete(taskId);
    if (this.activeTaskId === taskId) {
      this.activeTaskId = null;
    }
  }

  onVisitorIdle() {
    this.activeTaskId = null;
    this.pump();
  }

  syncRunning(running = []) {
    const alive = new Set(running.map((t) => t.id));
    this.pending = this.pending.filter((job) => {
      if (!alive.has(job.task.id)) {
        this.carryingIds.delete(job.task.id);
        return false;
      }
      return true;
    });
    if (this.activeTaskId && !alive.has(this.activeTaskId)) {
      const deadId = this.activeTaskId;
      this.carryingIds.delete(deadId);
      this.activeTaskId = null;
      this._cancelActiveIfTaskId?.(deadId);
      this.pump();
    }
  }

  clear() {
    this.pending.length = 0;
    this.carryingIds.clear();
    this.activeTaskId = null;
  }

  pump() {
    if (this.pending.length === 0) return false;
    if (this._isBusy() || this._isBlowoutActive()) return false;
    const next = this.pending.shift();
    if (!next) return false;
    this.activeTaskId = next.task.id;
    this._startJob(next);
    return true;
  }
}
