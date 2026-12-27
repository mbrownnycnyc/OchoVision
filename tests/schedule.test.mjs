import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Schedule, buildWeek, SLOT, WEEK } from '../public/js/schedule.js';
import { allowed, onChannel, defaults } from '../public/js/filters.js';

const guide = JSON.parse(readFileSync(new URL('../public/data/guide.json', import.meta.url)));
const f = defaults(guide);
const poolFor = (c, filter) => guide.items.filter((x) => allowed(x, filter, guide.sports) && onChannel(x, c.q, guide.sports));

test('a week is fully covered with no gaps or overlaps', () => {
  for (const c of guide.channels) {
    const pool = poolFor(c, f);
    if (pool.length < 3) continue;
    let at = 0;
    for (const p of buildWeek(pool, String(c.num), 2900, guide.sports)) {
      assert.equal(p.start, at, c.call);
      assert.ok(p.items.length > 0 && p.title);
      at += p.slots;
    }
    assert.equal(at, WEEK, c.call);
  }
});

test('the same inputs always give the same schedule', () => {
  const pool = poolFor(guide.channels[6], f);
  const a = buildWeek(pool, 'k', 5, guide.sports).map((p) => p.title);
  assert.deepEqual(a, buildWeek(pool, 'k', 5, guide.sports).map((p) => p.title));
  assert.notDeepEqual(a, buildWeek(pool, 'k', 6, guide.sports).map((p) => p.title));
});

test('now() lands inside the right programme and clip', () => {
  const ch = { num: 8, pool: poolFor({ q: {} }, f) };
  const s = new Schedule([ch], guide.sports);
  for (let i = 0; i < 400; i++) {
    const t = 1.8e9 + i * 977;
    const n = s.now(8, t);
    assert.ok(n.program.abs * SLOT <= t && t < (n.program.abs + n.program.slots) * SLOT);
    assert.ok(n.offset >= 0 && n.offset < n.item.d);
  }
});

test('kids mode and the kids channel only ever hold TV-G', () => {
  const kids = guide.items.filter((x) => allowed(x, { ...f, max: 0 }, guide.sports));
  assert.ok(kids.length > 100);
  assert.ok(kids.every((x) => x.r === 0));
  assert.ok(poolFor(guide.channels.find((c) => c.num === 2), { ...f, max: 3 }).every((x) => x.r === 0));
});

test('year, source, length and category filters hold', () => {
  const g = { ...f, max: 3, y0: 2025, y1: 2025, srcOff: ['y'], len: 'short', catsOff: [0] };
  const got = guide.items.filter((x) => allowed(x, g, guide.sports));
  assert.ok(got.length);
  assert.ok(got.every((x) => x.y === 2025 && x.p !== 'y' && x.d < 300 && guide.sports[x.s].c !== 0));
});

test('YouTube Shorts air only inside clip reels', () => {
  const sports = [{ n: 'A', c: 0 }, { n: 'B', c: 0 }];
  const pool = Array.from({ length: 60 }, (_, i) => ({ i: `${i}`, s: i % 2, d: i % 7 ? 50 : 1500, t: `t${i}`, r: 0, ...(i % 3 === 0 && i % 7 ? { h: 1 } : {}) }));
  let reels = 0;
  for (const p of buildWeek(pool, 'k', 1, sports)) {
    const n = p.items.filter((x) => x.item.h).length;
    if (p.kind === 'reel') reels += n; else assert.equal(n, 0);
  }
  assert.ok(reels > 0);
});

test('permalinks survive a round trip, odd ids included', async () => {
  const { permaHash, parseHash } = await import('../public/js/links.js');
  for (const id of ['1m1vfhr', 'xpvideo.example.org/aB3', 'xwA race & a %.webm']) assert.deepEqual(parseHash(permaHash(8, id)), { ch: 8, id });
  assert.equal(permaHash(8, 'abc'), '#ch08/abc');
  for (const bad of ['', '#', '#ch08', '#chx/abc', '#ch08/%E0%A4%A']) assert.equal(parseHash(bad), null);
});

test('joining a show partway lands that far into the video', () => {
  const pool = guide.items.filter((x) => allowed(x, f, guide.sports));
  const channels = guide.channels.map((c) => ({ ...c, pool: pool.filter((x) => onChannel(x, c.q, guide.sports)) }));
  const s = new Schedule(channels, guide.sports, 'join');
  let events = 0;
  for (let slot = 990000; slot < 990100; slot++) {
    const p = s.at(8, slot);
    if (p.kind !== 'event' || p.items[0].item.d < 1900) continue;
    events++;
    const n = s.now(8, p.abs * SLOT + 1800);
    assert.equal(n.item.i, p.items[0].item.i);
    assert.equal(n.offset, 1800);
  }
  assert.ok(events > 0);
});

test('there is always something running, never a stuck last second', () => {
  const pool = guide.items.filter((x) => allowed(x, f, guide.sports));
  const channels = guide.channels.map((c) => ({ ...c, pool: pool.filter((x) => onChannel(x, c.q, guide.sports)) }));
  const s = new Schedule(channels, guide.sports, 'join');
  const stuck = [];
  for (const c of channels) for (let t = 990000 * SLOT; t < 990048 * SLOT; t += 97) {
    const n = s.now(c.num, t);
    if (n && t - n.program.abs * SLOT > n.program.items[n.index].at + n.item.d + 5) stuck.push([c.num, n.program.title, n.program.kind]);
  }
  assert.deepEqual(stuck.slice(0, 5), []);
});
