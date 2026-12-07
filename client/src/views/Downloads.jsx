// Downloads: search YouTube and save the AUDIO of a video straight into your library.
// Only the Windows app can do this (it runs a small program on the computer); the web version and Android explain why.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLibrary } from '../store/library.jsx';
import { Icon } from '../components/ui.jsx';
import { fetchCover, getEmbedCovers, useEmbedCovers } from '../cover.js';

const api = () => (typeof window !== 'undefined' ? window.runeDesktop?.downloader : undefined);
const fmtDur = (s) => { const m = Math.floor(s / 60), x = Math.floor(s % 60); return s >= 3600 ? `${Math.floor(s / 3600)}:${String(m % 60).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };

function useDownloader() {
  const lib = useLibrary();
  const [status, setStatus] = useState(null);
  const [jobs, setJobs] = useState({});                 // jobId → { title, phase, percent, message }
  const [tool, setTool] = useState({ busy: false, percent: 0, error: '' });
  const libRef = useRef(lib); libRef.current = lib;
  const refresh = useCallback(async () => { const a = api(); if (a) setStatus(await a.status()); }, []);
  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    const a = api(); if (!a) return undefined;
    return a.onEvent(async (e) => {
      if (e.kind === 'tool') { setTool((t) => ({ ...t, percent: e.percent })); return; }
      setJobs((j) => ({ ...j, [e.jobId]: { ...j[e.jobId], ...e } }));
      if (e.phase === 'done') {
        const r = await a.take(e.jobId);
        if (r?.ok) {
          const file = new File([r.data], r.name, { type: 'audio/mp4' });
          const art = getEmbedCovers() && e.videoId ? await fetchCover(a, e.videoId) : null;     // "Embed covers": the video's thumbnail becomes the song's cover
          const added = await libRef.current.addFiles([file], { quiet: true, art });
          setJobs((j) => ({ ...j, [e.jobId]: { ...j[e.jobId], phase: added ? 'added' : 'exists' } }));
          libRef.current.toast(added ? `Added “${r.name.replace(/\.m4a$/, '')}” to your library.` : 'That song is already in your library.');
        } else setJobs((j) => ({ ...j, [e.jobId]: { ...j[e.jobId], phase: 'failed', message: r?.message || 'Couldn’t save the file.' } }));
      }
      if (['failed', 'cancelled'].includes(e.phase)) refresh();
    });
  }, [refresh]);

  return { status, jobs, tool, refresh,
    async installTool() { setTool({ busy: true, percent: 0, error: '' }); const r = await api().prepareTool(); setTool({ busy: false, percent: 100, error: r?.ok ? '' : r?.message || 'Couldn’t install.' }); refresh(); },
  };
}

function Thumb({ src, title }) {
  return src ? <img className="dl-thumb" src={src} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <div className="dl-thumb dl-thumb-empty" aria-hidden="true"><Icon name="music" size={22} /></div>;
}

function Setup({ dl }) {
  const { status } = dl;
  const [key, setKey] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const save = async () => { setBusy(true); setErr(''); const r = await api().setKey(key); setBusy(false); if (r?.ok) { setKey(''); dl.refresh(); } else setErr(r?.message || 'Couldn’t save the key.'); };
  return (
    <div className="dl-setup">
      {!status.hasKey && (
        <div className="notice-card">
          <strong>Step 1 — add your YouTube API key</strong>
          <p className="muted small">Searching uses YouTube’s official API with a free key of your own: in the Google Cloud Console create a project, enable “YouTube Data API v3”, then create an API key. The key is stored encrypted on this computer and never leaves it. Your searches go to Google/YouTube.</p>
          {!status.encryption && <p className="form-error">This computer can’t encrypt secrets for Rune, so a key can’t be saved safely.</p>}
          <div className="row"><input className="filter-input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste your API key" aria-label="YouTube API key" onKeyDown={(e) => e.key === 'Enter' && key && save()} />
            <button className="btn" disabled={busy || !key || !status.encryption} onClick={save}>{busy ? 'Checking…' : 'Save key'}</button></div>
          {err && <p className="form-error" role="alert">{err}</p>}
        </div>
      )}
      {status.hasKey && !status.tool.ready && (
        <div className="notice-card">
          <strong>{status.hasKey ? 'Step 2 — ' : ''}install the audio tool</strong>
          <p className="muted small">Rune uses the open-source program yt-dlp (version {status.tool.version}, about 24 MB) to save audio. It’s downloaded once from its official GitHub release and checked against a fixed checksum before Rune will run it.</p>
          <div className="row"><button className="btn" disabled={dl.tool.busy} onClick={dl.installTool}>{dl.tool.busy ? `Installing… ${Math.round(dl.tool.percent)}%` : 'Download & verify'}</button></div>
          {dl.tool.error && <p className="form-error" role="alert">{dl.tool.error}</p>}
        </div>
      )}
    </div>
  );
}

function Results({ dl }) {
  const [q, setQ] = useState(''); const [items, setItems] = useState(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [startErr, setStartErr] = useState('');
  const [embed, setEmbed] = useEmbedCovers();
  const lib = useLibrary();
  const search = async (e) => {
    e?.preventDefault(); if (!q.trim()) return;
    setBusy(true); setErr('');
    const r = await api().search(q);
    setBusy(false);
    if (r?.ok) setItems(r.items); else { setItems(null); setErr(r?.message || 'Search failed.'); }
  };
  const start = async (v) => {
    setStartErr('');
    const r = await api().start(v.id);
    if (r?.ok) { lib.toast(`Downloading “${v.title}”…`); dl.refresh(); } else setStartErr(r?.message || 'Couldn’t start.');
  };
  const busyNow = dl.status.busy || Object.values(dl.jobs).some((j) => j.phase === 'downloading');
  return (
    <>
      <form className="dl-search" onSubmit={search} role="search">
        <div className="dl-searchbox"><Icon name="search" size={18} /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search YouTube, or paste a video link" aria-label="Search YouTube" /></div>
        <button className="btn" type="submit" disabled={busy || !q.trim()}>{busy ? 'Searching…' : 'Search'}</button>
      </form>
      <label className="dl-embed"><input type="checkbox" checked={embed} onChange={(e) => setEmbed(e.target.checked)} /> <span>Embed covers <span className="muted small">(use the video’s thumbnail as the song’s cover)</span></span></label>
      {err && <p className="form-error" role="alert">{err}</p>}
      {startErr && <p className="form-error" role="alert">{startErr}</p>}
      {items && !items.length && <p className="muted">No results. Try different words.</p>}
      {items?.length > 0 && (
        <ul className="dl-results">
          {items.map((v) => (
            <li key={v.id} className="dl-row">
              <Thumb src={v.thumb} />
              <div className="dl-meta"><strong title={v.title}>{v.title}</strong>
                <span className="muted">{v.channel} · {fmtDur(v.durationSec)}{v.license === 'creativeCommon' && <span className="dl-badge">Creative Commons</span>}</span></div>
              {v.ageRestricted ? <span className="muted small">Not available</span>
                : <button className="btn ghost" disabled={busyNow} onClick={() => start(v)}><Icon name="download" size={16} /> Audio</button>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Jobs({ jobs }) {
  const list = Object.entries(jobs).reverse();
  if (!list.length) return null;
  return (
    <ul className="dl-jobs" aria-live="polite">
      {list.map(([id, j]) => (
        <li key={id} className="dl-job">
          <div className="dl-meta"><strong title={j.title}>{j.title || 'Download'}</strong>
            <span className="muted small">{{ downloading: 'Downloading audio…', validating: 'Checking the file…', done: 'Saving to your library…', added: 'Added to your library', exists: 'Already in your library', failed: j.message || 'Failed', cancelled: 'Cancelled' }[j.phase] || ''}</span></div>
          {j.phase === 'downloading' && <>
            <div className="bar-track dl-bar" role="progressbar" aria-valuenow={j.percent == null ? undefined : Math.round(j.percent)}><span className="bar-fill" style={{ width: `${j.percent ?? 8}%` }} /></div>
            <button className="btn ghost" onClick={() => api().cancel(id)}>Cancel</button></>}
          {j.phase === 'added' && <a className="link-btn" href="#/local">Open Device files</a>}
        </li>
      ))}
    </ul>
  );
}

function History() {
  const [items, setItems] = useState(null);
  return (
    <details className="dl-history" onToggle={async (e) => { if (e.target.open && !items) { const r = await api().history(); setItems(r?.ok ? r.items : []); } }}>
      <summary>Download history</summary>
      {items && !items.length && <p className="muted small">Nothing yet.</p>}
      {items?.length > 0 && <ul>{items.map((h, i) => <li key={i}><strong>{h.title}</strong> <span className="muted small">{h.channel} · {new Date(h.at).toLocaleDateString()} · {h.status}</span></li>)}</ul>}
    </details>
  );
}

function Unavailable() {
  return (
    <div className="notice-card">
      <strong>Downloading music is available in the Rune app for Windows.</strong>
      <p className="muted small">Saving audio needs a small program that runs on your computer, which web browsers and the Android app can’t run. Add songs you already have from Device files, or use the Windows app for this.</p>
    </div>
  );
}

export default function DownloadsPage() {
  const dl = useDownloader();
  const supported = !!api();
  const ready = supported && dl.status?.platformOk && dl.status.hasKey && dl.status.tool.ready;
  return (
    <>
      <div className="section-head"><h1>Downloads</h1></div>
      {!supported || (dl.status && !dl.status.platformOk) ? <Unavailable />
        : !dl.status ? <p className="muted">Loading…</p>
        : <>
          <p className="muted">Search YouTube and save a video’s audio straight into your library. Songs land in Device files like any other.</p>
          {!ready && <Setup dl={dl} />}
          {ready && <Results dl={dl} />}
          <Jobs jobs={dl.jobs} />
          {dl.status.hasKey && <div className="row dl-foot"><History /><button className="link-btn" onClick={async () => { await api().clearKey(); dl.refresh(); }}>Remove my API key</button></div>}
        </>}
    </>
  );
}
