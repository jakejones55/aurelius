import test from 'node:test';
import assert from 'node:assert/strict';
import { render, extractTags, extractLinks, toggleTask, excerpt, countWords, extractFiles } from '../js/markdown.js';
import { isKey, addDays, stripDays } from '../js/dates.js';
import { pickNotes, canShare, events, systemPrompt } from '../js/ai.js';
import * as crypt from '../js/crypto.js';
import { compare, readRepo } from '../js/sync.js';
import { fill } from '../js/templates.js';
import * as store from '../js/store.js';

test('markdown escapes HTML and refuses unsafe links', () => {
  const html = render('<img src=x onerror=alert(1)> [x](javascript:alert(1)) [[<b>"]] `<i>`');
  assert.doesNotMatch(html, /<img|<b>|<i>|href="javascript/);
  assert.match(render('[a](https://e.com/?q="onclick=1)'), /&quot;onclick/);
});

test('markdown renders the basics', () => {
  assert.equal(render('# Hi'), '<h2>Hi</h2>');
  assert.equal(render('**a** and *b*'), '<p><strong>a</strong> and <em>b</em></p>');
  assert.equal(render('- a\n  - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
  assert.match(render('see https://e.com/a.'), /href="https:\/\/e.com\/a"/);
  assert.match(render('- [x] done'), /class="task done".*data-line="0" checked/);
  assert.equal(render('#tag').includes('data-tag="tag"'), true);
  assert.equal(render('2 * 3 * 4 snake_case_name'), '<p>2 * 3 * 4 snake_case_name</p>');
});

test('unusual list input always finishes', () => {
  for (const s of ['  - a\n- b', '- a\n1. b', '1. a\n  - b\n 2. c', '-  \n- [ ]', '- \n    - x\n  - y']) assert.equal(typeof render(s), 'string');
});

test('tags, links, tasks and previews', () => {
  assert.deepEqual(extractTags('#Work and `#no` (#idea/app) a#b # c'), ['work', 'idea/app']);
  assert.deepEqual(extractLinks('[[A b]] and [[A b]]'), ['A b']);
  assert.equal(toggleTask('x\n- [ ] a', 1), 'x\n- [x] a');
  assert.equal(toggleTask('- [x] a', 0), '- [ ] a');
  assert.equal(excerpt('## Hi\n- [ ] **buy** [[milk]]'), 'Hi buy milk');
  assert.equal(countWords("Don't stop — now"), 3);
});

test('dates', () => {
  assert.equal(isKey('2026-02-30'), false);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-08', 1), '2026-03-09');
  for (const sel of ['2026-12-25', '2026-12-20', '2025-01-01', '2027-02-01']) {
    const days = stripDays(sel, '2026-12-25');
    assert.equal(days.length, 14);
    assert.ok(days.slice(7).includes(sel));
  }
});

test('locked and journal notes are not shared with AI', () => {
  const s = { aiJournal: false };
  assert.equal(canShare({ type: 'note' }, s), true);
  assert.equal(canShare({ type: 'note', private: true }, s), false);
  assert.equal(canShare({ type: 'journal' }, s), false);
  assert.equal(canShare({ type: 'journal' }, { aiJournal: true }), true);
  assert.equal(canShare({ type: 'journal', private: true }, { aiJournal: true }), false);
});

test('the most relevant notes are picked first and the budget holds', () => {
  const n = (title, body, updated) => ({ type: 'note', title, body, date: '2026-01-01', updated });
  const notes = [n('Garden', 'tomatoes', 1), n('Work', 'x'.repeat(500), 9), n('Trip', 'pack bags', 5)];
  assert.equal(pickNotes('what about tomatoes?', notes)[0].title, 'Garden');
  assert.equal(pickNotes('tomatoes', notes, { budget: 100 }).some((x) => x.title === 'Work'), false);
  assert.match(systemPrompt([notes[0]], 'today'), /Garden/);
});

test('streamed replies survive being split anywhere', async () => {
  const bytes = new TextEncoder().encode('event: x\ndata: {"a":"é"}\r\n\r\ndata: [DONE]\n\ndata: {"a":2}');
  const stream = new ReadableStream({ start(c) { for (const b of bytes) c.enqueue(new Uint8Array([b])); c.close(); } });
  const got = [];
  for await (const e of events(stream)) got.push(e.a);
  assert.deepEqual(got, ['é', 2]);
});

test('backups merge by newest edit, and bad entries are skipped', async () => {
  const good = { id: 'abcdefgh', type: 'note', date: '2026-01-01', title: 'T', body: 'one', created: 1, updated: 5 };
  assert.deepEqual(await store.importAll({ notes: [good, { type: 'evil' }, null, { ...good, id: 'x', date: 'nope' }] }), { added: 1, skipped: 3 });
  assert.deepEqual(await store.importAll({ notes: [{ ...good, body: 'old', updated: 4 }] }), { added: 0, skipped: 1 });
  assert.equal(store.get('abcdefgh').body, 'one');
  await assert.rejects(store.importAll({}), /not an Aurelius backup/);
});

test('trashing and restoring a daily note never loses writing', async () => {
  const note = store.daily('2026-01-02');
  note.body = 'first';
  await store.save(note);
  const gone = await store.trash(note);
  const again = store.daily('2026-01-02');
  assert.equal(again.body, '');
  again.body = 'second';
  await store.save(again);
  await store.restore(gone);
  assert.equal(store.daily('2026-01-02').body, 'second\n\nfirst');
});

test('notebooks can be made, renamed, searched and removed without losing notes', async () => {
  const saved = new Map();
  globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  assert.equal(store.addNotebook('  House   jobs '), 'House jobs');
  assert.equal(store.addNotebook('house JOBS'), 'House jobs');
  store.addNotebook('Trips');
  const note = store.make('note', { title: 'Shelves', body: 'cedar', notebook: 'House jobs' });
  await store.save(note);
  assert.deepEqual(store.notebooks(), [['House jobs', 1], ['Trips', 0]]);
  assert.deepEqual(store.search('', { notebook: 'House jobs' }).map((n) => n.title), ['Shelves']);
  assert.equal(store.search('house')[0].id, note.id);
  await assert.rejects(store.renameNotebook('House jobs', 'trips'), /already have/);
  await store.renameNotebook('House jobs', 'Home');
  assert.equal(store.get(note.id).notebook, 'Home');
  assert.equal(store.exportAll().notebooks.includes('Home'), true);
  await store.removeNotebook('Home');
  assert.equal(store.get(note.id).notebook, '');
  assert.equal(store.search('', { type: 'note', notebook: '' }).some((n) => n.id === note.id), true);
  assert.equal(store.clean({ ...note, notebook: { evil: 1 } }).notebook, '');
});

test('images and files kept in notes are shown, and web images are not', () => {
  const id = 'a1b2c3d4-0000';
  assert.equal(render(`![A "cat"](file:${id})`), `<p><img data-file="${id}" alt="A &quot;cat&quot;"></p>`);
  assert.match(render(`[plan.pdf](file:${id})`), /<button type="button" class="file" data-file="a1b2c3d4-0000">plan\.pdf/);
  assert.doesNotMatch(render('![x](https://e.com/x.png) ![y](file:../../x)'), /<img/);
  assert.deepEqual(extractFiles(`![a](file:${id}) \`[b](file:zzzzzzzzz)\``), [id]);
  assert.equal(excerpt(`![Cat](file:${id}) sat`), 'Cat sat');
  assert.equal(countWords(`![Cat](file:${id}) sat`), 1);
});

test('encryption opens only with the right passphrase and in the right place', async () => {
  const { raw, info } = await crypt.wrapKey('correct horse battery');
  await assert.rejects(crypt.unwrapKey(info, 'wrong'), /isn’t right/);
  await assert.rejects(crypt.unwrapKey({ ...info, iterations: 1e12 }, 'x'), /damaged/);
  assert.deepEqual(await crypt.unwrapKey(info, 'correct horse battery'), raw);
  const key = await crypt.useKey(raw);
  const box = await crypt.seal(key, await crypt.zip(crypt.toBytes('héllo')), 'a');
  assert.equal(crypt.toText(await crypt.unzip(await crypt.unseal(key, box, 'a'))), 'héllo');
  await assert.rejects(crypt.unseal(key, box, 'b'));
  const { info: again } = await crypt.wrapKey('a new passphrase', raw);
  assert.deepEqual(await crypt.unwrapKey(again, 'a new passphrase'), raw);
});

test('sync decides who changed a note, and distrusts out-of-date replies', () => {
  const at = (rev) => ({ rev });
  assert.equal(compare(undefined, at(1)), 'theirs');
  assert.equal(compare(at(5), at(5), 1), 'same');
  assert.equal(compare(at(5), at(9), 5), 'theirs');
  assert.equal(compare(at(9), at(5), 5), 'mine');
  assert.equal(compare(at(9), at(8), 5), 'both');
  assert.equal(compare(at(9), at(5), 9), 'stale');
  assert.equal(compare(at(9), at(8), undefined), 'both');
});

test('records from other devices are checked, and trashed daily notes keep their own id', () => {
  const daily = { id: 'abcdefgh-1', type: 'daily', date: '2026-01-02', title: '', body: 'x', created: 1, updated: 1, deleted: 7, rev: 3 };
  assert.equal(store.cleanRecord(daily).id, 'abcdefgh-1');
  assert.equal(store.cleanRecord(daily).deleted, 7);
  assert.equal(store.cleanRecord({ ...daily, id: '../evil' }), null);
  assert.equal(store.cleanRecord({ ...daily, rev: 'x' }), null);
  assert.deepEqual(store.cleanRecord({ id: 'abcdefgh', gone: true, rev: 4, body: 'x' }), { id: 'abcdefgh', gone: true, rev: 4 });
});

test('imported notes cannot use reserved ids', () => {
  const note = { type: 'note', date: '2026-01-02', title: '', body: 'x', created: 1, updated: 1 };
  assert.notEqual(store.clean({ ...note, id: '__proto__' }).id, '__proto__');
  assert.doesNotMatch(store.clean({ ...note, id: 'daily-2026-01-02' }).id, /^daily/);
  assert.equal(store.cleanRecord({ ...note, id: '__proto__', rev: 1 }), null);
});

test('files survive being packed, and repository names are read', () => {
  const file = { id: 'abcdefgh', name: 'é.png', type: 'image/png', at: 5, data: new Uint8Array([1, 2, 3]) };
  assert.deepEqual(store.unpackFile(store.packFile(file)), file);
  assert.equal(readRepo('https://github.com/me/my-notes.git'), 'me/my-notes');
  assert.equal(readRepo('me/notes'), 'me/notes');
  assert.equal(readRepo('me/notes/../../user'), '');
});

test('templates fill in the date and time', () => {
  assert.doesNotMatch(fill('{{date}} {{time}} {{date}}'), /\{\{/);
});
