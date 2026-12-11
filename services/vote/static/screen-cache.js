/* Complete, versioned downloads. A media element never uses an HTTP source:
 * only a fully stored response can become a local Blob URL. */
export const SCREEN_CACHE = 'dankou-screen-assets-v1';
const VERSION_HEADER = 'X-Dankou-Asset-Version';
const COMPLETE_HEADER = 'X-Dankou-Complete';
const abortError = () => new DOMException('缓存操作已取消。', 'AbortError');

export function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0);
  return bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(2) + ' GB' : (bytes / 1024 ** 2).toFixed(1) + ' MB';
}

export class ScreenAssetCache {
  constructor({onStatus = () => {}, fetcher = globalThis.fetch?.bind(globalThis),
    cacheStorage = globalThis.caches, storage = globalThis.navigator?.storage,
    origin = globalThis.location?.origin, objectURL = globalThis.URL} = {}) {
    this.onStatus = onStatus; this.fetcher = fetcher; this.cacheStorage = cacheStorage;
    this.storage = storage; this.origin = origin; this.objectURL = objectURL;
    this.manifest = null; this.valid = new Map(); this.urls = new Map();
    this.controller = null; this.busy = false; this.offline = false; this.errors = [];
  }
  key(value) {
    const url = new URL(value, this.origin);
    if (url.origin !== this.origin || !/^\/(?:assets|media)\//.test(url.pathname)) throw new Error('素材必须来自本站。');
    url.search = ''; url.hash = '';
    return url.href;
  }
  metaKey(show) { return this.origin + '/__screen-cache__/manifest/' + encodeURIComponent(show || 'default'); }
  status(state, extra = {}) {
    const assets = this.manifest?.assets || [];
    const bytes = [...this.valid.values()].reduce((sum, asset) => sum + asset.bytes, 0);
    this.state = {state, completed: this.valid.size, total: assets.length, bytes,
      totalBytes: assets.reduce((sum, asset) => sum + (asset.available ? asset.bytes : 0), 0),
      offline: this.offline, errors: [...this.errors], ...extra};
    this.onStatus(this.state);
    return this.state;
  }
  check(signal) { if (signal.aborted) throw abortError(); }
  begin() {
    this.cancel(); this.controller = new AbortController(); this.busy = true;
    return this.controller.signal;
  }
  cancel() { this.controller?.abort(); this.busy = false; }
  async open() {
    if (!this.cacheStorage) throw new Error('当前浏览器无法保存完整素材，请用 HTTPS 下的 Chrome 或 Edge 打开大屏。');
    return this.cacheStorage.open(SCREEN_CACHE);
  }
  matches(response, asset) {
    return response?.status === 200 && response.headers.get(COMPLETE_HEADER) === '1' &&
      response.headers.get(VERSION_HEADER) === asset.version &&
      Number(response.headers.get('Content-Length')) === asset.bytes;
  }
  validate(data) {
    if (!data || !Array.isArray(data.assets) || !data.assets.length || data.assets.length > 2000 || !data.version) throw new Error('素材清单无效，请更新投票服务后重试。');
    const seen = new Set();
    const assets = data.assets.map(item => {
      const asset = {...item, bytes: Math.max(0, Number(item.bytes) || 0), version: String(item.version || ''), available: item.available !== false};
      if (asset.available) {
        asset.url = this.key(asset.url);
        if (!asset.version || !asset.bytes) throw new Error('素材清单缺少文件版本或大小。');
      }
      if (seen.has(asset.url)) throw new Error('素材清单存在重复文件。');
      seen.add(asset.url); return asset;
    });
    return {...data, assets};
  }
  async readManifest(show, cache, signal, allowOffline) {
    const controller = new AbortController();
    const stop = () => controller.abort(); signal.addEventListener('abort', stop, {once: true});
    const timeout = setTimeout(stop, 12000);
    try {
      const url = this.origin + '/api/screen/assets?show=' + encodeURIComponent(show || 'default');
      const response = await this.fetcher(url, {cache: 'no-store', credentials: 'same-origin', signal: controller.signal});
      if (!response.ok) throw Object.assign(new Error('无法读取素材清单（HTTP ' + response.status + '）。'), {noFallback: response.status < 500});
      const data = this.validate(await response.json()); this.check(signal);
      await cache.put(this.metaKey(show), new Response(JSON.stringify(data), {headers: {'Content-Type': 'application/json'}}));
      this.offline = false; return data;
    } catch (error) {
      this.check(signal);
      if (!allowOffline || error.noFallback) throw error;
      const saved = await cache.match(this.metaKey(show));
      if (!saved) throw error;
      const data = this.validate(await saved.json()); this.check(signal);
      this.offline = true; return data;
    } finally { clearTimeout(timeout); signal.removeEventListener('abort', stop); }
  }
  async inspectAssets(show, cache, signal, allowOffline) {
    const manifest = await this.readManifest(show, cache, signal, allowOffline);
    this.check(signal); this.manifest = manifest; this.valid.clear(); this.errors = [];
    for (const asset of manifest.assets) {
      this.check(signal);
      if (!asset.available) {
        try { await cache.delete(this.key(asset.url)); } catch { /* An unsupported external URL was never cached. */ }
        this.errors.push({url: asset.url, label: asset.label, reason: asset.reason || '服务器缺少文件'}); continue;
      }
      const response = await cache.match(asset.url);
      this.check(signal);
      if (this.matches(response, asset)) this.valid.set(asset.url, asset);
      else if (response) await cache.delete(asset.url);
    }
    return manifest;
  }
  async inspect(show) {
    const signal = this.begin(); this.status('checking');
    try {
      const cache = await this.open();
      await this.inspectAssets(show, cache, signal, true);
      return this.status(this.valid.size === this.manifest.assets.length ? 'ready' : 'idle');
    } catch (error) {
      if (signal.aborted) throw abortError();
      this.status('error', {message: error.message}); throw error;
    } finally { if (this.controller?.signal === signal) this.busy = false; }
  }
  async prepare(show) {
    const signal = this.begin(); this.status('checking');
    try {
      const cache = await this.open();
      await this.inspectAssets(show, cache, signal, false);
      try { await this.storage?.persist?.(); } catch { /* Persistence is browser-controlled; every reload rechecks the entries. */ }
      this.check(signal);
      const pending = this.manifest.assets.filter(asset => asset.available && !this.valid.has(asset.url));
      const needed = pending.reduce((sum, asset) => sum + asset.bytes, 0);
      const estimate = await this.storage?.estimate?.().catch(() => null);
      if (estimate?.quota && estimate.quota - (estimate.usage || 0) < needed * 1.05) throw new Error('本机可用空间不足，需要约 ' + formatBytes(needed) + '。请释放浏览器存储空间后重试。');
      for (const asset of pending) {
        this.check(signal); this.status('downloading', {current: asset.label, currentBytes: 0});
        try {
          await this.download(cache, asset, signal, loaded => { this.check(signal); this.status('downloading', {current: asset.label, currentBytes: loaded}); });
          this.check(signal); this.valid.set(asset.url, asset);
        } catch (error) {
          this.check(signal);
          const reason = error.name === 'QuotaExceededError' ? '浏览器存储空间不足，请释放空间后重试。' : error.message;
          this.errors.push({url: asset.url, label: asset.label, reason});
        }
      }
      this.check(signal);
      // A deploy or same-size replacement during the download must not label a
      // new file with the old manifest version. Recheck after the last byte.
      const failures = [...this.errors];
      await this.inspectAssets(show, cache, signal, false);
      for (const asset of this.manifest.assets) {
        if (!asset.available || this.valid.has(asset.url)) continue;
        this.errors.push(failures.find(item => item.url === asset.url) ||
          {url: asset.url, label: asset.label, reason: '下载期间素材已更新，请再次缓存。'});
      }
      return this.status(this.valid.size === this.manifest.assets.length ? 'ready' : 'partial');
    } catch (error) {
      if (signal.aborted) throw abortError();
      this.status('error', {message: error.message}); throw error;
    } finally { if (this.controller?.signal === signal) this.busy = false; }
  }
  async download(cache, asset, signal, progress) {
    const controller = new AbortController(); let timeout, timedOut = false, loaded = 0;
    const stop = () => controller.abort(); signal.addEventListener('abort', stop, {once: true});
    const resetTimeout = () => { clearTimeout(timeout); timeout = setTimeout(() => { timedOut = true; stop(); }, 45000); };
    resetTimeout();
    try {
      // The service worker must bypass its existing version during a deliberate refresh.
      const response = await this.fetcher(asset.url, {cache: 'no-store', credentials: 'same-origin',
        headers: {'X-Dankou-Precache': '1'}, signal: controller.signal});
      if (response.status !== 200 || response.headers.get('Content-Range')) throw new Error('下载未返回完整文件（HTTP ' + response.status + '）。');
      if (response.url && new URL(response.url).origin !== this.origin) throw new Error('素材被重定向到站外。');
      const type = (response.headers.get('Content-Type') || '').split(';')[0];
      const expected = {video: 'video/', audio: 'audio/', image: 'image/', data: 'application/json'}[asset.kind];
      if (!expected || !type.startsWith(expected)) throw new Error('服务器返回了错误的文件类型：' + (type || '未知') + '。');
      const headers = new Headers(response.headers);
      headers.delete('Content-Encoding'); headers.delete('Transfer-Encoding'); headers.delete('Vary');
      headers.set('Content-Length', String(asset.bytes)); headers.set(VERSION_HEADER, asset.version); headers.set(COMPLETE_HEADER, '1');
      let body;
      if (response.body?.getReader && typeof ReadableStream !== 'undefined') {
        const reader = response.body.getReader();
        body = new ReadableStream({
          async pull(stream) {
            try {
              const {done, value} = await reader.read(); resetTimeout();
              if (done) {
                if (loaded !== asset.bytes) throw new Error('文件大小与清单不一致，请重试缓存。');
                stream.close(); return;
              }
              loaded += value.byteLength;
              if (loaded > asset.bytes) throw new Error('文件已更新，请重试缓存。');
              progress(loaded); stream.enqueue(value);
            } catch (error) { stream.error(error); await reader.cancel().catch(() => {}); }
          },
          cancel(reason) { return reader.cancel(reason); },
        });
      } else {
        body = await response.blob(); loaded = body.size; progress(loaded);
        if (loaded !== asset.bytes) throw new Error('文件大小与清单不一致，请重试缓存。');
      }
      // Cache.put commits only after the complete body has been consumed successfully.
      await cache.put(asset.url, new Response(body, {status: 200, headers}));
      this.check(signal);
    } catch (error) {
      if (timedOut) throw new Error('连续 45 秒未收到数据，请网络恢复后重试。');
      throw error;
    } finally { clearTimeout(timeout); signal.removeEventListener('abort', stop); }
  }
  has(url) { try { return this.valid.has(this.key(url)); } catch { return false; } }
  async json(url) {
    const key = this.key(url), asset = this.valid.get(key), cache = await this.open();
    const response = asset && await cache.match(key);
    if (!asset || !this.matches(response, asset)) throw new Error('节奏素材未完整缓存，请重试。');
    const data = await response.json();
    if (this.valid.get(key)?.version !== asset.version) throw abortError();
    return data;
  }
  async mediaUrl(url) {
    const key = this.key(url), asset = this.valid.get(key), signal = this.controller?.signal;
    if (!asset) throw new Error('该媒体尚未完整缓存，请先点击“缓存全部素材”。');
    const existing = this.urls.get(key);
    if (existing?.version === asset.version) return existing.url;
    const cache = await this.open(), response = await cache.match(key);
    if (!this.matches(response, asset)) {
      this.valid.delete(key); this.status('partial');
      throw new Error('本机素材缓存已被浏览器清理，请重新缓存。');
    }
    const blob = await response.blob();
    if (this.valid.get(key)?.version !== asset.version || signal?.aborted) throw abortError();
    if (blob.size !== asset.bytes) {
      this.valid.delete(key); this.status('partial');
      throw new Error('本机素材不完整，请重新缓存。');
    }
    const current = this.urls.get(key);
    if (current?.version === asset.version) return current.url;
    const localUrl = this.objectURL.createObjectURL(blob);
    if (current) this.objectURL.revokeObjectURL(current.url);
    this.urls.set(key, {version: asset.version, url: localUrl});
    return localUrl;
  }
  dispose() {
    this.cancel();
    for (const value of this.urls.values()) this.objectURL.revokeObjectURL(value.url);
    this.urls.clear();
  }
}

export async function registerScreenCache() {
  if (!globalThis.navigator?.serviceWorker) return false;
  const worker = navigator.serviceWorker;
  const controlled = () => worker.controller && new URL(worker.controller.scriptURL).pathname === '/screen-cache-sw.js';
  let timer, changed;
  try {
    const takeover = new Promise(resolve => {
      changed = () => { if (controlled()) resolve(true); };
      worker.addEventListener('controllerchange', changed);
      timer = setTimeout(() => resolve(false), 12000);
    });
    const registration = worker.register('/screen-cache-sw.js', {scope: '/', updateViaCache: 'none'});
    const ready = registration.then(() => controlled() ? true : takeover);
    return await Promise.race([ready, takeover]);
  } catch { return false; } // Blob media remains local even if worker registration is unavailable.
  finally { clearTimeout(timer); if (changed) worker.removeEventListener('controllerchange', changed); }
}
