// Keeps the encrypted sync files in the person's own Dropbox, inside a folder only this app can use.
// Signing in happens on Dropbox's page. There is no Aurelius server and no app secret (this is OAuth with PKCE).
import { toBase64, toBytes } from './crypto.js';

/** The app key from dropbox.com/developers. It is public by design. Never put the app secret here. */
export const APP_KEY = '';

const WAITING = 'aurelius.dropbox';
const API = 'https://api.dropboxapi.com';
const CONTENT = 'https://content.dropboxapi.com/2/files';
const DIR = '/aurelius-sync';
const SCOPES = 'files.metadata.read files.content.read files.content.write';

const urlSafe = (bytes) => toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
const random = () => urlSafe(crypto.getRandomValues(new Uint8Array(48)));
/** Where Dropbox sends people back to. The same address must be listed in the Dropbox app's settings. */
export const returnAddress = () => location.origin + location.pathname.replace(/index\.html$/, '');

export async function signIn(appKey = APP_KEY) {
  const verifier = random(), state = random();
  const challenge = urlSafe(new Uint8Array(await crypto.subtle.digest('SHA-256', toBytes(verifier))));
  localStorage.setItem(WAITING, JSON.stringify({ appKey, verifier, state, at: Date.now() }));
  location.assign(`https://www.dropbox.com/oauth2/authorize?${new URLSearchParams({
    client_id: appKey, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256',
    token_access_type: 'offline', scope: SCOPES, redirect_uri: returnAddress(), state,
  })}`);
}

/** Reads Dropbox's answer out of the address, and clears it from there. Call before anything else is shown. */
export function takeAnswer() {
  const query = new URLSearchParams(location.search);
  if (!query.has('state') || !(query.has('code') || query.has('error'))) return null;
  history.replaceState(null, '', `${location.pathname}#options`);
  let waiting = null;
  try {
    waiting = JSON.parse(localStorage.getItem(WAITING));
    localStorage.removeItem(WAITING);
  } catch { /* handled below */ }
  // An answer nobody here asked for could tie these notes to somebody else's Dropbox.
  if (!waiting || waiting.state !== query.get('state') || Date.now() - waiting.at > 15 * 60e3) return { error: 'That Dropbox sign-in wasn’t started here, or took too long. Please try again.' };
  if (query.has('error')) return { error: 'Dropbox wasn’t connected.' };
  return { appKey: waiting.appKey, verifier: waiting.verifier, code: query.get('code') };
}

async function tokens(fields) {
  let res;
  try { res = await fetch(`${API}/oauth2/token`, { method: 'POST', body: new URLSearchParams(fields), referrerPolicy: 'no-referrer' }); } catch { throw new Error('Couldn’t reach Dropbox. Check your connection.'); }
  if (res.status === 400 || res.status === 401) throw new Error('Dropbox is no longer connected. Turn sync off and connect again.');
  if (!res.ok) throw new Error(`Dropbox returned an error (${res.status}).`);
  return res.json();
}

/** Swaps the one-time answer for a lasting token. */
export async function finishSignIn({ appKey, verifier, code }) {
  const t = await tokens({ grant_type: 'authorization_code', code, client_id: appKey, code_verifier: verifier, redirect_uri: returnAddress() });
  if (!t.refresh_token) throw new Error('Dropbox didn’t give lasting access. Please try again.');
  return { kind: 'dropbox', appKey, refresh: t.refresh_token };
}

// The short-lived token is only ever in memory.
let access = { for: '', token: '', until: 0 };
async function accessToken({ appKey, refresh }, renew = false) {
  if (renew || access.for !== refresh || access.until < Date.now() + 60e3) {
    const t = await tokens({ grant_type: 'refresh_token', refresh_token: refresh, client_id: appKey });
    access = { for: refresh, token: t.access_token, until: Date.now() + t.expires_in * 1000 };
  }
  return access.token;
}

/** Offers the same operations as github() in sync.js. A file's revision takes the place of its sha. */
export function dropbox(config, Conflict) {
  async function call(url, { headers = {}, body } = {}, tries = 0) {
    const token = await accessToken(config);
    let res;
    try {
      res = await fetch(url, { method: 'POST', cache: 'no-store', referrerPolicy: 'no-referrer', headers: { authorization: `Bearer ${token}`, ...headers }, body });
    } catch { throw new Error('Couldn’t reach Dropbox. Check your connection.'); }
    if (res.ok) return res;
    if (res.status === 401 && !tries) {
      await accessToken(config, true);
      return call(url, { headers, body }, tries + 1);
    }
    if (res.status === 429 && tries < 3) {
      const wait = Math.min(Number(res.headers.get('retry-after')) || 2, 30);
      await new Promise((ok) => setTimeout(ok, wait * 1000));
      return call(url, { headers, body }, tries + 1);
    }
    const summary = await res.json().then((x) => x.error_summary || '', () => '');
    if (res.status === 409 && summary.startsWith('path/conflict')) throw new Conflict();
    if (summary.includes('insufficient_space')) throw new Error('Your Dropbox is full.');
    if (summary.startsWith('missing_scope')) throw new Error('Dropbox didn’t allow this. Turn sync off and connect again.');
    throw Object.assign(new Error(res.status === 429 ? 'Dropbox is limiting requests. Sync will try again later.' : `Dropbox returned an error (${res.status}).`), { summary });
  }
  const json = (path, body) => call(`${API}/2/files/${path}`, { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  return {
    async check() { await accessToken(config); },
    async list() {
      const found = new Map();
      let page;
      try { page = await json('list_folder', { path: DIR, recursive: true, limit: 2000 }); } catch (err) {
        if (err.summary?.startsWith('path/not_found')) return found; // Nothing has been synced yet.
        throw err;
      }
      for (;;) {
        for (const f of page.entries) if (f['.tag'] === 'file') found.set(f.path_display.slice(1), f.rev);
        if (!page.has_more) return found;
        page = await json('list_folder/continue', { cursor: page.cursor });
      }
    },
    async read(rev) {
      const res = await call(`${CONTENT}/download`, { headers: { 'dropbox-api-arg': JSON.stringify({ path: `rev:${rev}` }) } });
      return new Uint8Array(await res.arrayBuffer());
    },
    async write(path, bytes, rev) {
      const arg = { path: `/${path}`, mode: rev ? { '.tag': 'update', update: rev } : { '.tag': 'add' }, autorename: false, strict_conflict: true, mute: true };
      const res = await call(`${CONTENT}/upload`, { headers: { 'content-type': 'application/octet-stream', 'dropbox-api-arg': JSON.stringify(arg) }, body: bytes });
      return (await res.json()).rev;
    },
    /** Ends this device's access. */
    async leave() {
      await call(`${API}/2/auth/token/revoke`);
      access = { for: '', token: '', until: 0 };
    },
  };
}
