// A stand-in for yt-dlp used only by tests. argv: [mode, ...yt-dlp args]
const fs = require('node:fs');
const mode = process.argv[2];
const args = process.argv.slice(3);
const out = args[args.indexOf('-o') + 1].replace('%(ext)s', 'm4a');
const url = args[args.length - 1];
const m4a = (n) => { const b = Buffer.alloc(n, 7); b.write('ftyp', 4, 'latin1'); b.write('M4A ', 8, 'latin1'); return b; };
if (mode === 'echo-args') { console.log(JSON.stringify({ args, cwd: process.cwd(), url })); process.exit(1); }
if (mode === 'ok') { console.log('RUNE|1000|4000|NA|500|6'); console.log('RUNE|4000|4000|NA|500|0'); fs.writeFileSync(out, m4a(50000)); process.exit(0); }
if (mode === 'e429') { console.error('ERROR: unable to download video data: HTTP Error 429: Too Many Requests'); process.exit(1); }
if (mode === 'private') { console.error('ERROR: [youtube] abc: Sign in to confirm your age'); process.exit(1); }
if (mode === 'nofmt') { console.error('ERROR: Requested format is not available'); process.exit(1); }
if (mode === 'mz') { const b = Buffer.alloc(50000, 1); b.write('MZ', 0); fs.writeFileSync(out, b); process.exit(0); }
if (mode === 'nofile') process.exit(0);
if (mode === 'tiny') { fs.writeFileSync(out, m4a(100)); process.exit(0); }
if (mode === 'hang') { console.log('RUNE|10|4000|NA|1|9'); setInterval(() => {}, 1000); }
