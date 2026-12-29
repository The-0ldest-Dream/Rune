// Library store: songs, videos, covers, playlists, profile and listening stats — all kept on this device (IndexedDB).
import { ls, accountId, listAccounts, clearSettings, forgetAccount } from '../account.js';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { idb, wipeDatabase } from '../idb.js';
import { readTags } from '../tags.js';
import { LIKED_COVER, LIKED_ID, UNKNOWN, albumKeyOf, artistInfo, artistKeyOf, dupKeyOf, findDuplicateGroups, findMatch, parseArtists, fpOf, groupTracks, norm, resizeImage, sigKeyOf } from '../util.js';
import { fetchOnline } from '../lyrics.js';
import { findCoverBlob } from '../coverSearch.js';
import { matchSpotifyTrack } from '../spotify.js';
import { matchEntries, parsePlaylist } from '../m3u.js';
import { dayKey } from '../recap.js';
import { audioBytes, buildExport, parseExport, planImport } from './backup.js';
import { applyTheme, getTheme, setTheme } from '../themes.js';

const Ctx = createContext(null);
export const useLibrary = () => useContext(Ctx);

const AUDIO_RE = /\.(mp3|flac|ogg|oga|opus|m4a|aac|wav|weba|wma)$/i;
const VIDEO_RE = /\.(mp4|m4v|webm|mov|mkv|ogv|avi)$/i;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
const stripExt = (n) => n.replace(/\.[^.]+$/, '');

function parseName(name) {
  const base = stripExt(name).replace(/_/g, ' ');
  const m = /^(?:\d{1,3}[\s.-]+)?(.+?)\s+-\s+(.+)$/.exec(base);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: '', title: base.replace(/^\d{1,3}[\s.-]+/, '').trim() };
}

function probeMedia(file, tag) {
  return new Promise((resolve) => {
    const el = document.createElement(tag);
    const url = URL.createObjectURL(file);
    let done = false;
    const finish = (duration, poster) => { if (done) return; done = true; clearTimeout(timer); URL.revokeObjectURL(url); resolve({ duration: Number.isFinite(duration) ? Math.round(duration) : 0, poster }); };
    const timer = setTimeout(() => finish(0, null), 6000);
    el.preload = 'metadata';
    el.muted = true;
    el.onerror = () => finish(0, null);
    el.onloadedmetadata = () => {
      if (tag === 'audio') return finish(el.duration, null);
      el.currentTime = Math.min(1, (el.duration || 2) / 2); // grab a frame for the thumbnail
    };
    el.onseeked = () => {
      try {
        const c = document.createElement('canvas');
        const s = Math.min(1, 480 / (el.videoWidth || 480));
        c.width = Math.round((el.videoWidth || 480) * s); c.height = Math.round((el.videoHeight || 270) * s);
        c.getContext('2d').drawImage(el, 0, 0, c.width, c.height);
        c.toBlob((b) => finish(el.duration, b), 'image/jpeg', 0.8);
      } catch { finish(el.duration, null); }
    };
    el.src = url;
  });
}

