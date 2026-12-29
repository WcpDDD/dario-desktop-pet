import * as PIXI from 'pixi.js';
import {
  BUILTIN_TAIKO_SONGS,
  buildBuiltinChart,
  decodeTjaBytes,
  exportChartToTja,
  generateAutoChartFromAudioBuffer,
  parseTjaText,
} from './taikoChart.js';

/**
 * 达里奥太鼓达人 · 横向单轨节奏引擎（WebAudio 硬件时钟零漂移驱动）
 *
 * - 轨道紧贴达里奥下方（宽 492px × 高 66px，右 → 左经典和太鼓卷轴）
 * - 音画同源：`songTime = audioCtx.currentTime - songStartCtxTime + offsetSec`
 * - 支持自由敲击练习 + 内置3首短曲 + `~/.dario-pet/taiko/` 自定义音频/.tja + 拖拽任意音频即刻自动出谱！
 * - 支持静音视觉爽敲、延迟校准（±ms）、三档判定窗口、魂槽（Soul）与结算评级（S/A/B/C）
 */

const JUDGE_WINDOWS = {
  casual: { good: 0.052, ok: 0.115, bad: 0.155 },
  normal: { good: 0.040, ok: 0.095, bad: 0.135 },
  oni: { good: 0.028, ok: 0.075, bad: 0.115 },
};

export class TaikoGameController {
  constructor(app, hitController, callbacks = {}) {
    this.app = app;
    this.hit = hitController;
    this.audio = hitController.audio;
    this.callbacks = callbacks;

    this.active = false;
    this.state = 'free'; // 'free' | 'loading' | 'playing' | 'paused' | 'result'
    this.difficulty = 'normal';
    this.offsetMs = 0; // 用户音频延迟微调 (-120..+120ms)

    this.songs = [...BUILTIN_TAIKO_SONGS];
    this.selectedSongId = BUILTIN_TAIKO_SONGS[0].id;
    this.currentSongMeta = BUILTIN_TAIKO_SONGS[0];
    this.chart = null;
    this.audioBuffer = null;
    this.audioSource = null;

    // 音频时钟状态
    this.songStartCtxTime = 0;
    this.pausedSongTime = 0;
    this.songTime = 0;
    this.nextSynthIdx = 0;
    this.lookaheadTimer = null;

    // 实时战绩
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.goodCount = 0;
    this.okCount = 0;
    this.missCount = 0;
    this.rendaHits = 0;
    this.soul = 0; // 0..100

    // 判定闪光反馈
    this.judgeFlash = 0;
    this.judgeColor = 0xfacc15;
    this.judgeText = '';
    this.judgeAge = 99;
    this.lastQuipCombo = 0;

    // 轨道布局（在 540x420 桌宠窗口下紧贴达里奥正下方，留出最底端 38px 给迷你控制条）
    this.lane = { x: 24, y: 298, w: 492, h: 66, hitX: 90, pxPerSec: 325 };

    // PixiJS 轨道图层（置于达里奥前景之上）
    this.container = new PIXI.Container();
    this.container.visible = false;
    this.container.zIndex = 60;

    this.laneGfx = new PIXI.Graphics();
    this.container.addChild(this.laneGfx);

    this.notesGfx = new PIXI.Graphics();
    this.container.addChild(this.notesGfx);

    this.hudText = new PIXI.Text('', {
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
      fontSize: 13,
      fontWeight: '800',
      fill: '#fef08a',
      stroke: '#0f172a',
      strokeThickness: 3,
    });
    this.hudText.anchor.set(0.5, 0.5);
    this.container.addChild(this.hudText);

    this.balloonBadge = new PIXI.Text('', {
      fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
      fontSize: 14,
      fontWeight: '900',
      fill: '#ffffff',
      stroke: '#9f1239',
      strokeThickness: 4,
    });
    this.balloonBadge.anchor.set(0.5, 0.5);
    this.container.addChild(this.balloonBadge);
  }

  setCustomSongs(customList) {
    const customs = Array.isArray(customList) ? customList : [];
    this.songs = [...BUILTIN_TAIKO_SONGS, ...customs];
    if (!this.songs.some((s) => s.id === this.selectedSongId)) {
      this.selectedSongId = BUILTIN_TAIKO_SONGS[0].id;
    }
    this._notifyUi();
  }

