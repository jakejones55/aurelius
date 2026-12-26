import { h, icon, iconButton, toast, confirmDialog, askText, askSecret } from './ui.js';
import { toKey, isKey, addDays, longDate, fullDate, shortDate, monthYear, weekdayShort, clock, fromKey, stripDays } from './dates.js';
import { excerpt, countWords, extractTags } from './markdown.js';
import { settings, update, applyTheme } from './settings.js';
import { editor, flush, isEditing } from './editor.js';
import { openAsk, closeAsk, leaveNote } from './ask.js';
import { PROMPTS } from './prompts.js';
import { historyDialog, templateDialog, unlockPage, safetySettings, syncSettings } from './panels.js';
import { download } from './files.js';
import * as backup from './backup.js';
import * as sync from './sync.js';
import { takeAnswer } from './dropbox.js';
import * as store from './store.js';
import * as ai from './ai.js';

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const preview = globalThis.AURELIUS_PREVIEW || null;
let open = null; // { note, setBody, refresh } while a note is on screen
let shownDay = toKey();
let place = {}; // the notebook or tag last looked at, so the side list and new notes match it
let fresh = null; // id of a note that was just created, so it opens ready to type

/* Navigation */

const go = (route) => {
  if (location.hash === `#${route}`) show();
  else location.hash = route;
};
const routeFor = (n) => (n.type === 'daily' ? (n.date === toKey() ? 'today' : `day-${n.date}`) : `note-${n.id}`);
const openNote = (n) => go(routeFor(n));
const nameOf = (n) => n.title.trim() || (n.type === 'note' ? excerpt(n.body, 50) || 'Untitled' : longDate(n.date));

async function create(type, fields = {}) {
  await flush();
  const note = store.make(type, fields);
  await store.save(note);
  fresh = note.id;
  openNote(note);
}

function followWiki(title) {
  if (isKey(title)) return go(`day-${title}`);
  const found = store.byTitle(title);
  return found ? openNote(found) : create('note', { title });
}
const bookRoute = (name) => (name ? `notebook-${encodeURIComponent(name)}` : 'unfiled');
const openTag = (tag) => go(`tag-${encodeURIComponent(tag)}`);
const askHooks = { openNote, onWiki: followWiki, goSettings: () => go('options') };

async function show({ keepPlace = false } = {}) {
  const y = scrollY;
  await flush();
  leaveNote();
  dropEmpty();
  open = null;
  const route = location.hash.slice(1) || 'notes';
  let page;
  if (/^(today|day-|journal)/.test(route)) place = {};
  if (route === 'today') page = dayPage(toKey());
  else if (route.startsWith('day-') && isKey(route.slice(4))) page = dayPage(route.slice(4));
  else if (route.startsWith('note-') && store.get(route.slice(5)) && !store.get(route.slice(5)).deleted) page = notePage(store.get(route.slice(5)));
  else if (route.startsWith('tag-')) page = notesPage({ tag: safeDecode(route.slice(4)) });
  else if (route.startsWith('notebook-') && store.findNotebook(safeDecode(route.slice(9)))) page = notesPage({ notebook: store.findNotebook(safeDecode(route.slice(9))) });
  else if (route === 'unfiled') page = notesPage({ notebook: '' });
  else if (route === 'notes') page = notesPage();
  else if (route === 'journal') page = journalPage();
  else if (route === 'options') page = settingsPage();
  else if (route === 'trash') page = trashPage();
  else page = missingPage();
  main.replaceChildren(page);
  scrollTo(0, keepPlace ? y : 0);
  document.title = `${page.dataset.title || 'Aurelius'} – Aurelius`;
  drawNav(route);
}

const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** A new note that was left without any writing in it is not kept. */
function dropEmpty() {
  const n = open?.note;
  if (n && n.type !== 'daily' && store.get(n.id) && !n.title.trim() && !n.body.trim()) store.erase(n.id).catch(() => {});
}

function drawNav(route) {
  const current = route === 'today' || route.startsWith('day-') ? 'today'
    : route === 'journal' || open?.note.type === 'journal' ? 'journal'
      : route === 'options' || route === 'trash' ? route : 'notes';
  const link = (id, label) => h('a', { href: `#${id}`, 'aria-current': current === id ? 'page' : null }, icon(id === 'options' ? 'settings' : id), h('span', label));
  const inside = open?.note.type === 'note' ? open.note.notebook : route.startsWith('notebook-') ? place.notebook : null;
  const books = store.notebooks();
  const tags = store.allTags().slice(0, 8);
  nav.replaceChildren(...[
    h('a.brand', { href: '#notes' }, 'Aurelius'),
    h('button.capture', { type: 'button', onclick: () => capture() }, icon('plus'), h('span', 'Write or find'), h('kbd', /Mac|iP/.test(navigator.platform) ? '⌘K' : 'Ctrl K')),
    link('notes', 'Notes'), link('today', 'Today'), link('journal', 'Journal'),
    h('div.nav-group',
      h('div.nav-title', h('h2', 'Notebooks'), iconButton('plus', 'New notebook', newNotebook)),
      books.map(([name, n]) => dropTarget(h('a', { href: `#${bookRoute(name)}`, 'aria-current': name === inside ? 'true' : null }, cover(name), h('span.name', name), h('span.count', String(n))), name))),
    tags.length ? h('div.nav-group', h('div.nav-title', h('h2', 'Tags')), tags.map(([t, n]) => h('a', { href: `#tag-${encodeURIComponent(t)}` }, h('span.name', `#${t}`), h('span.count', String(n))))) : null,
    h('div.nav-foot',
      settings().ai && h('button.nav-ask', { type: 'button', onclick: ask }, icon('ask'), h('span', 'Ask')),
      link('trash', 'Trash'), link('options', 'Settings')),
  ].filter(Boolean));
}

