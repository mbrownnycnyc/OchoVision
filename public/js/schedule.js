// Turns a pool of videos into a wall-clock TV schedule.
//
// Everything is derived from (channel, week, filters), with no server and no stored state:
// two people with the same filters see the same programme at the same time, as on real TV.
// Time is cut into 30-minute slots. A week holds 336 slots and is built once, then cached.

export const SLOT = 1800;                 // seconds
export const WEEK = 336;                  // slots
const MAX_SLOTS = 4;                      // long events are cut at two hours
const LONG = 1200;                        // 20 min or more gets its own programme
const GAP = 1;                            // seconds of static between clips

export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function rng(seed) {               // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(list, rand) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Endless supply that reshuffles each time it runs out.
function deck(list, rand) {
  let cards = [];
  let last;
  return () => {
    if (!list.length) return undefined;
    if (!cards.length) {
      cards = shuffle(list, rand);
      if (cards.length > 1 && cards.at(-1) === last) cards.unshift(cards.pop());   // no back-to-back repeat
    }
    last = cards.pop();
    return last;
  };
}

function fill(program, seconds, next) {
  // Lay clips end to end until the programme's time is full. The last one may run over;
  // the clock cuts it off, as a broadcaster would.
  let at = program.items.reduce((n, x) => Math.max(n, x.at + x.item.d + GAP), 0);
  let guard = 0;
  while (at < seconds && guard++ < 2000) {
    const item = next();
    if (!item) break;
    program.items.push({ item, at });
    at += item.d + GAP;
  }
  return program;
}

/** YouTube Shorts (h) are filler: they air in clip reels and nowhere else. */
export const main = (x) => !x.h;

/** One channel's week: programmes in order, each { start, slots, kind, title, sport, items }. */
export function buildWeek(pool, key, week, sports) {
  if (!pool.length) return [];
  const rand = rng(hash(`${key}|${week}`));
  const reelClips = pool.filter((x) => x.d < LONG);
  const shorts = reelClips.filter(main);
  const bySport = new Map();
  for (const x of pool.filter(main)) {
    if (!bySport.has(x.s)) bySport.set(x.s, []);
    bySport.get(x.s).push(x);
  }
  // A sport earns its own half hour when it has enough footage to carry one.
  const shows = [];
  for (const [s, list] of bySport) {
    const clips = list.filter((x) => x.d < LONG);
    const total = clips.reduce((n, x) => n + x.d, 0);
    if (total >= 600 && clips.length >= 3) shows.push({ kind: 'sport', s, clips, total });
    for (const x of list) if (x.d >= LONG) shows.push({ kind: 'event', s, x, clips });
  }
  const reel = Math.ceil(shows.length / 3) || 1;
  for (let i = 0; i < reel && reelClips.length; i++) shows.push({ kind: 'reel' });
  if (!shows.length) return [];

  const nextShow = deck(shows, rand);
  const nextShort = deck(shorts.length ? shorts : pool.filter(main), rand);
  const nextReel = deck(reelClips, rand);
  const out = [];
  let start = 0;
  while (start < WEEK) {
    const show = nextShow();
    let slots = 1;
    let p;
    if (show.kind === 'event') {
      slots = Math.min(MAX_SLOTS, Math.ceil(show.x.d / SLOT));
      p = { kind: 'event', sport: show.s, title: show.x.t, items: [{ item: show.x, at: 0 }] };
    } else if (show.kind === 'sport') {
      p = { kind: 'sport', sport: show.s, title: sports[show.s].n, items: [] };
    } else {
      p = { kind: 'reel', sport: -1, title: '', items: [] };
    }
    slots = Math.min(slots, WEEK - start);
    const seconds = slots * SLOT;
    if (show.kind === 'sport') {
      // Play each of the sport's clips once before borrowing from the rest of the channel.
      const own = shuffle(show.clips, rand);
      fill(p, seconds, () => own.pop());
    }
    fill(p, seconds, show.kind === 'reel' ? nextReel : nextShort);
    if (show.kind === 'reel') {
      const names = [...new Set(p.items.map((x) => x.item.s))].slice(0, 3).map((s) => sports[s].n);
      p.title = `Clip Reel: ${names.join(', ')}`;
      p.sport = p.items[0].item.s;
    }
    p.start = start;
    p.slots = slots;
    out.push(p);
    start += slots;
  }
  return out;
}

export class Schedule {
  constructor(channels, sports, filterKey = '') {
    this.sports = sports;
    this.filterKey = filterKey;
    this.pools = new Map(channels.map((c) => [c.num, c.pool]));
    this.cache = new Map();
  }

  week(num, w) {
    const k = `${num}|${w}`;
    if (!this.cache.has(k)) {
      const list = buildWeek(this.pools.get(num) || [], `${num}|${this.filterKey}`, w, this.sports);
      const index = new Array(WEEK).fill(null);
      for (const p of list) {
        p.abs = w * WEEK + p.start;
        for (let i = 0; i < p.slots; i++) index[p.start + i] = p;
      }
      this.cache.set(k, index);
      if (this.cache.size > 80) this.cache.delete(this.cache.keys().next().value);
    }
    return this.cache.get(k);
  }

  /** Programme covering an absolute slot number (seconds since epoch / 1800). */
  at(num, slot) {
    return this.week(num, Math.floor(slot / WEEK))[((slot % WEEK) + WEEK) % WEEK];
  }

  /** What is on at a moment: the programme, the item within it and the offset into that item. */
  now(num, seconds) {
    const p = this.at(num, Math.floor(seconds / SLOT));
    if (!p) return null;
    const into = seconds - p.abs * SLOT;
    let i = p.items.length - 1;
    while (i > 0 && p.items[i].at > into) i--;
    const { item, at } = p.items[i];
    return { program: p, index: i, item, offset: Math.max(0, Math.min(into - at, item.d - 1)) };
  }

  /** Programmes that overlap [slot, slot + n), for one row of the grid. */
  row(num, slot, n) {
    const out = [];
    for (let s = slot; s < slot + n;) {
      const p = this.at(num, s);
      if (!p) return out;
      const end = Math.min(p.abs + p.slots, slot + n);
      out.push({ program: p, from: s - slot, span: end - s, cutLeft: p.abs < s, cutRight: p.abs + p.slots > end });
      s = end;
    }
    return out;
  }
}
