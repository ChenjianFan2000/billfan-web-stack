import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const source = await fs.readFile(new URL('../services/vote/static/screen-cache.js', import.meta.url), 'utf8');
const {ScreenAssetCache, SCREEN_CACHE} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const origin = 'https://vote.test';
const asset = (url, kind = 'video') => ({url, kind, label: url, bytes: 4, version: 'v1', available: true});
const initial = () => ({version: 'pack1', show: {slug: 'final'}, stage: {opening: '/media/opening.mp4'}, assets: [asset('/media/opening.mp4'), asset('/assets/poster.webp', 'image')]});
class MemoryCache {
  entries = new Map();
  async put(key, response) {
    const body = await response.arrayBuffer(); // Failed streams are never committed.
    this.entries.set(String(key), new Response(body, {status: response.status, headers: response.headers}));
  }
  async match(key) { return this.entries.get(String(key))?.clone(); }
  async delete(key) { return this.entries.delete(String(key)); }
}
function fixture() {
  const cache = new MemoryCache(), calls = [], statuses = [], revoked = [];
  let manifest = initial(), offline = false, mediaResponse;
  const options = {origin, cacheStorage: {open: async name => {assert.equal(name, SCREEN_CACHE); return cache;}},
    storage: {persist: async () => true, estimate: async () => ({quota: 1000000, usage: 0})},
    objectURL: {createObjectURL: blob => 'blob:local/' + blob.size, revokeObjectURL: url => revoked.push(url)},
    onStatus: status => statuses.push(status),
    fetcher: async (url, init) => {
      calls.push({url, init}); if (offline) throw new TypeError('offline');
      if (url.includes('/api/')) return Response.json(manifest);
      return mediaResponse ? mediaResponse(url, init) : new Response('1234', {headers: {'Content-Type': url.includes('.webp') ? 'image/webp' : 'video/mp4'}});
    }};
  return {cache, calls, statuses, revoked, options, create: () => new ScreenAssetCache(options),
    setManifest: value => {manifest = value;}, setOffline: value => {offline = value;}, setResponse: value => {mediaResponse = value;}};
}

test('inspection never downloads media; explicit caching stores complete bodies and reuses them offline after reload', async () => {
  const h = fixture(), first = h.create();
  assert.equal((await first.inspect('final')).state, 'idle');
  assert.equal(h.calls.length, 1);
  await assert.rejects(first.mediaUrl('/media/opening.mp4'), /尚未完整缓存/);
  assert.equal((await first.prepare('final')).state, 'ready');
  assert.equal(h.calls.filter(call => !call.url.includes('/api/')).length, 2);
  assert(h.statuses.some(status => status.currentBytes === 4));
  assert.equal(await first.mediaUrl('/media/opening.mp4'), 'blob:local/4');
  h.setOffline(true); const reloaded = h.create();
  const status = await reloaded.inspect('final');
  assert.equal(status.state, 'ready'); assert.equal(status.offline, true);
  assert.equal(await reloaded.mediaUrl('/media/opening.mp4'), 'blob:local/4');
  assert.equal(h.calls.filter(call => !call.url.includes('/api/')).length, 2);
});

test('a same-size replacement invalidates only that file and removes its stale worker response', async () => {
  const h = fixture(), cache = h.create(); await cache.prepare('final');
  const next = initial(); next.version = 'pack2'; next.assets[0].version = 'v2'; h.setManifest(next);
  const status = await cache.inspect('final');
  assert.equal(status.completed, 1); assert.equal(cache.has('/media/opening.mp4'), false);
  assert.equal(await h.cache.match(origin + '/media/opening.mp4'), undefined);
  await cache.prepare('final');
  assert.equal(h.calls.filter(call => call.url.endsWith('/assets/poster.webp')).length, 1);
  assert.equal(h.calls.filter(call => call.url.endsWith('/media/opening.mp4')).length, 2);
});

test('a replacement during download cannot be labelled ready using the old manifest', async () => {
  const h = fixture(), cache = h.create();
  h.setResponse(url => {
    const next = initial(); next.version = 'pack2'; next.assets[0].version = 'v2'; h.setManifest(next);
    return new Response('1234', {headers: {'Content-Type': url.includes('.webp') ? 'image/webp' : 'video/mp4'}});
  });
  const status = await cache.prepare('final');
  assert.equal(status.state, 'partial'); assert.equal(cache.has('/media/opening.mp4'), false);
  assert.match(status.errors[0].reason, /下载期间素材已更新/);
  assert.equal(await h.cache.match(origin + '/media/opening.mp4'), undefined);
});