const ask = () => openAsk(open && { ...open }, askHooks);

/* Shared pieces */

function mobileTop(...actions) {
  return h('div.top',
    h('div.top-actions',
      actions,
      settings().ai && h('button.ask-button', { type: 'button', onclick: ask }, icon('ask'), 'Ask'),
      h('a.icon-button.only-small', { href: '#options', 'aria-label': 'Settings', title: 'Settings' }, icon('settings'))));
}

function row(n, { where = true } = {}) {
  const when = n.type === 'note' ? shortDate(n.updated) : shortDate(n.date);
  const link = h('a.row-link', { href: `#${routeFor(n)}` },
    h('span.row-title', nameOf(n), n.pinned && icon('pin'), n.private && settings().ai && icon('lock')),
    h('span.row-text', excerpt(n.body) || 'Nothing written yet'),
    h('span.row-date', when),
    where && n.notebook && h('span.row-book', cover(n.notebook), n.notebook));
  if (n.type === 'note') link.addEventListener('dragstart', (e) => e.dataTransfer.setData('application/x-aurelius-note', n.id));
  return h('li', link);
}
const rows = (list, options) => h('ul.rows', list.map((n) => row(n, options)));

/* Notebooks */

/** A small notebook cover. Colors go round in the order notebooks were made. */
function cover(name) {
  const color = name ? Math.max(0, store.notebookIndex(name)) % 5 : 'none';
  return h(`span.cover.cover-${color}`, { 'aria-hidden': 'true' });
}

async function newNotebook() {
  const name = await askText({ title: 'New notebook', label: 'Name', action: 'Create notebook' });
  if (name) go(bookRoute(store.addNotebook(name)));
}

/** Lets a note be dragged onto a notebook on a computer. Phones use Select or the picker on the note. */
function dropTarget(el, name) {
  const holds = (e) => e.dataTransfer.types.includes('application/x-aurelius-note');
  el.addEventListener('dragover', (e) => { if (holds(e)) { e.preventDefault(); el.classList.add('over'); } });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('over');
    const note = store.get(e.dataTransfer.getData('application/x-aurelius-note'));
    if (note) moveNotes([note], name);
  });
  return el;
}

async function moveNotes(list, name) {
  await flush();
  const before = list.map((n) => [n, n.notebook || '']);
  for (const n of list) await store.move(n, name);
  await show();
  toast(`Moved ${list.length === 1 ? `“${nameOf(list[0])}”` : `${list.length} notes`} to ${name || 'no notebook'}`, {
    label: 'Undo',
    run: async () => { for (const [n, old] of before) await store.move(n, old); show(); },
  });
}

/** A menu of notebooks that can also make a new one. */
function bookPicker({ id, value, first, onpick }) {
  const select = h('select', { id, 'aria-label': 'Notebook', onchange: async () => {
    let name = select.value;
    if (name === '+') {
      name = await askText({ title: 'New notebook', label: 'Name', action: 'Create notebook' });
      if (!name) { select.value = value === undefined ? '?' : `=${value}`; return; }
      name = `=${store.addNotebook(name)}`;
    }
    onpick(name.slice(1));
  } },
    first && h('option', { value: '?', disabled: true, selected: true }, first),
    h('option', { value: '=', selected: value === '' }, 'No notebook'),
    store.notebooks().map(([name]) => h('option', { value: `=${name}`, selected: name === value }, name)),
    h('option', { value: '+' }, 'New notebook…'));
  return select;
}

function noteActions(note, refresh) {
  const toggle = (field, name, on, off) => {
    const b = iconButton(name, note[field] ? on : off, async () => {
      note[field] = !note[field];
      b.setAttribute('aria-pressed', String(note[field]));
      b.setAttribute('aria-label', note[field] ? on : off);
      b.title = note[field] ? on : off;
      await store.save(note, { touch: false });
      toast(note[field] ? on : off);
    }, { 'aria-pressed': String(note[field]) });
    return b;
  };
  return [
    store.isPersistent() && iconButton('history', 'Earlier versions', async () => { await flush(); historyDialog(note, (v) => bringBack(note, v)); }),
    note.type === 'note' && toggle('pinned', 'pin', 'Pinned', 'Not pinned'),
    settings().ai && toggle('private', 'lock', 'Kept from AI', 'AI can read this when you ask'),
    iconButton('trash', 'Move to trash', async () => {
      await flush();
      if (!note.body.trim() && !note.title.trim()) { refresh(); return; }
      const gone = await store.trash(note);
      open = null;
      refresh();
      toast('Moved to trash', { label: 'Undo', run: async () => openNote(await store.restore(gone)) });
    }),
  ];
}

