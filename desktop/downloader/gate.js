'use strict';
// Technical check before a download starts: only videos that can be fetched without signing in are allowed.
// Anything unknown or ambiguous is refused, so a changed API answer can't slip through.

const MAX_SECONDS = 90 * 60;

/** @param {{details: object|null, videoId: string}} p  `details` comes from the YouTube Data API, fetched fresh in the main process. */
function evaluateGate({ details, videoId }) {
  const no = (code, reason) => ({ allowed: false, code, reason });
  if (!details || details.id !== videoId) return no('unknown', 'Rune couldn’t get details for this video.');
  if (details.live !== 'none') return no('live', 'Live streams and premieres can’t be downloaded.');
  if (details.privacy !== 'public') return no('not-public', 'Only public videos can be downloaded.');
  if (details.uploadStatus !== 'processed') return no('not-ready', 'This video isn’t fully processed yet.');
  if (details.ageRestricted) return no('age-restricted', 'Age-restricted videos need a sign-in, which Rune doesn’t use.');
  if (!(details.durationSec > 0)) return no('no-duration', 'This video has no usable length.');
  if (details.durationSec > MAX_SECONDS) return no('too-long', 'Videos longer than 90 minutes aren’t supported.');
  return { allowed: true };
}

module.exports = { evaluateGate, MAX_SECONDS };
