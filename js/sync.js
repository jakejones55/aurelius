// Optional sync through storage the person owns: their Dropbox, or a private GitHub repository.
// Everything is encrypted here first, so that service only ever holds unreadable files.
import { dropbox, finishSignIn } from './dropbox.js';
import * as store from './store.js';
import { seal, unseal, useKey, wrapKey, unwrapKey, toBytes, toText, toBase64, fromBase64, zip, unzip } from './crypto.js';

const DIR = 'aurelius-sync';
const KEY_FILE = `${DIR}/key.json`;
const SHARDS = 32; // Notes share a fixed set of files, so one edit uploads one small file.
const API = 'https://api.github.com';

export class Conflict extends Error {}

/** Which file a record is kept in. */
export function shardOf(id) {
  let x = 2166136261;
  for (const b of toBytes(id)) x = Math.imul(x ^ b, 16777619);
  return (x >>> 0) % SHARDS;
}
const notesPath = (i) => `${DIR}/notes-${String(i).padStart(2, '0')}`;
const filePath = (id) => `${DIR}/files/${id}`;

/* GitHub */

export function github({ repo, token }) {
  async function call(path, { accept = 'application/vnd.github+json', ...options } = {}) {
    let res;
    try {
      res = await fetch(`${API}/repos/${repo}${path}`, {
        ...options, cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { accept, authorization: `Bearer ${token}`, 'x-github-api-version': '2022-11-28' },
      });
    } catch { throw new Error('Couldn’t reach GitHub. Check your connection.'); }
    if (res.status === 401) throw new Error('GitHub didn’t accept the token. It may have expired.');
    if ((res.status === 403 || res.status === 429) && (res.headers.get('x-ratelimit-remaining') === '0' || res.headers.has('retry-after'))) throw new Error('GitHub is limiting requests. Sync will try again later.');
    return res;
  }
  const fail = (res) => new Error(res.status === 403 || res.status === 404
    ? 'GitHub refused. Check that the token covers this repository, with Contents set to “Read and write”.'
    : `GitHub returned an error (${res.status}).`);
  let branch = 'main';
  return {
    async check() {
      const res = await call('');
      if (!res.ok) throw fail(res);
      const info = await res.json();
      if (!info.private) throw new Error('That repository is public. Please use a private one.');
      branch = info.default_branch || 'main';
    },
    async list() {
      const res = await call(`/git/trees/${encodeURIComponent(branch)}?recursive=1`);
      if (res.status === 409 || res.status === 404) { // A new repository has nothing in it yet.
        const again = await call('');
        if (again.ok) return new Map();
        throw fail(again);
      }
      if (!res.ok) throw fail(res);
      const data = await res.json();
      if (data.truncated) throw new Error('That repository is too large. Please use one just for Aurelius.');
      return new Map(data.tree.filter((x) => x.type === 'blob' && x.path.startsWith(`${DIR}/`)).map((x) => [x.path, x.sha]));
    },
    async read(sha) {
      const res = await call(`/git/blobs/${sha}`, { accept: 'application/vnd.github.raw+json' });
      if (!res.ok) throw fail(res);
      return new Uint8Array(await res.arrayBuffer());
    },
    async write(path, bytes, sha) {
      const res = await call(`/contents/${path}`, { method: 'PUT', body: JSON.stringify({ message: 'Sync', branch, content: toBase64(bytes), ...(sha ? { sha } : {}) }) });
      if (res.status === 409 || res.status === 422) throw new Conflict();
      if (!res.ok) throw fail(res);
      return (await res.json()).content.sha;
    },
  };
}

/* Merging */

/**
 * Decides what to do with one record. `base` is the revision both sides last agreed on.
 * Returns 'same', 'mine', 'theirs', 'both' (changed in both places) or 'stale' (an out-of-date reply).
 */
export function compare(mine, theirs, base) {
  if (!mine) return 'theirs';
  if (mine.rev === theirs.rev) return 'same';
  if (base === mine.rev) return theirs.rev > mine.rev ? 'theirs' : 'stale';
  if (base === theirs.rev) return 'mine';
  return 'both';
}

/** The other version of a note that was changed in two places, as a new note, so no writing is lost. */
export function otherVersion(loser) {
  const type = loser.type === 'journal' ? 'journal' : 'note';
  return { ...store.make(type, { date: loser.date }), title: `${loser.title.trim() || (loser.type === 'note' ? 'Untitled' : loser.date)} (other version)`, body: loser.body, notebook: loser.notebook, private: loser.private, created: loser.created, updated: loser.updated };
}