export function LibraryProvider({ children }) {
  const [records, setRecords] = useState([]);          // every stored file (kind: 'local' | 'video')
  const [rawPlaylists, setRawPlaylists] = useState([]);
  const [coverBlobs, setCoverBlobs] = useState({});
  const [profile, setProfileState] = useState({ name: '', username: '', avatar: null });
  const [notice, setNotice] = useState(null);
  const [editing, setEditing] = useState(null);
  const [statsTick, setStatsTick] = useState(0);
  const [ready, setReady] = useState(false);
  const [lyricsOnline, setLyricsOnlineState] = useState(() => ls.getItem('rune.lyricsOnline'));   // '1' | '0' | null (not asked yet)
  const [lyricsTick, setLyricsTick] = useState(0);
  const [folders, setFolders] = useState([]);       // linked music folders (File System Access API)
  const foldersRef = useRef([]);
  const dailyRef = useRef({});                      // per-day listening log for the recap
  const tracksRef = useRef([]);
  const ignoredRef = useRef(new Set());             // fingerprints of duplicate files we skipped, so folder scans don't re-read them
  // Songs the user played from a search (newest first). Shown in the search bar instead of the typed queries.
  const [searchPlays, setSearchPlays] = useState(() => { try { return JSON.parse(ls.getItem('rune.searchPlays')) || []; } catch { return []; } });

  const recMap = useRef(new Map());
  const plRef = useRef([]);
  const coversRef = useRef({});
  const urls = useRef(new Map());                      // Blob → object URL (kept stable between renders)
  const statsRef = useRef({});
  const session = useRef({ id: null, secs: 0, counted: false });
  const dirty = useRef(false);

  const toast = useCallback((text, tone = 'info') => setNotice({ text, tone, key: Date.now() }), []);
  const urlOf = useCallback((blob) => {
    if (!blob) return null;
    if (!urls.current.has(blob)) urls.current.set(blob, URL.createObjectURL(blob));
    return urls.current.get(blob);
  }, []);
  const release = useCallback((blob) => {
    if (blob && urls.current.has(blob)) { URL.revokeObjectURL(urls.current.get(blob)); urls.current.delete(blob); }
  }, []);

  // ---- load everything from IndexedDB ----
  useEffect(() => {
    (async () => {
      try {
        const all = [];
        for (const r of await idb.all('files')) {
          if (r.kind === 'cached') { idb.del('files', r.id); continue; }          // v1 "saved for offline" demo songs no longer exist
          let dirtyRec = false;
          if (r.kind === 'local' && r.album === 'Local files') { r.album = ''; dirtyRec = true; } // v1 placeholder album name
          if ((r.kind === 'local' || r.kind === 'ghost') && !r.fp) { r.fp = fpOf(r.fileName || r.title, r.size); r.sigKey = r.sigKey || sigKeyOf(r.title, r.artist); dirtyRec = true; }
          if (dirtyRec) idb.put('files', r);
          all.push(r);
        }
        recMap.current = new Map(all.filter((r) => ['local', 'ghost', 'video'].includes(r.kind)).map((r) => [r.id, r]));
        setRecords(Array.from(recMap.current.values()));
        const pl = ((await idb.get('kv', 'playlists')) || []).map((p) => ({
          id: p.id, name: p.name, updatedAt: p.updatedAt || 0,
          trackIds: p.trackIds || (p.tracks || []).map((t) => t.id).filter((id) => recMap.current.has(id)),
        }));
        if (!pl.some((p) => p.id === LIKED_ID)) pl.unshift({ id: LIKED_ID, name: 'Liked Songs', trackIds: [], updatedAt: 0 });   // always present
        plRef.current = pl; setRawPlaylists(pl);
        coversRef.current = (await idb.get('kv', 'covers')) || {}; setCoverBlobs(coversRef.current);
        const prof = await idb.get('kv', 'profile');
        if (prof) setProfileState({ name: prof.name || '', username: prof.username || '', avatar: prof.avatar || null });
        statsRef.current = (await idb.get('kv', 'stats')) || {};
        dailyRef.current = (await idb.get('kv', 'daily')) || {};
        ignoredRef.current = new Set((await idb.get('kv', 'ignoredFp')) || []);
        setStatsTick((n) => n + 1);
      } catch {
        toast('Storage is unavailable in this browser mode (private window?). Nothing will be saved.', 'error');
      } finally { setReady(true); }
    })();
  }, [toast]);

  // ---- derived songs, covers, groups, playlists ----
  // A stored cover entry is a Blob (custom cover) or 'none' (the user removed the cover).
  const customUrl = useCallback((key) => { const v = coverBlobs[key]; return v && v !== 'none' ? urlOf(v) : null; }, [coverBlobs, urlOf]);

  const tracks = useMemo(() => records.filter((r) => r.kind === 'local' || r.kind === 'ghost').map((r) => {
    const info = artistInfo(r.artist, r.albumArtist);      // "Radiohead, Radiohead" → one artist; duets → several
    const t = {
      id: r.id, kind: r.kind, missing: r.kind === 'ghost', title: r.title, artist: info.artist || UNKNOWN, artists: info.artists, artistKeys: info.artistKeys,
      artistKey: info.artistKey, albumArtistName: info.albumArtistName, albumArtistKey: info.albumArtistKey,
      album: r.album || '', trackNo: r.trackNo || 0, duration: r.duration || 0, addedAt: r.addedAt, fileName: r.fileName || '',
    };
    t.albumKey = info.albumArtistKey && norm(t.album) ? `${info.albumArtistKey}|${norm(t.album)}` : '';
    t.art = urlOf(r.art);
    t.cover = coverBlobs[`song:${t.id}`] === 'none' ? null : customUrl(`song:${t.id}`) || (t.albumKey && customUrl(`album:${t.albumKey}`)) || t.art || null;
    return t;
  }).sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }) || a.artist.localeCompare(b.artist, undefined, { sensitivity: 'base' })), [records, coverBlobs, urlOf, customUrl]);   // always A → Z by name

  tracksRef.current = tracks;
  const byId = useMemo(() => new Map(tracks.map((t) => [t.id, t])), [tracks]);

  const groups = useMemo(() => {
    const g = groupTracks(tracks);
    for (const al of g.albums) {
      al.cover = coverBlobs[`album:${al.key}`] === 'none' ? null
        : customUrl(`album:${al.key}`) || al.tracks.find((t) => t.art)?.art || al.tracks.find((t) => t.cover)?.cover || null;
    }
    for (const a of g.artists) {
      a.cover = coverBlobs[`artist:${a.key}`] === 'none' ? null
        : customUrl(`artist:${a.key}`) || a.albums.find((al) => al.cover)?.cover || a.tracks.find((t) => t.cover)?.cover || null;
    }
    return g;
  }, [tracks, coverBlobs, customUrl]);

  const playlists = useMemo(() => rawPlaylists.map((p) => {
    const list = p.trackIds.map((id) => byId.get(id)).filter(Boolean);
    const system = p.id === LIKED_ID;
    const fallback = system ? LIKED_COVER : list.find((t) => t.cover)?.cover || null;
    return { ...p, system, tracks: list, cover: coverBlobs[`playlist:${p.id}`] === 'none' ? null : customUrl(`playlist:${p.id}`) || fallback };
  }).sort((a, b) => (b.system ? 1 : 0) - (a.system ? 1 : 0)), [rawPlaylists, byId, coverBlobs, customUrl]);
  const likedSet = useMemo(() => new Set(rawPlaylists.find((p) => p.id === LIKED_ID)?.trackIds || []), [rawPlaylists]);

  const videos = useMemo(() => records.filter((r) => r.kind === 'video').map((r) => ({
    id: r.id, title: r.title, duration: r.duration || 0, size: r.size || 0, addedAt: r.addedAt, poster: urlOf(r.poster),
  })).sort((a, b) => b.addedAt - a.addedAt), [records, urlOf]);

  // Videos as playable items (same shape the player uses for songs).
  const videoTracks = useMemo(() => videos.map((v) => ({
    id: v.id, kind: 'video', missing: false, title: v.title, artist: 'Music video', album: '', albumKey: '', artistKey: '', trackNo: 0,
    duration: v.duration, cover: v.poster, art: null, addedAt: v.addedAt,
  })), [videos]);
  const videoById = useMemo(() => new Map(videoTracks.map((v) => [v.id, v])), [videoTracks]);

  const avatarUrl = useMemo(() => urlOf(profile.avatar), [profile.avatar, urlOf]);

  // ---- adding / removing files ----
  const refresh = useCallback(() => setRecords(Array.from(recMap.current.values())), []);
  const putRecord = useCallback(async (rec, flush = true) => {
    await idb.put('files', rec);
    recMap.current.set(rec.id, rec);
    if (flush) refresh();
  }, [refresh]);

  // ---- lyrics: stored per song in their own table (embedded tags, .lrc files, or the optional online lookup) ----
  // Songs are copied into Rune's own storage; ask the browser not to evict that storage when the device runs low on space.
  const keepStorage = useCallback(() => { try { navigator.storage?.persist?.(); } catch { /* unsupported */ } }, []);
  const saveLyrics = useCallback(async (id, rec) => {
    await idb.put('lyrics', { id, ...rec, at: Date.now() });
    setLyricsTick((n) => n + 1);
  }, []);
  const getLyrics = useCallback((id) => idb.get('lyrics', id).catch(() => null), []);
  const setLyricsOnline = useCallback((on) => {
    const v = on ? '1' : '0';
    setLyricsOnlineState(v);
    try { ls.setItem('rune.lyricsOnline', v); } catch { /* storage blocked */ }
  }, []);
  const findLyricsOnline = useCallback(async (track) => {
    const raw = await fetchOnline(track);                     // throws when offline / the service is down → nothing is cached
    const rec = raw ? { source: 'online', raw } : { source: 'online', miss: true };
    await saveLyrics(track.id, rec);
    return { id: track.id, ...rec };
  }, [saveLyrics]);

  /** Matches .lrc files to songs by file name (or "Artist - Title") and stores them as synced lyrics. */
  const attachLrc = useCallback(async (files, force = true) => {
    let n = 0;
    const recs = Array.from(recMap.current.values()).filter((r) => r.kind === 'local' || r.kind === 'ghost');
    for (const f of files) {
      const key = norm(stripExt(f.name));
      const rec = recs.find((r) => r.fileName && norm(stripExt(r.fileName)) === key)
        || recs.find((r) => norm(`${r.artist} - ${r.title}`) === key || norm(r.title) === key);
      if (!rec) continue;
      try {
        if (!force) { const cur = await idb.get('lyrics', rec.id); if (cur?.source === 'lrc') continue; }
        const raw = (await f.text()).replace(/^\uFEFF/, '');
        if (raw.trim()) { await saveLyrics(rec.id, { source: 'lrc', raw }); n++; }
      } catch { /* unreadable file */ }
    }
    return n;
  }, [saveLyrics]);

  const addFiles = useCallback(async (list, { quiet = false, force = true, art: givenArt = null } = {}) => {
    keepStorage();
    const all = Array.from(list);
    const audio = all.filter((f) => f.type.startsWith('audio/') || AUDIO_RE.test(f.name));
    const lrc = all.filter((f) => /\.lrc$/i.test(f.name));
    if (!audio.length && !lrc.length) { if (!quiet) toast('No audio files found in that selection.', 'error'); return 0; }
    let added = 0, skipped = 0, claimed = 0;
    // Adding by hand ignores the skip list, so a removed song can always come back.
    const have = new Set([...Array.from(recMap.current.values()).filter((r) => r.kind === 'local').map((r) => r.fp), ...(force ? [] : ignoredRef.current)]);
    // A song that is in the library but no longer plays is replaced by the file being added.
    const repair = async (match, f) => {
      const old = force && Array.from(recMap.current.values()).find((r) => r.kind === 'local' && match(r));
      if (!old || (old.blob && (await probeMedia(old.blob, 'audio')).duration > 0)) return false;
      const { duration } = await probeMedia(f, 'audio');
      if (!(duration > 0)) return false;
      await putRecord({ ...old, blob: f, fileName: f.name, size: f.size, fp: fpOf(f.name, f.size), duration }, false);
      return true;
    };
    const dupKeys = new Set(Array.from(recMap.current.values()).filter((r) => r.kind === 'local').map(dupKeyOf));
    let ignoredDirty = false;
    for (const f of audio) {
      const fp = fpOf(f.name, f.size);
      if (have.has(fp)) { if (await repair((r) => r.fp === fp, f)) added++; else skipped++; continue; }
      try {
        const tags = await readTags(f);
        const guess = parseName(f.name);
        const { duration } = await probeMedia(f, 'audio');
        const title = tags.title || guess.title || stripExt(f.name);
        const artist = tags.artist || guess.artist || UNKNOWN;
        const sigKey = sigKeyOf(title, artist);
        const lyr = tags.lyrics ? { source: 'file', raw: tags.lyrics } : null;
        // A faded placeholder from an imported backup? Fill it in so its info, cover, playlists and stats carry over.
        const dk = dupKeyOf({ title, artist, fileName: f.name });
        const ghostRecs = Array.from(recMap.current.values()).filter((r) => r.kind === 'ghost');
        const ghost = findMatch(ghostRecs, { fp, sigKey, duration }) || ghostRecs.find((g) => dupKeyOf(g) === dk);
        if (ghost) {
          await putRecord({ ...ghost, kind: 'local', blob: f, fileName: f.name, size: f.size, fp, duration: duration || ghost.duration, art: tags.art || ghost.art || givenArt || undefined }, false);
          if (lyr) await saveLyrics(ghost.id, lyr);
          claimed++;
          dupKeys.add(dk);
        } else if (dupKeys.has(dk) && await repair((r) => dupKeyOf(r) === dk, f)) {
          // repaired a broken copy
        } else if (dupKeys.has(dk)) {
          // Same title and artist as a song already in the library (e.g. the same file in two linked folders): keep just one.
          skipped++; have.add(fp); ignoredRef.current.add(fp); ignoredDirty = true;
          continue;
        } else {
          const id = `l:${uid()}`;
          dupKeys.add(dk);
          await putRecord({
            id, kind: 'local', title, artist, albumArtist: tags.albumArtist || '', album: tags.album || '', trackNo: tags.trackNo || 0,
            duration, art: tags.art || givenArt || undefined, fileName: f.name, size: f.size, fp, sigKey, addedAt: Date.now() + added, blob: f,
          }, false);
          if (lyr) await saveLyrics(id, lyr);
        }
        have.add(fp);
        if (ignoredRef.current.delete(fp)) ignoredDirty = true;
        added++;
        if (added % 15 === 0) refresh();
      } catch { toast(`Could not save “${f.name}”. Storage may be full.`, 'error'); }
    }
    refresh();
    if (ignoredDirty) idb.put('kv', [...ignoredRef.current].slice(-5000), 'ignoredFp').catch(() => {});
    const lyrics = lrc.length ? await attachLrc(lrc, force) : 0;
    if (!quiet && (added || skipped || lyrics)) {
      toast([
        added ? `Added ${added} ${added === 1 ? 'song' : 'songs'}${claimed ? ` (${claimed} restored from your backup)` : ''}.` : '',
        skipped ? `${skipped} already in your library.` : '',
        lyrics ? `Lyrics added for ${lyrics} ${lyrics === 1 ? 'song' : 'songs'}.` : '',
      ].filter(Boolean).join(' '));
    }
    return added;
  }, [putRecord, refresh, saveLyrics, attachLrc, toast]);

  /** Fills a faded placeholder (a song known from a backup) with a real audio file. Its title, artist, cover, playlists and stats stay as they were. */
  const fulfillMissing = useCallback(async (id, file, { art = null } = {}) => {
    const ghost = recMap.current.get(id);
    if (!ghost || ghost.kind !== 'ghost') return false;
    const { duration } = await probeMedia(file, 'audio');
    if (!(duration > 0)) return false;                                           // not a playable audio file
    await putRecord({ ...ghost, kind: 'local', blob: file, fileName: file.name, size: file.size, fp: fpOf(file.name, file.size), duration, art: ghost.art || art || undefined }, false);
    refresh();
    return true;
  }, [putRecord, refresh]);

  // ---- linked music folders: new files in them are added automatically (Chrome / Edge on desktop) ----
  const supportsFolders = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
  const setFolderState = (id, patch) => { foldersRef.current = foldersRef.current.map((f) => (f.id === id ? { ...f, ...patch } : f)); setFolders(foldersRef.current); };
  const persistFolders = () => idb.put('kv', foldersRef.current.map(({ id, name, handle }) => ({ id, name, handle })), 'folders').catch(() => {});

  const scanFolder = useCallback(async (entry, { ask = false } = {}) => {
    try {
      let perm = await entry.handle.queryPermission({ mode: 'read' });
      if (perm !== 'granted' && ask) perm = await entry.handle.requestPermission({ mode: 'read' });
      if (perm !== 'granted') { setFolderState(entry.id, { status: 'needs-permission' }); return 0; }
      setFolderState(entry.id, { status: 'scanning' });
      const have = new Set([...Array.from(recMap.current.values()).filter((r) => r.kind === 'local').map((r) => r.fp), ...ignoredRef.current]);
      const fresh = [], lrcs = [];
      const walk = async function* (dir, depth) {
        for await (const [name, h] of dir.entries()) {
          if (name.startsWith('.')) continue;
          if (h.kind === 'file') { if (AUDIO_RE.test(name) || /\.lrc$/i.test(name)) yield h; }
          else if (depth < 8) yield* walk(h, depth + 1);
        }
      };
      for await (const h of walk(entry.handle, 0)) {
        const file = await h.getFile();
        if (/\.lrc$/i.test(file.name)) lrcs.push(file);
        else if (!have.has(fpOf(file.name, file.size))) fresh.push(file);
      }
      const added = await addFiles([...fresh, ...lrcs], { quiet: true, force: false });
      setFolderState(entry.id, { status: 'ok', added, last: Date.now() });
      return added;
    } catch {
      setFolderState(entry.id, { status: 'error' });
      return 0;
    }
  }, [addFiles]);

  const linkFolder = useCallback(async () => {
    try {
      const handle = await window.showDirectoryPicker({ id: 'rune-music', mode: 'read' });
      for (const f of foldersRef.current) if (await f.handle.isSameEntry(handle)) { toast('That folder is already linked.'); return; }
      const entry = { id: uid(), name: handle.name, handle, status: 'ok', added: 0 };
      foldersRef.current = [...foldersRef.current, entry]; setFolders(foldersRef.current); persistFolders();
      toast(`Linked “${handle.name}”. Scanning…`);
      const n = await scanFolder(entry);
      toast(`“${handle.name}”: added ${n} ${n === 1 ? 'song' : 'songs'}. New files are picked up automatically.`);
    } catch (e) { if (e?.name !== 'AbortError') toast('Could not open that folder.', 'error'); }
  }, [scanFolder, toast]);
  const allowFolder = useCallback((id) => { const e = foldersRef.current.find((f) => f.id === id); if (e) scanFolder(e, { ask: true }); }, [scanFolder]);
  const rescanFolders = useCallback(async () => { for (const e of foldersRef.current) await scanFolder(e); }, [scanFolder]);
  const unlinkFolder = useCallback((id) => { foldersRef.current = foldersRef.current.filter((f) => f.id !== id); setFolders(foldersRef.current); persistFolders(); }, []);

  useEffect(() => {
    if (!ready || !supportsFolders) return undefined;
    let alive = true, last = Date.now();
    (async () => {
      const saved = (await idb.get('kv', 'folders').catch(() => null)) || [];
      if (!alive) return;
      foldersRef.current = saved.map((f) => ({ ...f, status: 'idle' })); setFolders(foldersRef.current);
      await rescanFolders();
    })();
    const onFocus = () => { if (Date.now() - last > 60000) { last = Date.now(); rescanFolders(); } };
    window.addEventListener('focus', onFocus);
    return () => { alive = false; window.removeEventListener('focus', onFocus); };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const addVideos = useCallback(async (list) => {
    const vids = Array.from(list).filter((f) => f.type.startsWith('video/') || VIDEO_RE.test(f.name));
    if (!vids.length) { toast('No video files found in that selection.', 'error'); return; }
    let added = 0;
    for (const f of vids) {
      try {
        const { duration, poster } = await probeMedia(f, 'video');
        await putRecord({ id: `v:${uid()}`, kind: 'video', title: stripExt(f.name).replace(/_/g, ' '), duration, poster, fileName: f.name, size: f.size, addedAt: Date.now() + added, blob: f });
        added++;
      } catch { toast(`Could not save “${f.name}”. Storage may be full.`, 'error'); }
    }
    if (added) toast(`Added ${added} ${added === 1 ? 'video' : 'videos'}.`);
  }, [putRecord, toast]);

  const persistCovers = (next) => {
    coversRef.current = next; setCoverBlobs(next);
    idb.put('kv', next, 'covers').catch(() => toast('Could not save covers on this device.', 'error'));
  };
  const persistPlaylists = useCallback((next) => {
    plRef.current = next; setRawPlaylists(next);
    idb.put('kv', next, 'playlists').catch(() => toast('Could not save playlists on this device.', 'error'));
  }, [toast]);

  const removeRecord = useCallback(async (id) => {
    const rec = recMap.current.get(id);
    await idb.del('files', id);
    idb.del('lyrics', id).catch(() => {});
    recMap.current.delete(id);
    if (rec) { release(rec.art); release(rec.poster); }
    setRecords(Array.from(recMap.current.values()));
    if (coversRef.current[`song:${id}`]) dropCover('song', id);
    // Forget everything else about it. The fingerprint stays on the folder-scan skip list so linked folders don't bring it back.
    if (rec?.fp) { ignoredRef.current.add(rec.fp); idb.put('kv', [...ignoredRef.current].slice(-5000), 'ignoredFp').catch(() => {}); }
    delete statsRef.current[id];
    for (const day of Object.values(dailyRef.current)) delete day.songs?.[id];
    dirty.current = true;
    setSearchPlays((list) => { const next = list.filter((x) => x !== id); ls.setItem('rune.searchPlays', JSON.stringify(next)); return next; });
    if (plRef.current.some((p) => p.trackIds.includes(id))) persistPlaylists(plRef.current.map((p) => ({ ...p, trackIds: p.trackIds.filter((x) => x !== id) })));
  }, [release, persistPlaylists]); // eslint-disable-line react-hooks/exhaustive-deps

  const renameVideo = useCallback(async (id, title) => {
    const r = recMap.current.get(id);
    if (r && title.trim()) await putRecord({ ...r, title: title.trim() });
  }, [putRecord]);

  // ---- editing song info (also used for whole artists / albums) ----
  const updateTracks = useCallback(async (ids, patch) => {
    const clean = {};
    for (const k of ['title', 'artist', 'album', 'trackNo']) if (patch[k] !== undefined) clean[k] = typeof patch[k] === 'string' ? patch[k].trim() : patch[k];
    if (clean.title === '') delete clean.title;
    const before = ids.map((id) => recMap.current.get(id)).filter(Boolean);
    const moves = [];
    for (const b of before) {
      const a = { ...b, ...clean };
      if (patch.renameArtist) {                       // rename one artist inside each song's artist list (keeps co-artists)
        const { from, to } = patch.renameArtist;
        const list = parseArtists(a.artist), at = list.findIndex((n) => norm(n) === norm(from));
        if (at >= 0) list.splice(at, 1, ...parseArtists(to));
        const seen = new Set();
        a.artist = list.filter((n) => { const k = norm(n); if (seen.has(k)) return false; seen.add(k); return true; }).join('; ');
      }
      if (!a.artist || !a.artist.trim()) a.artist = UNKNOWN;
      await idb.put('files', a);
      recMap.current.set(a.id, a);
      const ba = albumKeyOf(b), aa = albumKeyOf(a);
      if (ba !== aa) moves.push(['album', ba, aa]);
      const bk = artistInfo(b.artist).artistKeys, ak = artistInfo(a.artist).artistKeys;
      const gone = bk.filter((k) => !ak.includes(k)), added = ak.filter((k) => !bk.includes(k));
      if (gone.length === 1 && added.length === 1) moves.push(['artist', gone[0], added[0]]);
    }
    setRecords(Array.from(recMap.current.values()));
    // carry custom artist/album covers over to the new name when nothing else uses the old one
    const still = Array.from(recMap.current.values()).filter((r) => r.kind === 'local' || r.kind === 'ghost');
    const next = { ...coversRef.current };
    let changed = false;
    for (const [kind, from, to] of moves) {
      if (!from || !next[`${kind}:${from}`]) continue;
      const used = still.some((r) => (kind === 'album' ? albumKeyOf(r) === from : artistInfo(r.artist).artistKeys.includes(from)));
      if (to && !next[`${kind}:${to}`]) next[`${kind}:${to}`] = next[`${kind}:${from}`];
      if (!used) delete next[`${kind}:${from}`];
      changed = true;
    }
    if (changed) persistCovers(next);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- covers (song / album / artist / playlist) ----
  const setCoverBlob = useCallback((kind, id, blob) => {
    const next = { ...coversRef.current };
    if (next[`${kind}:${id}`] && next[`${kind}:${id}`] !== 'none') release(next[`${kind}:${id}`]);
    next[`${kind}:${id}`] = blob;
    persistCovers(next);
  }, [release]); // eslint-disable-line react-hooks/exhaustive-deps
  /** "Remove cover": hides whatever cover is shown (stored as 'none' so embedded art doesn't come back). */
  const removeCover = useCallback((kind, id) => {
    const next = { ...coversRef.current };
    if (next[`${kind}:${id}`] && next[`${kind}:${id}`] !== 'none') release(next[`${kind}:${id}`]);
    next[`${kind}:${id}`] = 'none';
    persistCovers(next);
  }, [release]); // eslint-disable-line react-hooks/exhaustive-deps
  const dropCover = useCallback((kind, id) => {
    const next = { ...coversRef.current };
    if (next[`${kind}:${id}`] && next[`${kind}:${id}`] !== 'none') release(next[`${kind}:${id}`]);
    delete next[`${kind}:${id}`];
    persistCovers(next);
  }, [release]); // eslint-disable-line react-hooks/exhaustive-deps
  const artBlob = useCallback((id) => recMap.current.get(id)?.art || null, []);

  // ---- playlists ----
  const createPlaylist = useCallback((name, trackIds = []) => {
    const p = { id: uid(), name: name.trim() || 'New playlist', trackIds, updatedAt: Date.now() };
    persistPlaylists([...plRef.current, p]);
    return p;
  }, [persistPlaylists]);
  const patchPlaylist = (id, fn) => persistPlaylists(plRef.current.map((p) => (p.id === id ? { ...fn(p), updatedAt: Date.now() } : p)));
  const renamePlaylist = (id, name) => id !== LIKED_ID && patchPlaylist(id, (p) => ({ ...p, name: name.trim() || p.name }));
  const toggleLike = (trackId) => patchPlaylist(LIKED_ID, (p) => ({ ...p, trackIds: p.trackIds.includes(trackId) ? p.trackIds.filter((x) => x !== trackId) : [...p.trackIds, trackId] }));
  const deletePlaylist = (id) => { if (id === LIKED_ID) return; dropCover('playlist', id); persistPlaylists(plRef.current.filter((p) => p.id !== id)); };
  const addToPlaylist = (id, trackId) => patchPlaylist(id, (p) => (p.trackIds.includes(trackId) ? p : { ...p, trackIds: [...p.trackIds, trackId] }));
  const removeTrackFromPlaylist = (id, trackId) => patchPlaylist(id, (p) => ({ ...p, trackIds: p.trackIds.filter((x) => x !== trackId) }));
  const removeFromPlaylist = (id, index) => patchPlaylist(id, (p) => ({ ...p, trackIds: p.trackIds.filter((_, i) => i !== index) }));

  // ---- profile ----
  const persistProfile = useCallback((next) => {
    setProfileState(next);
    idb.put('kv', next, 'profile').catch(() => toast('Could not save your profile.', 'error'));
  }, [toast]);
  const saveProfile = useCallback(({ name, username }) => {
    persistProfile({ ...profile, name: name.trim(), username: username.trim().replace(/^@/, '') });
  }, [profile, persistProfile]);
  const setAvatar = useCallback((blob) => {
    release(profile.avatar);
    persistProfile({ ...profile, avatar: blob || null });
  }, [profile, release, persistProfile]);

  // ---- listening stats ----
  const beginListen = useCallback((id) => { session.current = { id, secs: 0, counted: false }; }, []);
  const recordListen = useCallback((id, duration) => {
    if (!id) return;
    if (session.current.id !== id) session.current = { id, secs: 0, counted: false };
    const s = session.current, st = (statsRef.current[id] ||= { seconds: 0, plays: 0 });
    const day = (dailyRef.current[dayKey()] ||= { songs: {}, plays: 0 });
    st.seconds += 1; s.secs += 1; day.songs[id] = (day.songs[id] || 0) + 1;
    if (!s.counted && s.secs >= Math.min(30, Math.max(5, (duration || 50) * 0.6))) { st.plays += 1; day.plays += 1; s.counted = true; }
    dirty.current = true;
  }, []);
  const flushStats = useCallback(() => {
    if (!dirty.current) return;
    dirty.current = false;
    idb.put('kv', statsRef.current, 'stats').catch(() => {});
    idb.put('kv', dailyRef.current, 'daily').catch(() => {});
    setStatsTick((n) => n + 1);
  }, []);
  useEffect(() => {
    const t = setInterval(flushStats, 5000);
    const hide = () => document.visibilityState === 'hidden' && flushStats();
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', flushStats);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', flushStats); };
  }, [flushStats]);
  const resetStats = useCallback(() => { statsRef.current = {}; dailyRef.current = {}; dirty.current = false; idb.put('kv', {}, 'stats'); idb.put('kv', {}, 'daily'); setStatsTick((n) => n + 1); }, []);
  const stats = useMemo(() => ({ ...statsRef.current }), [statsTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const daily = useMemo(() => ({ ...dailyRef.current }), [statsTick]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- backup: export / import everything except the audio files ----
  const exportData = useCallback(async ({ withSongs = false } = {}) => {
    const records = Array.from(recMap.current.values());
    const lyrics = {};
    if (withSongs) for (const r of records) { if (r.kind !== 'local') continue; const l = await idb.get('lyrics', r.id).catch(() => null); if (l?.raw) lyrics[r.id] = l; }
    const file = await buildExport({
      records, covers: coversRef.current, profile, playlists: plRef.current, stats: statsRef.current, daily: dailyRef.current, theme: getTheme(), lyrics,
    }, undefined, { withSongs });
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url; a.download = `rune-${withSongs ? 'backup-with-songs' : 'backup'}-${new Date().toISOString().slice(0, 10)}.rune`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }, [profile]);

  const importData = useCallback(async (file) => {
    const data = await parseExport(file);
    const plan = await planImport(data, Array.from(recMap.current.values()), { uid });
    for (const r of [...plan.updated, ...plan.created]) { await idb.put('files', r); recMap.current.set(r.id, r); }
    setRecords(Array.from(recMap.current.values()));
    for (const [id, l] of Object.entries(plan.lyrics || {})) await saveLyrics(id, l).catch(() => {});
    // covers
    const covers = { ...coversRef.current };
    for (const [k, v] of Object.entries(plan.covers)) { if (covers[k] && covers[k] !== 'none') release(covers[k]); covers[k] = v; }
    persistCovers(covers);
    // playlists: same id → keep the newer one
    const merged = new Map(plRef.current.map((p) => [p.id, p]));
    for (const p of plan.playlists) {
      const cur = merged.get(p.id);
      if (p.id === LIKED_ID && cur) merged.set(p.id, { ...cur, trackIds: [...new Set([...cur.trackIds, ...p.trackIds])], updatedAt: Date.now() }); // likes from both devices
      else if (!cur || (p.updatedAt || 0) >= (cur.updatedAt || 0)) merged.set(p.id, p);
    }
    persistPlaylists(Array.from(merged.values()));
    // stats: never lose listening time — keep the larger value
    for (const [id, s] of Object.entries(plan.stats)) {
      const cur = (statsRef.current[id] ||= { seconds: 0, plays: 0 });
      cur.seconds = Math.max(cur.seconds, s.seconds || 0); cur.plays = Math.max(cur.plays, s.plays || 0);
    }
    for (const [date, day] of Object.entries(plan.daily || {})) {
      const cur = (dailyRef.current[date] ||= { songs: {}, plays: 0 });
      for (const [id, sec] of Object.entries(day.songs)) cur.songs[id] = Math.max(cur.songs[id] || 0, sec);
      cur.plays = Math.max(cur.plays, day.plays || 0);
    }
    dirty.current = true; flushStats();
    // theme
    if (plan.theme?.id) setTheme({ id: plan.theme.id, custom: plan.theme.custom || getTheme().custom });
    // profile
    const pr = plan.profile;
    if (pr.avatar) release(profile.avatar);
    persistProfile({ name: pr.name || profile.name, username: pr.username || profile.username, avatar: pr.avatar || profile.avatar });
    return plan.summary;
  }, [profile, release, persistPlaylists, persistProfile, flushStats, saveLyrics]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveSearchPlays = (next) => {
    setSearchPlays(next);
    try { ls.setItem('rune.searchPlays', JSON.stringify(next)); } catch { /* storage blocked */ }
  };
  const recordSearchPlay = (id) => saveSearchPlays([id, ...searchPlays.filter((x) => x !== id)].slice(0, 10));
  const forgetSearchPlay = (id) => saveSearchPlays(searchPlays.filter((x) => x !== id));
  const clearSearchPlays = () => saveSearchPlays([]);

  /** Imports an .m3u / .m3u8 / .pls file as a new playlist (songs are matched to your library). */
  const importPlaylistFile = useCallback(async (file) => {
    const entries = parsePlaylist(await file.text());
    if (!entries.length) throw new Error('That playlist file is empty or not recognised.');
    const { ids, matched, missing } = matchEntries(entries, tracksRef.current.filter((t) => !t.missing));
    let name = stripExt(file.name).trim() || 'Imported playlist';
    const taken = new Set(plRef.current.map((p) => p.name.toLowerCase()));
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stripExt(file.name).trim()} (${n})`;
    const playlist = createPlaylist(name, ids);
    return { playlist, matched, missing, total: entries.length };
  }, [createPlaylist]);

  /** Merges songs that are the same (same title + artist) into one, moving playlists, likes, stats, covers and lyrics to the kept copy. */
  const mergeDuplicates = useCallback(async () => {
    const groups = findDuplicateGroups(Array.from(recMap.current.values()));
    if (!groups.length) return 0;
    const remap = new Map();
    const covers = { ...coversRef.current };
    let coversChanged = false;
    for (const { keep, drop } of groups) {
      for (const d of drop) {
        remap.set(d.id, keep.id);
        const mine = (statsRef.current[keep.id] ||= { seconds: 0, plays: 0 }), theirs = statsRef.current[d.id];
        if (theirs) { mine.seconds += theirs.seconds || 0; mine.plays += theirs.plays || 0; delete statsRef.current[d.id]; }
        for (const day of Object.values(dailyRef.current)) {
          if (day.songs?.[d.id]) { day.songs[keep.id] = (day.songs[keep.id] || 0) + day.songs[d.id]; delete day.songs[d.id]; }
        }
        const dc = covers[`song:${d.id}`];
        if (dc !== undefined) {
          if (covers[`song:${keep.id}`] === undefined) covers[`song:${keep.id}`] = dc; else if (dc !== 'none') release(dc);
          delete covers[`song:${d.id}`]; coversChanged = true;
        }
        const lyr = await idb.get('lyrics', d.id).catch(() => null);
        if (lyr && !(await idb.get('lyrics', keep.id).catch(() => null))) await idb.put('lyrics', { ...lyr, id: keep.id });
        idb.del('lyrics', d.id).catch(() => {});
        if (d.kind === 'local' && d.fp) ignoredRef.current.add(d.fp);
        await idb.del('files', d.id);
        recMap.current.delete(d.id);
        release(d.art);
      }
    }
    persistPlaylists(plRef.current.map((p) => ({ ...p, trackIds: [...new Set(p.trackIds.map((id) => remap.get(id) || id))] })));
    if (coversChanged) persistCovers(covers);
    idb.put('kv', [...ignoredRef.current].slice(-5000), 'ignoredFp').catch(() => {});
    dirty.current = true; flushStats(); refresh();
    return remap.size;
  }, [persistPlaylists, release, flushStats, refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  const duplicateCount = useMemo(() => findDuplicateGroups(records).reduce((n, g) => n + g.drop.length, 0), [records]);
  useEffect(() => {
    if (!ready) return;
    mergeDuplicates().then((n) => { if (n) toast(`Merged ${n} duplicate ${n === 1 ? 'song' : 'songs'} — each song now appears once.`); });
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Looks up cover art on the internet for songs and stores it as each song's cover. */
  const findCoversOnline = useCallback(async (ids, { onlyMissing = true, onProgress, cancelled } = {}) => {
    const tmap = new Map(tracksRef.current.map((t) => [t.id, t]));
    const byAlbum = new Map();
    let found = 0, missing = 0, skipped = 0, done = 0;
    for (const id of ids) {
      if (cancelled?.()) break;
      const t = tmap.get(id);
      let status = 'skipped';
      if (!t || (onlyMissing && t.cover)) skipped++;
      else {
        const albumKey = t.album && t.albumArtistKey ? `${t.albumArtistKey}|${norm(t.album)}` : '';
        let blob = albumKey ? byAlbum.get(albumKey) : null;
        if (!blob) {
          blob = await findCoverBlob({ title: t.title, artist: t.artist, imageUrl: recMap.current.get(id)?.imageUrl });
          if (blob && albumKey) byAlbum.set(albumKey, blob);
        }
        status = 'missing';
        if (blob) {
          try { setCoverBlob('song', id, await resizeImage(blob)); found++; status = 'found'; } catch { /* unreadable image */ }
        }
        if (status === 'missing') missing++;
      }
      done++;
      onProgress?.({ done, total: ids.length, id, status, title: t?.title || '' });
    }
    return { found, missing, skipped };
  }, [setCoverBlob]);

  /** Spotify playlists → Rune playlists. Songs you have are matched; the rest become faded placeholders until you add the files. */
  const importSpotifyPlaylists = useCallback(async (playlists) => {
    const songs = tracksRef.current, real = songs.filter((t) => !t.missing), faded = songs.filter((t) => t.missing);
    const known = new Map(Array.from(recMap.current.values()).filter((r) => r.kind === 'ghost').map((r) => [dupKeyOf(r), r.id]));
    const taken = new Set(plRef.current.map((p) => p.name.toLowerCase()));
    let matched = 0, placeholders = 0;
    const made = [], ghostIds = new Set();
    for (const pl of playlists) {
      const ids = [];
      for (const sp of pl.tracks) {
        let id = (matchSpotifyTrack(sp, real) || matchSpotifyTrack(sp, faded))?.id;
        if (id) matched++;
        else {
          const dk = dupKeyOf({ title: sp.title, artist: sp.artist, fileName: '' });
          id = known.get(dk);
          if (!id) {
            id = `l:${uid()}`;
            const rec = {
              id, kind: 'ghost', title: sp.title, artist: sp.artist || UNKNOWN, album: sp.album || '', trackNo: 0, duration: sp.duration || 0,
              fileName: '', size: 0, fp: `spotify:${sp.uri || dk}`, sigKey: sigKeyOf(sp.title, sp.artist || UNKNOWN), art: null, imageUrl: sp.image || '', tol: 8, addedAt: Date.now() + placeholders,
            };
            await idb.put('files', rec);
            recMap.current.set(id, rec);
            known.set(dk, id);
            placeholders++;
          }
          ghostIds.add(id);
        }
        if (!ids.includes(id)) ids.push(id);
      }
      let name = pl.name || 'Spotify playlist';
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${pl.name} (${n})`;
      taken.add(name.toLowerCase());
      made.push(createPlaylist(name, ids));
    }
    refresh();
    return { playlists: made, matched, placeholders, ghostIds: [...ghostIds] };
  }, [createPlaylist, refresh]);

  // ---- delete everything Rune stores on this device ----
  const deleteEverything = useCallback(async () => {
    dirty.current = false;
    try { await wipeDatabase(); } catch { /* reload below starts clean anyway */ }
    // Only touch Rune's own entries: other sites on the same github.io address share this browser storage.
    clearSettings();
    if (listAccounts().length > 1) {                       // other accounts keep the app's shared files
      if (accountId) { forgetAccount(accountId); localStorage.setItem('rune.account', ''); }
      location.hash = '#/'; location.reload(); return;
    }
    try { for (const k of await caches.keys()) if (k.startsWith('rune-')) await caches.delete(k); } catch { /* no Cache API */ }
    try {
      const scope = new URL(import.meta.env.BASE_URL, location.href).href;
      for (const reg of await navigator.serviceWorker.getRegistrations()) if (reg.scope === scope) await reg.unregister();
    } catch { /* no service worker */ }
    location.hash = '#/';
    location.reload();
  }, []);

  // ---- playback source ----
  const resolveSrc = useCallback(async (track) => {
    const rec = recMap.current.get(track.id) || (await idb.get('files', track.id));
    if (!rec?.blob) throw new Error('missing');
    const url = URL.createObjectURL(rec.blob);
    return { url, revoke: () => URL.revokeObjectURL(url) };
  }, []);
  const videoBlob = useCallback((id) => recMap.current.get(id)?.blob || null, []);
  const fileBlob = videoBlob;                      // songs and videos are stored the same way

  const value = useMemo(() => ({
    ready, tracks, byId, videos, videoTracks, videoById, playlists, likedSet, searchPlays, recordSearchPlay, forgetSearchPlay, clearSearchPlays, artists: groups.artists, albums: groups.albums, artistByKey: groups.artistByKey, albumByKey: groups.albumByKey,
    profile, avatarUrl, stats, notice, setNotice, toast, editing,
    openEdit: (ids, init = {}) => setEditing({ ids, init }), closeEdit: () => setEditing(null),
    addFiles, fulfillMissing, addVideos, removeFile: removeRecord, removeVideo: removeRecord, renameVideo, updateTracks, resolveSrc, videoBlob, fileBlob,
    setCoverBlob, removeCover, artBlob, setAvatar, exportData, importData, songBytes: () => audioBytes(Array.from(recMap.current.values())),
    createPlaylist, renamePlaylist, deletePlaylist, addToPlaylist, removeFromPlaylist, removeTrackFromPlaylist, toggleLike, isLiked: (id) => likedSet.has(id),
    saveProfile, beginListen, recordListen, resetStats, deleteEverything,
    daily, getLyrics, saveLyrics, findLyricsOnline, lyricsOnline, setLyricsOnline, lyricsTick,
    supportsFolders, folders, linkFolder, allowFolder, rescanFolders, unlinkFolder, importPlaylistFile,
    mergeDuplicates, duplicateCount, findCoversOnline, importSpotifyPlaylists,
  }), [ready, tracks, byId, videos, playlists, groups, profile, avatarUrl, stats, notice, editing, coverBlobs, searchPlays, stats, daily, lyricsOnline, lyricsTick, folders]); // eslint-disable-line react-hooks/exhaustive-deps

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
