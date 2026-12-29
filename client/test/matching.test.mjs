import test from 'node:test';
import assert from 'node:assert/strict';
import { buildQuery, cleanTitle, downloadName, firstArtist, pickBest, scoreCandidate } from '../src/matching.js';

test('comma rule: everything after the first comma in a song name is dropped', () => {
  assert.equal(cleanTitle('Nevada, feat. Cozi Zuehlsdorff'), 'Nevada');
  assert.equal(cleanTitle('Reflections, Pt. 2, Remastered'), 'Reflections');
  assert.equal(cleanTitle('No commas here'), 'No commas here');
  assert.equal(cleanTitle(',weird'), '');
  assert.equal(cleanTitle(undefined), '');
});

test('first artist only; unknown artists are left out of the query', () => {
  assert.equal(firstArtist('Forest Blakk, Meghan Trainor'), 'Forest Blakk');
  assert.equal(firstArtist('Vicetone;Cozi Zuehlsdorff'), 'Vicetone');
  assert.equal(firstArtist('Simon & Garfunkel'), 'Simon & Garfunkel');
  assert.equal(firstArtist('Unknown artist'), '');
  assert.equal(buildQuery({ title: 'If You Love Her, Deluxe', artist: 'Forest Blakk, Meghan Trainor' }), 'Forest Blakk If You Love Her');
  assert.equal(buildQuery({ title: 'Song', artist: 'Unknown artist' }), 'Song');
});

test('download name: comma rule applied, unsafe characters removed, never path-like', () => {
  assert.equal(downloadName({ title: 'Nevada, feat. X', artist: 'Vicetone, Cozi' }), 'Vicetone - Nevada.m4a');
  const evil = downloadName({ title: '../../Evil:Name*?', artist: 'a/b' });
  assert.ok(!/[\\/:*?"<>|]/.test(evil.replace(/\.m4a$/, '')), evil);
  assert.equal(downloadName({ title: '', artist: '' }), 'Unknown.m4a');
});

const g = { title: 'Nevada, feat. Cozi Zuehlsdorff', artist: 'Vicetone', duration: 208 };
const v = (title, channel, durationSec, extra = {}) => ({ id: 'AAAAAAAAAAA', title, channel, durationSec, ageRestricted: false, ...extra });

test('picks the original upload over covers, remixes, live versions and wrong-length videos', () => {
  const results = [
    v('Vicetone - Nevada (feat. Cozi Zuehlsdorff) [Monstercat Official Music Video]', 'Monstercat', 210),
    v('Nevada - Vicetone (Piano Cover)', 'Some Pianist', 205),
    v('Vicetone - Nevada (Remix)', 'DJ Someone', 230),
    v('Nevada Vicetone 1 HOUR', 'Loops', 3600),
    v('Totally unrelated song', 'Vicetone', 208),
  ];
  const best = pickBest(g, results);
  assert.equal(best.item.channel, 'Monstercat');
});

test('Topic channels and matching length win; confident or nothing', () => {
  const a = scoreCandidate(g, v('Nevada', 'Vicetone - Topic', 208)).score;
  const b = scoreCandidate(g, v('Nevada', 'Random Channel', 208)).score;
  assert.ok(a > b);
  assert.equal(pickBest(g, [v('Something else entirely', 'X', 100)]), null);
  assert.equal(pickBest(g, []), null);
  assert.equal(pickBest(g, undefined), null);
  assert.equal(pickBest(g, [v('Vicetone - Nevada', 'Monstercat', 208, { ageRestricted: true })]), null);
});

test('a song named "live" or "remix" is not penalised for it', () => {
  const gg = { title: 'Live Forever', artist: 'Oasis', duration: 276 };
  assert.ok(pickBest(gg, [v('Oasis - Live Forever (Remastered)', 'Oasis', 278)]));
});