  open() {
    this.active = true;
    this.container.visible = true;
    this.hit.setActive(true);
    this.state = 'free';
    this._resetScore();
    this._notifyUi();
  }

  close() {
    this.stopPlayback();
    this.active = false;
    this.container.visible = false;
    this.hit.setActive(false);
    this.state = 'free';
    this._notifyUi();
  }

  setDifficulty(diff) {
    if (!['casual', 'normal', 'oni'].includes(diff)) return;
    this.difficulty = diff;
    this._notifyUi();
  }

  setOffsetMs(ms) {
    this.offsetMs = Math.max(-150, Math.min(150, Math.round(ms)));
    this._notifyUi();
  }

  setSelectedSong(songId) {
    const found = this.songs.find((s) => s.id === songId);
    if (!found) return;
    this.selectedSongId = found.id;
    this.currentSongMeta = found;
    this._notifyUi();
  }

  /** 直接从用户选择/拖入的本地 File（MP3/WAV/OGG/M4A）生成谱面并立刻开打！ */
  async importLocalAudioFile(file) {
    if (!file) return;
    this.stopPlayback();
    this.state = 'loading';
    this._notifyUi(`正在分析「${file.name}」的鼓点节奏…`);
    try {
      const ctx = this.audio.ensureContext();
      const ab = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(ab.slice(0));
      const stem = file.name.replace(/\.[^.]+$/, '');
      const chart = generateAutoChartFromAudioBuffer(decoded, stem, this.difficulty);
      const tempId = `local:${Date.now()}:${file.name}`;
      const songMeta = {
        id: tempId,
        title: `🎵 ${stem}`,
        subtitle: chart.subtitle,
        bpm: chart.bpm,
        source: 'local_file',
        fileName: file.name,
        audioBuffer: decoded,
      };
      this.songs = [...this.songs.filter((s) => s.source !== 'local_file'), songMeta];
      this.selectedSongId = tempId;
      this.currentSongMeta = songMeta;
      this.audioBuffer = decoded;
      this.chart = chart;
      this._beginPlayingLoadedChart();
      this.callbacks.onQuip?.(`解析完成！~${chart.bpm} BPM 共 ${chart.notes.length} 拍，准备敲哥屁股！🥁`, 'smug', 3200);
    } catch (err) {
      this.state = 'free';
      this._notifyUi(`音频解码失败：${err?.message || err}`);
    }
  }

  /** 导出当前自动生成的谱面为 `.tja` 文本 */
  buildCurrentTjaExport() {
    if (!this.chart || !this.chart.notes?.length) return null;
    const rawName = (this.currentSongMeta?.fileName || this.chart.title || 'dario_taiko')
      .replace(/[^\w\u4e00-\u9fa5.-]/g, '_');
    const audioName = rawName.match(/\.(mp3|wav|ogg|m4a|flac)$/i) ? rawName : `${rawName}.mp3`;
    const tjaName = `${rawName.replace(/\.[^.]+$/, '')}.tja`;
    return {
      fileName: tjaName,
      content: exportChartToTja(this.chart, audioName),
    };
  }

