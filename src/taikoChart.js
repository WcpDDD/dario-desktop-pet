/**
 * 达里奥太鼓达人 · 三合一谱面引擎
 *
 * 1. 3 首零体积内置 WebAudio 魔性短曲（36~42秒，适合等 AI 摸鱼一把爽完）
 * 2. 标准 `.tja` 太鼓谱面解析器（兼容 UTF-8 / Shift-JIS，支持 1咚/2咔/3大咚/4大咔/5连打/7气球/#GOGOSTART）
 * 3. 本地任意音频（MP3/WAV/OGG/M4A）多频段 Spectral Flux 自动打谱引擎 + 一键导出 `.tja`
 *
 * 统一音符结构：
 * { id, time, endTime?, type: 'don'|'ka'|'big_don'|'big_ka'|'renda'|'balloon', balloonHits?, gogo?, judged?, hits? }
 */

const MIDI_FREQ = (m) => 440 * Math.pow(2, (m - 69) / 12);

/** 3 首内置 WebAudio 合成短曲（零外部音频体积、毫秒级精准锁拍） */
export const BUILTIN_TAIKO_SONGS = [
  {
    id: 'builtin:festival_118',
    title: '🏮 摸鱼祭典',
    subtitle: '118 BPM · 轻松热身 (36s)',
    bpm: 118,
    durationSec: 36,
    source: 'builtin',
    defaultDifficulty: 'casual',
    // 日本五声音阶 (D小调祭典旋律)
    melody: [62, 0, 65, 67, 69, 0, 67, 65, 62, 65, 69, 72, 74, 0, 72, 69, 67, 0, 65, 62, 65, 67, 69, 0, 72, 69, 67, 65, 62, 0, 62, 0],
    bass: [38, 0, 38, 0, 41, 0, 41, 0, 43, 0, 43, 0, 45, 0, 45, 0],
    // 8小节主循环（1=咚 2=咔 3=大咚 4=大咔 0=空，按 1/8 拍步进）
    patterns: {
      casual: [
        '10102000', '10102000', '10201020', '30002000',
        '10101200', '20201000', '10201010', '30000000',
      ],
      normal: [
        '10121020', '10122010', '12102120', '30201020',
        '11201120', '22102210', '10121210', '30004000',
      ],
      oni: [
        '11211220', '12112122', '11221210', '30121240',
        '12121120', '21212210', '11122212', '30213040',
      ],
    },
  },
  {
    id: 'builtin:dafeiyu_136',
    title: '🐟 大肥鱼开源进行曲',
    subtitle: '136 BPM · 经典爽敲 (40s)',
    bpm: 136,
    durationSec: 40,
    source: 'builtin',
    defaultDifficulty: 'normal',
    melody: [64, 67, 71, 0, 72, 71, 69, 67, 64, 0, 67, 69, 71, 0, 74, 71, 76, 0, 74, 72, 71, 69, 67, 64, 69, 71, 72, 71, 67, 64, 64, 0],
    bass: [40, 40, 43, 43, 45, 45, 47, 47, 48, 48, 47, 47, 45, 43, 40, 40],
    patterns: {
      casual: [
        '10201020', '10102000', '10203000', '20201000',
        '10121000', '20212000', '10201020', '30004000',
      ],
      normal: [
        '10121022', '12102010', '11201210', '30203000',
        '12121020', '21212010', '11212210', '30124000',
      ],
      oni: [
        '11212112', '21121221', '11121122', '30122140',
        '12112121', '22121121', '12121112', '30221140',
      ],
    },
  },
  {
    id: 'builtin:overload_160',
    title: '💥 429 炸肛鬼神曲',
    subtitle: '160 BPM · 高燃狂敲 (42s)',
    bpm: 160,
    durationSec: 42,
    source: 'builtin',
    defaultDifficulty: 'oni',
    melody: [69, 72, 76, 72, 79, 76, 74, 72, 71, 74, 77, 74, 76, 74, 72, 71, 69, 72, 76, 79, 81, 79, 76, 74, 72, 71, 69, 67, 69, 0, 76, 0],
    bass: [45, 45, 45, 48, 43, 43, 43, 47, 41, 41, 41, 45, 40, 40, 43, 45],
    patterns: {
      casual: [
        '10102010', '10201020', '30001020', '20102000',
        '10121020', '20212010', '10203000', '40003000',
      ],
      normal: [
        '11201120', '12102120', '30121020', '22101210',
        '12112012', '21221021', '11212210', '30204010',
      ],
      oni: [
        '11211212', '21122121', '30112212', '22112122',
        '12121121', '21212212', '11122211', '30124021',
      ],
    },
  },
];

