import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSpotifyPlaylistLink as parse } from '../src/spotify.js';

const ID = '37i9dQZF1DXcBWIGoYBM5M';
test('accepts the usual playlist link shapes', () => {
  for (const t of [`https://open.spotify.com/playlist/${ID}`, `https://open.spotify.com/playlist/${ID}?si=abc123def`, `  https://open.spotify.com/intl-de/playlist/${ID}  `,
    `https://open.spotify.com/embed/playlist/${ID}?utm_source=generator`, `spotify:playlist:${ID}`]) assert.deepEqual(parse(t), { ok: true, id: ID }, t);
});
test('rejects everything else with a reason', () => {
  for (const t of ['', 'hello', `http://open.spotify.com/playlist/${ID}`, `https://evil.com/playlist/${ID}`, `https://open.spotify.com.evil.com/playlist/${ID}`,
    `https://open.spotify.com/album/${ID}`, `https://open.spotify.com/track/${ID}`, 'https://open.spotify.com/playlist/short', 'https://spotify.link/AbCdEf',
    `https://u:p@open.spotify.com/playlist/${ID}`, 'javascript:alert(1)']) { const r = parse(t); assert.equal(r.ok, false, t); assert.ok(r.reason.length > 5); }
});