  async startSong(songId = null) {
    if (songId) this.setSelectedSong(songId);
    const song = this.songs.find((s) => s.id === this.selectedSongId) || BUILTIN_TAIKO_SONGS[0];
    this.currentSongMeta = song;
    this.stopPlayback();
    this.state = 'loading';
    this._notifyUi(`正在准备《${song.title}》…`);

    try {
      const ctx = this.audio.ensureContext();
      if (song.source === 'builtin') {
        this.audioBuffer = null;
        this.chart = buildBuiltinChart(song, this.difficulty);
        this._beginPlayingLoadedChart();
      } else if (song.source === 'local_file' && song.audioBuffer) {
        this.audioBuffer = song.audioBuffer;
        this.chart = generateAutoChartFromAudioBuffer(song.audioBuffer, song.title.replace(/^🎵\s*/, ''), this.difficulty);
        this._beginPlayingLoadedChart();
      } else if (song.source === 'tja' && song.tjaUrl && song.audioUrl) {
        const [tjaResp, audResp] = await Promise.all([fetch(song.tjaUrl), fetch(song.audioUrl)]);
        if (!tjaResp.ok || !audResp.ok) throw new Error('读取自定义 .tja 或音频失败');
        const tjaText = decodeTjaBytes(await tjaResp.arrayBuffer());
        const decoded = await ctx.decodeAudioData(await audResp.arrayBuffer());
        this.audioBuffer = decoded;
        this.chart = parseTjaText(tjaText, this.difficulty);
        this.chart.durationSec = Math.max(this.chart.durationSec, decoded.duration + 1.2);
        this._beginPlayingLoadedChart();
      } else if (song.source === 'audio' && song.audioUrl) {
        const audResp = await fetch(song.audioUrl);
        if (!audResp.ok) throw new Error('读取本地音频失败');
        const decoded = await ctx.decodeAudioData(await audResp.arrayBuffer());
        this.audioBuffer = decoded;
        this.chart = generateAutoChartFromAudioBuffer(decoded, song.title, this.difficulty);
        this._beginPlayingLoadedChart();
      }
    } catch (err) {
      this.state = 'free';
      this._notifyUi(`加载曲目失败：${err?.message || err}`);
    }
  }

  _beginPlayingLoadedChart() {
    const ctx = this.audio.ensureContext();
    this._resetScore();
    this.hit.resetVisuals();
    for (const n of this.chart.notes) {
      n.judged = false;
      n.hits = 0;
      n.completed = false;
    }

    const leadIn = 0.25;
    this.songStartCtxTime = ctx.currentTime + leadIn;
    this.songTime = -leadIn;
    this.nextSynthIdx = 0;
    this.state = 'playing';

    if (this.audioBuffer) {
      this._startAudioBufferSource(0, this.songStartCtxTime);
    } else if (this.chart.synthSteps) {
      this._startSynthLookahead();
    }
    this._notifyUi();
  }

