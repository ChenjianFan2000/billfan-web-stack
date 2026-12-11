/* Standalone artwork review loads only the static manifest, never a viewer/API. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import {JSDOM, VirtualConsole} from 'jsdom';

const root = new URL('../../services/vote/static/', import.meta.url);

test('all finalists and six artwork levels can be reviewed without creating an identity or writing votes', async () => {
  const errors = [], calls = [], virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(String(error)));
  const manifest = JSON.parse(await fs.readFile(new URL('assets/finals-2026/manifest.json', root), 'utf8'));
  const dom = new JSDOM(await fs.readFile(new URL('finals-rehearsal.html', root), 'utf8'), {
    url: 'https://vote.billfan.cn/finals-rehearsal.html', runScripts: 'outside-only', virtualConsole,
  });
  try {
    const w = dom.window, $ = selector => w.document.querySelector(selector);
    w.fetch = async (url, options) => {
      calls.push({url, options}); assert.equal(url, '/assets/finals-2026/manifest.json');
      return {ok: true, json: async () => manifest};
    };
    const context = dom.getInternalVMContext(), cache = new Map();
    async function load(name) {
      const clean = name.replace(/^\.\//, '').split('?')[0];
      if (cache.has(clean)) return cache.get(clean);
      const module = new vm.SourceTextModule(await fs.readFile(new URL(clean, root), 'utf8'), {context, identifier: clean});
      cache.set(clean, module); await module.link(load); return module;
    }
    await (await load('finals-rehearsal.js')).evaluate();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal($('#preview-workspace').hidden, false);
    assert.equal(w.document.querySelectorAll('.roster-card').length, 13);
    assert.equal($('#preview-actor').options.length, 13);
    assert.equal(w.document.querySelectorAll('#preview-levels button').length, 6);
    assert.match($('#preview-roster-summary').textContent, /13 位演员 · 每位 6 档 · 共 78 张素材/);
    assert.match($('#preview-image').src, /yin-siyuan.webp$/);
    $('#preview-levels [data-count="10"]').click();
    assert.equal($('#preview-count').textContent, '10'); assert.match($('#preview-image').src, /yin-siyuan-egg-1.webp$/);
    $('#preview-actor').value = '2'; $('#preview-actor').dispatchEvent(new w.Event('change'));
    $('#preview-levels [data-count="30"]').click();
    assert.equal($('#preview-name').textContent, 'CY'); assert.match($('#preview-image').src, /cy-egg-2.webp$/);
    $('#preview-levels [data-count="60"]').click();
    assert.match($('#preview-image').src, /cy-egg-3.webp$/);
    $('#preview-levels [data-count="80"]').click();
    assert.match($('#preview-image').src, /cy-egg-4.webp$/);
    assert.equal($('#preview-level-name').textContent, '蛋雨倾盆');
    assert.match($('#preview-range').textContent, /80–99 颗/);
    $('#preview-levels [data-count="100"]').click();
    assert.match($('#preview-image').src, /cy-egg-5.webp$/);
    assert.equal($('#preview-level-name').textContent, '蛋幕封神');
    assert.match($('#preview-range').textContent, /100\+ 颗/);
    w.document.querySelectorAll('.roster-card')[8].click();
    assert.equal($('#preview-name').textContent, '苏关月'); assert.equal($('#preview-actor').value, '8');
    assert.equal(w.document.querySelectorAll('.roster-card[aria-pressed="true"]').length, 1);
    assert.equal(calls.length, 1); assert.equal(calls[0].options.credentials, 'omit');
    assert.equal(calls[0].options.method, undefined); assert.deepEqual(errors, []);
  } finally { dom.window.close(); }
});
