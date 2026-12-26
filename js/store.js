// Notes live in this browser's IndexedDB, with an in-memory copy for instant search.
import { toKey, isKey } from './dates.js';
import { extractTags, extractLinks } from './markdown.js';

const notes = new Map();
const TYPES = ['note', 'daily', 'journal'];
const TRASH_DAYS = 30;
const SHELF = 'aurelius.notebooks';
let db = null;
const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('aurelius') : null;
channel?.unref?.(); // Lets the tests exit in Node.
const watchers = new Set();
const errorWatchers = new Set();

export const onExternalChange = (fn) => watchers.add(fn);
export const onSaveError = (fn) => errorWatchers.add(fn);
export const isPersistent = () => db !== null;

const request = (req) => new Promise((ok, no) => {
  req.onsuccess = () => ok(req.result);
  req.onerror = () => no(req.error);
});

async function write(action) {
  if (!db) return;
  try {
    const tx = db.transaction('notes', 'readwrite');
    const done = new Promise((ok, no) => {
      tx.oncomplete = ok;
      tx.onerror = tx.onabort = () => no(tx.error);
    });
    action(tx.objectStore('notes'));
    await done;
  } catch (err) {
    for (const fn of errorWatchers) fn(err);
    throw err;
  }
}

export async function open() {
  try {
    const req = indexedDB.open('aurelius', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('notes', { keyPath: 'id' });
    db = await request(req);
    for (const n of await request(db.transaction('notes').objectStore('notes').getAll())) notes.set(n.id, n);
  } catch {
    db = null; // Private windows can refuse storage. The app still runs and says so.
  }
  const cutoff = Date.now() - TRASH_DAYS * 864e5;
  for (const n of [...notes.values()]) if (n.deleted && n.deleted < cutoff) erase(n.id).catch(() => {});
  channel?.addEventListener('message', async ({ data }) => {
    if (!db) return;
    const fresh = await request(db.transaction('notes').objectStore('notes').get(data));
    if (fresh) notes.set(data, fresh);
    else notes.delete(data);
    for (const fn of watchers) fn(data);
  });
}

export const get = (id) => notes.get(id);
export const all = () => [...notes.values()].filter((n) => !n.deleted);
export const trashed = () => [...notes.values()].filter((n) => n.deleted).sort((a, b) => b.deleted - a.deleted);

export function make(type, fields = {}) {
  const now = Date.now();
  const date = fields.date || toKey();
  return {
    id: type === 'daily' ? `daily-${date}` : crypto.randomUUID(),
    type, title: '', body: '', notebook: '', pinned: false, private: false, deleted: 0, created: now, updated: now, ...fields, date,
  };
}

export async function save(note, { touch = true } = {}) {
  if (touch) note.updated = Date.now();
  notes.set(note.id, note);
  await write((s) => s.put(note));
  channel?.postMessage(note.id);
}

export async function erase(id) {
  notes.delete(id);
  await write((s) => s.delete(id));
  channel?.postMessage(id);
}

/** Returns the daily note for a date. It is only stored once something is written in it. */
export function daily(date) {
  return notes.get(`daily-${date}`) || make('daily', { date });
}

/** Moves a note to the trash. A daily note gets a new id there, so its date is free to write in again. */
export async function trash(note) {
  const copy = { ...note, deleted: Date.now() };
  if (note.type === 'daily') copy.id = crypto.randomUUID();
  await save(copy, { touch: false });
  if (copy.id !== note.id) await erase(note.id);
  return copy;
}

export async function restore(note) {
  const back = { ...note, deleted: 0 };
  if (note.type === 'daily') {
    const existing = notes.get(`daily-${note.date}`);
    back.id = `daily-${note.date}`;
    if (existing?.body.trim()) back.body = `${existing.body.trimEnd()}\n\n${note.body}`;
  }
  await save(back, { touch: false });
  if (back.id !== note.id) await erase(note.id);
  return back;
}

/* Notebooks. A note names the notebook it is in; the saved list only exists to remember empty ones. */

function shelf() {
  try {
    const list = JSON.parse(localStorage.getItem(SHELF) || '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}
function setShelf(list) {
  try { localStorage.setItem(SHELF, JSON.stringify([...new Set(list)])); } catch { /* notebooks with notes still work */ }
}

export const tidyName = (name) => String(name).replace(/\s+/g, ' ').trim().slice(0, 60);

/** Every notebook with its number of notes, in alphabetical order. */
export function notebooks() {
  const counts = new Map(shelf().map((name) => [name, 0]));
  for (const n of all()) if (n.type === 'note' && n.notebook) counts.set(n.notebook, (counts.get(n.notebook) || 0) + 1);
  return [...counts].sort((a, b) => a[0].localeCompare(b[0]));
}

/** Position in order of creation, used to give each notebook its own color. */
export const notebookIndex = (name) => shelf().indexOf(name);

export const findNotebook = (name) => notebooks().map(([n]) => n).find((n) => n.toLowerCase() === tidyName(name).toLowerCase());

/** Adds a notebook, or returns the existing one with the same name. */
export function addNotebook(name) {
  const found = findNotebook(name);
  if (found) return found;
  const clean = tidyName(name);
  if (clean) setShelf([...shelf(), clean]);
  return clean;
}

export async function move(note, notebook) {
  note.notebook = notebook;
  await save(note, { touch: false });
}

export async function renameNotebook(from, to) {
  const name = tidyName(to);
  const clash = findNotebook(name);
  if (!name || (clash && clash !== from)) throw new Error(name ? `You already have a notebook called “${clash}”.` : 'Give the notebook a name.');
  setShelf(shelf().includes(from) ? shelf().map((x) => (x === from ? name : x)) : [...shelf(), name]);
  for (const n of [...notes.values()]) if (n.notebook === from) await move(n, name);
  return name;
}

/** Removes a notebook and returns its notes, which stay in Notes without a notebook. */
export async function removeNotebook(name) {
  const inside = [...notes.values()].filter((n) => n.notebook === name);
  for (const n of inside) await move(n, '');
  setShelf(shelf().filter((x) => x !== name));
  return inside;
}

export const allTags = (list = all()) => {
  const counts = new Map();
  for (const n of list) for (const t of extractTags(n.body)) counts.set(t, (counts.get(t) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

const orders = {
  edited: (a, b) => b.updated - a.updated,
  created: (a, b) => b.created - a.created,
  title: (a, b) => (a.title.trim() || a.body.trim()).localeCompare(b.title.trim() || b.body.trim(), undefined, { numeric: true }),
};

/** `notebook` may be a name, '' for notes without one, or undefined for any. */
export function search(query, { type, tag, notebook, sort } = {}) {
  const order = orders[sort] || orders.edited;
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return all()
    .filter((n) => (!type || n.type === type) && (notebook === undefined || (n.type === 'note' && (n.notebook || '') === notebook)) && (!tag || extractTags(n.body).includes(tag)))
    .map((n) => {
      const title = `${n.title} ${n.type === 'note' ? n.notebook || '' : n.date}`.toLowerCase();
      const body = n.body.toLowerCase();
      if (!terms.every((t) => title.includes(t) || body.includes(t))) return null;
      return { n, score: terms.filter((t) => title.includes(t)).length };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || b.n.pinned - a.n.pinned || order(a.n, b.n))
    .map((x) => x.n);
}

export function byTitle(title) {
  const t = title.trim().toLowerCase();
  return all().find((n) => n.type === 'note' && n.title.trim().toLowerCase() === t);
}

export function mentions(note) {
  const name = (note.type === 'daily' ? note.date : note.title).trim().toLowerCase();
  if (!name) return [];
  return all().filter((n) => n.id !== note.id && extractLinks(n.body).some((l) => l.toLowerCase() === name));
}

export const exportAll = () => ({ app: 'aurelius', version: 1, exported: new Date().toISOString(), notebooks: notebooks().map(([name]) => name), notes: all() });

/** Checks an imported note field by field, so a damaged or hand-edited file can't break the app. */
export function clean(raw) {
  if (!raw || typeof raw !== 'object' || !TYPES.includes(raw.type) || typeof raw.body !== 'string') return null;
  if (!isKey(raw.date)) return null;
  const time = (v) => (Number.isFinite(v) && v > 0 ? v : Date.now());
  const id = raw.type === 'daily' ? `daily-${raw.date}` : /^[\w-]{8,64}$/.test(raw.id) ? raw.id : crypto.randomUUID();
  return {
    id, type: raw.type, date: raw.date, body: raw.body,
    title: typeof raw.title === 'string' ? raw.title : '',
    notebook: raw.type === 'note' && typeof raw.notebook === 'string' ? tidyName(raw.notebook) : '',
    pinned: raw.pinned === true, private: raw.private === true, deleted: 0,
    created: time(raw.created), updated: time(raw.updated),
  };
}

/** Merges a backup. When a note exists in both places, the most recently edited one is kept. */
export async function importAll(data) {
  if (!Array.isArray(data?.notes)) throw new Error('This file is not an Aurelius backup.');
  if (Array.isArray(data.notebooks)) for (const name of data.notebooks) if (typeof name === 'string') addNotebook(name);
  let added = 0, skipped = 0;
  for (const raw of data.notes) {
    const note = clean(raw);
    const mine = note && notes.get(note.id);
    if (!note || (mine && !mine.deleted && mine.updated >= note.updated)) { skipped++; continue; }
    await save(note, { touch: false });
    added++;
  }
  return { added, skipped };
}
