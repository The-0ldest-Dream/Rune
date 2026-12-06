// Matching a missing song (a faded placeholder from a backup) to a YouTube result. Pure functions, no network.
import { UNKNOWN } from './util.js';

/** Comma rule: if a song's name has a comma, everything from the comma on is dropped ("Nevada, feat. X" → "Nevada"). */
export const cleanTitle = (t) => String(t || '').split(',')[0].trim();

/** First artist only ("A, B" / "A; B" → "A"); unknown artists give ''. */
export const firstArtist = (a) => { const x = String(a || '').split(/[;,]/)[0].trim(); return x && x !== UNKNOWN ? x : ''; };

export const buildQuery = (g) => `${firstArtist(g.artist)} ${cleanTitle(g.title)}`.replace(/\s+/g, ' ').trim();

/** File name used for the downloaded song: "Artist - Title.m4a", with the comma rule applied and unsafe characters removed. */
export function downloadName(g) {
  const clean = (s) => s.replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim();
  const name = [clean(firstArtist(g.artist)), clean(cleanTitle(g.title))].filter(Boolean).join(' - ').replace(/[. ]+$/g, '').slice(0, 120);
  return `${name || 'Unknown'}.m4a`;
}

const strip = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const tokens = (s) => strip(s).replace(/[([{][^)\]}]*[)\]}]/g, ' ').replace(/\b(feat|ft|featuring)\b.*$/, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
const BAD = ['live', 'cover', 'remix', 'karaoke', 'instrumental', 'slowed', 'sped', 'reverb', '8d', 'nightcore', 'reaction', 'tutorial', 'lesson', 'mashup', 'album', 'playlist', 'compilation', 'hour', 'hours', 'acoustic', 'piano'];

/** 0..~1.2: how likely this result is the original audio of the missing song. */
export function scoreCandidate(g, v) {
  const want = tokens(cleanTitle(g.title));
  const have = new Set(tokens(v.title));
  const coverage = want.length ? want.filter((w) => have.has(w)).length / want.length : 0;
  const artist = tokens(firstArtist(g.artist));
  const hay = new Set([...tokens(v.title), ...tokens(v.channel)]);
  const artistHit = artist.length ? (artist.filter((w) => hay.has(w)).length / artist.length >= 0.6 ? 1 : 0) : 0.5;
  let s = 0.5 * coverage + 0.3 * artistHit;
  if (g.duration > 0 && v.durationSec > 0) {
    const d = Math.abs(v.durationSec - g.duration) / g.duration;
    s += d <= 0.04 ? 0.3 : d <= 0.1 ? 0.15 : d > 0.25 ? -0.4 : 0;
  }
  const own = new Set(tokens(g.title));
  s -= Math.min(0.6, 0.3 * BAD.filter((b) => have.has(b) && !own.has(b)).length);
  if (/ - topic$/i.test(v.channel)) s += 0.1;
  else if (/vevo$/i.test(v.channel)) s += 0.05;
  return { score: s, coverage };
}

/** The best result if it is a confident match, otherwise null (the person then skips it or searches by hand). */
export function pickBest(g, results) {
  let best = null;
  for (const v of results || []) {
    if (v.ageRestricted) continue;
    const { score, coverage } = scoreCandidate(g, v);
    if (!best || score > best.score) best = { item: v, score, coverage };
  }
  return best && best.score >= 0.6 && best.coverage >= 0.6 ? best : null;
}
