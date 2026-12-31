// Local accounts. Each one gets its own database and its own settings keys; switching reloads the app so nothing stays in memory.
const LIST = 'rune.accounts', CUR = 'rune.account';
const MAIN = { id: '', name: 'Main' };
const raw = typeof localStorage === 'undefined' ? null : localStorage;

export function listAccounts() {
  try { const l = JSON.parse(raw.getItem(LIST)); if (l?.length) return l; } catch { /* first run */ }
  return [MAIN];
}
export const accountId = (() => { try { const id = raw.getItem(CUR) || ''; return listAccounts().some((a) => a.id === id) ? id : ''; } catch { return ''; } })();
export const dbName = (id = accountId) => (id ? `rune-${id}` : 'rune');
const scope = (key, id = accountId) => (id ? `rune@${id}.${key.replace(/^rune\./, '')}` : key);
export const ls = {
  getItem: (k) => raw.getItem(scope(k)),
  setItem: (k, v) => raw.setItem(scope(k), v),
  removeItem: (k) => raw.removeItem(scope(k)),
};
export function clearSettings(id = accountId) {
  const prefix = id ? `rune@${id}.` : 'rune.';
  Object.keys(raw).filter((k) => k.startsWith(prefix) && k !== LIST && k !== CUR).forEach((k) => raw.removeItem(k));
}
export function switchAccount(id) {
  raw.setItem(CUR, id);
  location.hash = '#/';
  location.reload();
}
export function addAccount(name) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  raw.setItem(LIST, JSON.stringify([...listAccounts(), { id, name: name.trim() || 'New account' }]));
  switchAccount(id);
}
export const renameAccount = (id, name) => {
  if (name.trim()) raw.setItem(LIST, JSON.stringify(listAccounts().map((a) => (a.id === id ? { ...a, name: name.trim() } : a))));
};
export const forgetAccount = (id) => raw.setItem(LIST, JSON.stringify(listAccounts().filter((a) => a.id !== id)));
/** Removes an account that is not in use, with all its data. */
export function removeAccount(id) {
  if (!id || id === accountId) return;
  indexedDB.deleteDatabase(dbName(id));
  clearSettings(id);
  forgetAccount(id);
  globalThis.runeDesktop?.downloader?.forgetAccount?.(id);
}
