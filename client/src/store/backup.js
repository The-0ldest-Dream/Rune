// Export / import. Two flavours:
//  • profile: everything except the audio files (a gzip-compressed JSON file)
//  • pack ("with songs"): the same data plus the audio files, written as one file: RUNEPACK1 | u32 header length | gzip(JSON header) | audio bytes…
//    The audio is appended as Blob parts, so a big library is never loaded into memory, and read back with slice().
// Songs are matched across devices by file fingerprint (name + size) or, failing that, by title/artist/duration.
import { blobToDataURL, cheapKey, dataURLToBlob, findMatch } from '../util.js';

const MAGIC = 'rune-backup';
const PACK = 'RUNEPACK1';

async function gzip(text) {
  if (typeof CompressionStream === 'undefined') return new Blob([text], { type: 'application/json' });
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).blob();
}
async function gunzip(buf) {
  const u8 = new Uint8Array(buf);
  if (u8[0] === 0x1f && u8[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser can’t open compressed backups.');
    return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }
  return new TextDecoder().decode(u8);
}

/**
 * @param {{records:any[], covers:Record<string,Blob|'none'>, profile:any, playlists:any[], stats:any}} src
 * @returns {Promise<Blob>} compressed backup file
 */
/** Covers go into the backup byte-for-byte: no resizing, no re-compression. */
const keepOriginal = async (blob) => blob;

export async function buildExport({ records, covers, profile, playlists, stats, daily = {}, theme = null, lyrics = {} }, shrink = keepOriginal, { withSongs = false } = {}) {
  const images = [], seen = new Map();
  const addImage = async (blob, max) => {
    if (!blob || blob === 'none') return null;
    const key = `${max}:${await cheapKey(blob)}`;
    if (!seen.has(key)) { images.push(await blobToDataURL(await shrink(blob, max))); seen.set(key, images.length - 1); }
    return seen.get(key);
  };

  const idToFp = new Map(), songs = [], audio = [], lyricsOut = {};
  for (const r of records.filter((x) => x.kind === 'local' || x.kind === 'ghost')) {
    if (!r.fp || [...idToFp.values()].includes(r.fp)) continue;
    idToFp.set(r.id, r.fp);
    songs.push({
      fp: r.fp, sigKey: r.sigKey, title: r.title, artist: r.artist, album: r.album, trackNo: r.trackNo || 0,
      duration: r.duration || 0, fileName: r.fileName, size: r.size, art: await addImage(r.art, 320),
    });
    if (withSongs && r.blob instanceof Blob && r.blob.size > 0) audio.push({ fp: r.fp, name: r.fileName || '', type: r.blob.type || '', size: r.blob.size, blob: r.blob });
    if (withSongs && lyrics[r.id]?.raw) lyricsOut[r.fp] = { source: lyrics[r.id].source || 'lrc', raw: lyrics[r.id].raw };
  }

  const outCovers = {};
  for (const [key, val] of Object.entries(covers)) {
    let k = key;
    if (key.startsWith('song:')) { const fp = idToFp.get(key.slice(5)); if (!fp) continue; k = `song:${fp}`; }
    outCovers[k] = val === 'none' ? 'none' : await addImage(val, 640);
  }

  const outStats = {};
  for (const [id, s] of Object.entries(stats)) if (idToFp.has(id)) outStats[idToFp.get(id)] = s;

  const outDaily = {};
  for (const [date, day] of Object.entries(daily)) {
    const songsByFp = {};
    for (const [id, sec] of Object.entries(day.songs || {})) if (idToFp.has(id)) songsByFp[idToFp.get(id)] = sec;
    if (Object.keys(songsByFp).length) outDaily[date] = { songs: songsByFp, plays: day.plays || 0 };
  }

  const data = {
    app: MAGIC, version: 1, exportedAt: new Date().toISOString(),
    profile: { name: profile.name || '', username: profile.username || '', avatar: await addImage(profile.avatar, 512) },
    theme, images, songs, covers: outCovers, stats: outStats, daily: outDaily,
    playlists: playlists.map((p) => ({ id: p.id, name: p.name, updatedAt: p.updatedAt, songs: p.trackIds.map((id) => idToFp.get(id)).filter(Boolean) })),
  };
  if (!withSongs) return gzip(JSON.stringify(data));

  let offset = 0;
  const index = audio.map(({ blob, ...a }) => { const e = { ...a, offset }; offset += blob.size; return e; });
  const header = await gzip(JSON.stringify({ ...data, audio: index, lyrics: lyricsOut }));
  const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, header.size);
  return new Blob([PACK, len, header, ...audio.map((a) => a.blob)], { type: 'application/octet-stream' });
}

/** Total bytes of audio a "with songs" export would contain (for the size shown next to the button). */
export const audioBytes = (records) => {
  const seen = new Set();
  let n = 0;
  for (const r of records) if (r.kind === 'local' && r.fp && !seen.has(r.fp) && r.blob?.size) { seen.add(r.fp); n += r.blob.size; }
  return n;
};

