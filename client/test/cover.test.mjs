import test from 'node:test';
import assert from 'node:assert/strict';
import { centerSquare } from '../src/cover.js';

test('16:9 thumbnails: the biggest centred square, nothing cut off vertically', () => {
  assert.deepEqual(centerSquare(1280, 720), { sx: 280, sy: 0, side: 720 });
  assert.deepEqual(centerSquare(320, 180), { sx: 70, sy: 0, side: 180 });
});
test('4:3 thumbnails with black bars: the square comes from the picture area only', () => {
  const r = centerSquare(480, 360, true);
  assert.equal(r.side, 270); assert.equal(r.sy, 45); assert.equal(r.sx, 105);          // starts below the top bar, ends above the bottom bar
  assert.ok(r.sy >= 45 && r.sy + r.side <= 360 - 45);
  const s = centerSquare(640, 480, true); assert.ok(s.sy >= 60 && s.sy + s.side <= 420);
});
test('odd sizes never produce an empty or out-of-range square', () => {
  for (const [w, h, l] of [[1, 1, false], [50, 10, true], [10, 500, false]]) { const r = centerSquare(w, h, l); assert.ok(r.side >= 1 && r.sx >= 0 && r.sy >= 0 && r.sx + r.side <= w + 1 && r.sy + r.side <= h + 1, `${w}x${h}`); }
});
