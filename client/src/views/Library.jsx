// Playlists and the device song library.
import React, { useMemo, useRef, useState } from 'react';
import { useLibrary } from '../store/library.jsx';
import { usePlayer } from '../store/player.jsx';
import { KindCover } from '../components/EditDialog.jsx';
import { buildM3U } from '../m3u.js';
import AddSongsDialog from '../components/AddSongsDialog.jsx';
import MissingDownloads from '../components/MissingDownloads.jsx';
import CoverFetchDialog from '../components/CoverFetchDialog.jsx';
import SpotifyImport from '../components/SpotifyImport.jsx';
import { Cover, Icon, Status, TrackList } from '../components/ui.jsx';

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'audio/x-mpegurl;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function PlaylistsPage() {
  const lib = useLibrary();
  const importInput = useRef(null);
  const [spotify, setSpotify] = useState(false);
  const importFile = async (file) => {
    try {
      const r = await lib.importPlaylistFile(file);
      lib.toast(`Imported “${r.playlist.name}”: ${r.matched} of ${r.total} songs found in your library${r.missing ? ` (${r.missing} not found)` : ''}.`);
      location.hash = `#/playlist/${r.playlist.id}`;
    } catch (e) { lib.toast(e.message || 'Could not import that playlist.', 'error'); }
  };
  return (
    <>
      <div className="section-head">
        <h1>Your playlists</h1>
        <div className="row">
        <button className="btn ghost" onClick={() => setSpotify(true)}><Icon name="download" size={16} /> Import from Spotify</button>
        <button className="btn ghost" onClick={() => importInput.current.click()}><Icon name="upload" size={16} /> Import M3U</button>
        <input ref={importInput} type="file" accept=".m3u,.m3u8,.pls,audio/x-mpegurl,audio/mpegurl,text/plain" hidden onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); }} />
        <button className="btn" onClick={() => { location.hash = `#/playlist/${lib.createPlaylist(`Playlist ${lib.playlists.filter((x) => !x.system).length + 1}`).id}`; }}>
          <Icon name="plus" size={16} /> New playlist
        </button>
        </div>
        {spotify && <SpotifyImport onClose={() => setSpotify(false)} />}
      </div>
      <p className="muted">Playlists are stored in this browser and work offline. Clearing your browser data removes them.</p>
      {lib.playlists.length === 0
        ? <Status empty emptyText="No playlists yet. Create one, or use “Add to playlist” on any song." />
        : (
          <div className="grid">
            {lib.playlists.map((p) => (
              <a key={p.id} className="card" href={`#/playlist/${p.id}`}>
                <Cover src={p.cover} seed={p.id} label={p.name} />
                <strong>{p.name}</strong>
                <span className="muted">{p.tracks.length} {p.tracks.length === 1 ? 'song' : 'songs'}</span>
              </a>
            ))}
          </div>
        )}
    </>
  );
}

