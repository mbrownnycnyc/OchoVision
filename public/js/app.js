import { Schedule, SLOT, main } from './schedule.js';
import { RATINGS, PROVIDERS, LENGTHS, defaults, allowed, onChannel } from './filters.js';
import { Player, cannotMute, isNative, veils } from './player.js';
import { permaHash, parseHash } from './links.js';
import { satellite } from './satellite.js';
import { Muzak } from './muzak.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const [k, v] of Object.entries(props.data || {})) n.dataset[k] = v;
  n.append(...kids.filter((k) => k !== null && k !== undefined));
  return n;
};
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(`ocho.${k}`)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`ocho.${k}`, JSON.stringify(v)); } catch { /* private window */ } },
};
const now = () => Date.now() / 1000;
const clock = (s, sec = false) => new Date(s * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', ...(sec ? { second: '2-digit' } : {}) });
const span = (p) => { const [a, b] = [clock(p.abs * SLOT), clock((p.abs + p.slots) * SLOT)]; return `${a.slice(-2) === b.slice(-2) ? a.replace(/\s?[AP]M$/i, '') : a} - ${b}`; };
const mins = (s) => (s < 90 ? `${Math.round(s)} sec` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} hr`);

const screen = $('screen');
let guide, filters, channels = [], schedule, player, audio, muzak;
let mode = 'off';                       // off | guide | tuned
let ch = store.get('ch', 8);            // channel on the tuner
let live = null;                        // { program, index, demand, list, item, refused }
let captions = store.get('captions', false);
let vol = store.get('vol', 7), muted = false, music = store.get('music', true);
let sel = { row: 0, slot: 0 }, windowStart = 0, lastInput = 0, scroll = 0, rowEls = [];
let hidden = new Set(store.get('hidden', []));
const dead = new Set();                 // failed to play in this session
let failures = 0;

/* ---------- programme data ---------- */
function rebuild() {
  const pool = guide.items.filter((x) => !hidden.has(x.i) && !dead.has(x.i) && allowed(x, filters, guide.sports));
  channels = guide.channels.map((c) => ({ ...c, pool: pool.filter((x) => onChannel(x, c.q, guide.sports)) })).filter((c) => c.pool.filter(main).length >= 3);
  schedule = new Schedule(channels, guide.sports, JSON.stringify(filters));
  if (!channels.some((c) => c.num === ch) && channels.length) ch = (channels.find((c) => c.num === 8) || channels[0]).num;
  sel.row = Math.max(0, channels.findIndex((c) => c.num === ch));
  $('lamp-lock').classList.toggle('on', !!store.get('pin', ''));
  drawRows();
  return pool.length;
}
const channel = (num = ch) => channels.find((c) => c.num === num);
const sportOf = (x) => guide.sports[x.s];
const cols = () => (screen.clientWidth / screen.clientHeight < 1 ? 2 : 3);

/* ---------- sound ---------- */
function startAudio() {
  if (audio) { audio.resume(); return; }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  audio = new Ctx();
  muzak = new Muzak(audio, audio.destination);
}
function mix() {
  const loud = muted ? 0 : vol / 10;
  // Elevator music plays over the guide, and quietly under clips that have no sound of their own.
  // It also covers for a YouTube, VK or PeerTube clip while the satellite is up: that clip is already running, so it stays silent.
  const veiled = mode === 'tuned' && !!live?.item && veils(live.item) && !!snowing;
  const bed = mode === 'guide' || veiled || !$('handoff').hidden ? 0.9 : mode === 'tuned' && live?.item?.q ? 0.5 : 0;
  muzak?.setLevel(music ? loud * bed : 0);
  player.setAudio(loud, muted || mode !== 'tuned' || veiled);
}
function hiss(seconds) {
  if (!audio || muted) return;
  const b = audio.createBuffer(1, audio.sampleRate * seconds, audio.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.06 * (vol / 10);
  const s = audio.createBufferSource(); s.buffer = b; s.connect(audio.destination); s.start();
}

/* ---------- static ---------- */
const noise = $('static').getContext('2d');
let snowing = 0;
const STATIC_MS = 300;                  // the satellite until there is a picture, then a burst of static as it arrives
const calm = matchMedia('(prefers-reduced-motion: reduce)');
function snow(on) {
  const c = noise.canvas;
  c.classList.toggle('on', on);
  clearTimeout(snow.out); snow.out = 0;
  if (!on) { cancelAnimationFrame(snowing); snowing = 0; return; }
  snow.ready = 0;                         // a new clip starts over, even if we were already waiting
  if (snowing) return;
  snowing = 1;                            // counts as on from this moment, before the first frame
  noise.fillStyle = '#050a30'; noise.fillRect(0, 0, c.width, c.height);      // not the last clip's static
  let phase = 0, last = performance.now();
  const still = calm.matches;
  const frame = (t) => {
    snowing = requestAnimationFrame(frame);
    const dt = Math.min(0.1, Math.max(0, t - last) / 1000); last = t;
    const w = Math.max(120, Math.round(240 * (c.clientWidth / c.clientHeight || 1.5)));
    if (c.width !== w || c.height !== 240) { c.width = w; c.height = 240; }
    if (snow.out) {
      const img = noise.createImageData(w, 240), px = new Uint32Array(img.data.buffer);
      for (let i = 0; i < px.length; i++) { const v = (Math.random() * 200) | 0; px[i] = 0xff000000 | (v << 16) | (v << 8) | v; }
      noise.putImageData(img, 0, 0);
      return;
    }
    snow.ready += Math.max(0, player.readiness() - snow.ready) * Math.min(1, dt * 5);     // only ever climbs
    phase += dt * (1.2 + 9 * snow.ready ** 1.5);                                          // the readier, the faster
    satellite(noise, w, 240, still ? 0.5 : phase, snow.ready, still ? 0 : t / 1000);
  };
  snowing = requestAnimationFrame(frame);
}
/** The picture is ready: a burst of static, then show it. */
function reveal() {
  if (!snowing || snow.out) return;
  const done = () => { snow(false); mix(); };
  if (calm.matches) { done(); return; }
  if (mode === 'tuned') hiss(STATIC_MS / 1000);
  snow.out = setTimeout(done, STATIC_MS);
}

/* ---------- tuning ---------- */
function tune(num) {
  if (!channel(num)) { notice(`Channel ${num} is not in your lineup`); return; }
  ch = num; store.set('ch', ch); failures = 0;
  const n = schedule.now(ch, now());
  live = { program: n.program, index: n.index, demand: false };
  play(n.item, n.offset);
  led(String(ch).padStart(2, '0'));
}
/** Picking a show in the guide joins it where the clock says it is, even if you are already on that channel. */
function inStep() {
  if (!live || live.demand || !live.item || live.parked) return false;
  const n = schedule.now(ch, now());
  if (player.fromTop) return n.item.i === live.item.i;      // cannot be moved, so at least do not restart it
  return n.item.i === live.item.i && Math.abs(player.position() - n.offset) < 5;
}
function play(item, offset) {
  live.item = item; live.refused = null; endHandoff();
  const here = parseHash(location.hash);
  if (here && here.id !== item.i) history.replaceState(null, '', location.pathname + location.search);   // moved on from the linked clip
  nowPlaying();
  $('paused').hidden = true;
  snow(true);
  screen.classList.toggle('native', isNative(item));
  live.parked = mode === 'guide' && cannotMute(item) ? { offset, since: now() } : null;
  if (live.parked) player.stop(); else player.load(item, offset, muted || mode !== 'tuned' || veils(item), !live.demand && offset > 0 ? {} : null);
  mix();
  if (mode === 'tuned') banner();
  if (mode === 'guide') info();
}
/** YouTube cut a clip off: offer the rest of it on youtube.com, and move on if nobody takes it up. */
let cutTimer;
function handoff(at) {
  if (mode !== 'tuned') { advance(); return; }
  const box = $('handoff'), a = box.querySelector('a'), note = box.querySelector('small');
  a.href = `${pageOf(live.item)}&t=${Math.floor(at)}s`;
  a.textContent = `Continue from ${stamp(at)} on YouTube`;
  note.textContent = 'The next clip starts in 15 seconds';
  a.onclick = () => { clearTimeout(cutTimer); note.textContent = 'Press Skip for the next clip'; };
  box.hidden = false;
  snow(false); mix();
  cutTimer = setTimeout(advance, 15000);
}
function endHandoff() { clearTimeout(cutTimer); $('handoff').hidden = true; }
function advance() {
  if (!live) return;
  if (live.demand) {
    live.index += 1;
    if (live.index >= live.list.length) { notice('End of tape. Back to live TV.'); tune(ch); return; }
    play(live.list[live.index], 0);
    return;
  }
  // Let clips run to their real end, then rejoin the clock once the programme is over.
  const end = (live.program.abs + live.program.slots) * SLOT;
  const next = live.program.items[live.index + 1];
  if (next && now() < end - 5 && !dead.has(next.item.i)) { live.index += 1; play(next.item, 0); return; }
  if (next && now() < end - 5) { live.index += 1; advance(); return; }
  tune(ch);
}
function onFail(item) {
  dead.add(item.i);
  failures += 1;
  if (failures > 6) { snow(true); notice('No signal. Check your internet connection, then press Skip.'); return; }
  // Step past the clip rather than retuning into it.
  if (!live.demand && live.index + 1 >= live.program.items.length) { live.demand = true; live.list = channel().pool.filter((x) => main(x) && !dead.has(x.i)).slice(0, 20); live.index = -1; }
  advance();
}
function demand(list, title) {
  live = { program: null, index: 0, demand: true, list, title };
  failures = 0;
  setMode('tuned');
  play(list[0], 0);
  led('Cd');
}
function skip() {
  failures = 0;
  if (!live) return;
  if (!live.demand && live.index + 1 >= live.program.items.length) { tune(ch); return; }
  advance();
}
function pause() { if (mode === 'tuned' && !player.toggle()) notice('This player only pauses with its own controls'); }
function step(d) {
  if (!channels.length) return;
  const i = channels.findIndex((c) => c.num === ch);
  tune(channels[(i + d + channels.length) % channels.length].num);
}

/* ---------- modes ---------- */
function setMode(m) {
  const was = mode, cut = !$('handoff').hidden;
  mode = m;
  endHandoff();
  screen.classList.toggle('off', m === 'off');
  screen.classList.toggle('guiding', m === 'guide');
  screen.classList.toggle('tuned', m === 'tuned');
  $('guide').hidden = m !== 'guide';
  $('osd').hidden = true;
  $('paused').hidden = true;
  $('lamp-on').classList.toggle('on', m !== 'off');
  if (m === 'off') $('now').hidden = true; else nowPlaying();
  if (m === 'guide') { sel = { row: Math.max(0, channels.findIndex((c) => c.num === ch)), slot: slotNow() }; windowStart = slotNow(); lastInput = now(); drawRows(); }
  if (m === 'tuned' && was === 'guide') {
    if (live?.parked) play(live.item, Math.min(live.item.d - 1, live.parked.offset + now() - live.parked.since));
    banner();
  }
  if (cut && m === 'guide') advance();         // nothing is playing behind the card
  mix();
}
function power() {
  if (mode !== 'off') {
    closePanel(); player.stop(); snow(false); setMode('off'); live = null; $('notice').hidden = true;
    return;
  }
  startAudio();
  screen.classList.add('warm');
  setTimeout(() => screen.classList.remove('warm'), 600);
  setMode('guide');
  if (channels.length) tune(ch);
  if (pending) { const link = pending; pending = null; openLink(link); }
  screen.focus({ preventScroll: true });
}

/* ---------- full screen and links ---------- */
const isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement) || document.body.classList.contains('maxed');
function full() {
  if (isFull()) {
    document.body.classList.remove('maxed');
    if (document.fullscreenElement) document.exitFullscreen(); else if (document.webkitFullscreenElement) document.webkitExitFullscreen();
    fullLabel();
    return;
  }
  if (mode === 'guide' && live) setMode('tuned');
  // The whole screen goes, not just the video, so the banner and channel keys keep working.
  const ask = screen.requestFullscreen || screen.webkitRequestFullscreen;
  const fill = () => { document.body.classList.add('maxed'); fullLabel(); };      // iPhones have no full screen for pages
  if (ask) Promise.resolve(ask.call(screen)).catch(fill); else fill();
}
function fullLabel() {
  const t = isFull() ? 'Exit full screen' : 'Full screen';
  $('now-full').textContent = t;
  if (mode === 'tuned') banner();
}
const pageOf = (x) => ({ r: `https://v.redd.it/${x.v}`, y: `https://www.youtube.com/watch?v=${x.v}`, d: `https://www.dailymotion.com/video/${x.v}`, v: `https://vkvideo.ru/video${x.v}`, m: `https://vimeo.com/${x.v}`, s: `https://streamable.com/${x.v}`, a: `https://archive.org/details/${x.v}`, t: `https://rutube.ru/video/${x.v}/`, b: `https://www.bilibili.com/video/${x.v}`, n: `https://www.nicovideo.jp/watch/${x.v}`, p: `https://${x.v.split('/')[0]}/w/${x.v.split('/')[1]}`, i: `https://imgur.com/${x.v}`, w: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(x.v)}` })[x.p];
const outside = (href, t) => el('a', { href, textContent: t, target: '_blank', rel: 'noopener' });
const stamp = (s) => { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, t = String(Math.floor(s) % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${t}` : `${m}:${t}`; };
/** Where the broadcast has got to in a clip YouTube would not join partway. */
const missed = () => Math.min(live.item.d - 1, live.refused.offset + now() - live.refused.since);
/** youtube.com does honour the start time when its embedded player will not, so link there, at the current second. */
function joinLink() {
  const a = outside(pageOf(live.item), `Watch from ${stamp(missed())} on YouTube`);
  a.addEventListener('click', () => { a.href = `${pageOf(live.item)}&t=${Math.floor(missed())}s`; if (!player.paused()) player.toggle(); });
  a.href = `${pageOf(live.item)}&t=${Math.floor(missed())}s`;
  return a;
}
function captionLabel() {
  const b = $('now-cc'), can = live?.item?.p === 'y';
  b.disabled = !can;
  b.setAttribute('aria-pressed', can && captions);
  b.title = can ? 'Closed captions, if this video has them (C)' : 'This source has no captions to switch on';
}
function caption() {
  if (live?.item?.p !== 'y') { notice('This source has no captions to switch on'); return; }
  captions = !captions; store.set('captions', captions);
  player.setCaptions(captions); captionLabel();
  notice(captions ? 'Captions on, if this video has them' : 'Captions off');
}
function nowPlaying() {
  const x = live?.item;
  $('now').hidden = !x || mode === 'off';
  $('now').classList.toggle('away', mode !== 'tuned');       // keeps its space, so the set does not jump
  if (!x) return;
  const rest = `  \u2022  ${sportOf(x).n}  \u2022  CH ${String(ch).padStart(2, '0')} ${channel()?.call || ''}  \u2022  ${x.y}  \u2022  ${RATINGS[x.r]}  \u2022  `;
  const url = location.href.split('#')[0] + permaHash(ch, x.i);
  $('ticker').href = url;
  $('ticker').title = 'Copy a link to this video';
  const tape = $('tape');
  if (tape.firstChild.textContent !== x.t + rest) {
    for (const copy of tape.children) copy.replaceChildren(el('b', { textContent: x.t }), rest);      // two copies, so the loop has no seam
    tape.style.animation = 'none'; void tape.offsetWidth; tape.style.animation = '';
    tape.style.animationDuration = `${Math.max(8, tape.firstChild.offsetWidth / 70)}s`;
  }
  $('now-links').replaceChildren(...(live.refused ? [joinLink()] : []));
  captionLabel();
}

/* ---------- permalinks ---------- */
let pending = parseHash(location.hash);     // a link waiting for the power button
const linked = (link) => link && guide.items.find((x) => x.i === link.id);
function openLink(link) {
  const x = linked(link);
  if (!x) { notice('That video is no longer in the listings'); return; }
  if (x.r > filters.max) { notice(`That video is ${RATINGS[x.r]}, above the limit set in the Menu`); return; }
  if (channel(link.ch)) { ch = link.ch; store.set('ch', ch); }
  demand([x], x.t);
}
async function copyLink() {
  const url = $('ticker').href;
  history.replaceState(null, '', url);           // in the address bar too, without restarting the video
  try { await navigator.clipboard.writeText(url); } catch {
    // The clipboard API needs https or localhost; this older way works on a plain LAN address.
    const t = el('textarea', { value: url, readOnly: true, style: 'position:fixed;opacity:0' });
    document.body.append(t); t.select();
    const ok = document.execCommand('copy');
    t.remove();
    if (!ok) { notice('Could not copy. Right-click the ticker to copy the link.'); return; }
  }
  notice('Permalink copied');
}

/* ---------- on-screen graphics ---------- */
let osdTimer, noteTimer, volTimer, numTimer;
function banner(keep = 6000) {
  if (!live?.item) return;
  const x = live.item, c = channel();
  $('osd-ch').replaceChildren(live.demand ? 'VCR' : String(ch).padStart(2, '0'), el('small', { textContent: live.demand ? 'on demand' : c.call }));
  $('osd-title').textContent = x.t;
  $('osd-sub').textContent = `${sportOf(x).n} · ${x.l ? `found on ${PROVIDERS[x.p]}` : 'r/theocho'}, ${x.y}${x.q ? ' · silent clip' : ''}`;
  $('osd-rate').replaceChildren(el('span', { className: 'badge', textContent: RATINGS[x.r] }));
  $('osd-time').textContent = live.demand ? mins(x.d) : span(live.program);
  $('osd').hidden = false;
  clearTimeout(osdTimer);
  osdTimer = setTimeout(() => { $('osd').hidden = true; }, keep);
}
function notice(text) {
  $('notice').textContent = text; $('notice').hidden = false;
  clearTimeout(noteTimer); noteTimer = setTimeout(() => { $('notice').hidden = true; }, 3500);
}
function volume(d) {
  if (d) { vol = Math.max(0, Math.min(10, vol + d)); muted = false; } else muted = !muted;
  store.set('vol', vol);
  mix();
  $('volume').textContent = muted ? 'MUTE' : `VOLUME ${'█'.repeat(vol)}${'░'.repeat(10 - vol)}`;
  $('volume').hidden = false;
  clearTimeout(volTimer); if (!muted) volTimer = setTimeout(() => { $('volume').hidden = true; }, 1800);
}
let digits = '';
function digit(d) {
  digits = (digits + d).slice(-2);
  $('bignum').textContent = digits.padEnd(2, '-'); $('bignum').hidden = false;
  led(digits.padStart(2, '-'));
  clearTimeout(numTimer);
  numTimer = setTimeout(() => {
    const n = Number(digits); digits = ''; $('bignum').hidden = true;
    tune(n); led(String(ch).padStart(2, '0'));
    if (mode === 'guide') { sel.row = Math.max(0, channels.findIndex((c) => c.num === ch)); lastInput = now(); drawRows(); }
  }, digits.length === 2 ? 350 : 1300);
}
function led(t) { $('led-text').textContent = t; }

/* ---------- guide grid ---------- */
const slotNow = () => Math.floor(now() / SLOT);
function cellClass(p) {
  const top = Math.max(...p.items.slice(0, 40).map((x) => x.item.r));
  return p.kind === 'event' ? ' event' : top === 0 ? ' kid' : '';
}
function drawRows() {
  if (mode !== 'guide' || !schedule) return;
  const n = cols();
  screen.style.setProperty('--cols', n);
  $('g-times').replaceChildren(el('div', { className: 'cell slate', id: 'g-clock', textContent: clock(now()) }),
    ...Array.from({ length: n }, (_, i) => el('div', { className: 'cell slate', textContent: clock((windowStart + i) * SLOT) })));
  const make = (c, r) => el('div', { className: 'row', role: 'row' },
    el('div', { className: 'cell slate', role: 'rowheader' }, el('span', { textContent: `${String(c.num).padStart(2, '0')} ${c.call}` }), el('small', { textContent: c.name })),
    ...schedule.row(c.num, windowStart, n).map(({ program: p, from, span, cutLeft, cutRight }) => {
      const on = r === sel.row && sel.slot >= p.abs && sel.slot < p.abs + p.slots;
      const cell = el('div', { className: `cell prog${cellClass(p)}${on ? ' sel' : ''}`, role: 'gridcell', data: { row: r, slot: Math.max(p.abs, windowStart) } },
        el('span', { textContent: `${cutLeft ? '◄ ' : ''}${p.title}${cutRight ? ' ►' : ''}` }),
        el('small', { textContent: p.kind === 'event' ? `${sportOf(p.items[0].item).n} · ${mins(p.items[0].item.d)}` : guide.cats[sportOf(p.items[0].item).c].name }));
      cell.style.gridColumn = `${from + 2} / span ${span}`;
      if (on) cell.setAttribute('aria-selected', 'true');
      return cell;
    }));
  rowEls = channels.map(make);
  $('g-rows').replaceChildren(...rowEls);
  if (!channels.length) $('g-rows').replaceChildren(el('p', { textContent: 'Nothing matches these filters. Open the Menu and widen them.', style: 'padding:1em' }));
  $('g-foot').replaceChildren(el('span', { textContent: matchMedia('(pointer: coarse)').matches ? 'Tap a show to watch it' : 'Arrows browse · Enter watch · M menu · F full screen · S search' }), el('span', { textContent: `${channels.length} channels` }));
  info();
}
const browsing = () => now() - lastInput < 20;
function selected(at = sel) {
  const c = channels[at.row];
  return c && { c, p: schedule.at(c.num, at.slot) };
}
function info(at) {
  if (mode !== 'guide') return;
  const s = selected(at);
  if (!s?.p) { $('gi-title').textContent = 'Off the air'; $('gi-when').textContent = $('gi-desc').textContent = ''; $('gi-meta').replaceChildren(); return; }
  const { c, p } = s;
  const airing = slotNow() >= p.abs && slotNow() < p.abs + p.slots;
  const x = airing && c.num === ch && live?.item && !live.demand ? live.item : airing ? schedule.now(c.num, now()).item : p.items[0].item;
  $('gi-when').textContent = `${String(c.num).padStart(2, '0')} ${c.call} · ${span(p)}`;
  $('gi-title').textContent = p.title;
  const worst = Math.max(...p.items.slice(0, 40).map((q) => q.item.r));
  $('gi-meta').replaceChildren(el('span', { className: 'badge', textContent: RATINGS[worst] }), el('span', { textContent: guide.cats[sportOf(x).c].name }), el('span', { textContent: `${p.items.length} ${p.items.length === 1 ? 'video' : 'videos'}` }));
  $('gi-desc').textContent = `${airing ? 'Now' : 'Opens with'}: ${x.t} (${x.y})`;
}
function crawl(t) {
  requestAnimationFrame(crawl);
  if (mode !== 'guide' || !rowEls.length || !$('panel').hidden) { crawl.t = t; return; }
  const dt = Math.min(100, t - (crawl.t || t)); crawl.t = t;
  const h = rowEls[0].offsetHeight, total = h * channels.length, view = $('g-window').clientHeight;
  if (browsing()) {
    let goal = Math.max(0, sel.row * h - (view - h) / 2);
    goal = Math.min(goal, Math.max(0, total - view));
    scroll += (goal - scroll) * Math.min(1, dt / 90);
  } else if (total > view && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // The slow roll of the old guide channel: down to the last channel, a rest, then back up. It never wraps.
    if (t >= (crawl.rest || 0)) {
      scroll += (crawl.up ? -1 : 1) * dt * h / 2600;
      if (scroll >= total - view || scroll <= 0) { crawl.up = scroll > 0; crawl.rest = t + 4000; }
    }
    scroll = Math.max(0, Math.min(total - view, scroll));
  }
  $('g-rows').style.transform = `translateY(${-scroll}px)`;
}
function move(dr, dc) {
  lastInput = now();
  if (dr) sel.row = Math.max(0, Math.min(channels.length - 1, sel.row + dr));     // the list ends at both ends
  if (dc && channels.length) {
    const p = schedule.at(channels[sel.row].num, sel.slot);
    sel.slot = dc > 0 ? p.abs + p.slots : p.abs - 1;
    sel.slot = Math.max(slotNow(), Math.min(slotNow() + 336, sel.slot));
    if (sel.slot >= windowStart + cols()) windowStart = sel.slot - cols() + 1;
    if (sel.slot < windowStart) windowStart = sel.slot;
  }
  drawRows();
}
function choose() {
  const s = selected();
  if (!s?.p) return;
  if (slotNow() >= s.p.abs && slotNow() < s.p.abs + s.p.slots) { if (s.c.num !== ch || !inStep()) tune(s.c.num); setMode('tuned'); }
  else { ch = s.c.num; demand([...new Set(s.p.items.map((x) => x.item))], s.p.title); notice(`Not on until ${clock(s.p.abs * SLOT)}. Playing it from tape.`); }
}

/* ---------- picture in picture ---------- */
// Off: keep browsers from popping the video out when you switch tabs. Firefox and LibreWolf can do that by
// themselves, but skip paused videos and ones under 140 px. So our own player shrinks while its tab is hidden, and
// YouTube, which hears about the new size too late, pauses for a third of a second. Other embeds offer no way to do either.
// On: leave the browser to it, and ask Chrome to pop out the clips we play ourselves.
let pip = store.get('pip', false);
function away() { $('mount').classList.toggle('nopip', !pip && document.visibilityState === 'hidden'); void $('mount').offsetWidth;
  if (!pip && document.visibilityState === 'hidden') player.blink();
}
function setPip(on) {
  pip = on; store.set('pip', on);
  player.pip = on; if (player.video) player.video.disablePictureInPicture = !on;
  try { navigator.mediaSession?.setActionHandler('enterpictureinpicture', on ? () => player.video?.requestPictureInPicture() : null); } catch { /* not in this browser */ }
  if (!on && document.pictureInPictureElement) document.exitPictureInPicture();
}

/* ---------- panels ---------- */
let returnFocus;
function openPanel(name, title, body) {
  closePanel();
  const p = $('panel');
  p.dataset.name = name;
  p.setAttribute('aria-label', title);
  p.replaceChildren(el('header', {}, el('h2', { textContent: title }), el('button', { type: 'button', textContent: 'Close', onclick: closePanel })), el('div', { className: 'body' }, ...body.filter(Boolean)));
  p.hidden = false;
  returnFocus = document.activeElement;
  (p.querySelector('.body input, .body button, .body a') || p.querySelector('button')).focus();
}
function closePanel() {
  if ($('panel').hidden) return;
  $('panel').hidden = true; $('panel').dataset.name = '';
  screen.focus({ preventScroll: true });
}
const group = (label, hint, ...kids) => el('fieldset', {}, el('legend', { textContent: label }), el('div', { className: 'opts' }, ...kids), hint ? el('p', { className: 'hint', textContent: hint }) : null);
const toggle = (text, on, fn, off = false) => { const b = el('button', { type: 'button', textContent: text, onclick: fn, disabled: off }); b.setAttribute('aria-pressed', on); return b; };
const pick = (label, value, options, fn) => {
  const s = el('select', { onchange: () => fn(s.value) }, ...options.map(([v, t]) => el('option', { value: v, textContent: t, selected: String(v) === String(value) })));
  s.setAttribute('aria-label', label);
  return s;
};

let unlocked = false;
function apply(patch) {
  Object.assign(filters, patch);
  store.set('filters', filters);
  const n = rebuild();
  menu();
  if (n && mode !== 'off') tune(ch);
}
function menu() {
  const keep = $('panel').dataset.name === 'menu' ? $('panel').querySelector('.body').scrollTop : 0;
  const pin = store.get('pin', '');
  const locked = !!pin && !unlocked;
  const years = Array.from({ length: guide.to - guide.from + 1 }, (_, i) => [guide.from + i, String(guide.from + i)]);
  const flip = (k, v) => () => apply({ [k]: filters[k].includes(v) ? filters[k].filter((x) => x !== v) : [...filters[k], v] });
  const total = guide.items.filter((x) => !hidden.has(x.i) && allowed(x, filters, guide.sports)).length;
  const pinBox = el('input', { type: 'password', inputMode: 'numeric', maxLength: 4, size: 4, autocomplete: 'off' });
  pinBox.setAttribute('aria-label', 'Four digit PIN');
  const pinGo = () => {
    if (!/^\d{4}$/.test(pinBox.value)) { notice('The PIN is four digits'); return; }
    if (!pin) { store.set('pin', pinBox.value); unlocked = false; notice('Parental lock is on'); }
    else if (pinBox.value === pin) unlocked = true; else { notice('Wrong PIN'); return; }
    $('lamp-lock').classList.add('on'); menu();
  };
  openPanel('menu', 'Main menu', [
    group('Parental control', locked ? 'Locked. Enter the PIN to change ratings.' : 'Ratings are estimates from the sport, the title and the source site. TV-G is only given to sports known to be tame; anything unrecognised is TV-PG or higher.',
      ...['Kids: TV-G only', 'Up to TV-PG', 'Up to TV-14', 'Everything'].map((t, i) => toggle(t, filters.max === i, () => apply({ max: i }), locked)),
      el('span', { textContent: 'PIN' }), pinBox, el('button', { type: 'button', textContent: !pin ? 'Set lock' : locked ? 'Unlock' : 'Unlocked', disabled: !!pin && !locked, onclick: pinGo }),
      pin && !locked ? el('button', { type: 'button', textContent: 'Remove lock', onclick: () => { store.set('pin', ''); $('lamp-lock').classList.remove('on'); menu(); } }) : null,
      pin && !locked ? el('button', { type: 'button', textContent: 'Lock now', onclick: () => { unlocked = false; menu(); } }) : null),
    group('Years', 'The year a clip was posted to r/theocho, or uploaded if we found it elsewhere.',
      pick('From year', filters.y0, years, (v) => apply({ y0: +v, y1: Math.max(+v, filters.y1) })), el('span', { textContent: 'to' }),
      pick('To year', filters.y1, years, (v) => apply({ y1: +v, y0: Math.min(+v, filters.y0) }))),
    group('Sound', 'Some old clips were posted with no sound track at all. The guide leaves them out unless you ask for them.',
      toggle('Only clips with sound', !filters.silent, () => apply({ silent: false })), toggle('Include silent clips', filters.silent, () => apply({ silent: true }))),
    group('Kinds of sport', '', ...guide.cats.map((c, i) => toggle(c.name, !filters.catsOff.includes(i), flip('catsOff', i)))),
    group('Length', '', ...Object.entries(LENGTHS).map(([k, t]) => toggle(t, filters.len === k, () => apply({ len: k })))),
    group('Footage', 'Found footage is what we located for each sport beyond the original post.',
      ...[['all', 'All'], ['reddit', 'Posted to r/theocho'], ['found', 'Found footage']].map(([k, t]) => toggle(t, filters.origin === k, () => apply({ origin: k })))),
    group('Sources', '', ...[...new Set(guide.items.map((x) => x.p))].map((p) => toggle(PROVIDERS[p], !filters.srcOff.includes(p), flip('srcOff', p)))),
    group('Reddit score', '', ...[0, 50, 250, 1000].map((n) => toggle(n ? `${n}+` : 'Any', filters.min === n, () => apply({ min: n })))),
    group('Guide music', '', toggle('On', music, () => { music = true; store.set('music', true); mix(); menu(); }), toggle('Off', !music, () => { music = false; store.set('music', false); mix(); menu(); })),
    group('Picture in picture when you switch tabs', 'On lets your browser keep the video in a small window. Your browser has to support it, and may need its own setting turned on.',
      toggle('On', pip, () => { setPip(true); menu(); }), toggle('Off', !pip, () => { setPip(false); menu(); })),
    group('Reset', `${total.toLocaleString()} of ${guide.items.length.toLocaleString()} videos match on ${channels.length} channels. Listings built ${guide.built}.`,
      el('button', { type: 'button', textContent: 'Clear filters', onclick: () => apply({ ...defaults(guide), max: locked ? filters.max : 2 }) }),
      hidden.size && !locked ? el('button', { type: 'button', textContent: `Restore ${hidden.size} hidden`, onclick: () => { hidden = new Set(); store.set('hidden', []); apply({}); } }) : null),
  ]);
  $('panel').querySelector('.body').scrollTop = keep;
}
function search() {
  const box = el('input', { type: 'search', placeholder: 'Sport or title', autocomplete: 'off' });
  box.setAttribute('aria-label', 'Search sports and videos');
  const list = el('ul', { className: 'hits' });
  const pool = guide.items.filter((x) => main(x) && !hidden.has(x.i) && !dead.has(x.i) && allowed(x, filters, guide.sports));
  const by = new Map();
  for (const x of pool) { if (!by.has(x.s)) by.set(x.s, []); by.get(x.s).push(x); }
  const hit = (name, note, fn) => el('li', {}, el('button', { type: 'button', onclick: fn }, el('span', { textContent: name }), el('small', { textContent: note })));
  const go = (items, title) => { closePanel(); demand(items, title); };
  const draw = () => {
    const words = box.value.toLowerCase().split(/\s+/).filter(Boolean);
    const has = (t) => words.every((w) => t.toLowerCase().includes(w));
    const sports = [...by].filter(([s]) => has(guide.sports[s].n)).sort((a, b) => guide.sports[a[0]].n.localeCompare(guide.sports[b[0]].n));
    const videos = words.length ? pool.filter((x) => has(x.t)).sort((a, b) => b.u - a.u).slice(0, 60) : [];
    list.replaceChildren(
      ...sports.map(([s, v]) => hit(guide.sports[s].n, `${v.length} ${v.length === 1 ? 'video' : 'videos'}`, () => go(v.slice().sort((a, b) => b.u - a.u), guide.sports[s].n))),
      ...videos.map((x) => hit(x.t, `${x.y} · ${mins(x.d)} · ${RATINGS[x.r]}`, () => go([x], x.t))));
    if (!list.children.length) list.append(el('li', { textContent: 'No matches with your current filters.' }));
  };
  box.addEventListener('input', draw);
  draw();
  openPanel('demand', 'Search', [box, list]);
}
function details() {
  const x = mode === 'guide' && browsing() && selected()?.p && !(selected().c.num === ch) ? selected().p.items[0].item : live?.item;
  if (!x) return;
  const rows = [['Title', x.t], ['Sport', `${sportOf(x).n} (${guide.cats[sportOf(x).c].name})`], ['Rating', `${RATINGS[x.r]}: ${x.w}`], ['Length', mins(x.d)], [x.l ? 'Uploaded' : 'Posted', x.m]];
  if (!x.l) rows.push(['Score', x.u.toLocaleString()]);
  openPanel('info', 'Programme info', [
    el('dl', {}, ...rows.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]),
      el('dt', { textContent: 'Source' }), el('dd', {}, outside(pageOf(x), PROVIDERS[x.p]))),
    x.p === 'y' && x === live?.item && mode === 'tuned' ? group('', 'For skipping an ad, captions or picture quality. Hands the mouse to YouTube for 20 seconds.', el('button', { type: 'button', textContent: 'Use YouTube controls', onclick: () => { closePanel(); player.wake(); } })) : null,
    group('', 'Hides it on this device only. Useful when a rating is wrong.', el('button', { type: 'button', textContent: 'Hide this video', onclick: () => { hidden.add(x.i); store.set('hidden', [...hidden]); closePanel(); rebuild(); tune(ch); } }),
      el('button', { type: 'button', textContent: `More ${sportOf(x).n}`, onclick: () => { const v = guide.items.filter((q) => main(q) && q.s === x.s && q.i !== x.i && !hidden.has(q.i) && allowed(q, filters, guide.sports)); if (v.length) { closePanel(); demand(v, sportOf(x).n); } else notice('That is all we have'); } }))]);
}

/* ---------- input ---------- */
const keys = {
  power,
  guide: () => { closePanel(); if (mode === 'guide') { if (live) setMode('tuned'); } else { if (live?.demand) tune(ch); setMode('guide'); led(String(ch).padStart(2, '0')); } },
  menu: () => ($('panel').dataset.name === 'menu' ? closePanel() : menu()),
  demand: () => ($('panel').dataset.name === 'demand' ? closePanel() : search()),
  info: () => ($('panel').dataset.name === 'info' ? closePanel() : (mode === 'tuned' && $('osd').hidden) ? banner() : details()),
  chup: () => { step(1); syncRow(); }, chdown: () => { step(-1); syncRow(); },
  volup: () => volume(1), voldown: () => volume(-1), mute: () => volume(0), skip, full, cc: caption,
};
function syncRow() { if (mode === 'guide') { sel = { row: channels.findIndex((c) => c.num === ch), slot: slotNow() }; windowStart = slotNow(); lastInput = now(); drawRows(); } }
function press(k) {
  if (mode === 'off' && k !== 'power') { power(); return; }
  if (k !== 'power') audio?.resume();
  keys[k]();
}
$('keys').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return;
  press(b.dataset.key);
  // After a mouse click the keyboard goes back to the TV; otherwise Enter would press this button again.
  if (e.detail && $('panel').hidden) screen.focus({ preventScroll: true });
});
// An embedded player in the preview window must not hold the keyboard while the guide is up.
addEventListener('blur', () => setTimeout(() => { if (mode === 'guide' && document.activeElement?.tagName === 'IFRAME') screen.focus({ preventScroll: true }); }, 0));
$('big-power').addEventListener('click', power);
$('now-full').addEventListener('click', full);
$('now-cc').addEventListener('click', caption);
$('ticker').addEventListener('click', (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); copyLink(); });
addEventListener('hashchange', () => { const l = parseHash(location.hash); if (!l) return; if (mode === 'off') { pending = l; invite(); } else { closePanel(); openLink(l); } });
document.addEventListener('visibilitychange', away);
$('shrink').addEventListener('click', full);
$('video').addEventListener('dblclick', full);
for (const e of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(e, fullLabel);
$('g-rows').addEventListener('click', (e) => {
  const c = e.target.closest('.prog');
  if (!c) return;
  sel = { row: +c.dataset.row, slot: Math.max(slotNow(), +c.dataset.slot) }; lastInput = now();
  choose();
});
$('g-rows').addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse') return;
  const c = e.target.closest('.prog');
  if (!c || browsing()) return;
  info({ row: +c.dataset.row, slot: +c.dataset.slot });          // describe it; only a click or the arrows select
});
$('g-window').addEventListener('wheel', (e) => { e.preventDefault(); if (now() - (move.w || 0) > 0.07) { move.w = now(); move(Math.sign(e.deltaY), 0); } }, { passive: false });
let touchY = null;
$('g-window').addEventListener('touchstart', (e) => { touchY = e.touches[0].clientY; }, { passive: true });
$('g-window').addEventListener('touchmove', (e) => {
  const d = touchY - e.touches[0].clientY, h = rowEls[0]?.offsetHeight || 50;
  if (Math.abs(d) > h * 0.7) { touchY = e.touches[0].clientY; move(Math.sign(d), 0); }
}, { passive: true });
$('video').addEventListener('click', () => { if (mode === 'guide') setMode('tuned'); else if (mode === 'tuned') banner(); });
$('paused').addEventListener('click', () => { pause(); screen.focus({ preventScroll: true }); });

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
  if (e.key === 'Escape') { if (isFull() && $('panel').hidden) { if (document.body.classList.contains('maxed')) full(); return; } if (!$('panel').hidden) closePanel(); else if (mode === 'tuned') keys.guide(); return; }
  if (typing) return;
  const open = !$('panel').hidden;
  // In the guide, Enter always means the highlighted show, unless you tabbed to a button yourself.
  const onButton = /^(BUTTON|A)$/.test(e.target.tagName) && e.target.matches(':focus-visible');
  const k = e.key.toLowerCase();
  const named = { p: 'power', g: 'guide', m: 'menu', s: 'demand', i: 'info', pageup: 'chup', pagedown: 'chdown', '+': 'volup', '=': 'volup', '-': 'voldown', x: 'mute', n: 'skip', f: 'full', c: 'cc' }[k];
  if (named) { e.preventDefault(); press(named); return; }
  if (open || mode === 'off') return;
  if (/^\d$/.test(k)) { digit(k); return; }
  if ((k === 'enter' || k === ' ') && onButton) return;
  if (k === ' ') { e.preventDefault(); pause(); return; }
  if (mode === 'guide') {
    const d = { arrowup: [-1, 0], arrowdown: [1, 0], arrowleft: [0, -1], arrowright: [0, 1] }[k];
    if (d) { e.preventDefault(); move(...d); } else if (k === 'enter') { e.preventDefault(); choose(); }
  } else {
    const d = { arrowup: 'chup', arrowdown: 'chdown', arrowleft: 'voldown', arrowright: 'volup', enter: 'info' }[k];
    if (d) { e.preventDefault(); press(d); }
  }
});

/* ---------- clockwork ---------- */
let lastSlot = 0;
setInterval(() => {
  if (mode === 'off') { led(clock(now()).replace(/\s?[AP]M/i, '').padStart(5, ' ')); return; }
  if (mode === 'guide') {
    const c = $('g-clock'); if (c) c.textContent = clock(now(), cols() > 2);
    if (!browsing() && windowStart !== slotNow()) { windowStart = slotNow(); sel.slot = slotNow(); drawRows(); }
    if (slotNow() !== lastSlot) { if (sel.slot < slotNow()) sel.slot = slotNow(); if (windowStart < slotNow()) windowStart = slotNow(); drawRows(); }
    if (!browsing() && channels[sel.row]?.num !== ch) { syncRow(); lastInput = 0; }
  }
  lastSlot = slotNow();
  if (live?.item && mode === 'tuned') {
    const p = player.position();
    $('osd-bar').firstChild.style.width = `${Math.min(100, (p / live.item.d) * 100)}%`;
  }
}, 1000);
addEventListener('resize', () => drawRows());

function invite() {
  const x = linked(pending);
  $('big-power').textContent = x ? 'Turn on the TV and watch' : 'Turn on the TV';
  $('invite').textContent = x ? x.t : '';
}

/* ---------- start ---------- */
player = new Player($('mount'), {
  start: (item) => { failures = 0; if (!veils(item)) { reveal(); $('paused').hidden = true; } },    // the others say when through cover()
  cover: (what) => { if (what === 'pause') snow(false); else if (!what) reveal(); else if (!snowing) snow(true);
    mix(); $('paused').hidden = what !== 'pause' || mode !== 'tuned'; },
  covered: () => !!snowing || !$('paused').hidden,
  end: advance,
  fail: onFail,
  cut: handoff,
  refused: (offset) => {
    live.refused = { offset, since: now() };
    nowPlaying();
    if (mode === 'tuned') notice('YouTube will only play the start of this here. The link under the picture opens it at the right point.');
  },
});
player.setCaptions(captions);
try {
  const r = await fetch('data/guide.json');
  if (!r.ok) throw new Error(r.status);
  guide = await r.json();
  // VK answers "Access denied" to pages opened by a bare IP address; any host name is fine.
  if (/^[\d.]+$|^\[/.test(location.hostname)) guide.items = guide.items.filter((x) => x.p !== 'v');
  // Bilibili gives phones a different player, which does not start by itself and often shows an error. This is its own test for a phone.
  if (/AppleWebKit.*Mobile/.test(navigator.userAgent)) guide.items = guide.items.filter((x) => x.p !== 'b');
  filters = { ...defaults(guide), ...store.get('filters', {}) };
  filters.y0 = Math.max(guide.from, filters.y0); filters.y1 = Math.min(guide.to, filters.y1);
  rebuild();
  setPip(pip);
  invite();
  requestAnimationFrame(crawl);
  led(clock(now()).replace(/\s?[AP]M/i, ''));
  document.documentElement.dataset.ready = '1';
} catch (e) {
  console.error(e);
  $('big-power').disabled = true;
  $('big-power').textContent = 'The listings did not load. Reload to try again.';
}
