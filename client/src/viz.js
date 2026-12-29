// Pure maths for the bar visualiser (kept free of DOM/Web Audio so it can be unit-tested).

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Log-spaced frequency bands → FFT bin ranges. Each band is { a, b (exclusive), f (centre Hz) }; every band has at least one bin. */
export function bandEdges(bars, sampleRate, fftSize, fMin = 40, fMax = 16000) {
  const bins = fftSize / 2, binHz = sampleRate / 2 / bins;
  const top = Math.min(fMax, (sampleRate / 2) * 0.98);
  const at = (i) => fMin * (top / fMin) ** (i / bars);
  const out = [];
  for (let i = 0; i < bars; i++) {
    const f0 = at(i), f1 = at(i + 1);
    let b = Math.min(bins, Math.max(Math.floor(f0 / binHz) + 1, Math.ceil(f1 / binHz)));
    const a = Math.min(Math.floor(f0 / binHz), b - 1);
    out.push({ a: Math.max(0, a), b, f: Math.sqrt(f0 * f1) });
  }
  return out;
}

/**
 * dB spectrum (AnalyserNode.getFloatFrequencyData) → 0..1 level per band.
 * `tilt` adds dB per octave above `pivot`, because real music falls off towards the treble and the right-hand bars would otherwise barely move.
 */
export function bandLevels(db, edges, { minDb = -88, maxDb = -30, tilt = 3, pivot = 500 } = {}) {
  return edges.map(({ a, b, f }) => {
    let peak = -Infinity;
    for (let k = a; k < b; k++) if (db[k] > peak) peak = db[k];
    if (!Number.isFinite(peak)) return 0;
    const boost = f > pivot ? Math.log2(f / pivot) * tilt : 0;
    return clamp01((peak + boost - minDb) / (maxDb - minDb));
  });
}

/** Frame-rate independent smoothing: quick to rise (attack), slower to fall (release). Time constants in ms. */
export function follow(prev, target, dtMs, attackMs = 40, releaseMs = 240) {
  const tau = target > prev ? attackMs : releaseMs;
  return prev + (target - prev) * (1 - Math.exp(-Math.max(0, dtMs) / tau));
}

/** True once every level is at (or within `eps` of) the idle floor, so the draw loop can stop. */
export const settled = (levels, floor = 0.04, eps = 0.004) => levels.every((v) => v - floor <= eps);

/** Neighbour smoothing (1-2-1 kernel) so adjacent bands flow into each other instead of standing as separate bars. */
export const spread = (v) => v.map((x, i, a) => 0.25 * (a[i - 1] ?? x) + 0.5 * x + 0.25 * (a[i + 1] ?? x));

/** 0→1→0 window across n points: the wave narrows to a point at both ends, giving the lens shape. */
export const taper = (n, power = 0.7) => Array.from({ length: n }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / n) ** power);