export function PlaylistPage({ id }) {
  const lib = useLibrary();
  const { playQueue } = usePlayer();
  const p = lib.playlists.find((x) => x.id === id);
  const [name, setName] = useState(null);
  const [adding, setAdding] = useState(false);
  if (!p) return <Status empty emptyText={lib.ready ? 'This playlist doesn’t exist on this device.' : 'Loading…'} />;

  const commit = () => { if (name !== null) lib.renamePlaylist(p.id, name); setName(null); };
  return (
    <>
      <header className="hero">
        <KindCover kind="playlist" id={p.id} src={p.cover} label={p.name} className="hero-cover" candidates={p.tracks} />
        <div>
          <span className="muted">Playlist</span>
          <input className="title-input" value={name ?? p.name} aria-label="Playlist name" readOnly={p.system}
            onChange={(e) => setName(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
          <p className="muted">{p.tracks.length} songs</p>
        </div>
      </header>
      <div className="actions">
        <button className="play-btn big" aria-label="Play playlist" disabled={!p.tracks.length} onClick={() => playQueue(p.tracks, 0, p.name)}><Icon name="play" size={28} /></button>
        <button className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={16} /> Add songs</button>
        <button className="btn ghost" disabled={!p.tracks.length} onClick={() => download(`${p.name.replace(/[\\/:*?"<>|]/g, '_')}.m3u8`, buildM3U(p.name, p.tracks))}>
          <Icon name="download" size={16} /> Export M3U
        </button>
        {!p.system && (
          <button className="btn ghost danger" onClick={() => { if (confirm(`Delete “${p.name}”?`)) { lib.deletePlaylist(p.id); location.hash = '#/library'; } }}>
            <Icon name="trash" size={16} /> Delete playlist
          </button>
        )}
      </div>
      {adding && <AddSongsDialog playlistId={p.id} onClose={() => setAdding(false)} />}
      <TrackList tracks={p.tracks} label={p.name} onRemove={(i) => lib.removeFromPlaylist(p.id, i)} removeLabel="Remove from playlist"
        emptyText={p.system ? 'No liked songs yet. Tap the heart next to a song’s name to save it here.' : 'This playlist is empty. Add songs from any song’s ⋯ menu.'} />
    </>
  );
}

export function LocalPage() {
  const lib = useLibrary();
  const { playQueue } = usePlayer();
  const fileInput = useRef(null);
  const dirInput = useRef(null);
  const [over, setOver] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [covers, setCovers] = useState(null);
  const [q, setQ] = useState('');          // Device files search: separate from the top-bar library search
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [fetching, setFetching] = useState(false);
  const missing = useMemo(() => lib.tracks.filter((t) => t.missing), [lib.tracks]);
  const needle = q.trim().toLowerCase();
  const shown = useMemo(() => {
    const base = onlyMissing ? missing : lib.tracks;
    return needle ? base.filter((t) => [t.title, t.artist, t.album, t.fileName].some((v) => String(v || '').toLowerCase().includes(needle))) : base;
  }, [lib.tracks, missing, onlyMissing, needle]);

  const unknown = lib.tracks.filter((t) => !t.artistKey);
  const toggle = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const stop = () => { setSelecting(false); setSelected(new Set()); };
  const ids = [...selected];

  return (
    <>
      <div className="section-head">
        <h1>Device files</h1>
        <div className="row">
          <a className="icon-btn mobile-only" href="#/videos" aria-label="Upload music videos" title="Upload music videos"><Icon name="video" size={22} /></a>
          {lib.duplicateCount > 0 && !selecting && <button className="btn ghost" onClick={async () => { const n = await lib.mergeDuplicates(); lib.toast(`Merged ${n} duplicate ${n === 1 ? 'song' : 'songs'}.`); }}>Remove {lib.duplicateCount} duplicate{lib.duplicateCount === 1 ? '' : 's'}</button>}
          {lib.tracks.length > 0 && !selecting && <button className="btn ghost" onClick={() => setSelecting(true)}>Select</button>}
          {lib.tracks.length > 0 && !selecting && <button className="btn" onClick={() => playQueue(shown, 0, 'Device files')}><Icon name="play" size={16} /> Play all</button>}
        </div>
      </div>

      <div className={`dropzone ${over ? 'over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); lib.addFiles(e.dataTransfer.files); }}>
        <Icon name="upload" size={32} />
        <p><strong>Drop songs here</strong><br /><span className="muted">MP3, FLAC, OGG, M4A, WAV, OPUS. Cover art, artist and album are read from the file. Stored in your browser — files never leave your device.</span></p>
        <div className="row">
          <button className="btn" onClick={() => fileInput.current.click()}>Choose files</button>
          <button className="btn ghost" onClick={() => dirInput.current.click()}>Choose folder</button>
        </div>
        <input ref={fileInput} type="file" accept="audio/*,.flac,.opus,.m4a" multiple hidden onChange={(e) => { lib.addFiles(e.target.files); e.target.value = ''; }} />
        <input ref={dirInput} type="file" webkitdirectory="" directory="" multiple hidden onChange={(e) => { lib.addFiles(e.target.files); e.target.value = ''; }} />
      </div>

      {lib.supportsFolders ? (
        <section className="folders">
          <div className="section-head">
            <h3>Auto-add from a folder</h3>
            <div className="row">
              {lib.folders.length > 0 && <button className="btn ghost" onClick={lib.rescanFolders}>Scan now</button>}
              <button className="btn ghost" onClick={lib.linkFolder}><Icon name="folder" size={16} /> Link a music folder</button>
            </div>
          </div>
          <p className="muted small">New songs (and .lrc lyrics files) in a linked folder are added automatically each time you open Rune. Removing a file from the folder doesn’t remove it from Rune.</p>
          {lib.folders.map((f) => (
            <div key={f.id} className="folder-row">
              <Icon name="folder" size={18} />
              <span className="folder-name">{f.name}</span>
              <span className="muted small">{f.status === 'scanning' ? 'Scanning…' : f.status === 'needs-permission' ? 'Needs permission' : f.status === 'error' ? 'Couldn’t read this folder' : f.last ? `Scanned · ${f.added} new` : 'Linked'}</span>
              {f.status === 'needs-permission' && <button className="btn" onClick={() => lib.allowFolder(f.id)}>Allow access</button>}
              <button className="link-btn danger" onClick={() => lib.unlinkFolder(f.id)}>Unlink</button>
            </div>
          ))}
        </section>
      ) : (
        <p className="muted small">Tip: on Chrome or Edge on a computer you can link a music folder here and new songs are added automatically.</p>
      )}

      {unknown.length > 0 && !selecting && (
        <div className="notice-card">
          <strong>{unknown.length} {unknown.length === 1 ? 'song has' : 'songs have'} no artist info.</strong> Give them an artist and album so they group together.
          <div className="row"><button className="btn" onClick={() => { setSelecting(true); setSelected(new Set(unknown.map((t) => t.id))); }}>Select &amp; edit</button></div>
        </div>
      )}

      {selecting && (
        <div className="selbar" role="toolbar" aria-label="Selection">
          <strong>{ids.length} selected</strong>
          <button className="btn ghost" onClick={() => setSelected(new Set(shown.map((t) => t.id)))}>Select all</button>
          <button className="btn" disabled={!ids.length} onClick={() => { lib.openEdit(ids); stop(); }}><Icon name="edit" size={16} /> Edit info</button>
          <button className="btn ghost" disabled={!ids.length} onClick={() => setCovers(ids)}><Icon name="image" size={16} /> Find covers online</button>
          <button className="btn ghost danger" disabled={!ids.length}
            onClick={() => { if (confirm(`Remove ${ids.length} song(s) from your library?`)) { ids.forEach((id) => lib.removeFile(id)); stop(); } }}>
            <Icon name="trash" size={16} /> Remove
          </button>
          <button className="btn ghost" onClick={stop}>Done</button>
        </div>
      )}

      {(
        <div className="row device-search">
          <input className="filter-input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search device files" aria-label="Search device files"
            onKeyDown={(e) => { if (e.key === 'Escape') setQ(''); }} />
          {q && <button className="btn ghost" onClick={() => setQ('')}>Clear</button>}
          {needle && <span className="muted small">{shown.length} of {lib.tracks.length}</span>}
        </div>
      )}

      {missing.length > 0 && (
        <div className="missing-bar">
          <span>{missing.length} {missing.length === 1 ? 'song from your backup isn’t' : 'songs from your backup aren’t'} on this device.</span>
          <button className="btn ghost" onClick={() => setOnlyMissing(!onlyMissing)}>{onlyMissing ? 'Show all songs' : 'Show only missing'}</button>
          <button className="btn" onClick={() => setFetching(true)}><Icon name="download" size={16} /> Download missing songs</button>
        </div>
      )}
      {fetching && <MissingDownloads songs={missing} onClose={() => setFetching(false)} />}

      {covers && <CoverFetchDialog ids={covers} onClose={() => setCovers(null)} />}
      <TrackList tracks={shown} label="Device files" selectable={selecting} selected={selected} onToggle={toggle}
        onRemove={(i) => lib.removeFile(shown[i].id)} removeLabel="Remove from library" emptyText={needle ? 'No device files match your search.' : 'No songs yet — add some above.'} />
    </>
  );
}
