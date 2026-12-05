// Frequency-bar visualiser. Reads a fine analyser from the audio engine, groups it into log-spaced bands, smooths each bar
// (quick attack, slower release) and eases back to rest when playback pauses. Draws at most ~60 fps and stops once settled.
import React, { useEffect, useRef } from 'react';
import { usePlayer } from '../store/player.jsx';
import { bandEdges, bandLevels, follow, settled } from '../viz.js';

const FLOOR = 0.04, MIN_FRAME_MS = 14;

export default function Visualizer({ height = 120, bars = 40 }) {
  const { engine, playing } = usePlayer();
  const canvas = useRef(null);
  const levels = useRef(null);                       // survives play/pause so bars fall from where they were

  useEffect(() => {
    const el = canvas.current;
    const g = el.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    let accent = '#1ed760', frame = 0, raf = 0, last = 0, db = null, edges = null, edgeKey = '';
    const readAccent = () => { accent = getComputedStyle(el).getPropertyValue('--accent').trim() || accent; };
    readAccent();
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!levels.current || levels.current.length !== bars) levels.current = new Array(bars).fill(FLOOR);
    const lv = levels.current;

    const fit = () => { const w = Math.round(el.clientWidth * dpr), h = Math.round(el.clientHeight * dpr); if (el.width !== w || el.height !== h) { el.width = w; el.height = h; } };
    fit();
    const ro = new ResizeObserver(() => { fit(); paint(); });
    ro.observe(el);

    const paint = () => {
      const { width: w, height: h } = el;
      g.clearRect(0, 0, w, h);
      const gap = 3 * dpr, bw = (w - gap * (bars - 1)) / bars;
      g.fillStyle = accent;
      for (let i = 0; i < bars; i++) {
        const v = lv[i], bh = Math.max(3 * dpr, v * h);
        g.globalAlpha = 0.45 + v * 0.55;
        g.beginPath();
        g.roundRect ? g.roundRect(i * (bw + gap), h - bh, bw, bh, 2 * dpr) : g.rect(i * (bw + gap), h - bh, bw, bh);
        g.fill();
      }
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
