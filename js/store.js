// Notes live in this browser's IndexedDB, with an in-memory copy for instant search.
import { toKey, isKey } from './dates.js';
import { extractTags, extractLinks, extractFiles } from './markdown.js';
import { seal, unseal, useKey, wrapKey, unwrapKey, toBytes, toText, toBase64, fromBase64, zip, unzip } from './crypto.js';

const notes = new Map();
const saved = new Map(); // id -> the title and body last written, to notice changes and keep versions
const gone = new Map(); // id -> when it was deleted for good, so sync can delete it elsewhere too
const lastVersion = new Map(); // id -> time of its newest version
const TYPES = ['note', 'daily', 'journal'];
const isId = (id) => typeof id === 'string' && /^[\w-]{8,64}$/.test(id) && id !== '__proto__';
const TRASH_DAYS = 30;
const VERSION_GAP = 10 * 60e3;
const VERSIONS_KEPT = 50;
const SHELF = 'aurelius.notebooks';
let db = null;
let key = null; // set while the notes on this device are encrypted
let vaultTag = '';
let shelfNow = { list: [], rev: 0 };
const channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('aurelius') : null;
channel?.unref?.(); // Lets the tests exit in Node.
const watchers = new Set();
const errorWatchers = new Set();
const saveWatchers = new Set();

/** Called with a list of ids after another tab or device changed them. */
export const onExternalChange = (fn) => watchers.add(fn);
export const onSaveError = (fn) => errorWatchers.add(fn);
export const onSaved = (fn) => saveWatchers.add(fn);
export const isPersistent = () => db !== null;
export const isEncrypted = () => key !== null;

const request = (req) => new Promise((ok, no) => {
  req.onsuccess = () => ok(req.result);
  req.onerror = () => no(req.error);
});
const read = (name) => db.transaction(name).objectStore(name);

/* Reading and writing records, encrypted or not */

const KEYS = { notes: 'id', versions: 'key', files: 'id', gone: 'id', meta: 'id' };
const OPEN_META = ['vault', 'folder']; // needed before unlocking, or not possible to encrypt

/** A file as one run of bytes: the length of its description, the description, then the contents. */
export function packFile({ data, ...info }) {
  const head = toBytes(JSON.stringify(info));
  const out = new Uint8Array(4 + head.length + data.length);
  new DataView(out.buffer).setUint32(0, head.length);
  out.set(head, 4);
  out.set(data, 4 + head.length);
  return out;
}
export function unpackFile(bytes) {
  const size = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
  return cleanFile({ ...JSON.parse(toText(bytes.subarray(4, 4 + size))), data: bytes.slice(4 + size) });
}

async function pack(name, rec, k) {
  if (!k || name === 'gone' || (name === 'meta' && OPEN_META.includes(rec.id))) return rec;
  const id = rec[KEYS[name]];
  const box = await seal(k, name === 'files' ? packFile(rec) : toBytes(JSON.stringify(rec)), `${name}/${id}`);
  return { [KEYS[name]]: id, ...(name === 'files' ? { at: rec.at } : {}), box };
}
async function unpack(name, rec, k = key) {
  if (!rec?.box) return rec;
  const bytes = await unseal(k, rec.box, `${name}/${rec[KEYS[name]]}`);
  return name === 'files' ? unpackFile(bytes) : JSON.parse(toText(bytes));
}
const readAll = async (name) => Promise.all((await request(read(name).getAll())).map((r) => unpack(name, r)));

function reportError(err) {
  for (const fn of errorWatchers) fn(err);
}

async function write(names, action) {
  if (!db) return;
  try {
    const tx = db.transaction([...new Set([...names, 'meta'])], 'readwrite');
    const done = new Promise((ok, no) => {
      tx.oncomplete = ok;
      tx.onerror = tx.onabort = () => no(tx.error || new Error('The save was stopped.'));
    });
    // Queued right away, so it still happens when the page is closing.
    action((name) => tx.objectStore(name));
    // If another tab turned encryption on or off, this tab must not write in the old form.
    const check = tx.objectStore('meta').get('vault');
    check.onsuccess = () => {
      if ((check.result?.tag || '') === vaultTag) return;
      tx.abort();
      globalThis.location?.reload();
    };
    await done;
  } catch (err) {
    reportError(err);
    throw err;
  }
}