function bringBack(note, version) {
  if (open?.note !== note) return;
  const { title, body } = note;
  const { setBody } = open;
  setBody(version.body, version.title);
  toast('Brought back', { label: 'Undo', run: () => setBody(body, title) });
}

function mentionsOf(note) {
  const list = store.mentions(note);
  return list.length ? h('section.related', h('h2', 'Mentioned in'), rows(list)) : null;
}

/* Today and past days */

/** Fourteen days as soil: each layer is one kind of writing, and its depth is how much was written. */
function strata(selected) {
  const today = toKey();
  const days = stripDays(selected, today);
  const totals = Object.fromEntries(days.map((d) => [d, { daily: 0, note: 0, journal: 0 }]));
  for (const n of store.all()) if (totals[n.date]) totals[n.date][n.type] += countWords(n.body);
  const sum = (t) => t.daily + t.note + t.journal;
  const most = Math.max(200, ...Object.values(totals).map(sum));
  return h('nav.strata', { 'aria-label': 'Recent days' }, days.map((d) => {
    const t = totals[d];
    const words = sum(t);
    const height = words ? Math.max(9, Math.sqrt(words / most) * 100) : 0;
    return h('a', {
      href: `#${d === today ? 'today' : `day-${d}`}`,
      'aria-current': d === selected ? 'date' : null,
      'aria-label': `${fullDate(d)}, ${words ? `${words} words` : 'nothing written'}`,
      title: words ? `${words} words` : 'Nothing written',
    },
      h('span.day', weekdayShort(d)), h('span.num', String(fromKey(d).getDate())),
      h('span.ground', h('span.layers', { style: `height:${height}%` },
        ['note', 'daily', 'journal'].map((k) => t[k] > 0 && h(`span.${k}`, { style: `flex-grow:${t[k]}` })))));
  }));
}

function dayPage(date) {
  const today = toKey();
  shownDay = today;
  const note = store.daily(date);
  const strip = h('div', strata(date));
  const ed = editor(note, {
    placeholder: date === today ? 'What’s on your mind today?' : 'Write about this day',
    onWiki: followWiki, onTag: openTag,
    onSaved: () => strip.replaceChildren(strata(date)),
  });
  open = { note, setBody: ed.setBody, refresh: ed.refresh };
  const others = store.all().filter((n) => n.type !== 'daily' && n.date === date).sort((a, b) => a.created - b.created);
  const picker = h('input', { type: 'date', id: 'day-picker', value: date, 'aria-label': 'Go to a date', onchange: (e) => isKey(e.target.value) && go(e.target.value === today ? 'today' : `day-${e.target.value}`) });
  return h('div.page', { 'data-title': date === today ? 'Today' : longDate(date) },
    mobileTop(noteActions(note, show)),
    !settings().aiAsked && welcome(),
    h('header.day-head', h('h1', longDate(date)),
      h('div.day-nav',
        iconButton('left', 'Previous day', () => go(`day-${addDays(date, -1)}`)),
        picker,
        iconButton('right', 'Next day', () => go(addDays(date, 1) === today ? 'today' : `day-${addDays(date, 1)}`)),
        date !== today && h('a.button', { href: '#today' }, 'Today'))),
    strip,
    ed.el,
    others.length ? h('section.related', h('h2', 'Also from this day'), rows(others)) : null,
    mentionsOf(note));
}

function welcome() {
  const choose = (on) => { update({ aiAsked: true, ai: on }); if (on) go('options'); else show(); };
  return h('section.welcome',
    h('h2', 'Do you want AI in your notes?'),
    h('p', 'Aurelius is complete without it. With it on, you can ask questions about your notes, and only when you ask is anything sent. You can change this at any time in Settings.'),
    h('div.row',
      h('button.primary', { type: 'button', onclick: () => choose(false) }, 'Keep AI off'),
      h('button', { type: 'button', onclick: () => choose(true) }, 'Connect AI')));
}

/* One note or journal entry */

