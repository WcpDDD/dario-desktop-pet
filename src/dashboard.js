import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

const pluginGrid = document.getElementById('plugin-grid');
const lblHookBin = document.getElementById('lbl-hook-bin');
const lblPort = document.getElementById('lbl-port');
const lblHotkey = document.getElementById('lbl-hotkey');
const howtoHk = document.getElementById('howto-hk');
const cliSnippet = document.getElementById('cli-snippet');
const dashToast = document.getElementById('dash-toast');
const axBanner = document.getElementById('ax-banner');
const newPluginCard = document.getElementById('new-plugin-card');

async function refreshAxPermission() {
  const trusted = await invoke('check_accessibility_permission').catch(() => true);
  axBanner.classList.toggle('hidden', !!trusted);
  return trusted;
}

const tabQCounts = document.getElementById('tab-q-counts');
const qRunCount = document.getElementById('q-run-count');
const qDoneCount = document.getElementById('q-done-count');
const qBellyState = document.getElementById('q-belly-state');
const qRunList = document.getElementById('q-run-list');
const qDoneList = document.getElementById('q-done-list');

const inpHotkey = document.getElementById('inp-hotkey');
const selPopOrder = document.getElementById('sel-pop-order');
const selTaskFlowMode = document.getElementById('sel-task-flow-mode');
const rngScale = document.getElementById('rng-scale');
const lblScale = document.getElementById('lbl-scale');
const chkClickThrough = document.getElementById('chk-click-through');
const chkSfx = document.getElementById('chk-sfx');
const chkQuips = document.getElementById('chk-quips');
const rngWatermelonMax = document.getElementById('rng-watermelon-max');
const lblWatermelonMax = document.getElementById('lbl-watermelon-max');
const chkOverloadBlowout = document.getElementById('chk-overload-blowout');
const rngOverloadThreshold = document.getElementById('rng-overload-threshold');
const lblOverloadThreshold = document.getElementById('lbl-overload-threshold');
const rngOverloadCooldown = document.getElementById('rng-overload-cooldown');
const lblOverloadCooldown = document.getElementById('lbl-overload-cooldown');
const chkBandaidEnabled = document.getElementById('chk-bandaid-enabled');
const skinGrid = document.getElementById('skin-grid');
const tabSkinCount = document.getElementById('tab-skin-count');
const saveMsg = document.getElementById('save-msg');

let currentSettings = null;
let currentSkins = [];
let currentSnapshot = { running: [], completed: [] };
let toastTimer = null;

function showStatus(msg, isError = false) {
  dashToast.textContent = msg;
  dashToast.classList.toggle('error', isError);
  dashToast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dashToast.classList.add('hidden'), 3200);
}

const END_REASON_LABELS = {
  interrupt: '已中断',
  rate_limit: '触发限额',
  account_hold: '账号暂停',
  failure: '请求失败',
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent);

function prettyHotkey(hk) {
  const raw = hk || 'CommandOrControl+Shift+J';
  if (isMac) {
    return raw
      .replace('CommandOrControl', '⌘')
      .replace('Shift', '⇧')
      .replace('Alt', '⌥')
      .replace(/\+/g, '');
  }
  return raw.replace('CommandOrControl', 'Ctrl');
}

