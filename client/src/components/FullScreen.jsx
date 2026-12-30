// Full-screen "now playing". Views: Cover · Visualizer · Verse (lyrics only) · Duet (cover + lyrics).
// Verse and Duet use a colourful "aurora" backdrop made from the cover's colours. After 5 quiet seconds the chrome hides.
import { ls } from '../account.js';
import React, { useEffect, useRef, useState } from 'react';
import { usePlayer } from '../store/player.jsx';
import Visualizer from './Visualizer.jsx';
import FsBackdrop from './FsBackdrop.jsx';
import { BeatGlow, useBeat } from './BeatGlow.jsx';
import { LyricsPanel, VideoSurface } from './Panels.jsx';
import { Cover, Icon, IconButton } from './ui.jsx';

const IDLE_MS = 5000;
// Things that are controls: tapping them must not hide the chrome.
const INTERACTIVE = 'button, a, input, select, textarea, label, [role=slider], .ly-pop, .ly-tools, .ly-line, .fs-head';
const isControl = (t) => !!t?.closest?.(INTERACTIVE);
const VIEWS = [
  ['cover', 'album', 'Cover'],
  ['viz', 'eq', 'Visualizer'],
  ['verse', 'lyrics', 'Verse — lyrics only'],
  ['duet', 'duet', 'Duet — cover & lyrics'],
];
const VIEW_KEY = 'rune.fsView';

export default function FullScreen({ onClose, winFull = false, onToggleWindow }) {
  const { current, label, next, prev } = usePlayer();
  const [phone] = useState(() => window.matchMedia('(max-width: 800px)').matches);
  const views = phone ? VIEWS.filter((v) => v[0] !== 'duet') : VIEWS;
  const touch = useRef(null);
  // Phone: swipe the cover or visualizer sideways to change song, down to close.
  const swipeStart = (e) => { touch.current = phone && !isControl(e.target) && !e.target.closest('.fs-verse') ? [e.touches[0].clientX, e.touches[0].clientY] : null; };
  const swipeEnd = (e) => {
    if (!touch.current) return;
    const dx = e.changedTouches[0].clientX - touch.current[0], dy = e.changedTouches[0].clientY - touch.current[1];
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) (dx < 0 ? next : prev)();
    else if (dy > 90) onClose();
  };
  const [view, setView] = useState(() => { const v = ls.getItem(VIEW_KEY); if (v === 'duet' && window.matchMedia('(max-width: 800px)').matches) return 'verse';
    return VIEWS.some((x) => x[0] === v) ? v : 'cover'; });
  const [immersive, setImmersive] = useState(false);
  const glowRef = useRef(null), coverRef = useRef(null);
  useBeat(glowRef, coverRef, view === 'cover' ? 1 : 0);
  const pick = (v) => { setView(v); try { ls.setItem(VIEW_KEY, v); } catch { /* ignore */ } };
  const aurora = view === 'verse' || view === 'duet';
  // Keep the latest onClose in a ref: the parent re-renders many times a second while music plays, and an effect that
  // depended on a fresh callback every time would restart the 5-second timer on each render, so it never fired.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const timerCtl = useRef({ arm() {}, stop() {} });

  useEffect(() => {
    let timer, last = { x: -99, y: -99 };
    const arm = () => { clearTimeout(timer); if (window.matchMedia('(max-width: 800px)').matches) return; timer = setTimeout(() => setImmersive(true), IDLE_MS); };
    const wake = () => { setImmersive(false); arm(); };
    timerCtl.current = { arm, stop: () => clearTimeout(timer) };
    const move = (e) => { if (Math.hypot(e.clientX - last.x, e.clientY - last.y) > 4) { last = { x: e.clientX, y: e.clientY }; wake(); } };
    const esc = (e) => { if (e.key === 'Escape') closeRef.current(); else wake(); };
    arm();
    window.addEventListener('mousemove', move);
    window.addEventListener('keydown', esc);
    // A tap on empty space inside the full screen is handled by onClick below (toggle); everything else just wakes the chrome.
    const tap = (e) => { if (e.target?.closest?.('.fs') && !isControl(e.target)) return; wake(); };
    window.addEventListener('pointerdown', tap, { passive: true });
    for (const ev of ['wheel']) window.addEventListener(ev, wake, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('keydown', esc);
      window.removeEventListener('pointerdown', tap);
      window.removeEventListener('wheel', wake);
    };
  }, []);

  const art = current && (current.kind === 'video'
    ? <VideoSurface className="fs-video" />
    : <Cover src={current.cover} seed={current.albumKey || current.id} label={current.title} className="fs-cover" />);

  return (
    <section className={`fs has-backdrop ${aurora ? 'aurora' : ''} ${immersive ? 'immersive' : ''}`} role="dialog" aria-label="Full screen player"
      onTouchStart={swipeStart} onTouchEnd={swipeEnd}
      onClick={(e) => { if (phone || isControl(e.target)) return; setImmersive((v) => { if (v) timerCtl.current.arm(); else timerCtl.current.stop(); return !v; }); }}>
      <FsBackdrop />
      <header className="fs-head">
        <h2>{label || 'Now playing'}</h2>
        <div className="fs-actions">
          {views.map(([key, icon, title]) => <IconButton key={key} icon={icon} label={title} active={view === key} onClick={() => pick(key)} />)}
          <span className="fs-sep" />
          {onToggleWindow && <IconButton icon={winFull ? 'shrink' : 'expand'} label={winFull ? 'Leave window full screen' : 'Full screen window'} onClick={onToggleWindow} />}
          <IconButton icon="collapseArrow" label="Close expanded view" onClick={onClose} />
        </div>
      </header>
      <div className="fs-body">
        {!current ? (
          <div className="panel-empty"><Icon name="music" size={48} /><p>Nothing is playing.</p></div>
        ) : view === 'verse' ? (
          <div className="fs-verse"><LyricsPanel variant="fs" /></div>
        ) : view === 'duet' ? (
          <div className="fs-duet">
            <div className="fs-duet-lyrics"><LyricsPanel variant="fs" fallback={<div className="fs-duet-viz"><Visualizer height={300} bars={48} /></div>} /></div>
            <div className="fs-duet-art">
              {art}
              <div className="fs-duet-meta"><strong>{current.title}</strong><span>{current.artist}</span></div>
            </div>
          </div>
        ) : view === 'cover' ? (
          <>
            <BeatGlow glowRef={glowRef} />
            <div className="fs-cover-wrap" ref={coverRef}>{art}</div>
          </>
        ) : (
          <div className="fs-viz"><Visualizer height={phone ? 220 : 300} bars={phone ? 32 : 56} /><h3>{current.title}</h3><p className="muted">{current.artist}</p></div>
        )}
      </div>
      {current && (
        <div className="fs-meta" aria-hidden={!immersive || aurora}>
          <strong>{current.title}</strong>
          <span>{current.artist}</span>
        </div>
      )}
    </section>
  );
}