// Encrypting takes a moment, so encrypted writes wait in line to keep their order.
let line = Promise.resolve();
let rekeying = false;
function inLine(job) {
  const p = line.then(job);
  line = p.catch(() => {});
  return p;
}
const put = (name, rec) => {
  if (!db) return Promise.resolve();
  if (!key && !rekeying) return write([name], (s) => s(name).put(rec));
  return inLine(async () => { const box = await pack(name, rec, key); await write([name], (s) => s(name).put(box)); });
};
const change = (names, action) => (key || rekeying ? inLine(() => write(names, action)) : write(names, action));

export const setMeta = (id, value) => (value === null ? change(['meta'], (s) => s('meta').delete(id)) : put('meta', { id, value }));
export async function getMeta(id) {
  if (!db) return undefined;
  await line;
  return (await unpack('meta', await request(read('meta').get(id))))?.value;
}

/* Opening */

/** Opens the notes. Resolves to 'locked' when they are encrypted; call unlock() next. */
export async function open({ onBlocked } = {}) {
  let vault;
  try {
    const req = indexedDB.open('aurelius', 2);
    req.onblocked = () => onBlocked?.();
    req.onupgradeneeded = () => {
      for (const [name, keyPath] of Object.entries(KEYS)) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath });
    };
    db = await request(req);
    db.onversionchange = () => { db.close(); location.reload(); };
    vault = await request(read('meta').get('vault'));
  } catch {
    db = null; // Private windows can refuse storage. The app still runs and says so.
  }
  if (vault) return 'locked';
  await load();
  return 'open';
}

export async function unlock(passphrase) {
  const { info, tag } = await request(read('meta').get('vault'));
  key = await useKey(await unwrapKey(info, passphrase));
  vaultTag = tag;
  await load();
}

async function load() {
  if (db) {
    for (const n of await readAll('notes')) { notes.set(n.id, n); remember(n); }
    for (const g of await readAll('gone')) gone.set(g.id, g.rev);
    for (const k of await request(read('versions').getAllKeys())) {
      const [id, at] = splitKey(k);
      lastVersion.set(id, Math.max(lastVersion.get(id) || 0, at));
    }
    const stored = await getMeta('shelf');
    if (stored) shelfNow = stored;
    else {
      // Notebook names used to be kept outside the database.
      const old = oldShelf();
      if (old.length) { shelfNow = { list: old, rev: Date.now() }; await setMeta('shelf', shelfNow); }
    }
    try { localStorage.removeItem(SHELF); } catch { /* nothing to tidy */ }
  }
  const cutoff = Date.now() - TRASH_DAYS * 864e5;
  for (const n of [...notes.values()]) if (n.deleted && n.deleted < cutoff) erase(n.id).catch(() => {});
  dropUnusedFiles().catch(() => {});
  channel?.addEventListener('message', async ({ data }) => {
    if (!db) return;
    if (data === 'reload') { location.reload(); return; }
    if (data === 'shelf') shelfNow = (await getMeta('shelf')) || shelfNow;
    else {
      const fresh = await unpack('notes', await request(read('notes').get(data)));
      if (fresh) { if (!isDirty(notes.get(data))) place(fresh); }
      else {
        notes.delete(data);
        const g = await request(read('gone').get(data));
        if (g) gone.set(g.id, g.rev);
      }
    }
    for (const fn of watchers) fn([data]);
  });
}

/* Encryption on this device */

async function rekey(nextKey, vault) {
  rekeying = true;
  try {
    await inLine(async () => {
      const all = [];
      for (const name of ['notes', 'versions', 'files', 'meta']) {
        for (const r of await request(read(name).getAll())) {
          if (name === 'meta' && OPEN_META.includes(r.id)) continue;
          all.push([name, await pack(name, await unpack(name, r), nextKey)]);
        }
      }
      // One transaction: either everything changes form or nothing does.
      const oldTag = vaultTag;
      vaultTag = vault?.tag || ''; // write() checks the stored tag after these changes are in it.
      await write(['notes', 'versions', 'files', 'meta'], (s) => {
        for (const [name, r] of all) s(name).put(r);
        if (vault) s('meta').put(vault);
        else s('meta').delete('vault');
      }).catch((err) => { vaultTag = oldTag; throw err; });
      key = nextKey;
    });
  } finally {
    rekeying = false;
  }
  channel?.postMessage('reload');
}