async function refreshPlugins() {
  const [plugins, binPath] = await Promise.all([
    invoke('list_agent_plugins'),
    invoke('get_hook_bin_path'),
  ]);
  lblHookBin.textContent = binPath;
  cliSnippet.textContent = `# 任务开始（飞入嘴巴 → 存入西瓜肚）\n${binPath} --agent custom --event start --session s1 --title "构建测试"\n\n# 任务完成（Claude Logo 张开吐出 → 进入已完成队列）\n${binPath} --agent custom --event end --session s1`;

  pluginGrid.innerHTML = '';
  for (const p of plugins) {
    const card = document.createElement('div');
    card.className = `plugin-card ${p.installed ? 'installed' : ''}`;
    card.innerHTML = `
      <div class="plugin-head">
        <div class="plugin-title">
          <span>${p.visual.emoji}</span>
          <span>${p.name}</span>
          ${p.supportsSubagent ? '<span class="tag subagent" title="支持检测子代理（Sub-Agent）">🧩 子代理</span>' : ''}
          ${p.source === 'custom' ? '<span class="tag detected">自定义</span>' : ''}
        </div>
        <div>
          ${
            p.installed
              ? '<span class="tag ok">✓ 已安装</span>'
              : p.needsUpdate
                ? '<span class="tag update">⬆ 可更新 Hook</span>'
                : p.detected
                  ? '<span class="tag detected">本机已检测到</span>'
                  : '<span class="tag muted">未检测到（仍可手动装）</span>'
          }
        </div>
      </div>
      <p class="plugin-desc">${p.description}</p>
      <div class="plugin-path">配置：<code>${p.configPath}</code></div>
      <div class="plugin-feeder-row">
        <label class="feeder-label">🎭 投喂角色</label>
        <select class="feeder-select" data-feeder-select="${p.id}">
          <option value="none" ${p.feederPreset === 'none' ? 'selected' : ''}>默认飞入</option>
          <option value="dafeiyu" ${p.feederPreset === 'dafeiyu' ? 'selected' : ''}>🐟 大肥鱼</option>
          <option value="dafeilong" ${p.feederPreset === 'dafeilong' ? 'selected' : ''}>🐉 大肥龙</option>
          <option value="button-dragon" ${p.feederPreset === 'button-dragon' ? 'selected' : ''}>🔴 按钮龙</option>
          ${p.hasCustomFeeder ? `<option value="custom" ${p.feederPreset === 'custom' ? 'selected' : ''}>🎨 自定义角色</option>` : ''}
        </select>
        ${p.feederPreset && p.feederPreset !== 'none' ? `<button class="btn btn-sm" data-test-feeder="${p.id}" title="在桌宠上试播一次该 Agent 的投喂对齐效果">▶ 试播</button>` : ''}
      </div>
      <div class="plugin-actions">
        ${
          p.installed
            ? `<button class="btn btn-sm btn-danger" data-uninstall="${p.id}">卸载 Hook</button>`
            : `<button class="btn btn-sm btn-accent" data-install="${p.id}">${p.needsUpdate ? '更新 Hook' : '手动安装 Hook'}</button>`
        }
        ${p.needsUpdate ? `<button class="btn btn-sm btn-danger" data-uninstall="${p.id}">卸载</button>` : ''}
        <button class="btn btn-sm" data-inspect="${p.id}">📋 配置 / 片段</button>
        <button class="btn btn-sm" data-reveal="${p.id}" title="${isMac ? '在 Finder 中打开配置文件所在位置' : '在资源管理器中打开配置文件所在位置'}">📂 目录</button>
        <button class="btn btn-sm" data-test="${p.id}">⚡ 测试</button>
        ${p.source === 'custom' ? `<button class="btn btn-sm btn-danger" data-del-custom="${p.id}">删插件</button>` : ''}
      </div>
      <div class="plugin-drawer hidden" data-drawer="${p.id}"></div>
    `;

    card.querySelector('[data-install]')?.addEventListener('click', async () => {
      try {
        const msg = await invoke('install_agent_plugin', { pluginId: p.id });
        showStatus(`✓ ${msg}`);
        await refreshPlugins();
      } catch (err) {
        showStatus(`安装失败：${err}`, true);
      }
    });

    card.querySelector('[data-uninstall]')?.addEventListener('click', async () => {
      try {
        const msg = await invoke('uninstall_agent_plugin', { pluginId: p.id });
        showStatus(`✓ ${msg}`);
        await refreshPlugins();
      } catch (err) {
        showStatus(`卸载失败：${err}`, true);
      }
    });

    card.querySelector('[data-reveal]')?.addEventListener('click', () => {
      invoke('reveal_plugin_config', { pluginId: p.id }).catch((e) => showStatus(String(e), true));
    });

    card.querySelector('[data-feeder-select]')?.addEventListener('change', async (ev) => {
      const preset = ev.target.value;
      try {
        await invoke('set_agent_feeder_override', { agentId: p.id, feederPreset: preset });
        const presetNames = {
          none: '默认飞入',
          dafeiyu: '大肥鱼',
          dafeilong: '大肥龙',
          'button-dragon': '按钮龙',
          custom: '自定义角色',
        };
        showStatus(`✓ 已将 ${p.name} 的投喂角色切换为 ${presetNames[preset] || preset}`);
        await refreshPlugins();
      } catch (err) {
        showStatus(`切换投喂角色失败：${err}`, true);
      }
    });

    card.querySelector('[data-test-feeder]')?.addEventListener('click', async () => {
      try {
        await invoke('trigger_agent_feeder_test', { agentId: p.id });
        showStatus(`🎭 正在桌面试播 ${p.name} 的投喂对齐演出！`);
      } catch (err) {
        showStatus(`试播失败：${err}`, true);
      }
    });

    card.querySelector('[data-inspect]')?.addEventListener('click', async () => {
      const drawer = card.querySelector(`[data-drawer="${p.id}"]`);
      if (!drawer.classList.contains('hidden')) {
        drawer.classList.add('hidden');
        return;
      }
      try {
        const [liveCfg, snippet] = await Promise.all([
          invoke('read_plugin_config', { pluginId: p.id }),
          invoke('get_plugin_manual_snippet', { pluginId: p.id }),
        ]);
        drawer.innerHTML = `
          <div class="drawer-label">
            <span>手动配置片段（可复制手动粘贴）</span>
            <button class="btn btn-sm" data-copy-snippet>复制片段</button>
          </div>
          <pre class="code-snippet" style="max-height:130px;overflow:auto;"></pre>
          <div class="drawer-label"><span>当前配置文件实际内容</span></div>
          <pre class="code-snippet" style="max-height:130px;overflow:auto;"></pre>
        `;
        const pres = drawer.querySelectorAll('pre');
        pres[0].textContent = snippet;
        pres[1].textContent = liveCfg;
        drawer.querySelector('[data-copy-snippet]').addEventListener('click', async () => {
          await navigator.clipboard.writeText(snippet);
          showStatus(`✓ 已复制 ${p.name} 手动 Hook 配置片段`);
        });
        drawer.classList.remove('hidden');
      } catch (err) {
        showStatus(`读取配置失败：${err}`, true);
      }
    });

    card.querySelector('[data-del-custom]')?.addEventListener('click', async () => {
      try {
        const msg = await invoke('delete_custom_plugin', { pluginId: p.id });
        showStatus(`✓ ${msg}`);
        await refreshPlugins();
      } catch (err) {
        showStatus(`删除失败：${err}`, true);
      }
    });

    card.querySelector('[data-test]').addEventListener('click', async () => {
      const sid = `test_${Math.random().toString(36).slice(2, 6)}`;
      showStatus(`⚡ 已发送 ${p.name} 开始事件，1.8 秒后自动完成`);
      await invoke('simulate_hook_event', {
        agent: p.id,
        event: 'start',
        title: `${p.name} 联调测试`,
        sessionId: sid,
      });
      setTimeout(() => {
        invoke('simulate_hook_event', {
          agent: p.id,
          event: 'end',
          title: `${p.name} 联调测试`,
          sessionId: sid,
        }).catch(() => {});
      }, 1800);
    });

    pluginGrid.appendChild(card);
  }
}

