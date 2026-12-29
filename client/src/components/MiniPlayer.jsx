// Mini player in its own small window (Picture-in-Picture window where supported, otherwise a pop-up): cover, previous, play/pause, next, like.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePlayer, usePlayerTime } from '../store/player.jsx';
import { Cover, Icon, IconButton, fmtTime } from './ui.jsx';
import { backdropFor, dominantColor } from '../util.js';

const pct = (v, max) => `${max ? Math.min(100, (v / max) * 100) : 0}%`;

function MiniPlayer() {
  const p = usePlayer();
  const { time, duration } = usePlayerTime();
  const { current, playing, toggle, next, prev } = p;
  const [compact, setCompact] = useState(false);
  const [tone, setTone] = useState(null);
  const root = useRef(null);
  const dur = duration || current?.duration || 0;

  useEffect(() => {
    let live = true;
    setTone(null);
    if (current?.cover) dominantColor(current.cover).then((rgb) => live && rgb && setTone(backdropFor(rgb).c1));
    return () => { live = false; };
  }, [current?.cover]);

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

  const view = () => root.current.ownerDocument.defaultView;
  const shrink = () => {
    const small = !compact;
    setCompact(small);
    if (window.runeDesktop?.miniLayout) window.runeDesktop.miniLayout(small);
    else try { view().resizeTo(small ? 400 : 340, small ? 150 : 460); } catch { /* the browser keeps its size */ }
  };
  const expand = () => { window.focus(); view().close(); };

  const art = current && <Cover src={current.cover} seed={current.albumKey || current.id} label={current.title} className="mini-cover" />;
  const buttons = current && (
    <div className="mini-controls">
      <IconButton icon="prev" size={22} label="Previous" onClick={prev} />
      <button className="play-btn" aria-label={playing ? 'Pause' : 'Play'} onClick={toggle}><Icon name={playing ? 'pause' : 'play'} size={22} /></button>
      <IconButton icon="next" size={22} label="Next" onClick={next} />
    </div>
  );
  const info = current && <div className="mini-info"><strong title={current.title}>{current.title}</strong><span>{current.artist}</span></div>;

  return (
    <div className={`mini ${compact ? 'compact' : ''}`} ref={root} style={tone ? { '--tone': tone } : undefined}>
      <div className="mini-drag" aria-hidden="true" />
      <div className="mini-top">
        <IconButton icon="expand" size={16} label="Back to the full window" onClick={expand} />
        <button className="icon-btn" aria-label={compact ? 'Larger mini player' : 'Compact mini player'} title={compact ? 'Larger' : 'Compact'} onClick={shrink}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d={compact ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'} /></svg>
        </button>
      </div>
      {!current ? <p className="mini-none">Nothing is playing</p> : compact ? (
        <>{art}{info}{buttons}<i className="mini-line" style={{ width: pct(time, dur) }} /></>
      ) : (
        <>
          {art}{info}
          <div className="seek mini-seek">
            <span className="time">{fmtTime(time)}</span>
            <input type="range" min="0" max={dur || 1} step="0.1" value={Math.min(time, dur || 1)} aria-label="Seek" onChange={(e) => p.seek(Number(e.target.value))} style={{ '--p': pct(time, dur) }} />
            <span className="time">{fmtTime(dur)}</span>
          </div>
          {buttons}
        </>
      )}
    </div>
  );
}

/** The Android app's WebView cannot open a second window, so the mini player is offered everywhere else. */
export const miniPlayerAvailable = () => typeof window !== 'undefined' && !window.Capacitor?.isNativePlatform?.() && (!!window.runeDesktop || !window.matchMedia('(max-width: 800px)').matches);

/** Opens / closes the mini player window. Returns the window (or null) and the portal to render. */
export function useMiniPlayer(toast) {
  const [win, setWin] = useState(null);
  const supported = miniPlayerAvailable();

  const close = useCallback(() => { try { win?.close(); } catch { /* already closed */ } setWin(null); }, [win]);
  const open = useCallback(async () => {
    if (win && !win.closed) { win.focus?.(); return; }
    let w = null;
    try { if (!window.runeDesktop && window.documentPictureInPicture) w = await window.documentPictureInPicture.requestWindow({ width: 340, height: 460 }); } catch { /* fall back to a pop-up */ }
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

  // The Windows app opens the mini player when the window is minimised.
  useEffect(() => window.runeDesktop?.onOpenMini?.(open), [open]);

  const portal = win && !win.closed ? createPortal(<MiniPlayer />, win.document.body) : null;
  return { open, close, isOpen: !!win, portal, supported };
}
