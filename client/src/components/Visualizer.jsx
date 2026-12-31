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

    // Neon centre line, mirrored bars in the middle, silk waves on the sides, sparks that rise with the music.
    let phase = 0;
    const bump = (u, at, width) => Math.exp(-(((u - at) / width) ** 2));
    const level = (from, to) => { let t = 0; const a = Math.floor(from * bars), b = Math.ceil(to * bars); for (let i = a; i < b; i++) t += lv[i]; return t / (b - a); };
    const sparks = Array.from({ length: 26 }, (_, i) => ({ u: (i * 0.618) % 1, y: (i * 0.377) % 1, s: 0.6 + (i % 4) * 0.4 }));
    const stroke = (color, width, alpha) => {
      g.strokeStyle = color;
      for (const [w, a] of [[7, 0.08], [3, 0.2], [1, 1]]) { g.globalAlpha = alpha * a; g.lineWidth = width * w * dpr; g.stroke(); }
    };
    const wave = (fn) => { g.beginPath(); for (let x = 0; x <= el.width; x += 2 * dpr) g.lineTo(x, fn(x / el.width)); };
    const paint = (step = 0) => {
      phase += step;
      const { width: w, height: h } = el;
      if (!w || !h) return;
      const cy = h / 2, bass = level(0, 0.25), mid = level(0.25, 0.6), high = level(0.6, 1);
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      g.clearRect(0, 0, w, h);
      g.globalCompositeOperation = 'lighter';                       // overlapping light adds up, like neon
      g.lineCap = g.lineJoin = 'round';
      const grad = g.createLinearGradient(0, 0, w, 0);
      [[0, 0], [0.3, 1], [0.5, 2], [0.7, 1], [1, 0]].forEach(([at, c]) => grad.addColorStop(at, colors[c]));
      // soft pulse behind the bars
      const halo = g.createRadialGradient(w / 2, cy, 0, w / 2, cy, h * (0.45 + bass * 0.5));
      halo.addColorStop(0, colors[1]); halo.addColorStop(1, 'transparent');
      g.fillStyle = halo; g.globalAlpha = 0.08 + bass * 0.22; g.fillRect(0, 0, w, h);
      // silk ribbons
      [[bass, 17, 1, colors[0]], [mid, 26, -1.3, colors[1]], [high, 35, 1.7, colors[2]]].forEach(([lev, freq, speed, color], k) => {
        const env = (u) => bump(u, 0.5, 0.1) * 0.9 + bump(u, 0.29, 0.1) * 0.55 + bump(u, 0.72, 0.1) * 0.65;
        const y = (u, lag) => Math.sin(u * freq + phase * speed + k * 2 + lag) * env(u) * lev * h * 0.52;
        wave((u) => cy + y(u, 0));
        for (let x = w; x >= 0; x -= 2 * dpr) g.lineTo(x, cy - y(x / w, 0.9) * 0.6);
        g.fillStyle = color; g.globalAlpha = 0.11; g.fill();
        for (const lag of [0, 0.35]) { wave((u) => cy + y(u, lag)); stroke(color, 0.8, lag ? 0.3 : 0.65); }
      });
      g.beginPath(); g.moveTo(0, cy); g.lineTo(w, cy); stroke(grad, 1.2, 0.85);
      wave((u) => cy - Math.sin((u - 0.5) * 48 - Math.sign(u - 0.5) * phase * 1.5) * (bump(u, 0.31, 0.065) * 0.65 + bump(u, 0.7, 0.055)) * mid * h * 0.45);
      stroke(colors[2], 1.6, 1);
      // up/down bars with a white-hot core
      const n = 29, span = w * 0.24, gap = span / n;
      for (let i = 0; i < n; i++) {
        const d = Math.abs(i - (n - 1) / 2) / (n / 2);
        const v = lv[Math.min(bars - 1, Math.floor(d * bars * 0.7))] * (1 - d * 0.65);
        const x = w / 2 - span / 2 + gap * (i + 0.5);
        const up = v * h * 0.47 * (0.78 + 0.22 * Math.sin(i * 2.3 + phase)), down = v * h * 0.47 * (0.78 + 0.22 * Math.cos(i * 1.7 - phase));
        const width = Math.max(1.4, (gap / dpr) * 0.42);
        g.beginPath(); g.moveTo(x, cy - up); g.lineTo(x, cy + down); stroke(grad, width, 1);
        g.beginPath(); g.moveTo(x, cy - up * 0.55); g.lineTo(x, cy + down * 0.55); g.strokeStyle = '#fff'; g.globalAlpha = 0.45; g.lineWidth = width * 0.5 * dpr; g.stroke();
      }
      // sparks and dotted tails
      for (const p of sparks) {
        p.y = (p.y - step * 0.012 * p.s + 1) % 1;
        g.fillStyle = colors[Math.floor(p.u * 3)]; g.globalAlpha = (0.15 + high * 0.8) * Math.sin(p.y * Math.PI);
        g.beginPath(); g.arc(p.u * w, p.y * h, p.s * dpr * (1 + bass), 0, Math.PI * 2); g.fill();
      }
      g.fillStyle = colors[1]; g.globalAlpha = 0.9;
      for (let u = 0.19; u < 0.82; u += 0.015) {
        if (Math.abs(u - 0.5) < 0.13) continue;
        const size = (1 + lv[Math.floor(Math.abs(u - 0.5) * 2 * (bars - 1))] * 5) * dpr;
        g.fillRect(u * w, cy - size / 2, 2 * dpr, size);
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