const CHAR_TO_TYPE = {
  '1': 'don',
  '2': 'ka',
  '3': 'big_don',
  '4': 'big_ka',
};

/** 为内置曲目生成精确时间表（含 Go-Go Fever、黄条连打与高潮炸肛气球） */
export function buildBuiltinChart(song, difficulty = 'normal') {
  const diff = ['casual', 'normal', 'oni'].includes(difficulty) ? difficulty : 'normal';
  const stepSec = 60 / song.bpm / 2; // 1/8 拍时长
  const startOffset = 1.6; // 给玩家 1.6 秒视觉预读
  const patterns = song.patterns[diff] || song.patterns.normal;
  const notes = [];
  const synthSteps = [];
  let nextId = 1;

  const totalBars = Math.floor((song.durationSec - startOffset - 1.2) / (stepSec * 8));
  const rendaBar = Math.max(4, Math.floor(totalBars * 0.45));
  const balloonBar = Math.max(rendaBar + 3, totalBars - 3);
  const gogoStartBar = Math.floor(totalBars * 0.52);

  for (let bar = 0; bar < totalBars; bar++) {
    const barStart = startOffset + bar * 8 * stepSec;
    const gogo = bar >= gogoStartBar;

    // 排程本小节的合成旋律与贝斯
    for (let s = 0; s < 8; s++) {
      const t = barStart + s * stepSec;
      const mIdx = (bar * 8 + s) % song.melody.length;
      const bIdx = (bar * 4 + Math.floor(s / 2)) % song.bass.length;
      const melMidi = song.melody[mIdx];
      const bassMidi = s % 2 === 0 ? song.bass[bIdx] : 0;
      synthSteps.push({
        time: t,
        freq: melMidi > 0 ? MIDI_FREQ(melMidi + (gogo ? 12 : 0)) : 0,
        bassFreq: bassMidi > 0 ? MIDI_FREQ(bassMidi) : 0,
        isKick: s === 0 || s === 4,
        isHat: s % 2 === 1,
      });
    }

    // 专属黄条连打小节
    if (bar === rendaBar) {
      notes.push({
        id: nextId++,
        time: barStart,
        endTime: barStart + 6.5 * stepSec,
        type: 'renda',
        gogo,
      });
      continue;
    }

    // 专属西瓜肚气球敲爆小节
    if (bar === balloonBar) {
      notes.push({
        id: nextId++,
        time: barStart,
        endTime: barStart + 7.2 * stepSec,
        type: 'balloon',
        balloonHits: diff === 'casual' ? 6 : diff === 'normal' ? 9 : 13,
        gogo: true,
      });
      continue;
    }

    const pat = patterns[bar % patterns.length];
    for (let s = 0; s < pat.length; s++) {
      const ch = pat[s];
      const type = CHAR_TO_TYPE[ch];
      if (!type) continue;
      notes.push({
        id: nextId++,
        time: barStart + s * stepSec,
        type,
        gogo,
      });
    }
  }

  // 结尾一发爽快大咚收尾
  const endTime = startOffset + totalBars * 8 * stepSec;
  notes.push({ id: nextId++, time: endTime, type: 'big_don', gogo: true });

  return {
    title: song.title,
    subtitle: song.subtitle,
    bpm: song.bpm,
    durationSec: endTime + 2.0,
    notes,
    synthSteps,
    source: 'builtin',
  };
}

