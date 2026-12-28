import { emitTo } from '@tauri-apps/api/event';
import { awards, awardStage, awardSteps, capacity, progressOf, stages } from './growth.js';
import { taskScenes } from './taskScenes.js';
import { dragonPlays } from './dragonQuips.js';

export function createGrowthPanel(showStatus) {
  const sampleBar = document.getElementById('growth-stages');
  const scenes = document.getElementById('quip-scenes');
  const collection = document.getElementById('awards');
  const overload = document.getElementById('play-overload');
  const replay = event => () => emitTo('pet', event).catch(err => showStatus(String(err), true));
  overload.onclick = replay('pet-overload-preview');
  document.getElementById('play-roll-call').onclick = replay('pet-roll-call');
  document.getElementById('play-reset').onclick = replay('pet-reset-preview');
  const previewFeed = payload => emitTo('pet', 'pet-feed-preview', payload).catch(err => showStatus(String(err), true));
  document.querySelectorAll('[data-feed]').forEach(button => {
    button.onclick = () => previewFeed(button.dataset.feed);
  });
  const plays = document.getElementById('dragon-play');
  const playOptions = Object.entries(dragonPlays).map(([key, play]) => new Option(play.name, key));
  document.getElementById('play-dragon').onclick = () => previewFeed({ play: plays.value });
  // 点播后键盘焦点仍在控制中心。只把养成页的 Esc 转给桌宠，不打断实际送单。
  const cancelPreview = replay('pet-cancel-preview');
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.repeat && !event.isComposing && document.querySelector('#panel-growth.active')) {
      cancelPreview();
    }
  });
  const buttons = stages.map((stage, i) => {
    const button = document.createElement('button');
    button.innerHTML = '<img alt="" loading="lazy" /><b></b><small></small>';
    button.querySelector('img').src = '/growth/shape-' + i + '.png';
    button.title = stage.name + ' · 在桌宠预览 8 秒';
    button.onclick = () => emitTo('pet', 'pet-growth-preview', i).catch(err => showStatus(String(err), true));
    sampleBar.append(button);
    return button;
  });

  for (const [key, { name, detail }] of Object.entries(taskScenes)) {
    const button = document.createElement('button');
    button.className = 'btn btn-sm';
    button.textContent = '▶ ' + name;
    button.title = detail;
    button.onclick = () => emitTo('pet', 'pet-scene-preview', key).catch(err => showStatus(String(err), true));
    scenes.append(button);
  }

  const cards = awards.map(award => {
    const card = document.createElement('article');
    card.style.setProperty('--award', award.color);
    card.innerHTML = '<div class="souvenir" aria-hidden="true"></div><div><strong></strong><small></small><p></p></div>';
    card.querySelector('strong').textContent = award.name;
    collection.append(card);
    return card;
  });

  return (state, settings) => {
    const { food, remaining, fraction, name } = progressOf(state);
    const { max, threshold } = capacity(settings, state.bonus);
    document.getElementById('tab-max').textContent = max + ' 格';
    document.getElementById('growth-title').textContent = name;
    overload.hidden = settings?.overloadBlowout === false;
    document.querySelector('[data-feed="feast"]').hidden = overload.hidden;
    // 原生 macOS 菜单不一定会隐藏带 hidden 的 option，关闭过载时移出对应剧本。
    for (const option of playOptions) {
      if (overload.hidden && dragonPlays[option.value].story.overload) option.remove();
      else if (!option.parentNode) plays.add(option);
    }
    document.getElementById('growth-stats').textContent = '完成 ' + state.tasks + ' 单，协作加餐 ' + state.teams + ' 份';
    document.getElementById('growth-limit').textContent = '肚量 ' + max + ' 格' + (settings?.overloadBlowout === false ? ' · 过载关闭' : ' · ' + threshold + ' 单过载');
    document.getElementById('growth-next').textContent = remaining
      ? '已消化 ' + food + ' 份，再吃 ' + remaining + ' 份长到 ' + (max + 1) + ' 格' : '已消化 ' + food + ' 份，肚量已满级';
    document.getElementById('growth-fill').style.width = fraction * 100 + '%';
    buttons.forEach((button, i) => {
      const label = stages[i].name + ' · ' + capacity(settings, i).max + ' 格';
      button.setAttribute('aria-current', String(i === state.bonus));
      button.setAttribute('aria-label', '预览 ' + label);
      button.querySelector('b').textContent = label;
      button.querySelector('small').textContent = i === state.bonus ? '当前体型'
        : i < state.bonus ? '已解锁' : '累计 ' + state.milestones[i] + ' 份';
    });
    cards.forEach((card, i) => {
      const award = awards[i];
      const count = state[award.key];
      const stage = awardStage(count);
      const index = Math.max(0, stage - 1);
      const position = index === 2 ? i : [3, 0, 2, 1][i];
      card.querySelector('.souvenir').className = 'souvenir ' + ['prop', 'hat', 'belt'][index] + ' cell-' + position;
      card.classList.toggle('earned', stage > 0);
      card.querySelector('small').textContent = stage === awardSteps.length ? '已集齐' : count + ' / ' + awardSteps[stage];
      card.querySelector('p').textContent = stage ? award.lines[stage - 1] : award.action;
      card.title = award.action + ' · 累计 ' + count + ' 次';
    });
    document.getElementById('award-count').textContent =
      awards.reduce((sum, a) => sum + awardStage(state[a.key]), 0) + ' / ' + awards.length * awardSteps.length;
  };
}