function childSummary(task) {
  const children = task.children || [];
  if (!children.length) return '';
  const done = children.filter((c) => c.done).length;
  const rest = children.length - done;
  const label = task.completedAt ? '随主任务结束' : '运行中';
  const roles = children.map((c) => `${escapeHtml(c.role)} · ${c.done ? '已完成' : label}`);
  return `<details class="child-list" data-parent="${escapeHtml(task.id)}">
    <summary>子代理 ${done}/${children.length} 完成${rest ? ` · ${rest} 个${label}` : ''}</summary>
    <div>${roles.join('<br>')}</div>
  </details>`;
}

function renderQueues(snapshot) {
  const expanded = new Set(
    [...document.querySelectorAll('.child-list[open]')].map((el) => el.dataset.parent)
  );
  currentSnapshot = snapshot;
  const r = snapshot.running.length;
  const c = snapshot.completed.length;
  const max = currentSettings?.watermelonMax ?? 5;
  tabQCounts.textContent = `${r} / ${c}`;
  qRunCount.textContent = String(r);
  qDoneCount.textContent = String(c);
  qBellyState.textContent =
    r === 0 ? `空腹待命（0/${max}）` : r >= max ? `🍉 西瓜肚最大极限（${r}/${max}）` : `西瓜肚鼓胀中（${r}/${max}）`;

  if (r === 0) {
    qRunList.innerHTML = '<div class="empty">暂无运行中任务</div>';
  } else {
    qRunList.innerHTML = '';
    for (const t of snapshot.running) {
      const row = document.createElement('div');
      row.className = 'q-row';
      row.style.setProperty('--c', t.visual.hex);
      row.innerHTML = `
        <div class="q-row-info">
          <div class="q-row-title">${t.visual.emoji} ${escapeHtml(t.visual.name)} · ${escapeHtml(t.title)}</div>
          <div class="q-row-sub">#${escapeHtml(t.sessionId)} ${t.cwd ? '· ' + escapeHtml(t.cwd) : ''}</div>
          ${childSummary(t)}
        </div>
        <div class="row">
          <button class="btn btn-sm btn-green" data-finish="${t.id}">完成</button>
          <button class="btn btn-sm btn-danger" data-del="${t.id}">×</button>
        </div>
      `;
      row.querySelector('[data-finish]').addEventListener('click', () => {
        invoke('simulate_hook_event', {
          agent: t.agent,
          event: 'end',
          title: t.title,
          sessionId: t.sessionId,
        });
      });
      row.querySelector('[data-del]').addEventListener('click', () => {
        invoke('remove_task', { taskId: t.id });
      });
      qRunList.appendChild(row);
    }
  }

  if (c === 0) {
    qDoneList.innerHTML = '<div class="empty">暂无已完成任务</div>';
  } else {
    qDoneList.innerHTML = '';
    snapshot.completed.forEach((t, idx) => {
      const row = document.createElement('div');
      row.className = 'q-row';
      const reason = END_REASON_LABELS[t.endReason];
      row.style.setProperty('--c', reason ? '#f59e0b' : '#10b981');
      row.innerHTML = `
        <div class="q-row-info">
          <div class="q-row-title">${t.visual.emoji} ${escapeHtml(t.visual.name)} · ${escapeHtml(t.title)}</div>
          <div class="q-row-sub">${reason ? `<span class="reason-tag">${escapeHtml(reason)}</span> · ` : ''}${idx === 0 ? '队首优先弹出 · ' : ''}#${escapeHtml(t.sessionId)}</div>
          ${childSummary(t)}
        </div>
        <button class="btn btn-sm btn-pop" data-pop="${t.id}">⚡ 弹出跳转</button>
      `;
      row.querySelector('[data-pop]').addEventListener('click', () => {
        invoke('pop_completed_task', { taskId: t.id });
      });
      qDoneList.appendChild(row);
    });
  }

  for (const detail of document.querySelectorAll('.child-list')) {
    detail.open = expanded.has(detail.dataset.parent);
  }
}

