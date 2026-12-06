import React from 'react';
import { usePlayer, usePlayerTime } from '../store/player.jsx';
import { miniPlayerAvailable } from './MiniPlayer.jsx';
import { AddToPlaylist, Cover, Icon, IconButton, LikeButton, fmtTime } from './ui.jsx';

const pct = (v, max) => `${max ? Math.min(100, (v / max) * 100) : 0}%`;

export default function PlayerBar({ panel, setPanel, onFull, full, fullSection = null, onSection, onMini, miniOpen = false }) {
  const p = usePlayer();
  const { time, duration } = usePlayerTime();
  const { current } = p;
  const dur = duration || current?.duration || 0;
  // While something is full screen, choosing another option swaps what is full screen instead of touching the side panel.
  const choose = (tab) => {
    if (fullSection) { onSection(tab); return; }
    setPanel(panel.open && panel.tab === tab ? { ...panel, open: false } : { open: true, tab });
  };
  const isOn = (tab) => (fullSection ? fullSection === tab : panel.open && panel.tab === tab);

  return (
    <footer className={`playerbar ${current ? '' : 'idle'}`} aria-label="Player">
      <div className="pb-track">
        {current && (
          <button className="pb-open" onClick={() => (fullSection ? onSection('now') : setPanel({ open: true, tab: 'now' }))} aria-label={`Open now playing: ${current.title}`}>
            <Cover src={current.cover} seed={current.albumKey || current.id} label={current.title} className="thumb lg" />
            <span className="t-text">
              <span className="t-title">{current.title}</span>
              <span className="t-artist">{current.artist}</span>
            </span>
          </button>
        )}
        {current && <LikeButton track={current} />}
      </div>

      <div className="pb-center">
        <div className="controls">
          <IconButton icon="shuffle" label="Shuffle" active={p.shuffle} onClick={p.toggleShuffle} />
          <IconButton icon="prev" size={24} label="Previous" onClick={p.prev} disabled={!current} />
          <button className="play-btn" aria-label={p.playing ? 'Pause' : 'Play'} onClick={p.toggle} disabled={!current}>
            {p.loading && !p.playing ? <span className="spinner dark" /> : <Icon name={p.playing ? 'pause' : 'play'} size={22} />}
          </button>
          <IconButton icon="next" size={24} label="Next" onClick={p.next} disabled={!current} />
          <button className={`icon-btn ${p.repeat !== 'off' ? 'on' : ''}`} aria-label={`Repeat: ${p.repeat}`} title={`Repeat: ${p.repeat}`} onClick={p.cycleRepeat}>
            <Icon name="repeat" />{p.repeat === 'one' && <sup className="one">1</sup>}
          </button>
          {current && current.kind !== 'video' && <AddToPlaylist track={current} up />}
        </div>
        <div className="seek">
          <span className="time">{fmtTime(time)}</span>
          <input type="range" min="0" max={dur || 1} step="0.1" value={Math.min(time, dur || 1)} disabled={!current}
            aria-label="Seek" onChange={(e) => p.seek(Number(e.target.value))} style={{ '--p': pct(time, dur) }} />
          <span className="time">{fmtTime(dur)}</span>
        </div>
      </div>

      <div className="pb-right">
        {onMini && miniPlayerAvailable() && <IconButton icon="pip" label="Mini player window" active={miniOpen} onClick={onMini} />}
        <IconButton icon="timer" label="Playback: speed, sleep timer, crossfade" active={isOn('play') || p.sleep.mode !== 'off' || p.rate !== 1} onClick={() => choose('play')} />
        <IconButton icon="eq" label="Equalizer" active={isOn('eq')} onClick={() => choose('eq')} />
        <IconButton icon="queue" label="Queue" active={isOn('queue')} onClick={() => choose('queue')} />
        <IconButton icon={p.muted || p.volume === 0 ? 'mute' : 'volume'} label={p.muted ? 'Unmute' : 'Mute'} onClick={p.toggleMute} />
        <input className="vol" type="range" min="0" max="1" step="0.01" value={p.muted ? 0 : p.volume} aria-label="Volume"
          onChange={(e) => p.setVolume(Number(e.target.value))} style={{ '--p': pct(p.muted ? 0 : p.volume, 1) }} />
        {onFull && <IconButton icon={full ? 'shrink' : 'expand'} label={full ? 'Exit full screen' : 'Full screen window'} onClick={onFull} disabled={!current && !full} />}
      </div>
    </footer>
  );
}