export async function parseExport(file) {
  const bad = () => new Error('That file isn’t a valid Rune backup.');
  let data, bodyStart = 0;
  try {
    if ((await file.slice(0, PACK.length).text()) === PACK) {
      const hl = new DataView(await file.slice(PACK.length, PACK.length + 4).arrayBuffer()).getUint32(0);
      bodyStart = PACK.length + 4 + hl;
      if (bodyStart > file.size) throw new Error('truncated');
      data = JSON.parse(await gunzip(await file.slice(PACK.length + 4, bodyStart).arrayBuffer()));
    } else data = JSON.parse(await gunzip(await file.arrayBuffer()));
  } catch { throw bad(); }
  if (data?.app !== MAGIC || !Array.isArray(data.songs)) throw bad();
  if (Array.isArray(data.audio)) {
    data.audioBlobs = new Map();
    for (const a of data.audio) {
      if (!a || typeof a.fp !== 'string' || !(a.size > 0) || !(a.offset >= 0)) continue;
      if (bodyStart + a.offset + a.size > file.size) throw new Error('This backup file is incomplete (it was cut off while copying). Export it again.');
      data.audioBlobs.set(a.fp, file.slice(bodyStart + a.offset, bodyStart + a.offset + a.size, a.type || 'audio/mpeg'));
    }
  }
  return data;
}

/**
 * Works out what importing `data` changes, without touching storage.
 * - songs already on this device get the imported info/covers
 * - songs that aren't here become faded placeholders (kind 'ghost') until the real file is added
 */
export async function planImport(data, records, { uid, now = Date.now() }) {
  const blobs = await Promise.all((data.images || []).map((u) => dataURLToBlob(u)));
  const img = (ref) => (ref == null ? null : blobs[ref] || null);

  const audio = data.audioBlobs instanceof Map ? data.audioBlobs : new Map();
  const updated = [], created = [], idByFp = new Map(), taken = new Set();
  let matched = 0, restored = 0;
  for (const e of data.songs) {
    const hit = findMatch(records, e, taken);
    const meta = { title: e.title, artist: e.artist, album: e.album || '', trackNo: e.trackNo || 0 };
    if (hit) {
      taken.add(hit.id);
      const next = { ...hit, ...meta };
      if (!next.art && img(e.art)) next.art = img(e.art);
      if (hit.kind === 'ghost' && audio.has(e.fp)) { const b = audio.get(e.fp); Object.assign(next, { kind: 'local', blob: b, size: b.size, fileName: e.fileName || hit.fileName, fp: e.fp }); restored++; }
      updated.push(next); idByFp.set(e.fp, hit.id); matched++;
    } else {
      const id = `l:${uid()}`;
      const b = audio.get(e.fp);
      if (b) restored++;
      created.push({ id, kind: b ? 'local' : 'ghost', ...meta, duration: e.duration || 0, fileName: e.fileName, size: b ? b.size : e.size, fp: e.fp, sigKey: e.sigKey, art: img(e.art), addedAt: now + created.length, ...(b ? { blob: b } : null) });
      idByFp.set(e.fp, id);
    }
  }

  const covers = {};
  for (const [key, val] of Object.entries(data.covers || {})) {
    let k = key;
    if (key.startsWith('song:')) { const id = idByFp.get(key.slice(5)); if (!id) continue; k = `song:${id}`; }
    const v = val === 'none' ? 'none' : img(val);
    if (v) covers[k] = v;
  }

  const playlists = (data.playlists || []).map((p) => ({
    id: p.id, name: p.name, updatedAt: p.updatedAt || 0, trackIds: (p.songs || []).map((fp) => idByFp.get(fp)).filter(Boolean),
  }));
  const stats = {};
  for (const [fp, s] of Object.entries(data.stats || {})) if (idByFp.has(fp)) stats[idByFp.get(fp)] = s;

  const daily = {};
  for (const [date, day] of Object.entries(data.daily || {})) {
    const songs = {};
    for (const [fp, sec] of Object.entries(day.songs || {})) if (idByFp.has(fp)) songs[idByFp.get(fp)] = sec;
    if (Object.keys(songs).length) daily[date] = { songs, plays: day.plays || 0 };
  }

  const lyrics = {};
  for (const [fp, l] of Object.entries(data.lyrics || {})) if (idByFp.has(fp) && l?.raw) lyrics[idByFp.get(fp)] = { source: l.source || 'lrc', raw: String(l.raw) };

  return {
    updated, created, covers, playlists, stats, daily, lyrics,
    theme: data.theme || null,
    profile: { name: data.profile?.name || '', username: data.profile?.username || '', avatar: img(data.profile?.avatar) },
    summary: { matched, missing: created.length - restored, playlists: playlists.length, ...(restored ? { restored } : null) },
  };
}
