// One set of artwork levels is shared by the projector, phones and local previews.
export const EGG_LEVELS = Object.freeze([
  {label: '原貌登场', caption: '一颗颗喜欢，全部接住。'},
  {label: '初见蛋花', caption: '快乐开花，鸡蛋雨来啦！'},
  {label: '蛋花满身', caption: '全场热爱，正在沸腾。'},
  {label: '全场蛋王', caption: '今晚，你是鸡蛋宇宙的中心！'},
  {label: '蛋雨倾盆', caption: '热爱加码，快乐快要藏不住啦！'},
  {label: '蛋幕封神', caption: '这一场热爱，已经把你包围！'},
]);
export const DEFAULT_EGG_THRESHOLDS = Object.freeze([10, 30, 60, 80, 100]);

export function eggThresholds(values) {
  if (!Array.isArray(values) || !values.length || values.length > 8 || values.some((n, i) =>
    !Number.isSafeInteger(n) || n < 1 || n > 1000000 || (i > 0 && n <= values[i - 1]))) return [...DEFAULT_EGG_THRESHOLDS];
  return [...values];
}

function levelThresholds(values, levelCount) {
  const thresholds = eggThresholds(values);
  // Old four-image actors keep their 10/30/60 transitions even in a new show.
  return levelCount === 4 && thresholds.length === DEFAULT_EGG_THRESHOLDS.length &&
    thresholds.every((value, index) => value === DEFAULT_EGG_THRESHOLDS[index]) ? thresholds.slice(0, 3) : thresholds;
}

export function eggLevel(count, values, levelCount = EGG_LEVELS.length) {
  const finalLevel = levelCount === 4 ? 3 : EGG_LEVELS.length - 1;
  const thresholds = levelThresholds(values, levelCount);
  const total = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 0;
  const grade = thresholds.filter(n => total >= n).length;
  // With extra thresholds, the first hit is light and the last is heavy.
  // A single threshold has only the original and the final visual state.
  const level = grade === 0 ? 0 : thresholds.length === 1 ? finalLevel :
    1 + Math.round((grade - 1) / (thresholds.length - 1) * (finalLevel - 1));
  return {count: total, grade, level, ...EGG_LEVELS[level]};
}

export function eggRanges(values, levelCount = EGG_LEVELS.length) {
  const thresholds = levelThresholds(values, levelCount), ranges = EGG_LEVELS.slice(0, levelCount === 4 ? 4 : EGG_LEVELS.length).map(() => null);
  [0, ...thresholds].forEach((minimum, grade) => {
    const level = eggLevel(minimum, thresholds, levelCount).level;
    const maximum = grade < thresholds.length ? thresholds[grade] - 1 : null;
    if (!ranges[level]) ranges[level] = {minimum, maximum};
    else ranges[level].maximum = maximum;
  });
  return ranges.map(range => range ? {...range, label: range.maximum === null ? range.minimum + '+ 颗' :
    range.minimum === range.maximum ? range.minimum + ' 颗' : range.minimum + '–' + range.maximum + ' 颗'} :
    {minimum: null, maximum: null, label: '当前梯度不使用'});
}

export function artworkUrl(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value, location.origin);
    return url.origin === location.origin && /^https?:$/.test(url.protocol) ? url.href : '';
  } catch { return ''; }
}

export function hasEggArtwork(actor) {
  return Array.isArray(actor?.eggVariants) && [4, EGG_LEVELS.length].includes(actor.eggVariants.length) && actor.eggVariants.every(url => artworkUrl(url));
}

export function eggArtworkCount(actor) {
  return hasEggArtwork(actor) ? actor.eggVariants.length : EGG_LEVELS.length;
}

const images = new WeakMap();
export function applyEggArtwork(image, actor = {}, level = 0) {
  if (!image) return;
  const selected = Math.min(eggArtworkCount(actor) - 1, Math.max(0, Math.floor(Number(level) || 0)));
  const variant = hasEggArtwork(actor) ? artworkUrl(actor.eggVariants[selected]) : '';
  const sources = [...new Set([variant, artworkUrl(actor.posterUrl), artworkUrl('/assets/mascot-sign.jpg')].filter(Boolean))];
  const key = sources.join('|');
  image.alt = (actor.name || '导师') + ' · ' + EGG_LEVELS[selected].label;
  if (images.get(image)?.key === key) return;
  if (!images.has(image)) image.addEventListener('error', () => {
    const state = images.get(image);
    if (!state || state.index + 1 >= state.sources.length) return;
    image.src = state.sources[++state.index];
    image.dataset.artwork = 'fallback';
  });
  images.set(image, {key, sources, index: 0});
  image.dataset.artwork = variant ? 'variant' : 'poster';
  image.src = sources[0];
}
