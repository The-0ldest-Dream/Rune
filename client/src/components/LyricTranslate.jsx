// Translate-to-English control for the lyrics views. The original lyrics are never touched: translations live in memory
// next to them (per song, this session) and the view just chooses which text to show. Nothing is requested until the user asks.
import { idb } from '../idb.js';
import { ls } from '../account.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SOURCE_LANGS, browserProvider, looksEnglish, mymemoryProvider, parseServiceUrl, resolveSource, serviceProvider, translateLines } from '../translate.js';
import { Icon, IconButton } from './ui.jsx';

const URL_KEY = 'rune.translateUrl', SRC_KEY = 'rune.translateSrc', AUTO_KEY = 'rune.translateAuto', MAIL_KEY = 'rune.translateEmail';
const store = (k, v) => { try { v ? ls.setItem(k, v) : ls.removeItem(k); } catch { /* storage blocked */ } };
const read = (k) => { try { return ls.getItem(k) || ''; } catch { return ''; } };
const cache = new Map();
const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return h; };
const langName = (c) => SOURCE_LANGS.find((l) => l[0] === c)?.[1] || c;

export function useLyricTranslation(trackId, rec, parsed) {
  const [st, setSt] = useState(() => ({ mode: ls.getItem('rune.hinglish') ? 'hinglish' : 'orig', status: 'idle', lines: null, progress: 0, error: '' }));
  const [source, setSourceState] = useState(() => read(SRC_KEY) || 'auto');
  const [svc, setSvcState] = useState(() => read(URL_KEY));
  const [auto, setAutoState] = useState(() => read(AUTO_KEY) === '1');
  const [email, setEmailState] = useState(() => read(MAIL_KEY));
  const ac = useRef(null);
  const tried = useRef(new Set());
  const key = rec ? `${trackId}|${hash(String(rec.raw))}` : '';
  const web = useMemo(() => mymemoryProvider(email), [email]);
  const device = useMemo(() => browserProvider(), []);
  // Your own service first, then translation on this device (Chrome/Edge), then the free online MyMemory service.
  const provider = useMemo(() => (svc ? serviceProvider(svc) : device || web), [svc, device, web]);

  // A different song (or different lyrics) starts again from the original text.
  useEffect(() => { ac.current?.abort(); setSt({ mode: read('rune.hinglish') ? 'hinglish' : 'orig', status: 'idle', lines: null, progress: 0, error: '' }); return () => ac.current?.abort(); }, [key]);

  const run = async (want) => {
    want = want === 'en' ? 'en' : 'both';                 // 'both' = original line with the English line under it
    if (!parsed || !provider) return;
    const ck = `${key}|${source}|${svc || provider.name}`;
    if (cache.has(ck)) { setSt({ mode: want, status: 'ready', lines: cache.get(ck), progress: 1, error: '' }); return; }
    // Translations are kept on this device, so a song translated once works offline afterwards.
    const saved = await idb.get('kv', `tr:${key}|${source}`).catch(() => null);
    if (saved) { cache.set(ck, saved); setSt({ mode: want, status: 'ready', lines: saved, progress: 1, error: '' }); return; }
    ac.current?.abort();
    const c = (ac.current = new AbortController());
    setSt({ mode: 'orig', status: 'working', lines: null, progress: 0, error: '' });
    try {
      const texts = parsed.lines.map((l) => l.text);
      let prov = provider;
      let src = await resolveSource(source, texts, prov);
      // On-device translation needs a known language it has a model for; otherwise use the online service instead.
      if (prov.name === 'browser' && (src === 'auto' || (await prov.available(src)) === 'unavailable')) { prov = web; if (src !== 'auto' && source === 'auto') src = 'auto'; }
      const lines = await translateLines(texts, prov, { source: src, signal: c.signal, onProgress: (p) => !c.signal.aborted && setSt((s) => ({ ...s, progress: p })) });
      if (c.signal.aborted) return;
      cache.set(ck, lines);
      if (cache.size > 30) cache.delete(cache.keys().next().value);
      idb.put('kv', lines, `tr:${key}|${source}`).catch(() => {});
      setSt({ mode: want, status: 'ready', lines, progress: 1, error: '', via: prov.name });
    } catch (e) {
      if (e?.name === 'AbortError' || c.signal.aborted) return;
      setSt({ mode: 'orig', status: 'error', lines: null, progress: 0, error: e?.message || 'Couldn’t translate these lyrics.' });
    }
  };
  // Automatic mode: when lyrics that aren't English appear, translate them without being asked (once per song).
  useEffect(() => {
    if (!auto || !parsed || !provider || st.status !== 'idle' || st.mode !== 'orig' || !key || tried.current.has(key)) return;
    tried.current.add(key);
    if (!looksEnglish(parsed.lines.map((l) => l.text))) run();
  }, [auto, key, parsed, provider, st.status, st.mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const setAuto = (v) => { setAutoState(v); store(AUTO_KEY, v ? '1' : ''); tried.current.clear(); };
  const setEmail = (v) => { setEmailState(v); store(MAIL_KEY, v); };
  const setMode = (m) => { store('rune.hinglish', m === 'hinglish' ? '1' : ''); if (m === 'orig' || m === 'hinglish') setSt((s) => ({ ...s, mode: m })); else if (st.lines) setSt((s) => ({ ...s, mode: m })); else run(m); };
  const setSource = (v) => { setSourceState(v); store(SRC_KEY, v === 'auto' ? '' : v); setSt((s) => ({ mode: 'orig', status: 'idle', lines: null, progress: 0, error: '' })); };
  const setService = (url) => { setSvcState(url); store(URL_KEY, url); setSt({ mode: 'orig', status: 'idle', lines: null, progress: 0, error: '' }); };
  return { st, source, setSource, svc, setService, provider, setMode, run, auto, setAuto, email, setEmail };
}

export function TranslateControl({ tr }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState(tr.svc);
  const [urlErr, setUrlErr] = useState('');
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc, true); };
  }, [open]);
  const { st, provider } = tr;
  const host = (() => { try { return new URL(tr.svc).host; } catch { return ''; } })();
  const saveUrl = () => {
    if (!url.trim()) { tr.setService(''); setUrlErr(''); return; }
    const r = parseServiceUrl(url);
    if (!r.ok) { setUrlErr(r.reason); return; }
    setUrlErr(''); setUrl(r.url); tr.setService(r.url);
  };
  return (
    <div className="ly-tools" ref={box}>
      <IconButton icon="translate" size={18} label="Translate lyrics to English" active={st.mode !== 'orig' || open} onClick={() => setOpen(!open)} />
      {open && (
        <div className="ly-pop" role="dialog" aria-label="Translate lyrics">
          <div className="seg" role="group" aria-label="Lyrics language">
            <button type="button" className={st.mode === 'orig' ? 'on' : ''} onClick={() => tr.setMode('orig')}>Original</button>
            <button type="button" className={st.mode === 'both' ? 'on' : ''} disabled={st.status === 'working'} onClick={() => tr.setMode('both')}>Both</button>
            <button type="button" className={st.mode === 'en' ? 'on' : ''} disabled={st.status === 'working'} onClick={() => tr.setMode('en')}>English</button>
            <button type="button" className={st.mode === 'hinglish' ? 'on' : ''} onClick={() => tr.setMode('hinglish')}>Hinglish</button>
          </div>
          <label className="ly-field"><span>Song language</span>
            <select value={tr.source} onChange={(e) => tr.setSource(e.target.value)}>{SOURCE_LANGS.map(([c, n]) => <option key={c} value={c}>{c === 'auto' ? 'Detect automatically' : n}</option>)}</select>
          </label>
          {st.status === 'working' && <p className="ly-status" role="status"><span className="spinner" /> Translating… {Math.round(st.progress * 100)}%</p>}
          {st.status === 'error' && <p className="ly-status err" role="alert">{st.error} <button type="button" className="link-btn" onClick={tr.run}>Try again</button></p>}
          {st.status === 'ready' && (st.mode === 'both' || st.mode === 'en') && <p className="ly-status">{st.mode === 'both' ? 'Each line is followed by its English translation.' : 'Showing the English translation only.'} The original is kept.</p>}
          {st.mode === 'hinglish' && <p className="ly-status">Hindi lyrics are shown in English letters. Works offline.</p>}
          <label className="ly-auto"><input type="checkbox" checked={tr.auto} onChange={(e) => tr.setAuto(e.target.checked)} /> <span>Translate automatically <span className="muted">(skips lyrics already in English)</span></span></label>
          <p className="muted small">
            {tr.svc ? `The lyric text (not the song’s title or artist) is sent to ${host} to be translated.`
              : tr.provider.name === 'browser' ? 'Translated on this device when your browser supports the language — nothing is sent. Otherwise the lyric text goes to MyMemory (translated.net), a free online service.'
              : 'The lyric text (not the song’s title or artist) is sent to MyMemory (translated.net), a free online translation service with a daily limit. No account needed.'}
          </p>
          <details className="ly-svc">
            <summary>Translation service &amp; limits</summary>
            {!tr.svc && <label className="ly-field"><span>Email (optional — raises MyMemory’s daily limit from 5,000 to 50,000 characters)</span>
              <input type="email" value={tr.email} placeholder="you@example.com" aria-label="Email for the free translation service" onChange={(e) => tr.setEmail(e.target.value.trim())} /></label>}
            <p className="muted small">Or enter the address of a LibreTranslate-compatible service you run (or a small proxy that holds your own DeepL/Google key). Rune never stores an API key.</p>
            <input type="url" value={url} placeholder="https://translate.example.com" aria-label="Translation service address" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveUrl()} />
            {urlErr && <p className="form-error" role="alert">{urlErr}</p>}
            <div className="row"><button type="button" className="btn ghost" onClick={saveUrl}>{tr.svc && !url.trim() ? 'Remove' : 'Save'}</button>{tr.svc && <button type="button" className="link-btn danger" onClick={() => { setUrl(''); tr.setService(''); setUrlErr(''); }}>Remove service</button>}</div>
          </details>
        </div>
      )}
    </div>
  );
}