function notePage(note) {
  const ed = editor(note, {
    title: note.type === 'journal' ? longDate(note.date) : 'Untitled',
    placeholder: note.type === 'journal' ? 'Write freely. This is only for you.' : 'Start writing. Use #tags and [[note titles]] to connect things.',
    focus: fresh === note.id,
    onWiki: followWiki, onTag: openTag,
  });
  fresh = null;
  open = { note, setBody: ed.setBody, refresh: ed.refresh };
  const isNote = note.type === 'note';
  if (isNote && place.notebook !== undefined && place.notebook !== (note.notebook || '')) place = {};
  const backTo = !isNote ? 'journal' : place.notebook !== undefined ? bookRoute(place.notebook) : place.tag ? `tag-${encodeURIComponent(place.tag)}` : 'notes';
  const backName = !isNote ? 'Journal' : place.notebook !== undefined ? place.notebook || 'No notebook' : place.tag ? `#${place.tag}` : 'Notes';
  const page = h('div.page', { 'data-title': nameOf(note) },
    h('a.back', { href: `#${backTo}` }, icon('left'), h('span', backName)),
    mobileTop(noteActions(note, () => go(backTo))),
    isNote
      ? h('div.filed', cover(note.notebook || ''), bookPicker({ id: 'note-notebook', value: note.notebook || '', onpick: (name) => moveNotes([note], name) }), h('span', `Created ${shortDate(note.date)}`))
      : h('p.meta', `${fullDate(note.date)}, ${clock(note.created)}`),
    ed.el, mentionsOf(note));
  if (!isNote) return page;

  // On wide screens the notes around this one stay in view.
  const near = store.search('', { type: 'note', ...place, sort: settings().sort });
  const side = h('aside.beside', { 'aria-label': backName },
    h('header', h('h2', backName), iconButton('plus', 'New note', () => createHere())),
    rows(near, { where: place.notebook === undefined }));
  for (const a of side.querySelectorAll('.row-link')) if (a.hash === `#note-${note.id}`) a.setAttribute('aria-current', 'page');
  return h('div.split', { 'data-title': nameOf(note) }, side, page);
}

const createHere = (fields = {}) => create('note', {
  ...(place.notebook ? { notebook: place.notebook } : {}),
  ...(place.tag ? { body: `\n\n#${place.tag}` } : {}),
  ...fields,
});

/* Lists */

