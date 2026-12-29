import test from 'node:test';
import assert from 'node:assert/strict';
import { bandEdges, bandLevels, follow, settled } from '../src/viz.js';

test('bandEdges: ascending, contiguous-ish, at least one bin each, inside the spectrum', () => {
  for (const [bars, sr, fft] of [[32, 48000, 2048], [56, 44100, 2048], [40, 48000, 512]]) {
    const e = bandEdges(bars, sr, fft);
    assert.equal(e.length, bars);
    let prevF = 0;
    for (const { a, b, f } of e) {
      assert.ok(b > a, 'non-empty band');
      assert.ok(a >= 0 && b <= fft / 2, 'within bin range');
      assert.ok(f > prevF, 'centre frequencies rise');
      prevF = f;
    }
    assert.ok(e[0].f < 100 && e[bars - 1].f > 8000);
  }
});

test('bandEdges: low bands are narrower than high bands (log spacing)', () => {
  const e = bandEdges(32, 48000, 2048);
  assert.ok(e[31].b - e[31].a > e[0].b - e[0].a);
});

test('bandLevels: silence and -Infinity give 0, loud gives 1, always within 0..1', () => {
  const e = bandEdges(16, 48000, 1024);
  assert.ok(bandLevels(new Float32Array(512).fill(-Infinity), e).every((v) => v === 0));
  assert.ok(bandLevels(new Float32Array(512).fill(-140), e).every((v) => v === 0));
  assert.ok(bandLevels(new Float32Array(512).fill(0), e).every((v) => v === 1));
  const mid = bandLevels(new Float32Array(512).fill(-60), e);
  assert.ok(mid.every((v) => v >= 0 && v <= 1));
});

test('bandLevels: tilt lifts treble bands relative to bass for the same dB', () => {
  const e = bandEdges(16, 48000, 1024);
  const flat = bandLevels(new Float32Array(512).fill(-70), e, { tilt: 0 });
  const tilted = bandLevels(new Float32Array(512).fill(-70), e, { tilt: 3 });
  assert.equal(tilted[0], flat[0]);
  assert.ok(tilted[15] > flat[15]);
});

test('follow: rises faster than it falls, never overshoots, is frame-rate independent', () => {
  const up = follow(0, 1, 16), down = follow(1, 0, 16);
  assert.ok(up > 1 - down, 'attack faster than release');
  assert.ok(up <= 1 && down >= 0);
  let a = 0; for (let i = 0; i < 10; i++) a = follow(a, 1, 8);
  const b = follow(0, 1, 80);
  assert.ok(Math.abs(a - b) < 1e-9);
  assert.equal(follow(0.3, 0.3, 16), 0.3);
  assert.equal(follow(0.2, 0.9, 0), 0.2);
});

test('settled: true only when everything is at the floor', () => {
  assert.equal(settled([0.04, 0.041, 0.04]), true);
  assert.equal(settled([0.04, 0.2]), false);
  assert.equal(settled([]), true);
});

import { spread, taper } from '../src/viz.js';
test('spread: keeps the overall level, softens spikes, never leaves 0..1', () => {
  const out = spread([0, 0, 1, 0, 0]);
  assert.deepEqual(out, [0, 0.25, 0.5, 0.25, 0]);
  assert.ok(spread([1, 1, 1]).every((v) => v === 1));
  assert.equal(spread([]).length, 0);
});
test('taper: small at the ends, 1 in the middle, symmetric', () => {
  const t = taper(9);
  assert.ok(t[0] < 0.5 && t[8] < 0.5 && t[4] > 0.99);
  for (let i = 0; i < 9; i++) assert.ok(Math.abs(t[i] - t[8 - i]) < 1e-12);
});