function syncSettingsUI(s) {
  currentSettings = s;
  lblPort.textContent = String(s.port);
  const hkPretty = prettyHotkey(s.hotkey);
  lblHotkey.textContent = hkPretty;
  if (howtoHk) howtoHk.textContent = hkPretty;
  inpHotkey.value = s.hotkey;
  selPopOrder.value = s.popOrder;
  if (selTaskFlowMode) selTaskFlowMode.value = s.taskFlowMode || 'normal';
  rngScale.value = String(s.petScale);
  lblScale.textContent = `${Math.round(s.petScale * 100)}%`;
  chkClickThrough.checked = s.clickThrough;
  chkSfx.checked = s.sfxEnabled;
  chkQuips.checked = s.quipsEnabled ?? true;
  if (rngWatermelonMax) {
    const wm = s.watermelonMax ?? 5;
    rngWatermelonMax.value = String(wm);
    if (lblWatermelonMax) lblWatermelonMax.textContent = String(wm);
  }
  if (chkOverloadBlowout) chkOverloadBlowout.checked = s.overloadBlowout ?? true;
  if (rngOverloadThreshold) {
    const th = s.overloadThreshold ?? 6;
    rngOverloadThreshold.value = String(th);
    if (lblOverloadThreshold) lblOverloadThreshold.textContent = String(th);
  }
  if (rngOverloadCooldown) {
    const cd = s.overloadCooldownSec ?? 14;
    rngOverloadCooldown.value = String(cd);
    if (lblOverloadCooldown) lblOverloadCooldown.textContent = String(cd);
  }
  if (chkBandaidEnabled) chkBandaidEnabled.checked = s.bandaidEnabled ?? true;
  renderSkins(currentSkins);
}