function notesPage(at = {}) {
  place = at;
  const { notebook } = at;
  const everything = notebook === undefined && !at.tag;
  const heading = at.tag ? `#${at.tag}` : notebook === undefined ? 'Notes' : notebook || 'No notebook';
  const scope = store.search('', { type: at.tag ? undefined : 'note', notebook, tag: at.tag });
  let tag = at.tag;
  let picked = null; // a Set of ids while selecting

  const results = h('div.results');
  const input = h('input.search', { type: 'search', id: 'search', placeholder: everything ? 'Search everything' : `Search in ${heading}`, 'aria-label': 'Search', autocomplete: 'off', oninput: () => draw() });

  const chips = everything || notebook !== undefined
    ? h('div.chips', { role: 'group', 'aria-label': 'Filter by tag' }, store.allTags(scope).slice(0, 12).map(([t]) =>
        h('button', { type: 'button', 'aria-pressed': 'false', onclick: (e) => {
          tag = tag === t ? undefined : t;
          for (const b of chips.children) b.setAttribute('aria-pressed', String(b === e.currentTarget && tag === t));
          draw();
        } }, `#${t}`)))
    : null;

  const sort = h('select', { id: 'sort', 'aria-label': 'Sort by', onchange: () => { update({ sort: sort.value }); draw(); } },
    [['edited', 'Last edited'], ['created', 'Newest'], ['title', 'A to Z']].map(([v, l]) => h('option', { value: v, selected: v === settings().sort }, l)));
  const viewButton = () => {
    const cards = settings().view === 'cards';
    return iconButton(cards ? 'list' : 'cards', cards ? 'Show as list' : 'Show as cards', () => {
      update({ view: cards ? 'list' : 'cards' });
      const next = viewButton();
      tools.querySelector('.view').replaceChildren(next);
      next.focus();
      draw();
    });
  };
  const select = h('button.quiet', { type: 'button', onclick: () => { picked = picked ? null : new Set(); draw(); } }, 'Select');
  const tools = h('div.list-tools', sort, h('span.view', viewButton()), select);
  const bar = h('div.select-bar', { role: 'toolbar', 'aria-label': 'Selected notes' });

  const chosen = () => [...picked].map((id) => store.get(id)).filter(Boolean);
  function drawBar() {
    bar.hidden = !picked;
    select.textContent = picked ? 'Cancel' : 'Select';
    if (!picked) return;
    const none = !picked.size;
    const mover = bookPicker({ id: 'move-to', first: 'Move to…', onpick: (name) => moveNotes(chosen(), name) });
    mover.disabled = none;
    const pinned = !none && chosen().every((n) => n.pinned);
    bar.replaceChildren(
      h('span', { role: 'status' }, `${picked.size} selected`), mover,
      h('button', { type: 'button', disabled: none, onclick: async () => {
        for (const n of chosen()) { n.pinned = !pinned; await store.save(n, { touch: false }); }
        show();
      } }, pinned ? 'Unpin' : 'Pin'),
      h('button', { type: 'button', disabled: none, onclick: async () => {
        const gone = [];
        for (const n of chosen()) gone.push(await store.trash(n));
        await show();
        toast(`Moved ${gone.length} ${gone.length === 1 ? 'note' : 'notes'} to trash`, { label: 'Undo', run: async () => { for (const n of gone) await store.restore(n); show(); } });
      } }, 'Trash'));
  }

  const pickRow = (n) => h('li', h('label.row-link.pick',
    h('input', { type: 'checkbox', checked: picked.has(n.id), onchange: (e) => { if (e.target.checked) picked.add(n.id); else picked.delete(n.id); drawBar(); } }),
    h('span', h('span.row-title', nameOf(n)), n.notebook && notebook === undefined && h('span.row-book', cover(n.notebook), n.notebook))));

  function draw() {
    const q = input.value.trim();
    const list = store.search(q, { tag, notebook, type: at.tag || (q && everything) ? undefined : 'note', sort: settings().sort });
    drawBar();
    results.classList.toggle('as-cards', settings().view === 'cards' && !picked);
    tools.hidden = !scope.length;
    if (picked) {
      results.replaceChildren(h('ul.rows', list.filter((n) => n.type === 'note').map(pickRow)));
      return;
    }
    if (list.length) {
      const options = { where: notebook === undefined };
      const pins = q ? [] : list.filter((n) => n.pinned);
      const rest = q ? list : list.filter((n) => !n.pinned);
      results.replaceChildren(...[
        pins.length && h('section', h('h2', 'Pinned'), rows(pins, options)),
        rest.length && h('section', pins.length ? h('h2', 'Everything else') : null, rows(rest, options)),
      ].filter(Boolean));
      return;
    }
    results.replaceChildren(h('div.empty',
      h('p', q ? `Nothing matches “${q}”.` : everything ? 'Notes are for anything that outlives a single day: ideas, lists, plans, reference.' : 'No notes here yet.'),
      h('button.primary', { type: 'button', onclick: () => createHere(q ? { title: q } : {}) }, q ? `Create “${q}”` : 'Write the first one')));
  }
  draw();

  const books = store.notebooks();
  const loose = store.search('', { type: 'note', notebook: '' }).length;
  const shelf = everything && h('section.shelf',
    h('h2', 'Notebooks'),
    h('div.books',
      books.map(([name, n]) => dropTarget(h('a.book', { href: `#${bookRoute(name)}` }, cover(name), h('span.name', name), h('span.count', `${n} ${n === 1 ? 'note' : 'notes'}`)), name)),
      loose > 0 && books.length > 0 && h('a.book', { href: '#unfiled' }, cover(''), h('span.name', 'No notebook'), h('span.count', `${loose} ${loose === 1 ? 'note' : 'notes'}`)),
      h('button.book.new-book', { type: 'button', onclick: newNotebook }, icon('plus'), h('span.name', 'New notebook'))));

  const manage = notebook && [
    h('button.quiet', { type: 'button', onclick: async () => {
      const name = await askText({ title: 'Rename notebook', label: 'Name', value: notebook, action: 'Rename' });
      if (!name || name === notebook) return;
      try { go(bookRoute(await store.renameNotebook(notebook, name))); } catch (err) { toast(err.message); }
    } }, 'Rename'),
    h('button.quiet', { type: 'button', onclick: async () => {
      const inside = await store.removeNotebook(notebook);
      go('notes');
      toast(inside.length ? 'Notebook removed. Its notes are still in Notes.' : 'Notebook removed', { label: 'Undo', run: async () => {
        store.addNotebook(notebook);
        for (const n of inside) await store.move(n, notebook);
        go(bookRoute(notebook));
      } });
    } }, 'Remove notebook'),
  ];

  return h('div.page.wide', { 'data-title': heading },
    !everything && h('a.back', { href: '#notes' }, icon('left'), 'Notes'),
    mobileTop(),
    !settings().aiAsked && everything && welcome(),
    h('header.list-head', h('h1', heading),
      h('div.row',
        h('button.quiet', { type: 'button', onclick: () => templateDialog((fields) => createHere(place.tag ? { ...fields, body: `${fields.body}\n\n#${place.tag}` } : fields)) }, 'From a template'),
        h('button.primary', { type: 'button', onclick: () => createHere() }, 'New note'))),
    everything && backupNote(),
    manage && h('div.row.manage', manage),
    input, shelf, chips?.children.length ? chips : null, tools, bar, results);
}

/** A quiet line above the notes when they haven't been backed up for a while. */
function backupNote() {
  const box = h('div.reminder', { hidden: true });
  if (preview) return box;
  backup.reminder({ synced: sync.status.on && !sync.status.error }).then((r) => {
    if (!r) return;
    const act = async () => {
      try {
        if (r.kind === 'file') await backup.saveBackup();
        else if (!(await backup.allowFolder())) return;
        box.hidden = true;
        toast('Backup saved');
      } catch { toast('The backup couldn’t be saved.'); }
    };
    box.replaceChildren(h('p', r.text), h('div.row',
      h('button', { type: 'button', onclick: act }, r.kind === 'file' ? 'Save a backup' : 'Allow'),
      h('button.quiet', { type: 'button', onclick: () => { update({ backupSnooze: Date.now() + 7 * 864e5 }); box.hidden = true; } }, 'Not now')));
    box.hidden = false;
  });
  return box;
}

