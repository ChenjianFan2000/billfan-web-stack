import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const source = await fs.readFile(new URL('../services/vote/static/egg-art.js', import.meta.url), 'utf8');
const {eggLevel, eggRanges, eggThresholds} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('egg artwork crosses the configured boundaries exactly', () => {
  for (const [count, level] of [[0,0],[1,0],[9,0],[10,1],[29,1],[30,2],[59,2],[60,3],[79,3],[80,4],[99,4],[100,5],[2000,5]]) {
    assert.equal(eggLevel(count, [10,30,60,80,100]).level, level, String(count));
    assert.equal(eggLevel(count).level, level, 'default '+count);
  }
  assert.equal(eggLevel(-20).level, 0);
  assert.equal(eggLevel(NaN).count, 0);
  assert.deepEqual(eggRanges().map(range => range.label), ['0–9 颗','10–29 颗','30–59 颗','60–79 颗','80–99 颗','100+ 颗']);
});

test('one to eight thresholds keep the first and final artwork levels meaningful', () => {
  assert.equal(eggLevel(10, [10]).level, 5);
  assert.equal(eggRanges([10])[1].minimum, null);
  assert.equal(eggRanges([10])[2].minimum, null);
  assert.equal(eggLevel(10, [10,20]).level, 1);
  assert.equal(eggLevel(20, [10,20]).level, 5);
  const thresholds = [5,10,20,40,80,160,320,640];
  assert.deepEqual(thresholds.map(n => eggLevel(n,thresholds).level), [1,2,2,3,3,4,4,5]);
  assert.deepEqual(eggRanges(thresholds).map(range => range.label), ['0–4 颗','5–9 颗','10–39 颗','40–159 颗','160–639 颗','640+ 颗']);
});

test('legacy four-image actors keep their existing ranges and custom threshold mapping', () => {
  for (const values of [[10,30,60], [10,30,60,80,100], undefined]) {
    for (const [count, level] of [[9,0],[10,1],[29,1],[30,2],[59,2],[60,3],[80,3],[100,3]]) {
      assert.equal(eggLevel(count, values, 4).level, level);
    }
    assert.deepEqual(eggRanges(values, 4).map(range => range.label), ['0–9 颗','10–29 颗','30–59 颗','60+ 颗']);
  }
  const custom = [5,10,20,40,80,160,320,640];
  assert.deepEqual(custom.map(n => eggLevel(n, custom, 4).level), [1,1,2,2,2,2,3,3]);
  assert.equal(eggLevel(10, [10], 4).level, 3);
});

test('invalid threshold sets use the established defaults without mutating input', () => {
  for (const values of [[],[10,5],[0,20],[10,'30'],[1.2],Array.from({length:9},(_,i)=>i+1)]) {
    assert.deepEqual(eggThresholds(values), [10,30,60,80,100]);
  }
  const original = [6,12,24];
  const result = eggThresholds(original); result.push(48);
  assert.deepEqual(original, [6,12,24]);
});