function getEffectiveSkinId() {
  if (!currentSettings) return 'christmas';
  return currentSettings.activeSkin || (currentSettings.christmasDress === false ? 'default' : 'christmas');
}

function renderSkins(skins) {
  currentSkins = Array.isArray(skins) ? skins : [];
  if (tabSkinCount) tabSkinCount.textContent = String(currentSkins.length);
  if (!skinGrid) return;
  const activeId = getEffectiveSkinId();

  skinGrid.innerHTML = currentSkins
    .map((sk) => {
      const isActive = sk.id === activeId;
      const sourceBadge =
        sk.source === 'custom'
          ? '<span class="badge badge-custom">自定义插件</span>'
          : '<span class="badge badge-builtin">内置皮肤</span>';
      const activeBadge = isActive ? '<span class="badge badge-active">✓ 当前穿戴</span>' : '';
      const features = [
        sk.textureUrl ? 'UV 贴图' : '原版模型',
        sk.hatUrl ? '3D 头饰' : null,
        sk.snow ? '飘雪氛围' : null,
      ]
        .filter(Boolean)
        .join(' · ');

      return `
        <div class="skin-card ${isActive ? 'active' : ''}">
          <div class="skin-card-head">
            <div class="skin-title">${escapeHtml(sk.name)}</div>
            <div class="skin-badges">${activeBadge}${sourceBadge}</div>
          </div>
          <p class="skin-desc">${escapeHtml(sk.description || 'Live2D UV 皮肤插件')}</p>
          <div class="skin-meta">ID: <code>${escapeHtml(sk.id)}</code> · 作者: ${escapeHtml(sk.author || 'DarioPet')} · ${escapeHtml(features)}</div>
          <div class="skin-actions">
            <button class="btn btn-sm ${isActive ? '' : 'btn-accent'}" data-equip-skin="${escapeHtml(sk.id)}" ${isActive ? 'disabled' : ''}>
              ${isActive ? '✓ 穿戴中' : '👗 一键穿戴'}
            </button>
          </div>
        </div>
      `;
    })
    .join('');

  skinGrid.querySelectorAll('[data-equip-skin]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.equipSkin;
      try {
        const saved = await invoke('set_active_skin', { skinId: id });
        syncSettingsUI(saved);
        showStatus(`✓ 已切换皮肤：${id}`);
      } catch (err) {
        showStatus(`切换皮肤失败：${err}`, true);
      }
    });
  });
}

async function refreshSkins() {
  try {
    const skins = await invoke('list_skins');
    renderSkins(skins);
  } catch (err) {
    showStatus(`加载皮肤插件失败：${err}`, true);
  }
}

// Tabs
document.querySelectorAll('.dtab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.dtab').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`panel-${btn.dataset.tab}`).classList.add('active');
  });
});