function journalPage() {
  let i = Math.floor(fromKey(toKey()).getTime() / 864e5) % PROMPTS.length;
  const prompt = h('p.prompt', PROMPTS[i]);
  const entries = store.all().filter((n) => n.type === 'journal').sort((a, b) => b.date.localeCompare(a.date) || b.created - a.created);
  const months = new Map();
  for (const n of entries) {
    const m = monthYear(n.date);
    months.set(m, [...(months.get(m) || []), n]);
  }
  return h('div.page', { 'data-title': 'Journal' },
    mobileTop(),
    h('header.list-head', h('h1', 'Journal'), h('button.primary', { type: 'button', onclick: () => create('journal') }, 'New entry')),
    h('section.prompt-box', prompt,
      h('div.row',
        h('button', { type: 'button', onclick: () => create('journal', { body: `> ${PROMPTS[i]}\n\n` }) }, 'Write about this'),
        h('button.quiet', { type: 'button', onclick: () => { i = (i + 1) % PROMPTS.length; prompt.textContent = PROMPTS[i]; } }, 'Another question'))),
    [...months].map(([m, list]) => h('section.month', h('h2', m), rows(list))));
}

function trashPage() {
  const list = store.trashed();
  return h('div.page', { 'data-title': 'Trash' },
    mobileTop(),
    h('h1', 'Trash'),
    h('p.meta', list.length ? 'Notes here are deleted for good after 30 days.' : 'The trash is empty.'),
    h('ul.rows.trash', list.map((n) => h('li',
      h('div', h('span.row-title', nameOf(n)), h('span.row-text', excerpt(n.body))),
      h('div.row',
        h('button', { type: 'button', onclick: async () => { await store.restore(n); show(); toast('Restored'); } }, 'Restore'),
        h('button.quiet', { type: 'button', onclick: async () => {
          if (await confirmDialog({ title: 'Delete for good?', text: `“${nameOf(n)}” can’t be brought back.`, action: 'Delete for good' })) { await store.erase(n.id); show(); }
        } }, 'Delete for good'))))));
}

const missingPage = () => h('div.page', { 'data-title': 'Not found' }, mobileTop(), h('h1', 'That note isn’t here'), h('p', 'It may be in the trash, or on another device.'), h('a.button', { href: '#notes' }, 'See all notes'));

/* Settings */

const asMarkdown = () => store.all()
  .sort((a, b) => a.date.localeCompare(b.date))
  .map((n) => `# ${nameOf(n)}\n\n${n.type === 'note' ? 'Note' : n.type === 'daily' ? 'Daily note' : 'Journal'}, ${n.date}\n\n${n.body.trim()}\n`)
  .join('\n---\n\n');

async function importFiles(files) {
  let added = 0, skipped = 0;
  try {
    for (const file of files) {
      const text = await file.text();
      if (/\.json$/i.test(file.name)) {
        let data;
        try { data = JSON.parse(text); } catch { throw new Error(`${file.name} is damaged and can’t be read.`); }
        if (data?.encrypted) {
          const passphrase = await askSecret({ title: 'Open this backup', text: 'It is encrypted with the passphrase you had when it was saved.', action: 'Open' });
          if (!passphrase) continue;
          data = await store.openBackup(data.encrypted, passphrase);
        }
        const r = await store.importAll(data);
        added += r.added; skipped += r.skipped;
      } else {
        await store.save(store.make('note', { title: file.name.replace(/\.[^.]+$/, ''), body: text }));
        added++;
      }
    }
    toast(`Imported ${added} ${added === 1 ? 'note' : 'notes'}${skipped ? `, ${skipped} already up to date` : ''}`);
  } catch (err) {
    toast(err.message);
  }
  drawNav('options');
}

function radio(name, value, current, label, onchange) {
  return h('label.choice', h('input', { type: 'radio', name, value, checked: value === current, onchange: () => onchange(value) }), h('span', label));
}

