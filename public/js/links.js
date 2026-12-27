// Permalinks: "#ch08/1m1vfhr" is channel 8 showing that video. Kept in the address after "#", so any
// static host serves them. Pure functions, shared by the app and the tests.
export const permaHash = (ch, id) => `#ch${String(ch).padStart(2, '0')}/${encodeURIComponent(id)}`;

export function parseHash(hash) {
  const m = /^#ch(\d{1,3})\/(.+)$/.exec(hash || '');
  if (!m) return null;
  try { return { ch: Number(m[1]), id: decodeURIComponent(m[2]) }; } catch { return null; }
}
