import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ListenStats, SmartShuffle } from '../src/shared/smart-shuffle.js';

/** A seeded random source, so the tests are repeatable. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function songs(n, artists = 10) {
  return Array.from({ length: n }, (_, i) => ({
    id: 's' + i,
    artistIds: ['a' + (i % artists)],
    albumId: 'al' + (i % (artists * 2)),
    genreIds: ['g' + (i % 3)],
    year: 1990 + (i % 30),
  }));
}

test('the order plays every song exactly once, starting where asked', () => {
  const list = songs(500);
  const sh = new SmartShuffle(new ListenStats(null, () => {}), rng(1));
  const order = sh.order(list, 42);
  assert.equal(order[0], 42);
  assert.equal(order.length, 500);
  assert.equal(new Set(order).size, 500);
  assert.deepEqual(sh.order([], 0), []);
});

test('plan keeps what was already heard', () => {
  const list = songs(50);
  const sh = new SmartShuffle(new ListenStats(null, () => {}), rng(2));
  const order = sh.plan(list, [3, 7, 9]);
  assert.deepEqual(order.slice(0, 3), [3, 7, 9]);
  assert.equal(new Set(order).size, 50);
});

test('skipped songs come up less, liked songs more', () => {
  const list = songs(20, 20);
  let saves = 0;
  const stats = new ListenStats(null, () => saves++);
  const old = Date.now() - 7 * 24 * 3600000;
  for (let k = 0; k < 10; k++) {
    stats.recordPlay('s0', old);
    stats.recordSkip('s1', old);
  }
  assert.equal(saves, 20);
  assert.equal(stats.size, 2);
  const sh = new SmartShuffle(stats, rng(3));
  let liked = 0;
  let skipped = 0;
  for (let k = 0; k < 400; k++) {
    const first = sh.order(list, -1)[0];
    if (first === 0) liked++;
    if (first === 1) skipped++;
  }
  assert.ok(liked > skipped * 5, `liked ${liked} vs skipped ${skipped}`);
});

test('a just-played song is held back', () => {
  const list = songs(2, 2);
  const stats = new ListenStats(null, () => {});
  stats.recordPlay('s0');
  const sh = new SmartShuffle(stats, rng(4));
  const w0 = sh.weight(null, null, list[0], Date.now());
  const w1 = sh.weight(null, null, list[1], Date.now());
  assert.ok(w0 < w1);
});

test('good transitions are preferred, and stats reset', () => {
  const list = songs(3, 3);
  const stats = new ListenStats(null, () => {});
  for (let k = 0; k < 5; k++) stats.recordTransition('s0', 's2', true);
  stats.recordTransition('s0', 's0', true);
  assert.equal(stats.transition('s0', 's0'), null);
  const sh = new SmartShuffle(stats, rng(5));
  assert.ok(sh.weight(list[0], null, list[2], Date.now()) > sh.weight(list[0], null, list[1], Date.now()));
  stats.reset();
  assert.equal(stats.size, 0);
  assert.equal(stats.transition('s0', 's2'), null);
});
