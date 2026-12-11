// A poster is not a headshot: crop the selected point from the full image.
// The containing element must be a positioned, clipped square (usually a circle).
const clamp = (value, min, max, fallback) => {
  const number = Number(value);
  return Math.min(max, Math.max(min, Number.isFinite(number) ? number : fallback));
};
const portraits = new WeakMap();

export function portraitGeometry(width, height, face = {}) {
  const ratio = width > 0 && height > 0 ? width / height : 2 / 3;
  const scale = clamp(face.scale ?? 1.5, 1, 8, 1.5);
  const x = clamp(face.x ?? 50, 0, 100, 50);
  const y = clamp(face.y ?? 28, 0, 100, 28);
  const renderedWidth = Math.max(1, ratio) * scale * 100;
  const renderedHeight = Math.max(1, 1 / ratio) * scale * 100;
  return {
    width: renderedWidth,
    height: renderedHeight,
    left: Math.max(100 - renderedWidth, Math.min(0, 50 - renderedWidth * x / 100)),
    top: Math.max(100 - renderedHeight, Math.min(0, 50 - renderedHeight * y / 100)),
  };
}

function safeSource(value, fallback) {
  try {
    const url = new URL(value || fallback, location.origin);
    if (url.origin === location.origin && ['http:', 'https:', 'blob:'].includes(url.protocol)) return url.href;
  } catch { /* Invalid poster URLs use the local mascot. */ }
  return new URL(fallback, location.origin).href;
}

function renderPortrait(image) {
  const settings = portraits.get(image);
  if (!settings) return;
  if (settings.full) {
    Object.assign(image.style, {
      position: 'absolute', width: '100%', height: '100%', left: '0', top: '0',
      maxWidth: 'none', maxHeight: 'none', objectFit: 'contain', objectPosition: 'center', transform: 'none',
    });
    return;
  }
  const geometry = portraitGeometry(image.naturalWidth, image.naturalHeight, settings.face);
  Object.assign(image.style, {
    position: 'absolute', width: geometry.width + '%', height: geometry.height + '%',
    left: geometry.left + '%', top: geometry.top + '%', maxWidth: 'none', maxHeight: 'none',
    objectFit: 'fill', objectPosition: 'center', transform: 'none',
  });
}

export function applyPortrait(image, actor = {}, fallback = '/assets/mascot-sign.jpg') {
  if (!image) return;
  if (!portraits.has(image)) {
    image.addEventListener('load', () => renderPortrait(image));
    image.addEventListener('error', () => {
      const settings = portraits.get(image);
      const next = settings?.remaining.shift();
      if (!next) return;
      Object.assign(settings, next); image.src = next.source; renderPortrait(image);
    });
  }
  const fallbackSource = new URL(fallback, location.origin).href;
  const poster = safeSource(actor.posterUrl, fallback), portrait = actor.portraitUrl ? safeSource(actor.portraitUrl, fallback) : '';
  const hasPoster = Boolean(actor.posterUrl) && poster !== fallbackSource;
  const hasPortrait = Boolean(portrait) && portrait !== fallbackSource;
  const source = hasPortrait ? portrait : poster;
  const face = hasPoster ? {...actor.posterFace} : {x: 50, y: 40, scale: 1};
  const key = JSON.stringify([source, poster, face, hasPortrait]);
  if (portraits.get(image)?.key !== key) {
    const remaining = [];
    if (hasPortrait && hasPoster && portrait !== poster) remaining.push({source: poster, face, full: false});
    if (source !== fallbackSource) remaining.push({source: fallbackSource, face: {x: 50, y: 40, scale: 1}, full: true});
    portraits.set(image, {key, face, full: hasPortrait, remaining});
    if (image.getAttribute('src') !== source) image.src = source;
  }
  image.alt = actor.name ? actor.name + '的头像' : '人物头像';
  image.dataset.portrait = hasPortrait ? 'portrait' : hasPoster ? 'poster' : 'fallback';
  renderPortrait(image);
}
