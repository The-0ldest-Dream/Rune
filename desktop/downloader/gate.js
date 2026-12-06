'use strict';
// The authorization gate. No download may start unless this returns { allowed: true }. Anything unknown or ambiguous is blocked.
// Rune cannot verify ownership or permission; it blocks what it can detect and records the user's specific attestation.

const BASES = ['i-own-it', 'i-have-permission', 'licensed-for-download', 'public-domain'];
const MAX_SECONDS = 90 * 60;

/**
 * @param {{details: object|null, videoId: string, attestation: any}} p
 * `details` comes from the YouTube Data API (fetched fresh in the main process, never from the renderer).
 */
function evaluateGate({ details, videoId, attestation }) {
  const no = (code, reason) => ({ allowed: false, code, reason });
  if (!details || details.id !== videoId) return no('unknown', 'Rune couldn’t confirm details for this video, so it won’t download it.');
  if (details.live !== 'none') return no('live', 'Live streams and premieres can’t be downloaded.');
  if (details.privacy !== 'public') return no('not-public', 'Only public videos can be downloaded.');
  if (details.uploadStatus !== 'processed') return no('not-ready', 'This video isn’t fully processed yet.');
  if (details.ageRestricted) return no('age-restricted', 'Age-restricted videos need a sign-in, which Rune never uses.');
  if (!(details.durationSec > 0)) return no('no-duration', 'This video has no usable length.');
  if (details.durationSec > MAX_SECONDS) return no('too-long', 'Videos longer than 90 minutes aren’t supported.');
  const a = attestation;
  if (!a || typeof a !== 'object') return no('no-attestation', 'Confirm that you’re allowed to download this first.');
  if (a.ack !== true) return no('no-ack', 'Tick the box to confirm you’re allowed to download this.');
  if (!BASES.includes(a.basis)) return no('bad-basis', 'Choose why you’re allowed to download this.');
  if (a.videoId !== videoId) return no('wrong-item', 'The confirmation was for a different video.');
  const note = typeof a.note === 'string' ? a.note.slice(0, 200) : '';
  return { allowed: true, basis: a.basis, note, licenseSignal: details.license === 'creativeCommon' ? 'creativeCommon' : 'standard' };
}

module.exports = { evaluateGate, BASES, MAX_SECONDS };