for (const [label, response] of [
  ['partial HTTP response', () => new Response('12', {status: 206, headers: {'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-1/4'}})],
  ['HTML error page', () => new Response('1234', {headers: {'Content-Type': 'text/html'}})],
  ['truncated download', () => new Response('12', {headers: {'Content-Type': 'video/mp4'}})],
  ['failed stream', () => new Response(new ReadableStream({start(controller) {controller.enqueue(new Uint8Array([1])); controller.error(new Error('connection lost'));}}), {headers: {'Content-Type': 'video/mp4'}})],
]) test(label + ' cannot be marked ready or played as a cached movie', async () => {
  const h = fixture(), cache = h.create(); h.setResponse(response);
  const status = await cache.prepare('final');
  assert.equal(status.state, 'partial'); assert.equal(cache.has('/media/opening.mp4'), false);
  assert.equal(await h.cache.match(origin + '/media/opening.mp4'), undefined);
  await assert.rejects(cache.mediaUrl('/media/opening.mp4'), /尚未完整缓存/);
});

test('missing files and quota exhaustion are visible, and valid files survive a retry', async () => {
  const h = fixture(), cache = h.create(), manifest = initial();
  manifest.assets[1] = {...manifest.assets[1], available: false, bytes: 0, reason: 'poster missing'}; h.setManifest(manifest);
  const status = await cache.prepare('final'); assert.equal(status.state, 'partial');
  assert.equal(status.completed, 1); assert.equal(status.errors[0].reason, 'poster missing');
  h.setManifest(initial()); await cache.prepare('final');
  assert.equal(h.calls.filter(call => call.url.endsWith('/media/opening.mp4')).length, 1);
  const small = fixture(); small.options.storage.estimate = async () => ({quota: 2, usage: 0});
  await assert.rejects(small.create().prepare('final'), /空间不足/);
  assert.equal(small.calls.filter(call => !call.url.includes('/api/')).length, 0);
});

test('cancelled downloads leave no playable partial file', async () => {
  const h = fixture(), cache = h.create();
  h.setResponse((url, {signal}) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('cancelled', 'AbortError')), {once: true});
    queueMicrotask(() => cache.cancel());
  }));
  await assert.rejects(cache.prepare('final'), {name: 'AbortError'});
  assert.equal(cache.has('/media/opening.mp4'), false);
  assert.equal(await h.cache.match(origin + '/media/opening.mp4'), undefined);
});

test('evicted cached media is detected before producing a Blob URL', async () => {
  const h = fixture(), cache = h.create(); await cache.prepare('final');
  await h.cache.delete(origin + '/media/opening.mp4');
  await assert.rejects(cache.mediaUrl('/media/opening.mp4'), /缓存已被浏览器清理/);
  assert.equal(cache.has('/media/opening.mp4'), false);
});

test('worker serves local images and byte ranges only to the projector; control and refresh requests bypass it', async () => {
  const listeners = new Map(), cache = new MemoryCache(), network = [];
  await cache.put(origin + '/media/opening.mp4', new Response('0123456789', {headers: {'Content-Type': 'video/mp4', 'X-Dankou-Complete': '1'}}));
  let clientUrl = origin + '/s/final/screen';
  const context = vm.createContext({URL, Headers, Response, caches: {open: async () => cache},
    fetch: async request => {network.push(request.url); return new Response('network');},
    self: {location: {origin}, addEventListener: (type, handler) => listeners.set(type, handler), clients: {get: async () => ({url: clientUrl})}}});
  vm.runInContext(await fs.readFile(new URL('../services/vote/static/screen-cache-sw.js', import.meta.url), 'utf8'), context);
  const request = async (path, headers = {}) => {
    let response;
    listeners.get('fetch')({request: new Request(origin + path, {headers}), clientId: 'screen', respondWith: value => {response = value;}});
    return response;
  };
  let response = await request('/media/opening.mp4', {Range: 'bytes=2-5'});
  assert.equal(response.status, 206); assert.equal(await response.text(), '2345');
  assert.equal(response.headers.get('Content-Range'), 'bytes 2-5/10');
  response = await request('/media/opening.mp4', {Range: 'bytes=-3'}); assert.equal(await response.text(), '789');
  response = await request('/media/opening.mp4', {Range: 'bytes=4-'}); assert.equal(await response.text(), '456789');
  response = await request('/media/opening.mp4', {Range: 'bytes=25-'}); assert.equal(response.status, 416);
  assert.equal(await request('/api/snapshot'), undefined);
  assert.equal(await request('/media/opening.mp4', {'X-Dankou-Precache': '1'}), undefined);
  assert.equal(network.length, 0);
  clientUrl = origin + '/'; response = await request('/media/opening.mp4');
  assert.equal(await response.text(), 'network'); assert.equal(network.length, 1);
});
