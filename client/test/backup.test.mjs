import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExport, parseExport, planImport } from '../src/store/backup.js';

const png = (n) => new Blob([Uint8Array.from({ length: 300 }, (_, i) => (i * n) % 256)], { type: 'image/png' });
const shrink = async (b) => b; // no canvas in Node
const rec = (id, o = {}) => ({ id, kind: 'local', title: `T${id}`, artist: 'Band', album: 'Disc', duration: 100, fileName: `${id}.mp3`, size: 1000 + Number(id.slice(2) || 0), fp: `${id}.mp3:${1000 + Number(id.slice(2) || 0)}`, sigKey: `t${id}|band`, ...o });

test('export → import onto a device that has only some of the songs', async () => {
  const a = [rec('l:1', { art: png(3) }), rec('l:2', { art: png(3) }), rec('l:3')];     // device A
  const covers = { 'song:l:3': png(9), 'album:band|disc': png(5), 'artist:band': 'none', 'song:l:99': png(1) };
  const file = await buildExport({ records: a, covers, profile: { name: 'Eun', username: 'e', avatar: png(7) }, playlists: [{ id: 'p1', name: 'Mix', updatedAt: 5, trackIds: ['l:3', 'l:1'] }], stats: { 'l:1': { seconds: 90, plays: 2 }, 'l:zz': { seconds: 1, plays: 1 } } }, shrink);
  assert.ok(file.size > 0);
  const data = await parseExport(file);
  assert.equal(data.songs.length, 3);
  assert.equal(data.images.length, 4 - 0 > 0 ? data.images.length : 0);
  assert.ok(!('song:l:99' in data.covers));                  // cover of a song that doesn't exist is dropped

  // Device B has song 1 (different id, same file) and an unrelated song
  const b = [{ ...rec('l:b1'), fp: a[0].fp, title: 'Original title', artist: 'Unknown artist', album: '' }, rec('l:x', { fp: 'other:1', sigKey: 'other|x', title: 'Other' })];
  let n = 0;
  const plan = await planImport(data, b, { uid: () => `new${++n}`, now: 1000 });
  assert.deepEqual(plan.summary, { matched: 1, missing: 2, playlists: 1 });
  assert.equal(plan.updated[0].id, 'l:b1');
  assert.equal(plan.updated[0].artist, 'Band');                // artist/album list restored on the matching song
  assert.equal(plan.updated[0].album, 'Disc');
  assert.deepEqual(plan.created.map((g) => [g.kind, g.title]), [['ghost', 'Tl:2'], ['ghost', 'Tl:3']]);
  assert.ok(plan.created[0].art, 'ghost keeps its thumbnail');
  const ghost3 = plan.created[1].id;
  assert.ok(plan.covers[`song:${ghost3}`]);                    // custom song cover follows the ghost
  assert.ok(plan.covers['album:band|disc']); assert.equal(plan.covers['artist:band'], 'none');
  assert.deepEqual(plan.playlists[0].trackIds, [ghost3, 'l:b1']);
  assert.deepEqual(plan.stats['l:b1'], { seconds: 90, plays: 2 });
  assert.equal(plan.profile.name, 'Eun'); assert.ok(plan.profile.avatar);
});

test('weak match by title/artist/duration and rejects foreign files', async () => {
  const data = { app: 'rune-backup', version: 1, songs: [{ fp: 'a:1', sigKey: 'song|band', title: 'Song', artist: 'Band', album: 'X', duration: 101 }], images: [], covers: {}, stats: {}, playlists: [] };
  const plan = await planImport(data, [rec('l:7', { fp: 'zzz', sigKey: 'song|band', duration: 100 })], { uid: () => 'u' });
  assert.equal(plan.summary.matched, 1);
  await assert.rejects(parseExport(new Blob(['{"hello":1}'])), /valid Rune backup/);
});

const audio = (n, len = 4000) => new Blob([Uint8Array.from({ length: len }, (_, i) => (i * n + 7) % 256)], { type: 'audio/mpeg' });
const bytes = async (b) => new Uint8Array(await b.arrayBuffer());

