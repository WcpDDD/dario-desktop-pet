import { invoke } from '@tauri-apps/api/core';
import { capacity, helpers, progressOf, stages } from './growth.js';
import { sceneFor, taskScenes } from './taskScenes.js';

export function createPetGrowth({ renderer, landmarks, onChange, onShape, onPreview, notify }) {
  const button = document.getElementById('dock-capacity');
  const panel = document.getElementById('pet-growth');
  const quiet = document.getElementById('pet-quiet');
  const preview = document.getElementById('pet-preview');
  let state;
  let settings;
  let queues = { running: [], completed: [] };
  let sample = null;
  let sampleScene = null;
  let scene = { key: 'ban' };
  let sampleTimer;
  let refreshTimer;

  function apply() {
    const { max, threshold } = capacity(settings, state?.bonus);
    const level = sample ?? state?.bonus ?? 0;
    renderer.setOverloadConfig({
      watermelonMax: max, threshold, voiceLevel: level,
      enabled: settings?.overloadBlowout ?? true,
      cooldownSec: settings?.overloadCooldownSec ?? 14,
      bandaidEnabled: settings?.bandaidEnabled ?? true,
    });
    // 预览只改变外观，真实结算、过载、队列和用户设置保持原值。
    const progress = state && sample === null ? progressOf(state) : null;
    landmarks.girth = progress?.girth ?? level / (stages.length - 1);
    renderer.skinManager.setGirth(landmarks.girth);
    renderer.previewCapacity = sample === null ? 0 : capacity(settings, sample).max;
    update();
  }

  function update() {
    const { max } = capacity(settings, state?.bonus);
    const { running } = queues;
    const children = running.reduce((n, task) => n + helpers(task), 0);
    const now = Date.now();
    const muted = state?.quietUntil > now;
    scene = sample !== null ? { key: sampleScene ?? 'ban', preview: true } : sceneFor(queues, max, now);
    onShape();
    clearTimeout(refreshTimer);
    const until = muted ? state.quietUntil : scene.until;
    if (until) refreshTimer = setTimeout(update, until - now + 20);
    button.textContent = '肚量 ' + running.length + '/' + max + (children ? ' ↳' + children : '');
    button.title = children ? '子代理 ' + children + ' 个，与主任务共用一格' : '查看成长与肚量';
    if (!state) return;
    const { name, remaining, fraction } = progressOf(state);
    const sampling = sample !== null;
    panel.querySelector('strong').textContent = sampling
      ? '预览 · ' + (sampleScene ? taskScenes[sampleScene].name : stages[sample].name) : name;
    panel.querySelector('output').textContent = (renderer.previewCapacity || max) + ' 格';
    panel.querySelector('progress').value = fraction;
    panel.querySelector('small').textContent = sampling ? '当前 ' + max + ' 格 · 预览不计成长'
      : remaining ? '再吃 ' + remaining + ' 份，升至 ' + (max + 1) + ' 格' : '已养成最大肚量';
    panel.querySelector('p').textContent = running.length + ' 个主任务 · ' + children + ' 个子代理';
    quiet.textContent = muted ? '解封达里奥' : '反封 5 分钟';
    quiet.title = '暂停自动吐槽和查岗，不影响任务';
    preview.textContent = sample !== null ? '结束预览' : state.bonus ? '看初始' : '看满级';
    button.classList.toggle('quiet', muted);
  }

  function setPanel(open) {
    panel.hidden = !open;
    renderer.inspectCapacity = open;
    button.setAttribute('aria-expanded', String(open));
  }

  function tryLevel(value, sceneKey = null) {
    if (!state) return;
    if (value !== null && (!Number.isInteger(value) || !stages[value])) return;
    clearTimeout(sampleTimer);
    sample = value;
    sampleScene = sceneKey;
    apply();
    onPreview(sample, sceneKey);
    if (sample === null) return;
    notify(sceneKey ? '骚话试播 · ' + taskScenes[sceneKey].name
      : '体型预览 · ' + stages[sample].name + ' · ' + renderer.previewCapacity + ' 格');
    sampleTimer = setTimeout(() => tryLevel(null), 8000);
  }

  button.onclick = () => {
    if (!state) return;
    setPanel(panel.hidden);
  };
  quiet.onclick = async () => {
    quiet.disabled = true;
    try {
      const enabled = state.quietUntil <= Date.now();
      if (sample !== null) tryLevel(null);
      onChange(await invoke('set_pet_quiet', { enabled }));
      setPanel(false);
      notify(enabled ? '反封成功 · 达里奥禁言 5 分钟' : '申诉通过 · 已解除禁言');
    } catch (err) {
      notify(String(err));
    } finally {
      quiet.disabled = false;
    }
  };
  preview.onclick = () => tryLevel(sample !== null ? null : state.bonus ? 0 : stages.length - 1);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      setPanel(false);
      if (sample !== null) tryLevel(null);
    }
  });
  document.addEventListener('pointerdown', e => {
    if (!panel.hidden && !button.contains(e.target) && !panel.contains(e.target)) setPanel(false);
  });

  return {
    get scene() { return scene; },
    get voiceLevel() { return sample ?? state?.bonus ?? 0; },
    sync(next) { state = next; button.disabled = false; apply(); },
    settings(next) {
      settings = next;
      document.getElementById('play-overload').hidden = settings.overloadBlowout === false;
      panel.querySelector('[data-feed="feast"]').hidden = settings.overloadBlowout === false;
      apply();
    },
    queues(next) {
      queues = next;
      if (sample !== null) tryLevel(null);
      else update();
    },
    preview: tryLevel,
    previewScene(key) {
      // 先选体型，再点同一个场景，能听到这档肚量自己的反应。
      if (typeof key === 'string' && Object.hasOwn(taskScenes, key)) tryLevel(sample ?? state?.bonus, key);
    },
    holdPreview(duration) {
      if (sample === null) return;
      clearTimeout(sampleTimer);
      sampleTimer = duration ? setTimeout(() => tryLevel(null), duration) : null;
    },
    // 等实际演完再放开体型。手按 RESET、被打断等情况不必猜总时长。
    releasePreview() {
      if (sample !== null && sampleTimer === null) tryLevel(null);
    },
    close() { setPanel(false); },
    addHitRects(rects, dockPos) {
      if (panel.hidden || !dockPos) return;
      // 在「肚量」正上方打开，鼠标可以直接上移，也避开屏幕右沿和完成胶囊。
      const anchor = button.getBoundingClientRect();
      const x = Math.max(8, Math.min(window.innerWidth - panel.offsetWidth - 8,
        anchor.left + (anchor.width - panel.offsetWidth) / 2));
      const y = Math.max(8, dockPos.topY - panel.offsetHeight - 5);
      panel.style.left = Math.round(x) + 'px';
      panel.style.top = Math.round(y) + 'px';
      rects.push({x, y, w: panel.offsetWidth, h: panel.offsetHeight + 8});
    },
  };
}
