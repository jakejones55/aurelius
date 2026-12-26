// Runs the app in a real browser, with a stand-in for GitHub: `npm run test:browser` (needs Playwright).
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { chromium } = require('playwright');

const PORT = 4197;
const HOME = `http://localhost:${PORT}/`;
const PASS = 'four plain little words';
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Just enough of GitHub: files with shas, and a refusal when the sha is out of date. */
function fakeGitHub() {
  const files = new Map(), blobs = new Map();
  const gh = { files, blobs, private: true, writes: 0 };
  gh.handle = async (route) => {
    const req = route.request(), url = new URL(req.url());
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    const json = (status, body) => route.fulfill({ status, headers, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (req.headers().authorization !== 'Bearer good') return json(401, {});
    const path = url.pathname.replace('/repos/me/notes', '');
    if (!path) return json(200, { private: gh.private, default_branch: 'main' });
    if (path.startsWith('/git/trees/')) return files.size ? json(200, { tree: [...files].map(([p, sha]) => ({ path: p, sha, type: 'blob' })) }) : json(409, {});
    if (path.startsWith('/git/blobs/')) return route.fulfill({ status: 200, headers, body: blobs.get(path.slice(11)) });
    if (path.startsWith('/contents/') && req.method() === 'PUT') {
      const name = path.slice(10), body = req.postDataJSON();
      if (files.get(name) !== body.sha) return json(body.sha ? 409 : 422, {});
      const data = Buffer.from(body.content, 'base64');
      const sha = createHash('sha1').update(data).digest('hex');
      files.set(name, sha); blobs.set(sha, data); gh.writes++;
      return json(200, { content: { sha } });
    }
    return json(404, {});
  };
  return gh;
}

/** Just enough of Dropbox: signing in with PKCE, and files with revisions. */
function fakeDropbox() {
  const files = new Map(), blobs = new Map(), codes = new Map();
  const db = { files, blobs, n: 0, refreshes: 0, revoked: 0, expire: false, slow: 0 };
  db.handle = async (route) => {
    const req = route.request(), url = new URL(req.url()), sent = req.headers();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type,dropbox-api-arg', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'retry-after' };
    const json = (status, body, more = {}) => route.fulfill({ status, headers: { ...headers, ...more }, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const q = url.searchParams;
    if (url.pathname === '/oauth2/authorize') {
      assert.equal(q.get('client_id'), 'testkey');
      assert.equal(q.get('token_access_type'), 'offline');
      const code = `code${++db.n}`;
      codes.set(code, [q.get('code_challenge'), q.get('redirect_uri')]);
      return route.fulfill({ status: 302, headers: { location: `${q.get('redirect_uri')}?code=${code}&state=${encodeURIComponent(q.get('state'))}` } });
    }
    if (url.pathname === '/oauth2/token') {
      const f = new URLSearchParams(req.postData());
      if (f.get('grant_type') === 'refresh_token') { db.refreshes++; return f.get('refresh_token') === 'lasting' ? json(200, { access_token: 'short', expires_in: 14400 }) : json(400, {}); }
      const [challenge, back] = codes.get(f.get('code')) || [];
      codes.delete(f.get('code'));
      const right = createHash('sha256').update(f.get('code_verifier')).digest('base64url') === challenge && back === f.get('redirect_uri');
      return right ? json(200, { access_token: 'short', refresh_token: 'lasting', expires_in: 14400 }) : json(400, {});
    }
    if (sent.authorization !== 'Bearer short') return json(401, {});
    if (db.expire) { db.expire = false; return json(401, { error_summary: 'expired_access_token/' }); }
    if (db.slow) { db.slow--; return json(429, { error_summary: 'too_many_write_operations/' }, { 'retry-after': '1' }); }
    const arg = sent['dropbox-api-arg'] && JSON.parse(sent['dropbox-api-arg']);
    if (url.pathname.endsWith('/token/revoke')) { db.revoked++; return json(200, null); }
    if (url.pathname.endsWith('/list_folder')) {
      const all = [...files].map(([p, rev]) => ({ '.tag': 'file', path_display: p, rev }));
      return all.length ? json(200, { entries: all.slice(0, 5), has_more: all.length > 5, cursor: '5' }) : json(409, { error_summary: 'path/not_found/..' });
    }
    if (url.pathname.endsWith('/list_folder/continue')) {
      const from = Number(req.postDataJSON().cursor), all = [...files].map(([p, rev]) => ({ '.tag': 'file', path_display: p, rev }));
      return json(200, { entries: all.slice(from, from + 5), has_more: all.length > from + 5, cursor: String(from + 5) });
    }
    if (url.pathname.endsWith('/download')) return route.fulfill({ status: 200, headers, body: blobs.get(arg.path.replace('rev:', '')) });
    if (url.pathname.endsWith('/upload')) {
      if ((files.get(arg.path) || undefined) !== arg.mode.update) return json(409, { error_summary: 'path/conflict/file/..' });
      const rev = `r${++db.n}`;
      files.set(arg.path, rev); blobs.set(rev, req.postDataBuffer());
      return json(200, { rev });
    }
    return json(404, {});
  };
  return db;
}

(async () => {
  const server = spawn(process.execPath, [join(__dirname, '..', 'serve.mjs')], { env: { ...process.env, PORT }, stdio: 'pipe' });
  await new Promise((ok) => server.stdout.once('data', ok));
  const browser = await chromium.launch();
  const problems = [];
  const device = async (gh, options = {}) => {
    const context = await browser.newContext({ serviceWorkers: 'block', ...options });
    context.setDefaultTimeout(8000);
    if (gh) await context.route('https://api.github.com/**', gh.handle);
    const page = await context.newPage();
    page.on('pageerror', (e) => problems.push(e.stack));
    await page.addInitScript(() => localStorage.getItem('aurelius.settings') || localStorage.setItem('aurelius.settings', '{"aiAsked":true}'));
    await page.goto(HOME);
    await page.waitForSelector('main h1');
    return page;
  };
  const go = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(80); };
  const write = async (page, title, body) => {
    await go(page, 'notes');
    await page.click('main button:text-is("New note")');
    await page.fill('#note-title', title);
    await page.fill('#note-body', body);
    await page.waitForSelector('.saved:text-is("Saved")');
  };
  const connect = async (page, passphrase = PASS, token = 'good') => {
    await go(page, 'options');
    if (!(await page.isVisible('#sync-repo'))) await page.click('summary:text("Set up sync")');
    await page.fill('#sync-repo', 'me/notes');
    await page.fill('#sync-token', token);
    await page.fill('#sync-pass', passphrase);
    await page.click('button:text-is("Connect")');
  };
  const synced = (page) => page.waitForSelector('.hint:text("Last synced")');
  const sync = async (page) => {
    await go(page, 'options');
    await synced(page);
    await page.evaluate(async () => { const s = await import('./js/sync.js'); await s.syncNow(); await s.syncNow(); if (s.status.error) throw new Error(s.status.error); });
  };
  const bodies = (page) => page.evaluate(async () => (await import('./js/store.js')).all().map((n) => `${n.title}|${n.body}`).sort());
  const open = async (page, title) => { await go(page, 'notes'); await page.click(`main .results .row-link:has-text("${title}")`); await page.waitForSelector('.editor'); };

  const tests = {
    async 'two devices sync, and nothing readable reaches GitHub'() {
      const gh = fakeGitHub();
      const [a, b] = await Promise.all([device(gh), device(gh)]);
      await write(a, 'Garden', 'secret tomatoes');
      await a.setInputFiles('.tools input[type=file]', { name: 'bed.png', mimeType: 'image/png', buffer: pixel });
      await a.waitForFunction(() => /!\[bed\]\(file:/.test(document.getElementById('note-body').value));
      await a.waitForSelector('.saved:text-is("Saved")');
      await connect(a, PASS, 'bad');
      await a.waitForSelector('.form-message:text("didn’t accept the token")');
      await connect(a);
      await synced(a);
      await connect(b, 'not the passphrase');
      await b.waitForSelector('.form-message:text("isn’t right")');
      await connect(b);
      await synced(b);
      assert.match((await bodies(b)).join(), /Garden\|secret tomatoes/);
      await open(b, 'Garden');
      await b.waitForFunction(() => document.querySelector('.prose img')?.naturalWidth === 1);
      for (const [path, sha] of gh.files) assert.doesNotMatch(path + gh.blobs.get(sha).toString('latin1'), /tomatoes|Garden/);
      const quiet = gh.writes;
      await sync(a); await sync(b);
      assert.equal(gh.writes, quiet, 'nothing is uploaded when nothing changed');

      // One side edits: the other follows.
      await open(b, 'Garden');
      await b.click('text="Edit"');
      await b.fill('#note-body', 'beans');
      await b.waitForSelector('.saved:text-is("Saved")');
      await sync(b); await sync(a);
      assert.deepEqual(await bodies(a), ['Garden|beans']);

      // Both edit: both texts are kept, once.
      for (const [page, text] of [[a, 'from a'], [b, 'from b']]) {
        await open(page, 'Garden');
        await page.click('text="Edit"');
        await page.fill('#note-body', text);
        await page.waitForSelector('.saved:text-is("Saved")');
      }
      await sync(a); await sync(b); await sync(a); await sync(b);
      assert.deepEqual(await bodies(a), ['Garden (other version)|from a', 'Garden|from b']);
      assert.deepEqual(await bodies(b), await bodies(a));

      // Deleting for good reaches the other device and stays deleted.
      await a.evaluate(async () => { const s = await import('./js/store.js'); await s.erase(s.all().find((n) => n.title === 'Garden').id); });
      await sync(a); await sync(b); await sync(a);
      assert.deepEqual(await bodies(b), ['Garden (other version)|from a']);
      assert.deepEqual(await bodies(a), await bodies(b));
    },

    async 'text that arrives while a note is open is shown, and typing is kept'() {
      const gh = fakeGitHub();
      const [a, b] = await Promise.all([device(gh), device(gh)]);
      for (const page of [a, b]) { await connect(page); await synced(page); }
      await go(a, 'today');
      await a.fill('#note-body', 'morning');
      await a.waitForSelector('.saved:text-is("Saved")');
      await go(b, 'today');
      await b.click('#note-body');
      const syncHere = (page) => page.evaluate(async () => { const s = await import('./js/sync.js'); await s.syncNow(); await s.syncNow(); });
      await syncHere(a); await syncHere(b);
      assert.equal(await b.inputValue('#note-body'), 'morning');
      await b.fill('#note-body', 'morning\nnoon');
      await syncHere(b); await syncHere(a);
      assert.equal(await a.inputValue('#note-body'), 'morning\nnoon');
      assert.deepEqual(await bodies(a), ['|morning\nnoon']);
      gh.private = false;
      await syncHere(a);
      assert.match(await a.textContent('#toast'), /public/);
    },

    async 'encryption locks the notes, and backups open with the passphrase'() {
      const page = await device(null, { acceptDownloads: true });
      await write(page, 'Diary', 'plain words');
      await page.evaluate(async () => (await import('./js/store.js')).addNotebook('Hidden shelf'));
      await go(page, 'options');
      await page.click('text="Turn on encryption"');
      await page.fill('#secret', PASS);
      await page.fill('#secret-again', PASS);
      await page.click('text="Encrypt notes"');
      await page.waitForSelector('text="Lock now"');
      await write(page, 'Second', 'more words');
      const raw = () => page.evaluate(() => new Promise((ok) => { const r = indexedDB.open('aurelius'); r.onsuccess = async () => {
        const out = [];
        for (const s of r.result.objectStoreNames) out.push(await new Promise((d) => { const q = r.result.transaction(s).objectStore(s).getAll(); q.onsuccess = () => d(q.result.map((x) => JSON.stringify(x, (k, v) => (v instanceof Uint8Array ? new TextDecoder('latin1').decode(v) : v))).join()); }));
        r.result.close(); ok(out.join() + JSON.stringify(localStorage)); }; }));
      assert.doesNotMatch(await raw(), /words|Diary|Second|Hidden/);
      await go(page, 'options');
      const [file] = await Promise.all([page.waitForEvent('download'), page.click('text="Save a backup"')]);
      const saved = readFileSync(await file.path());
      assert.doesNotMatch(saved.toString(), /words|Diary/);
      await page.reload();
      await page.fill('#unlock', 'nope nope nope');
      await page.click('text="Unlock"');
      await page.waitForSelector('.error:text("isn’t right")');
      await page.fill('#unlock', PASS);
      await page.click('text="Unlock"');
      await page.waitForSelector('.settings');
      assert.deepEqual(await bodies(page), ['Diary|plain words', 'Second|more words']);
      assert.match(await page.textContent('#nav'), /Hidden shelf/);

      const other = await device(null);
      await go(other, 'options');
      await other.setInputFiles('#import-file', { name: 'b.json', mimeType: 'application/json', buffer: saved });
      await other.fill('#secret', PASS);
      await other.click('dialog >> text="Open"');
      await other.waitForSelector('#toast:has-text("Imported 2 notes")');

      await go(page, 'options');
      await page.click('.setting:has-text("Encryption") >> text="Turn off"');
      await page.click('dialog >> text="Turn off"');
      await page.waitForSelector('text="Turn on encryption"');
      assert.match(await raw(), /plain words/);
      await page.reload();
      await page.waitForSelector('.settings');
      assert.equal((await bodies(page)).length, 2);
    },

    async 'versions, templates, and notes from before this version'() {
      const page = await device(null);
      // Put the database back in its first form, with a note in it.
      await page.goto(`${HOME}manifest.webmanifest`);
      await page.evaluate(() => new Promise((ok) => { indexedDB.deleteDatabase('aurelius').onsuccess = () => { const r = indexedDB.open('aurelius', 1); r.onupgradeneeded = () => r.result.createObjectStore('notes', { keyPath: 'id' }); r.onsuccess = () => {
        const t = r.result.transaction('notes', 'readwrite'); t.objectStore('notes').put({ id: 'oldnote-1', type: 'note', date: '2026-01-01', title: 'Old', body: 'first draft', notebook: 'Work', created: 1, updated: 1 }); t.oncomplete = () => { r.result.close(); localStorage.setItem('aurelius.notebooks', '["Work","Empty"]'); ok(); }; }; }; }));
      await page.goto(HOME);
      await open(page, 'Old');
      assert.match(await page.textContent('#nav'), /Empty/);
      await page.click('text="Edit"');
      await page.fill('#note-body', 'second draft');
      await page.waitForSelector('.saved:text-is("Saved")');
      await page.click('[aria-label="Earlier versions"]');
      await page.waitForSelector('.sheet .prose:has-text("first draft")');
      await page.click('text="Bring back this version"');
      await page.waitForSelector('.editor .prose:has-text("first draft")');
      await page.click('#toast >> text="Undo"');
      await page.waitForSelector('.editor .prose:has-text("second draft")');

      await go(page, 'notes');
      await page.click('text="From a template"');
      await page.click('.choices >> text="Meeting"');
      await page.waitForSelector('#note-body');
      const body = await page.inputValue('#note-body');
      assert.match(body, /## Next steps/);
      assert.doesNotMatch(body, /\{\{/);
    },

    async 'daily backups go to the chosen folder, and only old automatic ones are removed'() {
      const page = await device(null);
      await write(page, 'Keep', 'this');
      await page.evaluate(async () => {
        const dir = await navigator.storage.getDirectory(); // Stands in for a folder on the computer.
        for (let i = 10; i < 28; i++) await dir.getFileHandle(`aurelius-auto-2020-01-${i}.json`, { create: true });
        for (const name of ['aurelius-2020-01-01.json', 'taxes.txt']) await dir.getFileHandle(name, { create: true });
        window.showDirectoryPicker = async () => dir;
      });
      await go(page, 'options');
      await page.click('text="Choose a folder"');
      await page.waitForSelector('#toast:has-text("Backup saved")');
      const names = await page.evaluate(async () => { const out = []; for await (const n of (await navigator.storage.getDirectory()).keys()) out.push(n); return out.sort(); });
      assert.equal(names.filter((n) => n.startsWith('aurelius-auto-')).length, 14);
      assert.ok(names.includes('taxes.txt') && names.includes('aurelius-2020-01-01.json'));
      const text = await page.evaluate(async (n) => (await (await (await navigator.storage.getDirectory()).getFileHandle(n)).getFile()).text(), names.filter((n) => n.startsWith('aurelius-auto-')).pop());
      assert.equal(JSON.parse(text).notes[0].title, 'Keep');
    },

    async 'the app opens without a connection'() {
      const page = await device(null, { serviceWorkers: 'allow' });
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.waitForFunction(async () => (await (await caches.open('aurelius-app')).keys()).length > 25);
      await page.context().setOffline(true);
      await page.reload();
      await page.waitForSelector('.results');
    },

    async 'a new passphrase makes a new key, and locked templates make locked notes'() {
      const page = await device(null);
      const result = await page.evaluate(async (old) => {
        const s = await import('./js/store.js'), c = await import('./js/crypto.js'), t = await import('./js/templates.js');
        await s.save(s.make('note', { title: 'T', body: 'x', notebook: 'Templates', private: true }));
        await s.encrypt(old);
        const before = JSON.parse(await s.backup()).encrypted.info;
        let refused = false;
        await s.changePassphrase('wrong', 'another long phrase').catch(() => { refused = true; });
        await s.changePassphrase(old, 'another long phrase');
        const after = JSON.parse(await s.backup()).encrypted.info;
        const keys = [await c.unwrapKey(before, old), await c.unwrapKey(after, 'another long phrase')].map(c.toBase64);
        return { refused, changed: keys[0] !== keys[1], locked: t.templates()[0].private };
      }, PASS);
      assert.deepEqual(result, { refused: true, changed: true, locked: true });
      await page.reload();
      await page.fill('#unlock', 'another long phrase');
      await page.click('text="Unlock"');
      await page.waitForSelector('.results .row-link:has-text("T")');
    },

    async 'the app refuses to run inside another page'() {
      const page = await device(null);
      await page.route('**/frame.html', (r) => r.fulfill({ contentType: 'text/html', body: `<iframe src="${HOME}"></iframe>` }));
      await page.goto(`${HOME}frame.html`);
      await page.frameLocator('iframe').locator('h1:text("in its own tab")').waitFor();
    },

    async 'Dropbox: sign in, sync two devices, recover from hiccups, disconnect'() {
      const db = fakeDropbox();
      const phone = async () => {
        const page = await device(null);
        await page.context().route(/^https:\/\/(www\.dropbox|api\.dropboxapi|content\.dropboxapi)\.com\//, db.handle);
        await page.addInitScript(() => { globalThis.AURELIUS_DROPBOX_KEY = 'testkey'; });
        await page.reload();
        return page;
      };
      const signIn = async (page) => {
        await go(page, 'options');
        await page.click('text="Connect Dropbox"');
        await page.waitForSelector('#sync-pass');
        assert.doesNotMatch(page.url(), /code=|state=/);
      };
      const [a, b] = await Promise.all([phone(), phone()]);
      await write(a, 'Garden', 'secret tomatoes');
      await signIn(a);
      await a.reload(); // Leaving at this step must not lose the sign-in.
      await a.fill('#sync-pass', PASS);
      await a.fill('#sync-again', PASS);
      await a.click('text="Start syncing"');
      await synced(a);
      for (const [path, rev] of db.files) assert.doesNotMatch(path + db.blobs.get(rev).toString('latin1'), /tomatoes|Garden/);
      await signIn(b);
      await b.fill('#sync-pass', 'not this one');
      await b.click('text="Get my notes"');
      await b.waitForSelector('.error:text("isn’t right")');
      await b.fill('#sync-pass', PASS);
      await b.click('text="Get my notes"');
      await synced(b);
      assert.deepEqual(await bodies(b), ['Garden|secret tomatoes']);

      for (const [page, text] of [[a, 'from a'], [b, 'from b']]) {
        await open(page, 'Garden');
        await page.click('text="Edit"');
        await page.fill('#note-body', text);
        await page.waitForSelector('.saved:text-is("Saved")');
      }
      db.expire = true;
      await sync(a);
      db.slow = 1;
      await sync(b); await sync(a); await sync(b);
      assert.deepEqual(await bodies(a), ['Garden (other version)|from a', 'Garden|from b']);
      assert.deepEqual(await bodies(b), await bodies(a));

      await go(a, 'options');
      await a.click('text="Turn off on this device"');
      await a.waitForSelector('text="Connect Dropbox"');
      assert.equal(db.revoked, 1);
      assert.equal((await bodies(a)).length, 2, 'notes stay on the device');

      // An answer that was not asked for is refused.
      await a.goto(`${HOME}?code=evil&state=evil`);
      await a.waitForSelector('#toast:has-text("wasn’t started here")');
      assert.doesNotMatch(a.url(), /evil/);
    },

    async 'two tabs agree about encryption'() {
      const one = await device(null);
      await write(one, 'Shared', 'text');
      const two = await one.context().newPage();
      await two.goto(HOME);
      await two.waitForSelector('.results');
      await one.evaluate(async (p) => (await import('./js/store.js')).encrypt(p), PASS);
      await two.waitForSelector('#unlock');
    },
  };

  let failed = 0;
  await Promise.all(Object.entries(tests).map(async ([name, run]) => {
    try { await run(); console.log(`ok - ${name}`); } catch (err) { failed++; console.log(`not ok - ${name}\n${err.stack}`); }
  }));
  if (problems.length) { failed++; console.log(`Errors on the page:\n${problems.join('\n')}`); }
  await browser.close();
  server.kill();
  process.exit(failed ? 1 : 0);
})();
