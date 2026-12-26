// Backups: a file on request, a daily copy in a chosen folder, and a reminder when neither happened.
import { toKey } from './dates.js';
import { settings, update } from './settings.js';
import { download } from './files.js';
import * as store from './store.js';

const DAY = 864e5;
const KEEP = 14;
const OURS = /^aurelius-auto-\d{4}-\d{2}-\d{2}\.json$/;
export const canUseFolder = () => 'showDirectoryPicker' in globalThis;
let folder = null;
export const folderName = () => folder?.name || '';

export async function saveBackup() {
  download(`aurelius-${toKey()}.json`, 'application/json', await store.backup());
  update({ backupAt: Date.now() });
}

export async function start() {
  if (canUseFolder()) folder = (await store.getMeta('folder').catch(() => null)) || null;
  document.addEventListener('visibilitychange', () => { if (document.hidden) backupToFolder().catch(() => {}); });
  await backupToFolder().catch(() => {});
}

export async function chooseFolder() {
  let picked;
  try { picked = await showDirectoryPicker({ id: 'aurelius', mode: 'readwrite' }); } catch (err) {
    if (err.name === 'AbortError') return false;
    throw err;
  }
  await store.setMeta('folder', picked);
  folder = picked;
  await backupToFolder({ now: true });
  return true;
}
export async function forgetFolder() {
  folder = null;
  await store.setMeta('folder', null);
}

/** Asks the browser for the folder again. Most browsers want this after a restart. */
export async function allowFolder() {
  if ((await folder.requestPermission({ mode: 'readwrite' })) !== 'granted') return false;
  await backupToFolder({ now: true });
  return true;
}

let busy = false;
async function backupToFolder({ now = false } = {}) {
  if (!folder || busy || !store.all().length) return;
  if (!now && Date.now() - (settings().backupAt || 0) < DAY / 24) return;
  if ((await folder.queryPermission({ mode: 'readwrite' })) !== 'granted') return;
  busy = true;
  try {
    const file = await (await folder.getFileHandle(`aurelius-auto-${toKey()}.json`, { create: true })).createWritable();
    await file.write(await store.backup());
    await file.close();
    update({ backupAt: Date.now() });
    const names = [];
    for await (const name of folder.keys()) if (OURS.test(name)) names.push(name);
    for (const name of names.sort().slice(0, -KEEP)) await folder.removeEntry(name);
  } finally { busy = false; }
}

/** What to say on the notes page, if anything. */
export async function reminder({ synced }) {
  if (!store.isPersistent() || (settings().backupSnooze || 0) > Date.now()) return null;
  if (folder && (await folder.queryPermission({ mode: 'readwrite' }).catch(() => 'granted')) !== 'granted' && Date.now() - (settings().backupAt || 0) > DAY) {
    return { kind: 'folder', text: `Daily backups to “${folder.name}” are waiting for your permission.` };
  }
  if (synced) return null;
  const list = store.all();
  const last = settings().backupAt || 0;
  const since = last || Math.min(...list.map((n) => n.created), Date.now());
  const days = Math.floor((Date.now() - since) / DAY);
  if (list.length < 5 || days < 14 || !list.some((n) => n.updated > last)) return null;
  return { kind: 'file', text: last ? `Your last backup was ${days} days ago.` : 'Your notes are only in this browser. A backup keeps them safe.' };
}