/** Merges the records of one shard into the notes here. Returns false if the reply was out of date. */
async function merge(theirs, base, onChange) {
  const byId = new Map(theirs.map((r) => [r.id, r]));
  // Look at everything first: an out-of-date reply must not change anything.
  for (const r of theirs) if (compare(store.record(r.id), r, base[r.id]) === 'stale') return false;
  const writes = [], changed = [];
  for (const [id, r] of byId) {
    const mine = store.record(id);
    const verdict = compare(mine, r, base[id]);
    base[id] = r.rev;
    if (verdict === 'same' || verdict === 'mine') continue;
    let winner = r;
    if (verdict === 'both') {
      if (id === 'shelf') { // Keep every notebook from both sides.
        const list = [...new Set([...r.list, ...mine.list])];
        winner = list.length === r.list.length ? r : { id, list, rev: Math.max(Date.now(), r.rev + 1, mine.rev + 1) };
      } else if (mine.gone || r.gone) {
        if (r.gone && !mine.gone) winner = { ...mine, rev: Math.max(mine.rev, r.rev + 1) }; // Writing beats deleting.
      } else {
        winner = mine.rev > r.rev ? mine : r;
        const loser = winner === r ? mine : r;
        const differs = loser.body.trim() !== winner.body.trim() || loser.title.trim() !== winner.title.trim();
        if (differs && (loser.body.trim() || loser.title.trim()) && !loser.deleted) {
          const copy = otherVersion(loser);
          writes.push(store.save(copy, { touch: false }));
          changed.push(copy.id);
        }
      }
    }
    if (winner === mine) continue;
    writes.push(store.absorb(winner));
    changed.push(id);
  }
  // Straight away, so an open editor shows the new text before the next key is pressed.
  if (changed.length) onChange(changed);
  await Promise.all(writes);
  return true;
}

/* One pass */

export async function pass({ remote, key, state, onChange = () => {}, onState = async () => {} }) {
  let tree = await remote.list();
  const started = Object.keys(state.shards).length > 0;
  if (tree.has(KEY_FILE) || started) if (tree.get(KEY_FILE) !== state.keySha) throw new Error('The synced notes were removed or replaced in your storage. Turn sync off and connect again.');
  const open = async (path, sha) => unseal(key, await remote.read(sha), path);

  for (let i = 0; i < SHARDS; i++) {
    const path = notesPath(i);
    for (let tries = 0; ; tries++) {
      const sha = tree.get(path);
      if (sha && sha !== state.shards[i]) {
        const theirs = JSON.parse(toText(await unzip(await open(path, sha)))).map(store.cleanRecord).filter(Boolean);
        if (!(await merge(theirs, state.base, onChange))) break; // The service answered with an older copy. The next pass will catch up.
        state.shards[i] = sha;
        await onState();
      }
      const mine = store.records().filter((r) => shardOf(r.id) === i);
      if (!mine.some((r) => state.base[r.id] !== r.rev)) break;
      try {
        const box = await seal(key, await zip(toBytes(JSON.stringify(mine))), path);
        state.shards[i] = await remote.write(path, box, sha);
        for (const r of mine) state.base[r.id] = r.rev;
        await onState();
        break;
      } catch (err) {
        if (!(err instanceof Conflict) || tries >= 3) throw err instanceof Conflict ? new Error('Another device is syncing. Trying again soon.') : err;
        await new Promise((ok) => setTimeout(ok, remote.pause ?? 1500));
        tree = await remote.list();
      }
    }
  }

  // Images and files never change once added, so each is sent and fetched once.
  const here = await store.fileIds();
  const problems = [];
  for (const id of store.usedFiles()) {
    const path = filePath(id);
    const there = tree.get(path);
    if (here.has(id) && !there) {
      const file = await store.getFile(id);
      if (!file) continue;
      try { await remote.write(path, await seal(key, store.packFile(file), path)); } catch (err) { if (!(err instanceof Conflict)) throw err; }
    } else if (!here.has(id) && there) {
      try {
        await store.putFile(store.unpackFile(await open(path, there)));
        onChange([id]);
      } catch (err) { problems.push(err); }
    }
  }
  if (problems.length) throw problems[0];
}

/** Uses the key already in the storage, or puts a new one there. */
export async function join(remote, passphrase) {
  const tree = await remote.list();
  const sha = tree.get(KEY_FILE);
  if (sha) return { raw: await unwrapKey(JSON.parse(toText(await remote.read(sha))), passphrase), keySha: sha, joined: true };
  if ([...tree.keys()].some((p) => p.startsWith(`${DIR}/notes-`))) throw new Error('That storage holds synced notes, but their key is missing.');
  const { raw, info } = await wrapKey(passphrase);
  return { raw, keySha: await remote.write(KEY_FILE, toBytes(JSON.stringify(info))), joined: false };
}