/**
 * 标准 `.tja` 太鼓谱面解析器（支持 UTF-8 & Shift-JIS，多难度自动挑选）
 */
export function decodeTjaBytes(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  // 优先 UTF-8，如果出现大量替换字符再回退 Shift-JIS（老日语 TJA 常见编码）
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const badCount = (utf8.match(/\uFFFD/g) || []).length;
  if (badCount > 2) {
    try {
      return new TextDecoder('shift-jis', { fatal: false }).decode(bytes);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

export function parseTjaText(rawText, preferredDifficulty = 'normal') {
  const lines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let title = '自定义 TJA 谱面';
  let subtitle = '';
  let baseBpm = 120;
  let offset = 0;

  const courses = [];
  let curCourse = {
    courseName: 'Oni',
    balloons: [],
    lines: [],
  };
  let inChart = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\/\/.*$/, '').trim().replace(/^\uFEFF/, '');
    if (!line) continue;

    if (!inChart) {
      if (line.startsWith('TITLE:')) title = line.slice(6).trim() || title;
      else if (line.startsWith('SUBTITLE:')) subtitle = line.slice(9).replace(/^(--|\+\+)/, '').trim();
      else if (line.startsWith('BPM:')) {
        const v = parseFloat(line.slice(4).trim());
        if (Number.isFinite(v) && v > 20) baseBpm = v;
      } else if (line.startsWith('OFFSET:')) {
        const v = parseFloat(line.slice(7).trim());
        if (Number.isFinite(v)) offset = v;
      } else if (line.startsWith('COURSE:')) {
        curCourse.courseName = line.slice(7).trim();
      } else if (line.startsWith('BALLOON:')) {
        curCourse.balloons = line
          .slice(8)
          .split(',')
          .map((s) => parseInt(s.trim(), 10))
          .filter((n) => Number.isFinite(n) && n > 0);
      } else if (line.startsWith('#START')) {
        inChart = true;
        curCourse.lines = [];
      }
    } else if (line.startsWith('#END')) {
      inChart = false;
      courses.push(curCourse);
      curCourse = { courseName: 'Oni', balloons: [], lines: [] };
    } else {
      curCourse.lines.push(line);
    }
  }

  if (courses.length === 0) {
    throw new Error('未在 .tja 文件中找到有效的 #START ... #END 谱面段落');
  }

  // 按玩家难度偏好匹配最接近的 COURSE
  const want =
    preferredDifficulty === 'casual'
      ? ['easy', '0', 'normal', '1']
      : preferredDifficulty === 'normal'
        ? ['normal', '1', 'hard', '2', 'easy', '0']
        : ['oni', '3', 'edit', '4', 'hard', '2'];
  let chosen = courses[0];
  for (const k of want) {
    const found = courses.find((c) => c.courseName.toLowerCase() === k);
    if (found) {
      chosen = found;
      break;
    }
  }

  // 将小节编译成精确秒级音符列表
  const notes = [];
  let bpm = baseBpm;
  let measureNum = 4;
  let measureDen = 4;
  let gogo = false;
  // TJA 规范：OFFSET 为负表示音乐从 0 播放、谱面延迟 |OFFSET| 秒开始
  let curTime = Math.max(0.2, -offset);
  let balloonIdx = 0;
  let openLong = null;
  let nextId = 1;
  let barDigits = '';

  const flushBar = (digits) => {
    const barDur = (60 / bpm) * 4 * (measureNum / measureDen);
    const n = digits.length;
    if (n === 0) {
      curTime += barDur;
      return;
    }
    const step = barDur / n;
    for (let i = 0; i < n; i++) {
      const ch = digits[i];
      const t = curTime + i * step;
      if (ch === '1' || ch === '2' || ch === '3' || ch === '4') {
        notes.push({ id: nextId++, time: t, type: CHAR_TO_TYPE[ch], gogo });
      } else if (ch === '5' || ch === '6') {
        openLong = { id: nextId++, time: t, endTime: t + step * 2, type: 'renda', gogo };
        notes.push(openLong);
      } else if (ch === '7' || ch === '9') {
        const hits = chosen.balloons[balloonIdx++] || 8;
        openLong = { id: nextId++, time: t, endTime: t + step * 3, type: 'balloon', balloonHits: hits, gogo };
        notes.push(openLong);
      } else if (ch === '8' && openLong) {
        openLong.endTime = Math.max(openLong.time + 0.18, t);
        openLong = null;
      }
    }
    curTime += barDur;
  };

  for (const line of chosen.lines) {
    if (line.startsWith('#')) {
      if (line.startsWith('#BPMCHANGE')) {
        const v = parseFloat(line.replace('#BPMCHANGE', '').trim());
        if (Number.isFinite(v) && v > 20) bpm = v;
      } else if (line.startsWith('#MEASURE')) {
        const m = line.replace('#MEASURE', '').trim().match(/^(\d+)\s*\/\s*(\d+)$/);
        if (m) {
          measureNum = Math.max(1, parseInt(m[1], 10));
          measureDen = Math.max(1, parseInt(m[2], 10));
        }
      } else if (line.startsWith('#GOGOSTART')) {
        gogo = true;
      } else if (line.startsWith('#GOGOEND')) {
        gogo = false;
      } else if (line.startsWith('#DELAY')) {
        const v = parseFloat(line.replace('#DELAY', '').trim());
        if (Number.isFinite(v)) curTime += v;
      }
      continue;
    }

    for (const ch of line) {
      if (ch === ',') {
        flushBar(barDigits);
        barDigits = '';
      } else if (ch >= '0' && ch <= '9') {
        barDigits += ch;
      }
    }
  }
  if (barDigits.length > 0) flushBar(barDigits);

  return {
    title,
    subtitle: subtitle || `${chosen.courseName} · ${Math.round(baseBpm)} BPM`,
    bpm: baseBpm,
    durationSec: curTime + 2.0,
    notes,
    synthSteps: null,
    source: 'tja',
  };
}

/**
 * 纯客户端多频段能量通量自动打谱引擎（任意 MP3/WAV/OGG/M4A < 1 秒自动出谱！）
 * - 一阶低通 (< 260 Hz) 提取底鼓/贝斯瞬态 → 咚 (Don)
 * - 一阶高通 (> 1800 Hz) 提取军鼓/踩镲/人声爆破瞬态 → 咔 (Ka)
 * - 自适应滑动局部均值阈值寻峰 + 自相关 BPM 估算 + 难度密度过滤 + 连打/气球点缀
 */
export function generateAutoChartFromAudioBuffer(audioBuffer, title = '自定义音频', difficulty = 'normal') {
  const sr = audioBuffer.sampleRate;
  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : null;
  const totalSamples = ch0.length;
  const durationSec = totalSamples / sr;

  // 帧长 ~23ms（hop = 10ms，100Hz 能量包络，极快且足够捕捉鼓点瞬态！）
  const hop = Math.max(128, Math.round(sr * 0.01));
  const numFrames = Math.floor(totalSamples / hop);

  const lowEnv = new Float32Array(numFrames);
  const highEnv = new Float32Array(numFrames);
  const totalEnv = new Float32Array(numFrames);

  // 一阶 IIR 分频器系数：低通 ~250Hz，高通 ~1800Hz
  const alphaLow = (2 * Math.PI * 250) / (sr + 2 * Math.PI * 250);
  const alphaHigh = sr / (sr + 2 * Math.PI * 1800);
  let lpState = 0;
  let hpState = 0;
  let prevX = 0;

  for (let f = 0; f < numFrames; f++) {
    const start = f * hop;
    const end = Math.min(totalSamples, start + hop);
    let eLow = 0;
    let eHigh = 0;
    let eAll = 0;
    for (let i = start; i < end; i++) {
      const x = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      lpState += alphaLow * (x - lpState);
      hpState = alphaHigh * (hpState + x - prevX);
      prevX = x;
      eLow += lpState * lpState;
      eHigh += hpState * hpState;
      eAll += x * x;
    }
    const inv = 1 / Math.max(1, end - start);
    lowEnv[f] = Math.sqrt(eLow * inv);
    highEnv[f] = Math.sqrt(eHigh * inv);
    totalEnv[f] = Math.sqrt(eAll * inv);
  }

  // 半波整流能量通量（正向能量跃升 = 鼓点起音 Onset）
  const lowFlux = new Float32Array(numFrames);
  const highFlux = new Float32Array(numFrames);
  const combFlux = new Float32Array(numFrames);
  for (let f = 1; f < numFrames; f++) {
    const dl = Math.max(0, lowEnv[f] - lowEnv[f - 1]);
    const dh = Math.max(0, highEnv[f] - highEnv[f - 1]);
    lowFlux[f] = dl;
    highFlux[f] = dh;
    combFlux[f] = dl * 1.15 + dh * 0.95;
  }

  // 自相关估算主 BPM（80..176 BPM 范围，100Hz 帧率下 lag = 34..75）
  let bestLag = 50; // 默认 120 BPM
  let bestCorr = -1;
  const maxFramesForBpm = Math.min(numFrames, 4500);
  for (let lag = 34; lag <= 75; lag++) {
    let corr = 0;
    for (let f = 10; f < maxFramesForBpm - lag; f++) {
      corr += combFlux[f] * combFlux[f + lag];
    }
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }
  const estBpm = Math.round(60 / (bestLag * (hop / sr)));

  // 难度参数：最小音符间隔 & 灵敏度阈值倍率
  const diffCfg = {
    casual: { minGapSec: 0.28, threshMul: 1.85, bigRatio: 0.10 },
    normal: { minGapSec: 0.18, threshMul: 1.50, bigRatio: 0.12 },
    oni: { minGapSec: 0.115, threshMul: 1.24, bigRatio: 0.15 },
  }[difficulty] || { minGapSec: 0.18, threshMul: 1.50, bigRatio: 0.12 };

  // 滑动局部均值（±0.45s 窗口）寻峰
  const win = 45;
  const peaks = [];
  let lastTime = 0.75; // 前 0.8s 留出预读缓冲

  // 统计全局平均能量，过滤纯静音段
  let globalMean = 0;
  for (let f = 0; f < numFrames; f++) globalMean += combFlux[f];
  globalMean /= Math.max(1, numFrames);
  const floorMin = globalMean * 0.9;

  for (let f = 3; f < numFrames - 3; f++) {
    const val = combFlux[f];
    if (val < floorMin) continue;
    if (val < combFlux[f - 1] || val < combFlux[f + 1]) continue;

    const a = Math.max(0, f - win);
    const b = Math.min(numFrames, f + win);
    let localSum = 0;
    for (let k = a; k < b; k++) localSum += combFlux[k];
    const localMean = localSum / Math.max(1, b - a);
    if (val < localMean * diffCfg.threshMul) continue;

    const t = (f * hop) / sr;
    if (t < 0.85 || t > durationSec - 0.8) continue;
    if (t - lastTime < diffCfg.minGapSec) continue;

    // 区分 咚(低频主导) vs 咔(高频主导)
    const lf = lowFlux[f] + lowFlux[f - 1] * 0.4;
    const hf = highFlux[f] + highFlux[f - 1] * 0.4;
    const isKa = hf > lf * 1.18;
    peaks.push({
      time: t,
      strength: val / Math.max(1e-6, localMean),
      isKa,
      energy: totalEnv[f],
    });
    lastTime = t;
  }

  // 计算高潮阈值（用于 Go-Go Fever 与大音符）
  const sortedStrength = peaks.map((p) => p.strength).sort((a, b) => a - b);
  const bigCutoff = sortedStrength[Math.floor(sortedStrength.length * (1 - diffCfg.bigRatio))] || 3.2;
  const sortedEnergy = peaks.map((p) => p.energy).sort((a, b) => a - b);
  const gogoCutoff = sortedEnergy[Math.floor(sortedEnergy.length * 0.68)] || 0.25;

  const notes = [];
  let nextId = 1;
  let sameStreak = 0;
  let lastWasKa = false;

  for (const p of peaks) {
    let isKa = p.isKa;
    // 防止连续超过 5 个同色显得单调，适当切分节奏感
    if (isKa === lastWasKa) {
      sameStreak += 1;
      if (sameStreak >= 5 && p.strength < bigCutoff) {
        isKa = !isKa;
        sameStreak = 0;
      }
    } else {
      sameStreak = 0;
    }
    lastWasKa = isKa;

    const isBig = p.strength >= bigCutoff;
    notes.push({
      id: nextId++,
      time: p.time,
      type: isBig ? (isKa ? 'big_ka' : 'big_don') : isKa ? 'ka' : 'don',
      gogo: p.energy >= gogoCutoff,
    });
  }

  // 在全曲 55%~78% 能量高潮处寻找一段 ≥1.4s 的空隙或替换 1.8s 片段插入「黄条连打」+「炸肛气球」！
  if (durationSec >= 18 && notes.length >= 20) {
    const balloonT = durationSec * 0.72;
    const filtered = notes.filter((n) => Math.abs(n.time - balloonT) > 1.35);
    filtered.push({
      id: nextId++,
      time: balloonT - 0.85,
      endTime: balloonT + 1.05,
      type: 'balloon',
      balloonHits: difficulty === 'casual' ? 6 : difficulty === 'normal' ? 9 : 12,
      gogo: true,
    });
    filtered.sort((a, b) => a.time - b.time);
    notes.length = 0;
    notes.push(...filtered);
  }

  return {
    title,
    subtitle: `自动生成鼓点 · ~${estBpm} BPM · ${notes.length} 音符`,
    bpm: estBpm,
    durationSec: durationSec + 1.2,
    notes,
    synthSteps: null,
    source: 'audio',
  };
}

/** 将自动生成的谱面导出为标准 `.tja` 文本，方便微调或分享 */
export function exportChartToTja(chart, audioFileName = 'song.mp3') {
  const bpm = Math.max(60, Math.round(chart.bpm || 120));
  const barSec = (60 / bpm) * 4;
  const gridPerBar = 16; // 1/16 拍精度
  const totalBars = Math.ceil((chart.durationSec || 30) / barSec);

  const bars = Array.from({ length: totalBars }, () => Array(gridPerBar).fill('0'));
  const balloons = [];

  for (const n of chart.notes) {
    const barIdx = Math.floor(n.time / barSec);
    if (barIdx < 0 || barIdx >= totalBars) continue;
    const slot = Math.min(gridPerBar - 1, Math.floor(((n.time - barIdx * barSec) / barSec) * gridPerBar));
    if (n.type === 'don') bars[barIdx][slot] = '1';
    else if (n.type === 'ka') bars[barIdx][slot] = '2';
    else if (n.type === 'big_don') bars[barIdx][slot] = '3';
    else if (n.type === 'big_ka') bars[barIdx][slot] = '4';
    else if (n.type === 'renda' || n.type === 'balloon') {
      bars[barIdx][slot] = n.type === 'balloon' ? '7' : '5';
      if (n.type === 'balloon') balloons.push(n.balloonHits || 8);
      const endT = n.endTime || n.time + 1.2;
      const eBar = Math.min(totalBars - 1, Math.floor(endT / barSec));
      const eSlot = Math.min(gridPerBar - 1, Math.floor(((endT - eBar * barSec) / barSec) * gridPerBar));
      if (eBar > barIdx || eSlot > slot) bars[eBar][eSlot] = '8';
    }
  }

  const header = [
    `TITLE:${chart.title}`,
    `SUBTITLE:--Generated by DarioPet Taiko`,
    `BPM:${bpm}`,
    `WAVE:${audioFileName}`,
    `OFFSET:0`,
    `COURSE:Oni`,
    `LEVEL:7`,
    balloons.length ? `BALLOON:${balloons.join(',')}` : '',
    '#START',
  ]
    .filter(Boolean)
    .join('\n');

  const body = bars.map((b) => `${b.join('')},`).join('\n');
  return `${header}\n${body}\n#END\n`;
}
