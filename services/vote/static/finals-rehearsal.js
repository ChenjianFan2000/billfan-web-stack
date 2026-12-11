import {EGG_LEVELS, DEFAULT_EGG_THRESHOLDS, eggLevel, eggRanges, eggThresholds, eggArtworkCount, applyEggArtwork} from './egg-art.js?v=11';

const $ = selector => document.querySelector(selector);
const assetRoot = '/assets/finals-2026/';
const node = (tag, className, value) => {
  const element = document.createElement(tag); element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
};
let actors = [], thresholds = [...DEFAULT_EGG_THRESHOLDS], selected = 0, count = 0;

function asset(filename) {
  if (typeof filename !== 'string' || !/^[a-z0-9][a-z0-9-]*\.webp$/.test(filename)) throw new Error('Invalid artwork filename');
  return assetRoot + filename;
}

function render() {
  const actor = actors[selected]; if (!actor) return;
  const levelCount = eggArtworkCount(actor), ranges = eggRanges(thresholds, levelCount);
  const result = eggLevel(count, thresholds, levelCount), range = ranges[result.level];
  const controls = $('#preview-levels'), signature = JSON.stringify(ranges);
  if (controls.dataset.ranges !== signature) {
    controls.dataset.ranges = signature; controls.replaceChildren();
    ranges.forEach((range, index) => {
      if (range.minimum === null) return;
      const button = node('button', '', String(range.minimum)); button.type = 'button'; button.dataset.count = String(range.minimum);
      button.append(node('span', '', EGG_LEVELS[index].label)); controls.append(button);
    });
  }
  $('#preview-actor').value = String(selected);
  $('#preview-name').textContent = actor.name;
  $('#preview-team').textContent = actor.team || '旦口喜剧 · 决赛现场';
  $('#preview-count').textContent = result.count.toLocaleString('zh-CN');
  $('#preview-level-name').textContent = result.label;
  $('#preview-caption').textContent = result.caption;
  $('#preview-range').textContent = '此档对应 ' + range.label + ' · 现场以已公布结果为准';
  $('#preview-stage').dataset.eggLevel = String(result.level);
  applyEggArtwork($('#preview-image'), actor, result.level);
  document.querySelectorAll('#preview-levels button').forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.count) === count)));
  document.querySelectorAll('.roster-card').forEach((button, index) => {
    button.classList.toggle('is-selected', index === selected);
    button.setAttribute('aria-pressed', String(index === selected));
  });
}

$('#preview-actor').addEventListener('change', event => { selected = Number(event.target.value); render(); });
$('#preview-levels').addEventListener('click', event => {
  const button = event.target.closest('button[data-count]');
  if (button) { count = Number(button.dataset.count); render(); }
});

async function load() {
  try {
    // This standalone review never creates a viewer identity or contacts any API.
    const response = await fetch(assetRoot + 'manifest.json', {cache: 'no-cache', credentials: 'omit'});
    if (!response.ok) throw new Error('Manifest unavailable');
    const manifest = await response.json();
    if (!Array.isArray(manifest.actors) || !manifest.actors.length || manifest.actors.length > 200) throw new Error('Invalid lineup');
    actors = manifest.actors.map(actor => {
      if (typeof actor.name !== 'string' || !actor.name.trim() || !Array.isArray(actor.eggVariants) || ![4, EGG_LEVELS.length].includes(actor.eggVariants.length)) throw new Error('Incomplete artwork');
      return {name: actor.name, team: typeof actor.team === 'string' ? actor.team : '', posterUrl: asset(actor.poster), eggVariants: actor.eggVariants.map(asset)};
    });
    thresholds = eggThresholds(manifest.defaultEggThresholds);
    if (typeof manifest.title === 'string') $('#preview-description').textContent = manifest.title + ' · 导师谢幕画面';
    const select = $('#preview-actor'), roster = $('#preview-roster');
    actors.forEach((actor, index) => {
      const option = document.createElement('option'); option.value = String(index); option.textContent = String(index + 1).padStart(2, '0') + ' · ' + actor.name; select.append(option);
      const card = node('button', 'roster-card'); card.type = 'button'; card.setAttribute('aria-label', '预览 ' + actor.name);
      const image = node('img', ''); image.src = actor.posterUrl; image.alt = actor.name + '的原海报'; image.loading = 'lazy'; image.decoding = 'async';
      const label = node('span', 'roster-label'); label.append(node('span', 'roster-number', String(index + 1).padStart(2, '0')), node('strong', '', actor.name));
      card.append(image, label); card.addEventListener('click', () => { selected = index; render(); }); roster.append(card);
    });
    const counts = [...new Set(actors.map(actor => actor.eggVariants.length))].sort();
    $('#preview-roster-summary').textContent = actors.length + ' 位演员 · 每位 ' + counts.join(' / ') + ' 档 · 共 ' + actors.reduce((total, actor) => total + actor.eggVariants.length, 0) + ' 张素材';
    $('#preview-workspace').hidden = false; $('#preview-roster-section').hidden = false; $('#preview-loading').hidden = true;
    render();
  } catch {
    $('#preview-loading').textContent = '暂时无法读取决赛素材，请刷新页面重试。';
    $('#preview-loading').setAttribute('role', 'alert');
  }
}

load();
