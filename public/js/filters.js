// Which videos are allowed on air. Pure functions, shared by the app and the tests.
export const RATINGS = ['TV-G', 'TV-PG', 'TV-14', 'TV-MA'];
export const PROVIDERS = { r: 'Reddit', y: 'YouTube', d: 'Dailymotion', v: 'VK Video', m: 'Vimeo', s: 'Streamable', a: 'Internet Archive', t: 'Rutube', b: 'Bilibili', n: 'Niconico', p: 'PeerTube', w: 'Wikimedia Commons', i: 'Imgur' };
export const LENGTHS = { any: 'Any length', short: 'Under 5 min', mid: '5 to 20 min', long: 'Over 20 min' };

export const defaults = (guide) => ({
  max: 2, y0: guide.from, y1: guide.to, catsOff: [], srcOff: [], len: 'any', origin: 'all', min: 0, silent: false,
});

export function allowed(x, f, sports) {
  if (x.r > f.max) return false;
  if (x.q && !f.silent) return false;         // q: the file has no sound track
  if (x.y < f.y0 || x.y > f.y1) return false;
  if (f.catsOff.includes(sports[x.s].c)) return false;
  if (f.srcOff.includes(x.p)) return false;
  if (f.origin === 'reddit' && x.l) return false;
  if (f.origin === 'found' && !x.l) return false;
  if (f.len === 'short' && x.d >= 300) return false;
  if (f.len === 'mid' && (x.d < 300 || x.d >= 1200)) return false;
  if (f.len === 'long' && x.d < 1200) return false;
  if (f.min && !x.l && x.u < f.min) return false;
  return true;
}

/** Does a video belong on a channel? `q` is the channel's rule from guide.json. */
export function onChannel(x, q, sports) {
  if (q.cats && !q.cats.includes(sports[x.s].c)) return false;
  if (q.maxRating !== undefined && x.r > q.maxRating) return false;
  if (q.minLen && x.d < q.minLen) return false;
  if (q.maxLen && x.d > q.maxLen) return false;
  if (q.minScore && !(x.u >= q.minScore)) return false;
  if (q.before && x.y >= q.before) return false;
  return true;
}
