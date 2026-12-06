// "Aurora wave" visualiser: three smooth, mirrored layers coloured from the cover. Reads a fine analyser from the audio engine,
// groups it into log-spaced bands, smooths each band (quick attack, slower release) and eases back to a thin line when playback
// pauses. Draws at most ~60 fps and stops once settled.
import React, { useEffect, useRef } from 'react';
import { usePlayer } from '../store/player.jsx';
import { bandEdges, bandLevels, follow, settled, spread, taper } from '../viz.js';

const FLOOR = 0.04, MIN_FRAME_MS = 14;

/** Smooth curve through points (quadratic curves, midpoint to midpoint). `move` starts a new sub-path; otherwise it continues the current one. */
function trace(g, pts, move) {
  if (move) g.moveTo(pts[0][0], pts[0][1]); else g.lineTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) g.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
  g.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
}

export default function Visualizer({ height = 120, bars = 64 }) {
  const { engine, playing } = usePlayer();
  const canvas = useRef(null);
  const levels = useRef(null);                       // survives play/pause so bars fall from where they were

  useEffect(() => {
    const el = canvas.current;
    const g = el.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    let colors = ['#1ed760', '#1ed760', '#ffffff'], frame = 0, raf = 0, last = 0, db = null, edges = null, edgeKey = '';
    const readAccent = () => {
      const cs = getComputedStyle(el);
      const accent = cs.getPropertyValue('--accent').trim() || '#1ed760';
      const pick = (n, d) => cs.getPropertyValue(n).trim() || d;
      colors = [pick('--p1', accent), pick('--p2', accent), pick('--p3', '#ffffff')];
    };
    readAccent();
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!levels.current || levels.current.length !== bars) levels.current = new Array(bars).fill(FLOOR);
    const lv = levels.current;

    const fit = () => { const w = Math.round(el.clientWidth * dpr), h = Math.round(el.clientHeight * dpr); if (el.width !== w || el.height !== h) { el.width = w; el.height = h; } };
    fit();
    const ro = new ResizeObserver(() => { fit(); paint(); });
    ro.observe(el);

    const win = taper(bars);
    const LAYERS = [{ k: 1, a: 0.3, smooth: 2 }, { k: 0.7, a: 0.5, smooth: 1 }, { k: 0.4, a: 0.92, smooth: 0 }];
    const paint = () => {
      const { width: w, height: h } = el;
      g.clearRect(0, 0, w, h);
      const mid = h / 2, amp = h * 0.47, minD = 1.5 * dpr;
      const base = lv.map((v) => (v - FLOOR) / (1 - FLOOR));
      const grad = g.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, colors[0]); grad.addColorStop(0.5, colors[1]); grad.addColorStop(1, colors[2]);
      g.globalCompositeOperation = 'lighter';
      LAYERS.forEach((L, li) => {
        let v = base; for (let n = 0; n < L.smooth; n++) v = spread(v);
        const xs = v.map((_, i) => (i / (bars - 1)) * w);
        const d = v.map((x, i) => Math.max(minD, x * win[i] * amp * L.k));
        const upper = d.map((dd, i) => [xs[i], mid - dd]);
        const lower = d.map((dd, i) => [xs[i], mid + dd]).reverse();
        g.beginPath();
        trace(g, upper, true);
        trace(g, lower, false);
        g.closePath();
        g.globalAlpha = L.a; g.fillStyle = grad; g.fill();
        if (li === LAYERS.length - 1) { g.globalAlpha = 0.7; g.strokeStyle = '#fff'; g.lineWidth = 1.5 * dpr; g.stroke(); }
      });
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
    };

    // Spectrum → target level per bar (zeros when paused or when there is no audio graph yet).
    const targets = () => {
      const an = playing ? engine.vizAnalyser : null;
      if (!an) return null;
      db ||= new Float32Array(an.frequencyBinCount);
      an.getFloatFrequencyData(db);
      const key = `${bars}|${engine.ctx?.sampleRate}|${an.fftSize}`;
      if (key !== edgeKey) { edges = bandEdges(bars, engine.ctx?.sampleRate || 48000, an.fftSize); edgeKey = key; }
      return bandLevels(db, edges);
    };

    const tick = (now) => {
      raf = 0;
      if (document.hidden) { last = 0; raf = requestAnimationFrame(tick); return; }      // nothing to see: keep the loop cheap
      if (last && now - last < MIN_FRAME_MS) { raf = requestAnimationFrame(tick); return; }
      const dt = last ? Math.min(now - last, 100) : 16;
      last = now;
      if (frame++ % 60 === 0) readAccent();
      const t = targets();
      for (let i = 0; i < bars; i++) lv[i] = Math.max(FLOOR, follow(lv[i], t ? Math.max(FLOOR, t[i]) : FLOOR, dt));
      paint();
      if (playing || !settled(lv)) raf = requestAnimationFrame(tick);                    // paused: ease down, then stop
    };

    if (reduce) { const t = targets(); if (t) t.forEach((v, i) => { lv[i] = Math.max(FLOOR, v); }); else lv.fill(FLOOR); paint(); }
    else raf = requestAnimationFrame(tick);
    return () => { if (raf) cancelAnimationFrame(raf); ro.disconnect(); };
  }, [engine, playing, bars]);

  return <canvas ref={canvas} data-bars={bars} className="viz" style={{ height }} aria-label="Audio visualiser" role="img" />;
}