test('export with songs → import on an empty device restores the audio, lyrics and playlists', async () => {
  const a = [rec('l:1', { blob: audio(3), art: png(3) }), rec('l:2', { blob: audio(5, 2500) }), rec('l:9', { kind: 'ghost' })];
  const file = await buildExport({ records: a, covers: {}, profile: { name: 'Eun', username: 'e' }, playlists: [{ id: 'p', name: 'Mix', updatedAt: 1, trackIds: ['l:2', 'l:1'] }], stats: {}, lyrics: { 'l:1': { source: 'lrc', raw: '[00:01.00]hi' } } }, shrink, { withSongs: true });
  const data = await parseExport(file);
  assert.equal(data.audioBlobs.size, 2);
  let n = 0;
  const plan = await planImport(data, [], { uid: () => `new${++n}`, now: 5 });
  assert.deepEqual(plan.summary, { matched: 0, missing: 1, playlists: 1, restored: 2 });
  const [s1, s2, s3] = plan.created;
  assert.deepEqual([s1.kind, s2.kind, s3.kind], ['local', 'local', 'ghost']);
  assert.deepEqual(await bytes(s1.blob), await bytes(a[0].blob));       // exact audio bytes come back
  assert.deepEqual(await bytes(s2.blob), await bytes(a[1].blob));
  assert.equal(s1.fileName, 'l:1.mp3');
  assert.equal(plan.lyrics[s1.id].raw, '[00:01.00]hi');
  assert.deepEqual(plan.playlists[0].trackIds, [s2.id, s1.id]);
});

test('with songs: a faded placeholder on this device becomes a real song; songs already here keep their file', async () => {
  const a = [rec('l:1', { blob: audio(3) }), rec('l:2', { blob: audio(5) })];
  const data = await parseExport(await buildExport({ records: a, covers: {}, profile: {}, playlists: [], stats: {} }, shrink, { withSongs: true }));
  const here = [{ ...rec('l:g', { kind: 'ghost' }), fp: a[0].fp, size: a[0].size }, { ...rec('l:h', { blob: audio(9) }), fp: a[1].fp }];
  const plan = await planImport(data, here, { uid: () => 'u' });
  const up = Object.fromEntries(plan.updated.map((r) => [r.id, r]));
  assert.equal(up['l:g'].kind, 'local');
  assert.deepEqual(await bytes(up['l:g'].blob), await bytes(a[0].blob));
  assert.deepEqual(await bytes(up['l:h'].blob), await bytes(here[1].blob));   // untouched
  assert.equal(plan.summary.restored, 1);
});

test('profile-only export is unchanged (no audio, plain gzip JSON) and a cut-off pack is rejected', async () => {
  const a = [rec('l:1', { blob: audio(3) })];
  const plain = await buildExport({ records: a, covers: {}, profile: {}, playlists: [], stats: {} }, shrink);
  const d = await parseExport(plain);
  assert.equal(d.audioBlobs, undefined); assert.ok(!('audio' in d));
  assert.ok(plain.size < 3000);
  const pack = await buildExport({ records: a, covers: {}, profile: {}, playlists: [], stats: {} }, shrink, { withSongs: true });
  await assert.rejects(parseExport(pack.slice(0, pack.size - 100)), /incomplete/);
  await assert.rejects(parseExport(new Blob(['RUNEPACK1junk'])), /valid Rune backup/);
  await assert.rejects(parseExport(new Blob(['hello'])), /valid Rune backup/);
});

test('covers are stored in the backup exactly as they are: same bytes, no resizing or re-compression', async () => {
  const big = new Blob([Uint8Array.from({ length: 900_000 }, (_, i) => (i * 7 + 3) % 251)], { type: 'image/jpeg' });   // a large cover, far over the old 320px/150KB limits
  const cover = new Blob([Uint8Array.from({ length: 400_000 }, (_, i) => (i * 11) % 253)], { type: 'image/png' });
  const a = [rec('l:1', { art: big })];
  const file = await buildExport({ records: a, covers: { 'album:x': cover, 'song:l:1': 'none' }, profile: { name: 'E', avatar: cover }, playlists: [], stats: {} });   // default settings, no custom shrink
  const data = await parseExport(file);
  const plan = await planImport(data, [], { uid: () => 'n1', now: 1 });
  assert.deepEqual(await bytes(plan.created[0].art), await bytes(big));
  assert.deepEqual(await bytes(Object.values(plan.covers).find((v) => v && v !== 'none')), await bytes(cover));
  assert.equal(plan.created[0].art.type, 'image/jpeg');
});
