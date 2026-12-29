// Using a video's thumbnail as the song's cover ("Embed covers"). The thumbnail is 16:9 (or 4:3 with black bars for older uploads),
// so the cover is the largest centred square cut from it, saved at full resolution as a high-quality JPEG.
import { ls } from './account.js';
import { useState } from 'react';

const KEY = 'rune.embedCovers';
export const getEmbedCovers = () => { try { return ls.getItem(KEY) !== '0'; } catch { return true; } };

export function useEmbedCovers() {
  const [on, setOn] = useState(getEmbedCovers);
  return [on, (v) => { setOn(v); try { ls.setItem(KEY, v ? '1' : '0'); } catch { /* storage blocked */ } }];
}

/** The biggest centred square in a w×h thumbnail. `letterboxed` thumbnails (4:3) have 12.5% black bars at the top and bottom. */
export function centerSquare(w, h, letterboxed = false) {
  const contentH = letterboxed ? h * 0.75 : h;
  const side = Math.max(1, Math.floor(Math.min(w, contentH)));
  return { sx: Math.floor((w - side) / 2), sy: Math.floor((h - side) / 2), side };
}

async function squareJpeg(bytes, letterboxed) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  const { sx, sy, side } = centerSquare(bmp.width, bmp.height, letterboxed);
  const c = document.createElement('canvas');
  c.width = c.height = side;
  c.getContext('2d').drawImage(bmp, sx, sy, side, side, 0, 0, side, side);
  return new Promise((res) => c.toBlob((b) => res(b), 'image/jpeg', 0.95));
}

/** The cover for a downloaded video, or null (no thumbnail, offline, …). Never throws: a missing cover must not fail the song. */
export async function fetchCover(downloaderApi, videoId) {
  try {
    const r = await downloaderApi.cover(videoId);
    return r?.ok ? await squareJpeg(r.data, !!r.letterboxed) : null;
  } catch { return null; }
}