// 顶栏全局快捷控制
document.getElementById('btn-open-ax').addEventListener('click', () => {
  invoke('open_accessibility_settings');
  showStatus('请在「隐私与安全性 → 辅助功能」中勾选 DarioPet，然后点「重新检测」');
});
document.getElementById('btn-recheck-ax').addEventListener('click', async () => {
  const ok = await refreshAxPermission();
  showStatus(ok ? '✓ 辅助功能已授权！Antigravity 精准切会话已就绪' : '尚未检测到授权，请确认已勾选 DarioPet（如刚勾选请重启一下桌宠）', !ok);
});
document.getElementById('btn-pop-now').addEventListener('click', () => invoke('pop_completed_task', { taskId: null }));
document.getElementById('btn-say-quip').addEventListener('click', () => invoke('trigger_quip', { category: 'idle' }));
document.getElementById('btn-reset-pos').addEventListener('click', () => {
  invoke('reset_pet_position');
  showStatus('✓ 已把达里奥重置回主屏右下角');
});
document.getElementById('btn-toggle-pet').addEventListener('click', () => invoke('toggle_pet_visibility'));
document.getElementById('btn-quit-app').addEventListener('click', () => invoke('quit_app'));
document.getElementById('btn-run-tour')?.addEventListener('click', () => {
  invoke('run_pet_tour');
  showStatus('🎬 演示已开始：看达里奥吃下任务吐出后，按下快捷键试试弹出！');
});
document.getElementById('btn-show-guide')?.addEventListener('click', () => {
  invoke('show_pet_guide');
  showStatus('✓ 已在达里奥桌宠上方弹出 3 秒上手说明卡');
});
document.getElementById('btn-preview-rollcall')?.addEventListener('click', () => {
  invoke('trigger_rollcall_preview', { mode: 'rollcall' });
  showStatus('👮 已在桌宠触发「风控子代理点名」试播！');
});

// 批量 Hook 控制
document.getElementById('btn-open-agents-dir')?.addEventListener('click', async () => {
  const dir = await invoke('open_agents_dir').catch(() => '~/.dario-pet/agents');
  showStatus(`📂 已打开 Agent 扩展目录：${dir}`);
});
document.getElementById('btn-refresh-plugins').addEventListener('click', async () => {
  await refreshPlugins();
  showStatus('✓ 已重新扫描本机 Agent');
});
document.getElementById('btn-install-detected').addEventListener('click', async () => {
  const res = await invoke('install_all_detected_plugins', { includeUndetected: false });
  showStatus(`✓ 已为 ${res.length} 个已检测/待更新的 Agent 安装或升级 Hook`);
  await refreshPlugins();
});
document.getElementById('btn-install-all').addEventListener('click', async () => {
  const res = await invoke('install_all_detected_plugins', { includeUndetected: true });
  showStatus(`✓ 已为全部 ${res.length} 个 Agent 安装 Hook`);
  await refreshPlugins();
});
document.getElementById('btn-uninstall-all').addEventListener('click', async () => {
  const res = await invoke('uninstall_all_plugins');
  showStatus(`✓ 已卸载 ${res.length} 个 Agent Hook`);
  await refreshPlugins();
});

// 新建自定义插件表单
document.getElementById('btn-toggle-new-plugin').addEventListener('click', () => {
  newPluginCard.classList.toggle('hidden');
});
document.getElementById('btn-cancel-new-plugin').addEventListener('click', () => {
  newPluginCard.classList.add('hidden');
});
document.getElementById('btn-save-new-plugin').addEventListener('click', async () => {
  const manifest = {
    id: document.getElementById('np-id').value.trim(),
    name: document.getElementById('np-name').value.trim() || document.getElementById('np-id').value.trim(),
    description: '用户自定义声明式 Agent Hook 插件',
    configRelativePath: document.getElementById('np-path').value.trim(),
    format: document.getElementById('np-format').value,
    startEvent: document.getElementById('np-start').value.trim() || 'start',
    endEvent: document.getElementById('np-end').value.trim() || 'stop',
    jsonAck: document.getElementById('np-json-ack').checked,
    detectApps: [],
  };
  if (!manifest.id || !manifest.configRelativePath) {
    showStatus('请填写插件 ID 和配置文件路径', true);
    return;
  }
  try {
    const msg = await invoke('create_custom_plugin', { manifest });
    newPluginCard.classList.add('hidden');
    showStatus(`✓ ${msg}`);
    await refreshPlugins();
  } catch (err) {
    showStatus(`创建失败：${err}`, true);
  }
});

