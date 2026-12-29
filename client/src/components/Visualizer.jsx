// Visualiser: rounded spectrum bars with falling peaks and a reflection, coloured from the cover. Draws at most ~60 fps and stops once settled.
import React, { useEffect, useRef } from 'react';
import { usePlayer } from '../store/player.jsx';
import { bandEdges, bandLevels, follow, settled } from '../viz.js';

const FLOOR = 0.04, MIN_FRAME_MS = 14;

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

    const peaks = lv.slice();
    const capsule = (x, y, w, h) => { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, h, w / 2); else g.rect(x, y, w, h); g.fill(); };
    // Glowing capsule skyline: floating peak dots above, a soft reflection below.
    const paint = () => {
      const { width: w, height: h } = el;
      g.clearRect(0, 0, w, h);
      const floor = h * 0.72, step = w / bars, bw = Math.max(2 * dpr, step * 0.58);
      const grad = g.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, colors[0]); grad.addColorStop(0.5, colors[1]); grad.addColorStop(1, colors[2]);
      g.fillStyle = grad;
      for (let i = 0; i < bars; i++) {
        const x = i * step + (step - bw) / 2, bh = Math.max(bw, lv[i] * floor * 0.92);
        peaks[i] = Math.max(lv[i], peaks[i] - 0.006);
        g.globalAlpha = 0.95; capsule(x, floor - bh, bw, bh);
        g.globalAlpha = 0.2; capsule(x, floor + 3 * dpr, bw, bh * 0.36);
        g.globalAlpha = 0.8; capsule(x, floor - Math.max(bw, peaks[i] * floor * 0.92) - bw - 3 * dpr, bw, Math.min(bw, 3 * dpr));
      }
      g.globalAlpha = 1;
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
