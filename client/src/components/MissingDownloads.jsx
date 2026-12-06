// "Download missing songs": finds each missing song (a faded placeholder from a backup) on YouTube, shows the best match for review,
// and downloads the audio ONLY for the matches the person ticks one by one. Nothing is downloaded automatically.
// Windows app only (the downloader runs there). The comma rule: the part of a song's name after its first comma is ignored.
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLibrary } from '../store/library.jsx';
import { buildQuery, cleanTitle, downloadName, pickBest } from '../matching.js';
import { Icon, IconButton } from './ui.jsx';

const api = () => window.runeDesktop?.downloader;
const BATCH = 25;                                    // each search costs 100 of the 10,000 free daily API units
const BASES = [['i-own-it', 'I own these songs'], ['i-have-permission', 'I have the owners’ permission'], ['licensed-for-download', 'They’re licensed for download'], ['public-domain', 'They’re in the public domain']];
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export default function MissingDownloads({ songs, onClose }) {
  const lib = useLibrary();
  const [phase, setPhase] = useState('check');          // check → intro → matching → review → downloading → done
  const [info, setInfo] = useState(null);
  const [rows, setRows] = useState([]);                 // { ghost, match, tick, state, message }
  const [progress, setProgress] = useState(0);
  const [basis, setBasis] = useState('');
  const cancelled = useRef(false), currentJob = useRef(null), seen = useRef({}), waiters = useRef({});
  const libRef = useRef(lib); libRef.current = lib;

  useEffect(() => { (async () => { const a = api(); if (!a) { setInfo({ unsupported: true }); setPhase('intro'); return; } setInfo(await a.status()); setPhase('intro'); })(); }, []);
  useEffect(() => {
    const a = api(); if (!a) return undefined;
    return a.onEvent((e) => {
      if (!e.jobId) return;
      seen.current[e.jobId] = e;
      if (['done', 'failed', 'cancelled'].includes(e.phase)) waiters.current[e.jobId]?.(e);
      else if (e.phase === 'downloading') setRows((rs) => rs.map((r) => (r.jobId === e.jobId ? { ...r, percent: e.percent } : r)));
    });
  }, []);
  useEffect(() => { const k = (e) => e.key === 'Escape' && phase !== 'downloading' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose, phase]);

  const ready = info && !info.unsupported && info.platformOk && info.hasKey && info.tool?.ready;
  const todo = songs.slice(0, BATCH);

  const findMatches = async () => {
    cancelled.current = false; setPhase('matching'); setProgress(0);
    const out = [];
    for (let i = 0; i < todo.length; i++) {
      if (cancelled.current) break;
      const g = todo[i];
      const r = await api().search(buildQuery(g));
      if (!r?.ok) { if (!out.length) { setInfo((x) => ({ ...x, error: r?.message || 'Search failed.' })); setPhase('intro'); return; } out.push({ ghost: g, match: null, note: r?.message }); break; }
      out.push({ ghost: g, match: pickBest(g, r.items)?.item || null, tick: false, state: 'idle' });
      setProgress(i + 1);
    }
    setRows(out); setPhase('review');
  };

  const waitJob = (jobId) => new Promise((resolve) => {
    const e = seen.current[jobId];
    if (e && ['done', 'failed', 'cancelled'].includes(e.phase)) resolve(e); else waiters.current[jobId] = resolve;
  });
  const patch = (id, p) => setRows((rs) => rs.map((r) => (r.ghost.id === id ? { ...r, ...p } : r)));

  const download = async () => {
    cancelled.current = false; setPhase('downloading');
    const queue = rows.filter((r) => r.tick && r.match);
    for (const row of queue) {
      if (cancelled.current) { patch(row.ghost.id, { state: 'cancelled' }); continue; }
      patch(row.ghost.id, { state: 'working', percent: null });
      const a = api();
      const s = await a.start(row.match.id, { videoId: row.match.id, basis, ack: true, note: 'missing song from a backup' });
      if (!s?.ok) { patch(row.ghost.id, { state: 'failed', message: s?.message || 'Couldn’t start.' }); continue; }
      currentJob.current = s.jobId; patch(row.ghost.id, { jobId: s.jobId });
      const end = await waitJob(s.jobId);
      currentJob.current = null;
      if (end.phase !== 'done') { patch(row.ghost.id, { state: end.phase === 'cancelled' ? 'cancelled' : 'failed', message: end.message }); continue; }
      const t = await a.take(s.jobId);
      if (!t?.ok) { patch(row.ghost.id, { state: 'failed', message: t?.message || 'Couldn’t save the file.' }); continue; }
      const ok = await libRef.current.fulfillMissing(row.ghost.id, new File([t.data], downloadName(row.ghost), { type: 'audio/mp4' }));
      patch(row.ghost.id, ok ? { state: 'added' } : { state: 'failed', message: 'That wasn’t a playable audio file.' });
    }
    setPhase('done');
  };
  const stop = () => { cancelled.current = true; if (currentJob.current) api()?.cancel(currentJob.current); };

  const picked = rows.filter((r) => r.tick && r.match).length;
  const added = rows.filter((r) => r.state === 'added').length;
  const label = { working: 'Downloading…', added: 'Added', failed: 'Failed', cancelled: 'Cancelled' };

  return createPortal(
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && phase !== 'downloading' && onClose()}>
      <div className="modal wide dl-confirm miss" role="dialog" aria-modal="true" aria-labelledby="miss-title">
        {phase !== 'downloading' && <IconButton icon="close" label="Close" className="modal-x" onClick={onClose} />}
        <h2 id="miss-title">Download missing songs</h2>

        {phase === 'check' && <p className="muted">Checking…</p>}

        {phase === 'intro' && (info?.unsupported || (info && !info.platformOk)
          ? <p>Downloading is only available in the Rune app for Windows. Your {songs.length} missing {songs.length === 1 ? 'song stays' : 'songs stay'} in the library and will fill in when you add the files.</p>
          : !ready ? <><p>Finish setting up downloads first (a YouTube API key and the audio tool).</p><div className="row end"><a className="btn" href="#/downloads" onClick={onClose}>Open Downloads</a></div></>
          : <>
            <p><strong>{songs.length}</strong> {songs.length === 1 ? 'song from your backup isn’t' : 'songs from your backup aren’t'} on this device. Rune looks each one up on YouTube using its name (anything after a comma is ignored) and its first artist, then shows you the best match. <strong>Nothing downloads until you tick it.</strong></p>
            <p className="muted small">Each lookup uses 100 of your key’s 10,000 free daily units, so Rune checks {Math.min(BATCH, songs.length)} at a time{songs.length > BATCH ? `; run it again for the next ${Math.min(BATCH, songs.length - BATCH)}` : ''}.</p>
            {info.error && <p className="form-error" role="alert">{info.error}</p>}
            <div className="row end"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn" onClick={findMatches}>Find matches</button></div>
          </>)}

        {phase === 'matching' && <><p>Looking up songs… {progress} of {todo.length}</p><div className="bar-track" role="progressbar"><span className="bar-fill" style={{ width: `${(progress / todo.length) * 100}%` }} /></div><div className="row end"><button className="btn ghost" onClick={() => { cancelled.current = true; }}>Stop and review what’s found</button></div></>}

        {(phase === 'review' || phase === 'downloading' || phase === 'done') && (
          <>
            {phase === 'review' && <>
              <p className="muted small">Check each match. Tick only songs you’re allowed to download — Rune can’t verify rights, and saving audio from YouTube may also go against its Terms of Service.</p>
              <fieldset className="dl-basis"><legend>Why are you allowed to download the ticked songs?</legend>
                {BASES.map(([v, l]) => <label key={v}><input type="radio" name="mbasis" checked={basis === v} onChange={() => setBasis(v)} /> {l}</label>)}</fieldset></>}
            <ul className="miss-list">
              {rows.map((r) => (
                <li key={r.ghost.id} className={`miss-row ${r.match ? '' : 'nomatch'}`}>
                  <div className="miss-want"><strong>{cleanTitle(r.ghost.title) || r.ghost.title}</strong><span className="muted small">{r.ghost.artist}</span></div>
                  {r.match ? (
                    <label className="miss-match">
                      {phase === 'review' && <input type="checkbox" checked={r.tick} onChange={(e) => patch(r.ghost.id, { tick: e.target.checked })} aria-label={`I’m allowed to download “${r.match.title}” by ${r.match.channel}`} />}
                      {r.match.thumb ? <img className="dl-thumb" src={r.match.thumb} alt="" referrerPolicy="no-referrer" /> : <div className="dl-thumb dl-thumb-empty"><Icon name="music" size={18} /></div>}
                      <span className="dl-meta"><strong title={r.match.title}>{r.match.title}</strong><span className="muted small">{r.match.channel} · {fmt(r.match.durationSec)}{r.match.license === 'creativeCommon' && <span className="dl-badge">Creative Commons</span>}</span></span>
                    </label>
                  ) : <span className="muted small miss-none">No confident match — search for it in Downloads</span>}
                  {r.state && r.state !== 'idle' && <span className={`miss-state ${r.state}`}>{label[r.state]}{r.state === 'working' && r.percent != null ? ` ${Math.round(r.percent)}%` : ''}{r.message ? ` — ${r.message}` : ''}</span>}
                </li>
              ))}
            </ul>
            {phase === 'review' && <div className="row end"><button className="btn ghost" onClick={onClose}>Cancel</button>
              <button className="btn" disabled={!picked || !basis} onClick={download}>Download {picked || ''} {picked === 1 ? 'song' : 'songs'}</button></div>}
            {phase === 'downloading' && <div className="row end"><span className="muted small">One at a time — {added} added so far</span><button className="btn ghost" onClick={stop}>Stop</button></div>}
            {phase === 'done' && <><p>{added ? `Added ${added} ${added === 1 ? 'song' : 'songs'} to your library.` : 'Nothing was added.'}</p><div className="row end"><button className="btn" onClick={onClose}>Done</button></div></>}
          </>
        )}
      </div>
    </div>, document.body);
}