// 队列模拟控制
const sampleAgents = ['antigravity', 'claude-code', 'cursor', 'codex', 'windsurf'];
let simSeq = 1;
document.getElementById('btn-sim-start').addEventListener('click', () => {
  const agent = sampleAgents[simSeq % sampleAgents.length];
  invoke('simulate_hook_event', {
    agent,
    event: 'start',
    title: `模拟任务 #${simSeq++}`,
    sessionId: null,
  });
});
document.getElementById('btn-sim-end').addEventListener('click', () => {
  const first = currentSnapshot.running[0];
  if (!first) return;
  invoke('simulate_hook_event', {
    agent: first.agent,
    event: 'end',
    title: first.title,
    sessionId: first.sessionId,
  });
});
document.getElementById('btn-sim-subagent')?.addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const sessionId = `sub_demo_${Date.now()}_${simSeq++}`;
  const send = (ev, childId, title) =>
    invoke('simulate_hook_event', {
      agent: 'cursor',
      event: ev,
      sessionId,
      childId,
      title,
    });
  const pause = () => new Promise((resolve) => setTimeout(resolve, 1600));
  button.disabled = true;
  try {
    await send('start', null, '子代理协作演示 · Cursor');
    await send('childstart', 'explore', 'explore');
    await send('childstart', 'review', '代码审查');
    await pause();
    await send('childend', 'explore', 'explore');
    await pause();
    const last = await send('childend', 'review', '代码审查');
    if (last.kind === 'updated') {
      await send('end', null, '子代理协作演示 · Cursor');
    }
  } catch (err) {
    showStatus(String(err), true);
  } finally {
    button.disabled = false;
  }
});
document.getElementById('btn-sim-5').addEventListener('click', () => {
  sampleAgents.forEach((ag, i) => {
    setTimeout(() => {
      invoke('simulate_hook_event', {
        agent: ag,
        event: 'start',
        title: `并发任务 #${simSeq++}`,
        sessionId: null,
      });
    }, i * 240);
  });
});
document.getElementById('btn-clear-q').addEventListener('click', () => invoke('clear_queues'));

// 设置保存
document.querySelectorAll('[data-preset-hk]').forEach((b) => {
  b.textContent = prettyHotkey(b.dataset.presetHk);
  b.addEventListener('click', () => {
    inpHotkey.value = b.dataset.presetHk;
  });
});
rngScale.addEventListener('input', () => {
  lblScale.textContent = `${Math.round(parseFloat(rngScale.value) * 100)}%`;
});
rngWatermelonMax?.addEventListener('input', () => {
  const wm = parseInt(rngWatermelonMax.value, 10);
  if (lblWatermelonMax) lblWatermelonMax.textContent = String(wm);
  // 自动保证炸肛阈值不低于西瓜肚极限
  if (rngOverloadThreshold && parseInt(rngOverloadThreshold.value, 10) < wm) {
    rngOverloadThreshold.value = String(wm);
    if (lblOverloadThreshold) lblOverloadThreshold.textContent = String(wm);
  }
});
rngOverloadThreshold?.addEventListener('input', () => {
  if (lblOverloadThreshold) lblOverloadThreshold.textContent = rngOverloadThreshold.value;
});
rngOverloadCooldown?.addEventListener('input', () => {
  if (lblOverloadCooldown) lblOverloadCooldown.textContent = rngOverloadCooldown.value;
});