  _startAudioBufferSource(offsetSec, whenCtxTime) {
    this._stopAudioSource();
    const ctx = this.audio.ensureContext();
    if (!ctx || !this.audioBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.audioBuffer;
    const gain = ctx.createGain();
    gain.gain.value = this.audio.musicEnabled ? 0.58 : 0.0001;
    src.connect(gain).connect(ctx.destination);
    src.start(whenCtxTime, Math.max(0, offsetSec));
    this.audioSource = { src, gain };
  }

  _stopAudioSource() {
    if (this.audioSource) {
      try {
        this.audioSource.src.stop();
      } catch {}
      this.audioSource = null;
    }
  }

  setMusicEnabled(enabled) {
    this.audio.musicEnabled = !!enabled;
    if (this.audioSource) {
      this.audioSource.gain.gain.value = enabled ? 0.58 : 0.0001;
    }
    this._notifyUi();
  }

  setSfxEnabled(enabled) {
    this.audio.sfxEnabled = !!enabled;
    this._notifyUi();
  }

  _startSynthLookahead() {
    this._stopSynthLookahead();
    const tick = () => {
      if (this.state !== 'playing' || !this.chart?.synthSteps) return;
      const ctx = this.audio.ensureContext();
      if (!ctx) return;
      const horizon = ctx.currentTime - this.songStartCtxTime + 0.14;
      const steps = this.chart.synthSteps;
      while (this.nextSynthIdx < steps.length && steps[this.nextSynthIdx].time <= horizon) {
        const s = steps[this.nextSynthIdx++];
        const when = this.songStartCtxTime + s.time;
        if (when >= ctx.currentTime - 0.03) {
          this.audio.scheduleSynthBeat(Math.max(ctx.currentTime, when), s.freq, s.bassFreq, s.isKick, s.isHat);
        }
      }
    };
    tick();
    this.lookaheadTimer = setInterval(tick, 25);
  }

  _stopSynthLookahead() {
    if (this.lookaheadTimer) {
      clearInterval(this.lookaheadTimer);
      this.lookaheadTimer = null;
    }
  }

  togglePause() {
    if (this.state === 'playing') {
      const ctx = this.audio.ensureContext();
      this.pausedSongTime = Math.max(0, ctx.currentTime - this.songStartCtxTime);
      this._stopAudioSource();
      this._stopSynthLookahead();
      this.state = 'paused';
      this._notifyUi();
    } else if (this.state === 'paused') {
      const ctx = this.audio.ensureContext();
      this.songStartCtxTime = ctx.currentTime - this.pausedSongTime + 0.12;
      this.state = 'playing';
      if (this.audioBuffer) {
        this._startAudioBufferSource(this.pausedSongTime, ctx.currentTime + 0.12);
      } else if (this.chart?.synthSteps) {
        this.nextSynthIdx = this.chart.synthSteps.findIndex((s) => s.time >= this.pausedSongTime);
        if (this.nextSynthIdx < 0) this.nextSynthIdx = this.chart.synthSteps.length;
        this._startSynthLookahead();
      }
      this._notifyUi();
    } else {
      this.startSong();
    }
  }

  stopPlayback() {
    this._stopAudioSource();
    this._stopSynthLookahead();
    this.hit.clearBalloonState();
    this.state = 'free';
  }

  _resetScore() {
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.goodCount = 0;
    this.okCount = 0;
    this.missCount = 0;
    this.rendaHits = 0;
    this.soul = 0;
    this.lastQuipCombo = 0;
    this.hit.fever = false;
  }

  /**
   * 玩家敲击入口（支持键盘 D/F/J/K 与鼠标左/右键敲达里奥！）
   * @param {'don'|'ka'} inputKind
   * @param {-1|1} side
   */
  handleInput(inputKind, side = -1) {
    if (!this.active) return;

    // 自由练习/未开局/已结束状态：直接畅快敲达里奥屁股体验手感！
    if (this.state !== 'playing' || !this.chart) {
      this.hit.triggerVisualHit(inputKind, side);
      return;
    }

    const t = this._getCurrentSongTime();
    const win = JUDGE_WINDOWS[this.difficulty] || JUDGE_WINDOWS.normal;

    // 1. 优先检查是否正处于激活的「黄条连打」或「西瓜肚气球」窗口内
    for (const n of this.chart.notes) {
      if (n.completed) continue;
      if (n.type === 'balloon' && t >= n.time - 0.12 && t <= n.endTime + 0.08) {
        n.hits = (n.hits || 0) + 1;
        this.score += 300;
        const target = n.balloonHits || 8;
        const left = target - n.hits;
        if (left > 0) {
          this.hit.triggerBalloonTick(side, n.hits / target, left);
        } else {
          n.completed = true;
          n.judged = true;
          this.score += 3000;
          this.soul = Math.min(100, this.soul + 10);
          this.hit.triggerBalloonBurst();
          this._setJudge('💥 炸肛 +3000!', 0xfacc15);
          this.callbacks.onQuip?.('嗷呜！！西瓜肚被你敲爆了！！💥', 'sweat', 2200);
        }
        this._notifyUi();
        return;
      }
      if (n.type === 'renda' && t >= n.time - 0.08 && t <= n.endTime + 0.08) {
        n.hits = (n.hits || 0) + 1;
        this.rendaHits += 1;
        this.score += 150;
        this.hit.triggerVisualHit('renda', side, n.hits % 3 === 1 ? `连打 ×${n.hits}` : null);
        this._setJudge(`连打 ×${n.hits}`, 0xfacc15);
        this._notifyUi();
        return;
      }
    }

    // 2. 寻找时间窗口内最近的未判定单音符（咚 / 咔 / 大咚 / 大咔）
    let candidate = null;
    let bestAbs = Infinity;
    for (const n of this.chart.notes) {
      if (n.judged || n.type === 'renda' || n.type === 'balloon') continue;
      const dt = t - n.time;
      if (dt < -win.bad) break; // notes 按时间升序，后面的更远
      const adt = Math.abs(dt);
      if (adt <= win.bad && adt < bestAbs) {
        bestAbs = adt;
        candidate = n;
      }
    }

    if (!candidate) {
      // 空敲：仅出鼓声和轻微敲击反馈，不惩罚连击
      this.hit.triggerVisualHit(inputKind, side);
      return;
    }

    const wantKind = candidate.type === 'don' || candidate.type === 'big_don' ? 'don' : 'ka';
    if (wantKind !== inputKind) {
      // 敲错颜色（咚敲成咔）→ 不可断连
      candidate.judged = true;
      this._registerMiss('敲错边!');
      return;
    }

    candidate.judged = true;
    const isBig = candidate.type === 'big_don' || candidate.type === 'big_ka';
    const gogoMul = candidate.gogo ? 1.2 : 1.0;

    if (bestAbs <= win.good) {
      this.goodCount += 1;
      this.combo += 1;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      this.soul = Math.min(100, this.soul + 3.2);
      this.score += Math.round((isBig ? 1500 : 1000) * (1 + Math.min(1.5, this.combo * 0.015)) * gogoMul);
      this._setJudge('良!!', 0xfacc15);
      this.hit.triggerVisualHit(candidate.type, side, isBig ? '大良!!' : '良!');
    } else if (bestAbs <= win.ok) {
      this.okCount += 1;
      this.combo += 1;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      this.soul = Math.min(100, this.soul + 1.6);
      this.score += Math.round((isBig ? 750 : 500) * gogoMul);
      this._setJudge('可', 0x38bdf8);
      this.hit.triggerVisualHit(candidate.type, side, '可');
    } else {
      this._registerMiss('不可');
      return;
    }

    this.hit.fever = this.combo >= 20 || this.soul >= 80;
    if (this.combo > 0 && this.combo % 20 === 0 && this.combo !== this.lastQuipCombo) {
      this.lastQuipCombo = this.combo;
      this.callbacks.onQuip?.(
        this.combo >= 40 ? `🔥 ${this.combo} 连击！你手速比 Claude 吐 Token 还快！！` : `🐟 ${this.combo} 连击！摸鱼手感拉满了哥们！`,
        'tongue',
        2600
      );
    }
    this._notifyUi();
  }

  _registerMiss(label = '不可') {
    const hadCombo = this.combo >= 15;
    this.missCount += 1;
    this.combo = 0;
    this.soul = Math.max(0, this.soul - 4.5);
    this.hit.fever = false;
    this._setJudge(label, 0x94a3b8);
    this.hit.triggerVisualHit('miss', 0, label);
    if (hadCombo) {
      this.callbacks.onQuip?.('断连啦！大肥鱼说你手滑了，不如回去写两行代码 😏', 'smug', 2400);
    }
    this._notifyUi();
  }

  _setJudge(text, color) {
    this.judgeText = text;
    this.judgeColor = color;
    this.judgeFlash = 1.0;
    this.judgeAge = 0;
  }

  _getCurrentSongTime() {
    if (this.state === 'paused') return this.pausedSongTime;
    const ctx = this.audio.ctx;
    if (!ctx) return this.songTime;
    return ctx.currentTime - this.songStartCtxTime + this.offsetMs / 1000;
  }

  /** 每帧渲染横向单轨音符、自动漏敲检查与完曲结算 */
  updateAndRender(dtSec) {
    if (!this.active) return;

    this.judgeFlash = Math.max(0, this.judgeFlash - dtSec * 4.5);
    this.judgeAge += dtSec;

    if (this.state === 'playing' && this.chart) {
      this.songTime = this._getCurrentSongTime();
      const win = JUDGE_WINDOWS[this.difficulty] || JUDGE_WINDOWS.normal;

      // 自动检查超时漏敲 & 气球超期自动泄气
      let balloonUnderway = null;
      for (const n of this.chart.notes) {
        if (n.judged || n.completed) continue;
        if (n.type === 'balloon') {
          if (this.songTime >= n.time - 0.05 && this.songTime <= n.endTime) {
            balloonUnderway = n;
          } else if (this.songTime > n.endTime) {
            n.completed = true;
            n.judged = true;
            this.hit.clearBalloonState();
          }
          continue;
        }
        if (n.type === 'renda') {
          if (this.songTime > n.endTime) {
            n.completed = true;
            n.judged = true;
          }
          continue;
        }
        if (this.songTime - n.time > win.bad) {
          n.judged = true;
          this._registerMiss('漏敲');
        }
      }

      if (balloonUnderway) {
        const target = balloonUnderway.balloonHits || 8;
        const left = Math.max(0, target - (balloonUnderway.hits || 0));
        this.balloonBadge.visible = true;
        this.balloonBadge.text = `🎈 狂敲还差 ${left} 下！`;
        this.balloonBadge.position.set(this.lane.x + this.lane.w * 0.5, this.lane.y - 16);
      } else {
        this.balloonBadge.visible = false;
      }

      if (this.songTime >= this.chart.durationSec) {
        this._finishSong();
      }
    } else {
      this.balloonBadge.visible = false;
    }

    this._renderTrack();
  }

  _finishSong() {
    this._stopAudioSource();
    this._stopSynthLookahead();
    this.hit.clearBalloonState();
    this.state = 'result';

    const total = Math.max(1, this.goodCount + this.okCount + this.missCount);
    const acc = Math.round(((this.goodCount + this.okCount * 0.5) / total) * 100);
    const rank = acc >= 94 ? 'S' : acc >= 82 ? 'A' : acc >= 66 ? 'B' : 'C';
    const comment =
      rank === 'S'
        ? `🏆 S 级摸鱼大师！${this.score.toLocaleString()} 分（准度 ${acc}%），达里奥屁股都被敲冒烟了！`
        : rank === 'A'
          ? `✨ A 级手感！${this.score.toLocaleString()} 分（最大 ${this.maxCombo} 连击），老板绝对没发现！`
          : `🥁 ${rank} 级完成 · ${this.score.toLocaleString()} 分（准度 ${acc}%），再来一把热热手！`;
    this.callbacks.onQuip?.(comment, rank === 'S' ? 'tongue' : 'smug', 5200);
    this._notifyUi();
  }

  _renderTrack() {
    const { x, y, w, h, hitX, pxPerSec } = this.lane;
    const cy = y + h * 0.5;

    this.laneGfx.clear();
    this.notesGfx.clear();

    // 1. 轨道暗色玻璃底槽（带祭典暖橙/Fever 金边）
    const isFever = this.hit.fever;
    this.laneGfx.lineStyle(2, isFever ? 0xfacc15 : 0xfb923c, isFever ? 0.92 : 0.65);
    this.laneGfx.beginFill(0x0d111a, 0.88);
    this.laneGfx.drawRoundedRect(x, y, w, h, 14);
    this.laneGfx.endFill();

    // 内轨纹理装饰线
    this.laneGfx.lineStyle(1, 0xffffff, 0.08);
    this.laneGfx.moveTo(x + 12, y + 10);
    this.laneGfx.lineTo(x + w - 12, y + 10);
    this.laneGfx.moveTo(x + 12, y + h - 10);
    this.laneGfx.lineTo(x + w - 12, y + h - 10);

    // 2. 顶部超细「魂 (Soul)」进度条
    const soulW = (w - 28) * (this.soul / 100);
    this.laneGfx.lineStyle(0);
    this.laneGfx.beginFill(0xffffff, 0.12);
    this.laneGfx.drawRoundedRect(x + 14, y + 4, w - 28, 3.5, 2);
    this.laneGfx.endFill();
    if (soulW > 1) {
      this.laneGfx.beginFill(this.soul >= 80 ? 0xfacc15 : 0xf97316, 0.95);
      this.laneGfx.drawRoundedRect(x + 14, y + 4, soulW, 3.5, 2);
      this.laneGfx.endFill();
    }

    // 3. 左侧太鼓判定圆（红心 + 蓝圈，命中时闪光膨胀）
    const jScale = 1 + this.judgeFlash * 0.22;
    if (this.judgeFlash > 0.05) {
      this.laneGfx.beginFill(this.judgeColor, 0.35 * this.judgeFlash);
      this.laneGfx.drawCircle(hitX, cy, 28 * jScale);
      this.laneGfx.endFill();
    }
    this.laneGfx.lineStyle(2.8, 0xe2e8f0, 0.82);
    this.laneGfx.beginFill(0x1e293b, 0.9);
    this.laneGfx.drawCircle(hitX, cy, 20);
    this.laneGfx.endFill();
    this.laneGfx.lineStyle(1.5, 0xf97316, 0.55);
    this.laneGfx.drawCircle(hitX, cy, 13);

    // 4. 绘制右 → 左滚入的实时音符
    if (this.chart && (this.state === 'playing' || this.state === 'paused')) {
      const t = this.songTime;
      const rightEdge = x + w - 12;
      const leftEdge = x + 16;

      // 先画长条（连打 / 气球），再画单音符，保证视觉清晰不互遮
      for (const n of this.chart.notes) {
        if (n.judged || n.completed) continue;
        if (n.type !== 'renda' && n.type !== 'balloon') continue;
        const nx0 = hitX + (n.time - t) * pxPerSec;
        const nx1 = hitX + ((n.endTime || n.time + 1) - t) * pxPerSec;
        if (nx1 < leftEdge || nx0 > rightEdge + 30) continue;

        const c0 = Math.max(hitX, Math.min(rightEdge, nx0));
        const c1 = Math.max(c0 + 8, Math.min(rightEdge, nx1));
        const isBal = n.type === 'balloon';
        const barH = isBal ? 28 : 24;
        this.notesGfx.lineStyle(2.5, isBal ? 0xfecdd3 : 0xfef08a, 0.95);
        this.notesGfx.beginFill(isBal ? 0xe11d48 : 0xeab308, 0.9);
        this.notesGfx.drawRoundedRect(c0 - 12, cy - barH * 0.5, c1 - c0 + 24, barH, barH * 0.5);
        this.notesGfx.endFill();
      }

      // 反向遍历单音符，使离判定圈最近的音符永远压在最上层
      for (let i = this.chart.notes.length - 1; i >= 0; i--) {
        const n = this.chart.notes[i];
        if (n.judged || n.type === 'renda' || n.type === 'balloon') continue;
        const nx = hitX + (n.time - t) * pxPerSec;
        if (nx < leftEdge - 20 || nx > rightEdge + 16) continue;

        const isDon = n.type === 'don' || n.type === 'big_don';
        const isBig = n.type === 'big_don' || n.type === 'big_ka';
        const r = isBig ? 20 : 14.5;
        const fill = isDon ? 0xef4444 : 0x0ea5e9;
        const ring = isBig ? 0xfef08a : 0xffffff;

        this.notesGfx.lineStyle(isBig ? 3.2 : 2.4, ring, 0.98);
        this.notesGfx.beginFill(fill, 1.0);
        this.notesGfx.drawCircle(nx, cy, r);
        this.notesGfx.endFill();

        // 达里奥风格小高光点（像迷你小圆鼓面）
        this.notesGfx.lineStyle(0);
        this.notesGfx.beginFill(0xffffff, 0.42);
        this.notesGfx.drawCircle(nx - r * 0.3, cy - r * 0.3, r * 0.25);
        this.notesGfx.endFill();
      }
    }

    // 5. 判定圈上方实时判定字（良 / 可 / 不可）
    if (this.judgeAge < 0.48 && this.judgeText) {
      this.hudText.visible = true;
      this.hudText.text = this.judgeText;
      this.hudText.style.fill = `#${this.judgeColor.toString(16).padStart(6, '0')}`;
      this.hudText.position.set(hitX, cy - 26 - Math.min(1, this.judgeAge / 0.3) * 8);
      this.hudText.alpha = this.judgeAge > 0.32 ? Math.max(0, 1 - (this.judgeAge - 0.32) / 0.16) : 1;
    } else {
      this.hudText.visible = false;
    }
  }

  getTrackHitRect() {
    return {
      x: this.lane.x - 6,
      y: this.lane.y - 6,
      w: this.lane.w + 12,
      h: this.lane.h + 12,
    };
  }

  _notifyUi(customNotice = null) {
    const total = Math.max(1, this.goodCount + this.okCount + this.missCount);
    const accuracy = Math.round(((this.goodCount + this.okCount * 0.5) / total) * 100);
    this.callbacks.onUiUpdate?.({
      active: this.active,
      state: this.state,
      songs: this.songs,
      selectedSongId: this.selectedSongId,
      difficulty: this.difficulty,
      offsetMs: this.offsetMs,
      score: this.score,
      combo: this.combo,
      maxCombo: this.maxCombo,
      goodCount: this.goodCount,
      okCount: this.okCount,
      missCount: this.missCount,
      accuracy,
      soul: Math.round(this.soul),
      sfxEnabled: this.audio.sfxEnabled,
      musicEnabled: this.audio.musicEnabled,
      canExportTja: Boolean(this.chart && this.chart.source !== 'tja'),
      notice: customNotice,
    });
  }
}
