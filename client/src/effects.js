// "Reduce effects": turns off the beat glow, blur and page transitions. Also follows the system "reduce motion" setting.
const KEY = 'rune.reduceFx';
export const getReduceFx = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
export const prefersReduced = () => getReduceFx() || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
export function setReduceFx(on) {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* storage blocked */ }
  document.documentElement.dataset.fx = on ? 'reduced' : '';
}

// "Transparent fullscreen mode": the full-screen player becomes translucent so the app shows through. Needs backdrop-filter.
const GLASS = 'rune.fsGlass';
export const glassSupported = () => typeof CSS !== 'undefined' && !!CSS.supports && (CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'));
export const getGlass = () => { try { return localStorage.getItem(GLASS) === '1' && glassSupported(); } catch { return false; } };
export function setGlass(on) {
  try { localStorage.setItem(GLASS, on ? '1' : '0'); } catch { /* storage blocked */ }
  document.documentElement.dataset.fsglass = on && glassSupported() ? 'on' : '';
}
export const applyStoredFx = () => { document.documentElement.dataset.fx = getReduceFx() ? 'reduced' : ''; document.documentElement.dataset.fsglass = getGlass() ? 'on' : ''; };