document.getElementById('btn-open-skins-dir')?.addEventListener('click', async () => {
  const dir = await invoke('open_skins_dir').catch(() => '~/.dario-pet/skins');
  showStatus(`📂 已打开皮肤插件目录：${dir}`);
});
document.getElementById('btn-refresh-skins')?.addEventListener('click', async () => {
  await refreshSkins();
  showStatus('✓ 已重新扫描内置与自定义皮肤插件');
});

document.getElementById('btn-test-dsh')?.addEventListener('click', async () => {
  await invoke('trigger_dsh_feed_test').catch(() => {});
  showStatus('🐟 大肥鱼女仆正双膝跪滑过去往达里奥嘴里硬塞任务，快看桌面！');
});

document.getElementById('btn-test-overload')?.addEventListener('click', async () => {
  // 先保存当前滑块阈值，再触发精确数量的过载炸肛测试！
  if (currentSettings) {
    const wm = rngWatermelonMax ? parseInt(rngWatermelonMax.value, 10) : 5;
    const th = rngOverloadThreshold ? parseInt(rngOverloadThreshold.value, 10) : 6;
    const cd = rngOverloadCooldown ? parseInt(rngOverloadCooldown.value, 10) : 14;
    const next = {
      ...currentSettings,
      watermelonMax: wm,
      overloadBlowout: true,
      overloadThreshold: Math.max(wm, th),
      overloadCooldownSec: cd,
      bandaidEnabled: chkBandaidEnabled ? chkBandaidEnabled.checked : true,
    };
    const saved = await invoke('update_settings', { next }).catch(() => null);
    if (saved) syncSettingsUI(saved);
  }
  const n = await invoke('trigger_overload_test').catch(() => 6);
  showStatus(`💥 正在连续喂入 ${n} 个并发任务，快看桌面上的达里奥！`);
});

document.getElementById('btn-save-settings').addEventListener('click', async () => {
  if (!currentSettings) return;
  const wm = rngWatermelonMax ? parseInt(rngWatermelonMax.value, 10) : 5;
  const th = rngOverloadThreshold ? parseInt(rngOverloadThreshold.value, 10) : 6;
  const cd = rngOverloadCooldown ? parseInt(rngOverloadCooldown.value, 10) : 14;
  const next = {
    ...currentSettings,
    hotkey: inpHotkey.value.trim() || 'CommandOrControl+Shift+J',
    popOrder: selPopOrder.value,
    taskFlowMode: selTaskFlowMode ? selTaskFlowMode.value : (currentSettings.taskFlowMode || 'normal'),
    petScale: parseFloat(rngScale.value),
    clickThrough: chkClickThrough.checked,
    sfxEnabled: chkSfx.checked,
    quipsEnabled: chkQuips.checked,
    watermelonMax: wm,
    overloadBlowout: chkOverloadBlowout ? chkOverloadBlowout.checked : true,
    overloadThreshold: Math.max(wm, th),
    overloadCooldownSec: cd,
    bandaidEnabled: chkBandaidEnabled ? chkBandaidEnabled.checked : true,
  };
  try {
    const saved = await invoke('update_settings', { next });
    syncSettingsUI(saved);
    saveMsg.textContent = '✓ 已保存并生效';
    showStatus('✓ 全部阈值与设置已保存并立即生效');
    setTimeout(() => (saveMsg.textContent = ''), 2000);
  } catch (err) {
    saveMsg.textContent = `保存失败：${err}`;
    showStatus(`保存失败：${err}`, true);
  }
});

async function init() {
  const [snap, settings] = await Promise.all([
    invoke('get_state'),
    invoke('get_settings'),
  ]);
  syncSettingsUI(settings);
  renderQueues(snap);
  await Promise.all([refreshPlugins(), refreshSkins(), refreshAxPermission()]);

  await listen('pet-queue-event', (ev) => {
    if (ev.payload?.snapshot) renderQueues(ev.payload.snapshot);
  });
  await listen('pet-settings-changed', (ev) => {
    if (ev.payload) syncSettingsUI(ev.payload);
  });
  await listen('pet-plugins-changed', () => {
    refreshPlugins();
  });
  await listen('pet-skins-changed', () => {
    refreshSkins();
  });
}

init();
