// Mini player in its own small window (Picture-in-Picture window where supported, otherwise a pop-up): cover, previous, play/pause, next, like.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePlayer, usePlayerTime } from '../store/player.jsx';
import { Cover, Icon, IconButton, LikeButton, fmtTime } from './ui.jsx';

const pct = (v, max) => `${max ? Math.min(100, (v / max) * 100) : 0}%`;

function MiniPlayer() {
  const p = usePlayer();
  const { time, duration } = usePlayerTime();
  const { current, playing, toggle, next, prev } = p;
  const root = useRef(null);
  const dur = duration || current?.duration || 0;

  // Space = play/pause inside the mini window too (unless a control has focus).
  useEffect(() => {
    const doc = root.current?.ownerDocument;
    if (!doc) return undefined;
    const onKey = (e) => {
      if (e.code === 'Space' && !/^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(doc.activeElement?.tagName)) { e.preventDefault(); toggle(); }
    };
    doc.addEventListener('keydown', onKey);
    return () => doc.removeEventListener('keydown', onKey);
  }, [toggle]);

  if (!current) return <div className="mini mini-empty" ref={root}><Icon name="music" size={36} /><p>Nothing is playing</p></div>;
  return (
    <div className="mini" ref={root}>
      {current.cover && <div className="mini-bg" aria-hidden="true" style={{ backgroundImage: `url("${current.cover}")` }} />}
      <div className="mini-art"><Cover src={current.cover} seed={current.albumKey || current.id} label={current.title} className="mini-cover" /></div>
      <div className="mini-info"><strong title={current.title}>{current.title}</strong><span>{current.artist}</span></div>
      <div className="seek mini-seek">
        <span className="time">{fmtTime(time)}</span>
        <input type="range" min="0" max={dur || 1} step="0.1" value={Math.min(time, dur || 1)} aria-label="Seek"
          onChange={(e) => p.seek(Number(e.target.value))} style={{ '--p': pct(time, dur) }} />
        <span className="time">{fmtTime(dur)}</span>
      </div>
      <div className="mini-controls">
        <IconButton icon="prev" size={26} label="Previous" onClick={prev} />
        <button className="play-btn big" aria-label={playing ? 'Pause' : 'Play'} onClick={toggle}><Icon name={playing ? 'pause' : 'play'} size={26} /></button>
        <IconButton icon="next" size={26} label="Next" onClick={next} />
        <LikeButton track={current} size={24} />
      </div>
      <div className="mini-vol">
        <IconButton icon={p.muted || p.volume === 0 ? 'mute' : 'volume'} size={20} label={p.muted ? 'Unmute' : 'Mute'} onClick={p.toggleMute} />
        <input className="vol" type="range" min="0" max="1" step="0.01" value={p.muted ? 0 : p.volume} aria-label="Volume"
          onChange={(e) => p.setVolume(Number(e.target.value))} style={{ '--p': pct(p.muted ? 0 : p.volume, 1) }} />
      </div>
    </div>
  );
}

/** The Android app's WebView cannot open a second window, so the mini player is offered everywhere else. */
export const miniPlayerAvailable = () => typeof window !== 'undefined' && !window.Capacitor?.isNativePlatform?.() && !window.matchMedia('(max-width: 800px)').matches;

/** Opens / closes the mini player window. Returns the window (or null) and the portal to render. */
export function useMiniPlayer(toast) {
  const [win, setWin] = useState(null);
  const supported = miniPlayerAvailable();

  const close = useCallback(() => { try { win?.close(); } catch { /* already closed */ } setWin(null); }, [win]);
  const open = useCallback(async () => {
    if (win && !win.closed) { win.focus?.(); return; }
    let w = null;
    try { if (window.documentPictureInPicture) w = await window.documentPictureInPicture.requestWindow({ width: 320, height: 480 }); } catch { /* fall back to a pop-up */ }
    if (!w) w = window.open('', 'rune-mini', 'popup=yes,width=340,height=520');
    if (!w) { toast?.('Your browser blocked the mini player window. Allow pop-ups for this site.', 'error'); return; }
    const doc = w.document;
    doc.title = 'Rune';
    for (const node of document.querySelectorAll('link[rel="stylesheet"], style')) {
      const copy = node.cloneNode(true);
      if (copy.tagName === 'LINK') copy.href = node.href;                    // absolute, so it resolves inside the new window
      doc.head.appendChild(copy);
    }
    doc.documentElement.style.cssText = document.documentElement.style.cssText;   // theme colours
    doc.documentElement.dataset.fx = document.documentElement.dataset.fx || '';
    doc.body.className = 'mini-body';
    w.addEventListener('pagehide', () => setWin(null));
    setWin(w);
  }, [win, toast]);

  useEffect(() => {
    const bye = () => { try { win?.close(); } catch { /* ignore */ } };
    window.addEventListener('pagehide', bye);
    return () => window.removeEventListener('pagehide', bye);
  }, [win]);

  const portal = win && !win.closed ? createPortal(<MiniPlayer />, win.document.body) : null;
  return { open, close, isOpen: !!win, portal, supported };
}