function aiSettings(redraw) {
  const s = settings();
  const set = (changes) => { update(changes); redraw(); };
  const p = ai.provider();
  const message = h('p.form-message', { role: 'status' });
  const picker = h('select', { id: 'ai-model', onchange: (e) => { update({ models: { ...settings().models, [s.provider]: e.target.value } }); message.textContent = 'Ready. Look for the Ask button.'; } });
  const fill = (models) => {
    const chosen = ai.model();
    picker.replaceChildren(...models.map((m) => h('option', { value: m.id, selected: m.id === chosen }, m.name)));
  };
  const modelField = h('div.field', { hidden: !ai.model() }, h('label', { for: 'ai-model' }, 'Model'), picker);
  if (ai.model()) fill([{ id: ai.model(), name: ai.model() }]);

  const connect = h('button.primary', { type: 'submit' }, ai.model() ? 'Check connection' : 'Connect');
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const secret = form.querySelector('#ai-key').value.trim();
    const url = form.querySelector('#ai-url')?.value.trim();
    if (url && !/^https?:\/\/[^\s]+$/.test(url)) { message.textContent = 'The address should start with http:// or https://'; return; }
    update({ keys: { ...settings().keys, [s.provider]: secret }, ...(url ? { localUrl: url } : {}) });
    if (p.needsKey && !secret) { message.textContent = 'Paste an API key first.'; return; }
    connect.disabled = true;
    message.textContent = 'Connecting…';
    try {
      const models = await ai.listModels();
      if (!models.some((m) => m.id === ai.model())) {
        const pick = models.find((m) => /sonnet/i.test(m.id)) || models[0];
        update({ models: { ...settings().models, [s.provider]: pick.id } });
      }
      fill(models);
      modelField.hidden = false;
      message.textContent = 'Connected. Look for the Ask button.';
    } catch (err) {
      message.textContent = err.message;
    } finally {
      connect.disabled = false;
    }
  } },
    s.provider === 'local' && h('div.field', h('label', { for: 'ai-url' }, 'Server address'), h('input', { id: 'ai-url', type: 'url', value: s.localUrl }),
      h('p.hint', 'Works with Ollama, LM Studio and other servers that follow the OpenAI format.')),
    h('div.field', h('label', { for: 'ai-key' }, p.needsKey ? 'API key' : 'API key, if your server needs one'),
      h('input', { id: 'ai-key', type: 'password', value: s.keys[s.provider] || '', autocomplete: 'off', spellcheck: false }),
      p.needsKey && h('p.hint', 'The key is stored unencrypted in this browser and is sent only to ', p.company, `. ${p.company} bills you for what you use. `, h('a', { href: p.keyUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Get a key'))),
    modelField,
    h('div.row', connect, s.keys[s.provider] && h('button.quiet', { type: 'button', onclick: () => {
      const keys = { ...settings().keys }, models = { ...settings().models };
      delete keys[s.provider]; delete models[s.provider];
      set({ keys, models });
    } }, 'Remove key')),
    message);

  return h('section.setting',
    h('h2', 'AI'),
    h('label.switch', h('input', { type: 'checkbox', role: 'switch', id: 'ai-on', checked: s.ai, onchange: (e) => { set({ ai: e.target.checked, aiAsked: true }); document.getElementById('ai-on')?.focus(); } }), h('span', 'Use AI in Aurelius')),
    h('p.hint', s.ai ? 'Notes are sent only when you ask something. Lock a note to keep it out entirely.' : sync.status.on ? 'AI is off. Your notes go only to your own storage, encrypted.' : 'AI is off. Nothing you write leaves this device.'),
    s.ai && preview && h('p.notice', 'This is a preview, so AI can’t connect here. Please don’t enter a key. It works in the full app.'),
    s.ai && !preview && h('fieldset', h('legend', 'Provider'),
      Object.entries(ai.PROVIDERS).map(([id, x]) => radio('provider', id, s.provider, id === 'local' ? x.name : `${x.name} (${x.company})`, (provider) => set({ provider })))),
    s.ai && !preview && form,
    s.ai && h('label.switch', h('input', { type: 'checkbox', role: 'switch', checked: s.aiJournal, onchange: (e) => update({ aiJournal: e.target.checked }) }), h('span', 'Let AI read journal entries')));
}

function settingsPage() {
  const aiBox = h('div');
  const drawAi = () => { aiBox.replaceChildren(aiSettings(drawAi)); if (!settings().ai) closeAsk(); drawNav('options'); };
  aiBox.append(aiSettings(drawAi));
  const file = h('input', { type: 'file', id: 'import-file', multiple: true, accept: '.json,.md,.markdown,.txt', hidden: true, onchange: (e) => { importFiles([...e.target.files]); e.target.value = ''; } });
  const count = store.all().filter((n) => n.body.trim() || n.title.trim()).length;
  return h('div.page.settings', { 'data-title': 'Settings' },
    h('h1', 'Settings'),
    aiBox,
    h('section.setting', h('h2', 'Appearance'), h('fieldset', h('legend.visually-hidden', 'Theme'),
      [['system', 'Match device'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => radio('theme', v, settings().theme, l, (theme) => update({ theme }))))),
    h('section.setting', h('h2', 'Your notes'),
      h('p.hint', store.isPersistent()
        ? `${count} ${count === 1 ? 'note is' : 'notes are'} stored in this browser, and clearing the browser’s data removes them. ${settings().backupAt ? `Last backup: ${shortDate(settings().backupAt)}.` : 'They have never been backed up.'}`
        : 'This browser isn’t allowing storage, so notes will be lost when you close the page.'),
      !preview && h('div.row',
        h('button', { type: 'button', onclick: async () => { await flush(); await backup.saveBackup(); } }, 'Save a backup'),
        h('button', { type: 'button', onclick: async () => { await flush(); download(`aurelius-${toKey()}.md`, 'text/markdown', asMarkdown()); } }, 'Export as Markdown')),
      h('div.row', h('button', { type: 'button', onclick: () => file.click() }, 'Import'), file, h('a.button.only-small', { href: '#trash' }, 'Trash'))),
    !preview && store.isPersistent() && [syncSettings(), safetySettings()]);
}

/* Write or find */

async function capture() {
  if (document.querySelector('dialog[open]')) return;
  await flush();
  let options = [];
  let active = 0;
  const list = h('ul', { role: 'listbox', id: 'capture-list', 'aria-label': 'Choices' });
  const input = h('input', { id: 'capture-input', placeholder: 'Write a thought, or find a note', 'aria-label': 'Write or find', autocomplete: 'off', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'capture-list', enterkeyhint: 'go' });
  const dialog = h('dialog.capture-box', { 'aria-label': 'Write or find', onclose: () => dialog.remove(), onclick: (e) => { if (e.target === dialog) dialog.close(); } },
    h('div.capture-top', input, iconButton('close', 'Close', () => dialog.close())), list);

  const addToToday = async (text) => {
    const note = store.daily(toKey());
    note.body = `${note.body.trimEnd()}${note.body.trim() ? '\n' : ''}- ${clock(Date.now())} ${text}`;
    await store.save(note);
    toast('Added to today', { label: 'Open', run: () => go('today') });
    if (open?.note.type === 'daily' && open.note.date === note.date) open.setBody(note.body);
  };

  function draw() {
    const q = input.value.trim();
    const found = q ? store.search(q).slice(0, 6) : store.all().filter((n) => n.type === 'note').sort((a, b) => b.updated - a.updated).slice(0, 4);
    const matches = found.map((n) => ({ icon: n.type === 'daily' ? 'today' : n.type === 'journal' ? 'journal' : 'notes', label: nameOf(n), hint: excerpt(n.body, 60), run: () => openNote(n) }));
    options = q
      ? [
          { icon: 'today', label: 'Add to today', hint: q, run: () => addToToday(q) },
          { icon: 'plus', label: 'New note', hint: q, run: () => createHere({ title: q }) },
          ...matches,
        ]
      : [
          { icon: 'plus', label: 'New note', hint: place.notebook && `in ${place.notebook}`, run: () => createHere() },
          { icon: 'journal', label: 'New journal entry', run: () => create('journal') },
          ...matches,
        ];
    active = 0;
    list.replaceChildren(...options.map((o, i) => h('li', { role: 'option', id: `option-${i}`, onclick: () => choose(i) }, icon(o.icon), h('span.option-label', o.label), o.hint && h('span.option-hint', o.hint))));
    mark();
  }
  function mark() {
    [...list.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    input.setAttribute('aria-activedescendant', `option-${active}`);
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  }
  function choose(i) { dialog.close(); options[i]?.run(); }

  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      mark();
    } else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
  });
  draw();
  document.body.append(dialog);
  dialog.showModal();
  input.focus();
}

/** Another tab or device changed notes. The page follows, without getting in the way of typing. */
function external(ids) {
  if (!open) {
    const busy = document.querySelector('dialog[open], .select-bar:not([hidden])') || document.getElementById('search')?.value || location.hash === '#options';
    if (busy) drawNav(location.hash.slice(1) || 'notes');
    else show({ keepPlace: true });
    return;
  }
  const { note } = open;
  const now = store.get(note.id);
  if (now && now !== note) { // This day's note was started elsewhere while it was empty here.
    const typed = note.body.trim() ? note.body : '';
    Object.assign(note, now, typed ? { body: `${now.body.trimEnd()}\n\n${typed}` } : {});
    store.save(note, { touch: false }).catch(() => {});
    open.refresh();
  } else if (ids.includes(note.id)) {
    if (!now && note.type === 'daily') { open.setBody(''); return; }
    if (!now || now.deleted) { show(); return; }
    open.refresh();
  } else if (ids.some((id) => note.body.includes(id))) open.refresh(); // An image arrived.
  if (!isEditing()) drawNav(location.hash.slice(1) || 'notes');
}

/* Start */

document.getElementById('capture-fab').append(icon('plus'));
document.getElementById('capture-fab').addEventListener('click', () => capture());
addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); capture(); }
});
addEventListener('hashchange', show);
addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) flush();
  // Coming back the next morning should show the new day, not yesterday's page.
  else if (location.hash === '#today' && shownDay !== toKey()) show();
});

