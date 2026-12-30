// Visualiser: neon centre line with up/down bars and waves, coloured from the cover. Stops drawing once settled.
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

    // Neon centre line, mirrored up/down bars in the middle, flowing waves on both sides.
    let phase = 0;
    const bump = (u, at, width) => Math.exp(-(((u - at) / width) ** 2));
    const level = (from, to) => { let t = 0; const a = Math.floor(from * bars), b = Math.ceil(to * bars); for (let i = a; i < b; i++) t += lv[i]; return t / (b - a); };
    const stroke = (color, width, alpha) => {
      g.strokeStyle = color;
      g.globalAlpha = alpha * 0.22; g.lineWidth = width * 4 * dpr; g.stroke();   // cheap glow
      g.globalAlpha = alpha; g.lineWidth = width * dpr; g.stroke();
    };
    const wave = (fn) => { g.beginPath(); for (let x = 0; x <= el.width; x += 3 * dpr) g.lineTo(x, fn(x / el.width)); };
    const paint = (step = 0) => {
      phase += step;
      const { width: w, height: h } = el;
      const cy = h / 2, bass = level(0, 0.25), mid = level(0.25, 0.6), high = level(0.6, 1);
      g.clearRect(0, 0, w, h);
      g.lineCap = 'round';
      const grad = g.createLinearGradient(0, 0, w, 0);
      [[0, 0], [0.3, 1], [0.5, 2], [0.7, 1], [1, 0]].forEach(([at, c]) => grad.addColorStop(at, colors[c]));
      // see-through ribbons
      [[bass, 18, 1, colors[0]], [mid, 27, -1.4, colors[1]], [high, 37, 1.9, colors[2]]].forEach(([lev, freq, speed, color], k) => {
        const y = (u) => Math.sin(u * freq + phase * speed + k * 2) * (bump(u, 0.5, 0.09) * 0.9 + bump(u, 0.3, 0.1) * 0.5 + bump(u, 0.71, 0.1) * 0.6) * lev * h * 0.5;
        wave((u) => cy + y(u));
        for (let x = w; x >= 0; x -= 3 * dpr) g.lineTo(x, cy - y(x / w) * 0.55);
        g.fillStyle = color; g.globalAlpha = 0.13; g.fill();
        wave((u) => cy + y(u)); stroke(color, 1, 0.55);
      });
      g.beginPath(); g.moveTo(0, cy); g.lineTo(w, cy); stroke(grad, 1.4, 0.9);
      // bright side waves
      wave((u) => cy - Math.sin((u - 0.5) * 48 - Math.sign(u - 0.5) * phase * 1.5) * (bump(u, 0.31, 0.065) * 0.6 + bump(u, 0.7, 0.055)) * mid * h * 0.42);
      stroke(colors[2], 1.8, 1);
      // up/down bars, loudest in the middle
      const n = 25, span = w * 0.22, gap = span / n;
      for (let i = 0; i < n; i++) {
        const d = Math.abs(i - (n - 1) / 2) / (n / 2);
        const v = lv[Math.min(bars - 1, Math.floor(d * bars * 0.7))] * (1 - d * 0.7);
        const x = w / 2 - span / 2 + gap * (i + 0.5);
        g.beginPath();
        g.moveTo(x, cy - v * h * 0.46 * (0.8 + 0.2 * Math.sin(i * 2.3 + phase)));
        g.lineTo(x, cy + v * h * 0.46 * (0.8 + 0.2 * Math.cos(i * 1.7 - phase)));
        stroke(grad, Math.max(1.5, (gap / dpr) * 0.45), 1);
      }
      // dotted tails beside the bars
      g.fillStyle = colors[1]; g.globalAlpha = 0.9;
      for (let u = 0.2; u < 0.81; u += 0.016) {
        if (Math.abs(u - 0.5) < 0.12) continue;
        const s = (1 + lv[Math.floor(Math.abs(u - 0.5) * 2 * (bars - 1))] * 5) * dpr;
        g.fillRect(u * w, cy - s / 2, 2 * dpr, s);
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
      paint(playing ? dt * 0.004 : 0);
      if (playing || !settled(lv)) raf = requestAnimationFrame(tick);                    // paused: ease down, then stop
    };

    if (reduce) { const t = targets(); if (t) t.forEach((v, i) => { lv[i] = Math.max(FLOOR, v); }); else lv.fill(FLOOR); paint(); }
    else raf = requestAnimationFrame(tick);
    return () => { if (raf) cancelAnimationFrame(raf); ro.disconnect(); };
  }, [engine, playing, bars]);

  return <canvas ref={canvas} data-bars={bars} className="viz" style={{ height }} aria-label="Audio visualiser" role="img" />;
}