/* Running it */

let config = null; // { kind: 'dropbox', appKey, refresh, key } or { repo, token, key }
let pending = null; // Dropbox after signing in, before the passphrase
const remoteFor = (c) => (c.kind === 'dropbox' ? dropbox(c, Conflict) : github(c));
export const isDropbox = () => config?.kind === 'dropbox';
export const isPending = () => pending !== null;
let running = null;
let timer = null;
let failedBefore = false;
const watchers = new Set();
export const status = { on: false, busy: false, last: 0, error: '' };
export const onStatus = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };
const tell = () => { for (const fn of watchers) fn(status); };
export const repoName = () => config?.repo || '';

/** Accepts "owner/name" or a github.com address. */
export const readRepo = (text) => text.trim().match(/^(?:https?:\/\/github\.com\/)?([\w-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1] || '';

/** Finishes a Dropbox sign-in. What is left is the passphrase, which connect() takes. */
export async function signedIn(answer) {
  pending = await finishSignIn(answer);
  await store.setMeta('sync-pending', pending);
  tell();
}
/** Whether another device already put notes there, so the passphrase is an existing one. */
export const hasNotes = async () => (await remoteFor(pending).list()).has(KEY_FILE);
export async function cancelPending() {
  const was = pending;
  pending = null;
  await store.setMeta('sync-pending', null);
  if (was) await remoteFor(was).leave().catch(() => {});
  tell();
}

export async function connect({ passphrase, ...account }) {
  const where = pending && !account.repo ? pending : account;
  const remote = remoteFor(where);
  await remote.check();
  const { raw, keySha, joined } = await join(remote, passphrase);
  config = { ...where, key: toBase64(raw) };
  await store.setMeta('sync-state', { keySha, base: {}, shards: {} });
  await store.setMeta('sync', config);
  if (where === pending) { pending = null; await store.setMeta('sync-pending', null); }
  Object.assign(status, { on: true, last: 0, error: '' });
  tell();
  return joined;
}

export async function disconnect() {
  const was = running, old = config;
  config = null;
  clearTimeout(timer);
  Object.assign(status, { on: false, busy: false, last: 0, error: '' });
  await was?.catch(() => {});
  await store.setMeta('sync', null);
  await store.setMeta('sync-state', null);
  if (old?.kind === 'dropbox') await remoteFor(old).leave().catch(() => {}); // Offline: it can still be removed on dropbox.com.
  tell();
}

let hooks = { flush: async () => {}, onError: () => {} };

export function syncNow() {
  if (!config || running) return running || Promise.resolve();
  clearTimeout(timer);
  timer = null;
  const mine = config;
  // Only one tab syncs at a time, and each starts from what the last one saved.
  const alone = (job) => (navigator.locks ? navigator.locks.request('aurelius-sync', job) : job());
  running = alone(async () => {
    status.busy = true;
    tell();
    try {
      await hooks.flush();
      const state = await store.getMeta('sync-state');
      if (!state || config !== mine) return;
      const remote = remoteFor(mine);
      await remote.check();
      const onState = async () => { if (config === mine) await store.setMeta('sync-state', state); };
      await pass({ remote, key: await useKey(fromBase64(mine.key)), state, onChange: store.announce, onState });
      await onState();
      if (config === mine) Object.assign(status, { last: Date.now(), error: '' });
      failedBefore = false;
    } catch (err) {
      if (config === mine) {
        status.error = err.name === 'OperationError' ? 'The synced notes couldn’t be decrypted.' : err.message;
        if (!failedBefore) hooks.onError(status.error);
        failedBefore = true;
      }
    } finally {
      running = null;
      status.busy = false;
      tell();
    }
  });
  return running;
}

const soon = () => {
  if (!config) return;
  clearTimeout(timer);
  timer = setTimeout(syncNow, 15000);
};

export async function start(given) {
  hooks = { ...hooks, ...given };
  const kept = await store.getMeta('sync');
  pending = kept ? null : (await store.getMeta('sync-pending')) || null;
  if (pending) tell();
  if (kept) {
    config = kept;
    status.on = true;
    tell();
    syncNow();
  }
  store.onSaved(soon);
  addEventListener('online', () => syncNow());
  document.addEventListener('visibilitychange', () => { if (!document.hidden || timer) syncNow(); });
  setInterval(() => { if (!document.hidden) syncNow(); }, 5 * 60e3);
}