export async function encrypt(passphrase) {
  const { raw, info } = await wrapKey(passphrase);
  await rekey(await useKey(raw), { id: 'vault', info, tag: crypto.randomUUID() });
}
export const decrypt = () => rekey(null, null);
/** Also makes a new key, so an old backup and the old passphrase can't open anything written from now on. */
export async function changePassphrase(from, to) {
  await unwrapKey((await request(read('meta').get('vault'))).info, from);
  await encrypt(to);
}

/** Deletes everything on this device. Only offered when the passphrase is forgotten. */
export async function wipe() {
  db?.close();
  await request(indexedDB.deleteDatabase('aurelius'));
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

const remember = (n) => saved.set(n.id, { title: n.title, body: n.body });
/** True when a note was changed in memory but not written yet. */
export function isDirty(n) {
  const was = n && saved.get(n.id);
  return Boolean(was) && (was.title !== n.title || was.body !== n.body);
}
/** Every change gets a higher number than the one before, even if the device's clock moved back. */
const nextRev = (id) => Math.max(Date.now(), (notes.get(id)?.rev || 0) + 1, (gone.get(id) || 0) + 1);

/** Puts a note in memory, reusing the object an open editor may be holding. */
function place(note) {
  const mine = notes.get(note.id);
  if (mine) Object.assign(mine, note);
  else notes.set(note.id, note);
  remember(note);
}

export async function save(note, { touch = true } = {}) {
  if (touch) note.updated = Date.now();
  note.rev = nextRev(note.id);
  const was = saved.get(note.id);
  if (touch && was && isDirty(note)) {
    const shrank = note.body.length < was.body.length / 2;
    if (shrank || Date.now() - (lastVersion.get(note.id) || 0) > VERSION_GAP) keepVersion(note.id, was).catch(() => {});
  }
  notes.set(note.id, note);
  remember(note);
  const wasGone = gone.delete(note.id);
  await put('notes', note);
  if (wasGone) await change(['gone'], (s) => s('gone').delete(note.id));
  channel?.postMessage(note.id);
  for (const fn of saveWatchers) fn();
}

export async function erase(id) {
  const rev = nextRev(id);
  notes.delete(id);
  saved.delete(id);
  gone.set(id, rev);
  await change(['notes', 'gone', 'versions'], (s) => {
    s('notes').delete(id);
    s('gone').put({ id, rev });
    s('versions').delete(versionsOf(id));
  });
  lastVersion.delete(id);
  channel?.postMessage(id);
  for (const fn of saveWatchers) fn();
}

/* Earlier versions of a note. They stay on this device. */

const splitKey = (k) => { const i = k.lastIndexOf(':'); return [k.slice(0, i), Number(k.slice(i + 1))]; };
const versionsOf = (id) => IDBKeyRange.bound(`${id}:`, `${id}:\uffff`);

async function keepVersion(id, { title, body }) {
  if (!db || !body.trim()) return;
  const at = Math.max(Date.now(), (lastVersion.get(id) || 0) + 1);
  lastVersion.set(id, at);
  await put('versions', { key: `${id}:${at}`, title, body });
  const keys = await request(read('versions').getAllKeys(versionsOf(id)));
  if (keys.length > VERSIONS_KEPT) await change(['versions'], (s) => { for (const k of keys.slice(0, -VERSIONS_KEPT)) s('versions').delete(k); });
}

/** Keeps the text as it is now, before something replaces it. */
export const snapshot = (note) => keepVersion(note.id, { title: note.title, body: note.body });

export async function versions(id) {
  if (!db) return [];
  await line;
  const list = await Promise.all((await request(read('versions').getAll(versionsOf(id)))).map((v) => unpack('versions', v)));
  return list.map((v) => ({ ...v, at: splitKey(v.key)[1] })).sort((a, b) => b.at - a.at);
}

async function moveVersions(from, to) {
  if (!db) return;
  for (const v of await versions(from)) await put('versions', { key: `${to}:${v.at}`, title: v.title, body: v.body });
  if (lastVersion.has(from)) lastVersion.set(to, lastVersion.get(from));
}

/* Images and other files. A note points to one with (file:id). */

function cleanFile(raw) {
  if (!raw || !isId(raw.id) || !(raw.data instanceof Uint8Array)) return null;
  return {
    id: raw.id, data: raw.data, at: Number.isFinite(raw.at) ? raw.at : Date.now(),
    name: typeof raw.name === 'string' ? raw.name.slice(0, 200) : 'file',
    type: /^[\w.+-]+\/[\w.+-]+$/.test(raw.type) ? raw.type : 'application/octet-stream',
  };
}
export async function addFile({ name, type, data }) {
  if (!db) throw new Error('This browser isn’t allowing storage, so files can’t be kept.');
  const file = cleanFile({ id: crypto.randomUUID(), at: Date.now(), name, type, data });
  await put('files', file);
  return file;
}
export async function putFile(raw) {
  const file = cleanFile(raw);
  if (file && db) await put('files', file);
}
export async function getFile(id) {
  if (!db) return null;
  await line;
  return (await unpack('files', await request(read('files').get(id)))) || null;
}
export async function fileIds() {
  if (!db) return new Set();
  await line;
  return new Set(await request(read('files').getAllKeys()));
}
/** Every file that some note, in the trash or not, points to. */
export const usedFiles = () => new Set([...notes.values()].flatMap((n) => extractFiles(n.body)));

async function dropUnusedFiles() {
  if (!db) return;
  const used = usedFiles();
  const spare = [...(await fileIds())].filter((id) => !used.has(id));
  if (!spare.length) return;
  for (const v of await readAll('versions')) for (const id of extractFiles(v.body)) used.add(id);
  const week = Date.now() - 7 * 864e5; // Time to undo, or to paste the text back.
  const old = [];
  for (const id of spare) if (!used.has(id) && (await request(read('files').get(id)))?.at < week) old.push(id);
  if (old.length) await change(['files'], (s) => { for (const id of old) s('files').delete(id); });
}

/* What sync works with: every note, deletion and the list of notebooks as numbered records. */

export const revOf = (n) => n.rev || n.updated || 0;
export function records() {
  const list = [...notes.values()].map((n) => ({ ...n, rev: revOf(n) }));
  for (const [id, rev] of gone) list.push({ id, gone: true, rev });
  if (shelfNow.rev) list.push({ id: 'shelf', list: shelfNow.list, rev: shelfNow.rev });
  return list;
}
/** The current record for an id, counting typing that is not written yet as a change. */
export function record(id) {
  if (id === 'shelf') return shelfNow.rev ? { id, ...shelfNow } : undefined;
  const n = notes.get(id);
  if (n) {
    if (isDirty(n)) n.rev = nextRev(id);
    return { ...n, rev: revOf(n) };
  }
  return gone.has(id) ? { id, gone: true, rev: gone.get(id) } : undefined;
}
export function cleanRecord(raw) {
  if (!raw || typeof raw.id !== 'string' || !Number.isFinite(raw.rev)) return null;
  if (raw.id === 'shelf') return Array.isArray(raw.list) ? { id: 'shelf', rev: raw.rev, list: raw.list.filter((x) => typeof x === 'string').map(tidyName) } : null;
  if (!isId(raw.id)) return null;
  if (raw.gone) return { id: raw.id, gone: true, rev: raw.rev };
  const note = clean(raw);
  return note && { ...note, id: raw.id, rev: raw.rev, deleted: Number.isFinite(raw.deleted) ? raw.deleted : 0 };
}
/** Takes over a record from another device as it is. Memory changes at once; the promise is the write. */
export function absorb(rec) {
  if (rec.id === 'shelf') {
    shelfNow = { list: rec.list, rev: rec.rev };
    channelLater('shelf');
    return setMeta('shelf', shelfNow);
  }
  if (rec.gone) {
    notes.delete(rec.id);
    saved.delete(rec.id);
    gone.set(rec.id, rec.rev);
    return change(['notes', 'gone', 'versions'], (s) => { s('notes').delete(rec.id); s('gone').put({ id: rec.id, rev: rec.rev }); s('versions').delete(versionsOf(rec.id)); })
      .then(() => channel?.postMessage(rec.id));
  }
  const mine = notes.get(rec.id);
  const old = mine && (mine.body !== rec.body || mine.title !== rec.title) ? { title: mine.title, body: mine.body } : null;
  place(rec);
  const wasGone = gone.delete(rec.id);
  return Promise.all([
    old && keepVersion(rec.id, old),
    put('notes', notes.get(rec.id)),
    wasGone && change(['gone'], (s) => s('gone').delete(rec.id)),
  ]).then(() => channel?.postMessage(rec.id));
}
const channelLater = (id) => setTimeout(() => channel?.postMessage(id), 200);
export const announce = (ids) => { for (const fn of watchers) fn(ids); };

/** Returns the daily note for a date. It is only stored once something is written in it. */
export function daily(date) {
  return notes.get(`daily-${date}`) || make('daily', { date });
}

/** Moves a note to the trash. A daily note gets a new id there, so its date is free to write in again. */
export async function trash(note) {
  const copy = { ...note, deleted: Date.now() };
  if (note.type === 'daily') copy.id = crypto.randomUUID();
  await save(copy, { touch: false });
  if (copy.id !== note.id) { await moveVersions(note.id, copy.id); await erase(note.id); }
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
  if (back.id !== note.id) { await moveVersions(note.id, back.id); await erase(note.id); }
  return back;
}

/* Notebooks. A note names the notebook it is in; the saved list only exists to remember empty ones. */

function oldShelf() {
  try {
    const list = JSON.parse(localStorage.getItem(SHELF) || '[]');
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}
const shelf = () => (db ? shelfNow.list : oldShelf());
export function setShelf(list) {
  const unique = [...new Set(list)];
  if (db) {
    shelfNow = { list: unique, rev: Math.max(Date.now(), shelfNow.rev + 1) };
    setMeta('shelf', shelfNow).then(() => channel?.postMessage('shelf'), () => {});
    for (const fn of saveWatchers) fn();
    return;
  }
  try { localStorage.setItem(SHELF, JSON.stringify(unique)); } catch { /* notebooks with notes still work */ }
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

/** Everything needed to rebuild the notes, with their files. Encrypted when the notes on this device are. */
export async function backup() {
  const data = exportAll();
  data.files = [];
  for (const id of new Set(data.notes.flatMap((n) => extractFiles(n.body)))) {
    const f = await getFile(id);
    if (f) data.files.push({ ...f, data: toBase64(f.data) });
  }
  if (!key) return JSON.stringify(data, null, 2);
  const { info } = await request(read('meta').get('vault'));
  const box = await seal(key, await zip(toBytes(JSON.stringify(data))), 'aurelius-backup');
  return JSON.stringify({ app: 'aurelius', version: 2, exported: data.exported, encrypted: { info, box: toBase64(box) } });
}
export async function openBackup({ info, box }, passphrase) {
  const k = await useKey(await unwrapKey(info, passphrase));
  return JSON.parse(toText(await unzip(await unseal(k, fromBase64(box), 'aurelius-backup'))));
}

/** Checks an imported note field by field, so a damaged or hand-edited file can't break the app. */
export function clean(raw) {
  if (!raw || typeof raw !== 'object' || !TYPES.includes(raw.type) || typeof raw.body !== 'string') return null;
  if (!isKey(raw.date)) return null;
  const time = (v) => (Number.isFinite(v) && v > 0 ? v : Date.now());
  const id = raw.type === 'daily' ? `daily-${raw.date}` : isId(raw.id) && !raw.id.startsWith('daily-') ? raw.id : crypto.randomUUID();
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
  if (Array.isArray(data.files)) {
    const have = await fileIds();
    for (const f of data.files) {
      if (typeof f?.data !== 'string' || have.has(f.id)) continue;
      let bytes;
      try { bytes = fromBase64(f.data); } catch { continue; }
      await putFile({ ...f, data: bytes });
    }
  }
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