if (settings().theme !== 'system') applyTheme();
const dropboxAnswer = takeAnswer();
if (!preview && window.top !== window.self) {
  // Another site showing Aurelius inside its own page could trick someone into pressing things.
  main.replaceChildren(h('div.page', h('h1', 'Open Aurelius in its own tab'), h('p', h('a', { href: location.href, target: '_blank', rel: 'noopener' }, 'Open Aurelius'))));
  await new Promise(() => {});
}
const how = await store.open({ onBlocked: () => main.replaceChildren(h('div.page', h('h1', 'Close other Aurelius tabs'), h('p', 'Aurelius was updated. Close its other tabs and windows to continue.'))) });
if (how === 'locked') {
  document.body.classList.add('locked');
  await unlockPage(main);
  document.body.classList.remove('locked');
}
store.onSaveError(() => toast('Couldn’t save. This device may be out of space.'));
store.onExternalChange(external);
if (preview) await preview.start(store, addDays, toKey());
await show();

if (!store.isPersistent()) toast('This browser isn’t allowing storage, so notes won’t be kept.');
if (!preview) {
  navigator.storage?.persist?.().catch(() => {});
  if (store.isPersistent()) {
    sync.start({ flush, onError: (message) => toast(`Sync: ${message}`) })
      .then(() => { if (dropboxAnswer?.error) throw new Error(dropboxAnswer.error); return dropboxAnswer && sync.signedIn(dropboxAnswer); })
      .catch((err) => toast(err.message));
    backup.start();
  }
  if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
}
