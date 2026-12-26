import { h, icon, iconButton, toast, confirmDialog } from './ui.js';
import { toKey, isKey, addDays, longDate, fullDate, shortDate, monthYear, weekdayShort, clock, fromKey, stripDays } from './dates.js';
import { excerpt, countWords } from './markdown.js';
import { settings, update, applyTheme } from './settings.js';
import { editor, flush, isEditing } from './editor.js';
import { openAsk, closeAsk, leaveNote } from './ask.js';
import { PROMPTS } from './prompts.js';
import * as store from './store.js';
import * as ai from './ai.js';

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const preview = globalThis.AURELIUS_PREVIEW || null;
let open = null; // { note, setBody } while a note is on screen
let shownDay = toKey();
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
const openTag = (tag) => go(`tag-${encodeURIComponent(tag)}`);
const askHooks = { openNote, onWiki: followWiki, goSettings: () => go('options') };

async function show() {
  await flush();
  leaveNote();
  dropEmpty();
  open = null;
  const route = location.hash.slice(1) || 'today';
  let page;
  if (route === 'today') page = dayPage(toKey());
  else if (route.startsWith('day-') && isKey(route.slice(4))) page = dayPage(route.slice(4));
  else if (route.startsWith('note-') && store.get(route.slice(5)) && !store.get(route.slice(5)).deleted) page = notePage(store.get(route.slice(5)));
  else if (route.startsWith('tag-')) page = notesPage(safeDecode(route.slice(4)));
  else if (route === 'notes') page = notesPage();
  else if (route === 'journal') page = journalPage();
  else if (route === 'options') page = settingsPage();
  else if (route === 'trash') page = trashPage();
  else page = missingPage();
  main.replaceChildren(page);
  scrollTo(0, 0);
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
  const tags = store.allTags().slice(0, 12);
  nav.replaceChildren(...[
    h('a.brand', { href: '#today' }, 'Aurelius'),
    h('button.capture', { type: 'button', onclick: () => capture() }, icon('plus'), h('span', 'Write or find'), h('kbd', /Mac|iP/.test(navigator.platform) ? '⌘K' : 'Ctrl K')),
    link('today', 'Today'), link('notes', 'Notes'), link('journal', 'Journal'),
    tags.length ? h('div.nav-tags', h('h2', 'Tags'), tags.map(([t, n]) => h('a', { href: `#tag-${encodeURIComponent(t)}` }, `#${t}`, h('span', String(n))))) : null,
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

function row(n) {
  const when = n.type === 'note' ? shortDate(n.updated) : shortDate(n.date);
  return h('li', h('a.row-link', { href: `#${routeFor(n)}` },
    h('span.row-title', nameOf(n), n.pinned && icon('pin'), n.private && settings().ai && icon('lock')),
    h('span.row-text', excerpt(n.body) || 'Nothing written yet'),
    h('span.row-date', when)));
}
const rows = (list) => h('ul.rows', list.map(row));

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
  open = { note, setBody: ed.setBody };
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
  const back = note.type === 'journal' ? 'journal' : 'notes';
  const ed = editor(note, {
    title: note.type === 'journal' ? longDate(note.date) : 'Untitled',
    placeholder: note.type === 'journal' ? 'Write freely. This is only for you.' : 'Start writing. Use #tags and [[note titles]] to connect things.',
    focus: fresh === note.id,
    onWiki: followWiki, onTag: openTag,
  });
  fresh = null;
  open = { note, setBody: ed.setBody };
  return h('div.page', { 'data-title': nameOf(note) },
    h('a.back', { href: `#${back}` }, icon('left'), back === 'journal' ? 'Journal' : 'Notes'),
    mobileTop(noteActions(note, () => go(back))),
    h('p.meta', note.type === 'journal' ? `${fullDate(note.date)}, ${clock(note.created)}` : `Created ${fullDate(note.date)}`),
    ed.el, mentionsOf(note));
}

/* Lists */

function notesPage(tag) {
  const results = h('div');
  const input = h('input.search', { type: 'search', id: 'search', placeholder: tag ? `Search in #${tag}` : 'Search everything', 'aria-label': 'Search', autocomplete: 'off', oninput: () => draw() });
  function draw() {
    const q = input.value.trim();
    const list = store.search(q, { tag, type: q || tag ? undefined : 'note' });
    if (list.length) { results.replaceChildren(rows(list)); return; }
    results.replaceChildren(h('div.empty',
      h('p', q ? `Nothing matches “${q}”.` : 'Notes are for anything that outlives a single day: ideas, lists, plans, reference.'),
      h('button.primary', { type: 'button', onclick: () => create('note', { title: q }) }, q ? `Create “${q}”` : 'Write your first note')));
  }
  draw();
  return h('div.page', { 'data-title': tag ? `#${tag}` : 'Notes' },
    tag && h('a.back', { href: '#notes' }, icon('left'), 'Notes'),
    mobileTop(),
    h('header.list-head', h('h1', tag ? `#${tag}` : 'Notes'),
      h('button.primary', { type: 'button', onclick: () => create('note', tag ? { body: `\n\n#${tag}` } : {}) }, 'New note')),
    input,
    !tag && store.allTags().length ? h('div.chips', store.allTags().slice(0, 12).map(([t]) => h('a', { href: `#tag-${encodeURIComponent(t)}` }, `#${t}`))) : null,
    results);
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

function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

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
    h('p.hint', s.ai ? 'Notes are sent only when you ask something. Lock a note to keep it out entirely.' : 'AI is off. Nothing you write leaves this device.'),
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
        ? `${count} ${count === 1 ? 'note is' : 'notes are'} stored in this browser, on this device only. Clearing the browser’s data removes them, so save a backup now and then.`
        : 'This browser isn’t allowing storage, so notes will be lost when you close the page.'),
      !preview && h('div.row',
        h('button', { type: 'button', onclick: async () => { await flush(); download(`aurelius-${toKey()}.json`, 'application/json', JSON.stringify(store.exportAll(), null, 2)); } }, 'Save a backup'),
        h('button', { type: 'button', onclick: async () => { await flush(); download(`aurelius-${toKey()}.md`, 'text/markdown', asMarkdown()); } }, 'Export as Markdown')),
      h('div.row', h('button', { type: 'button', onclick: () => file.click() }, 'Import'), file, h('a.button.only-small', { href: '#trash' }, 'Trash'))));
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
          { icon: 'plus', label: 'New note', hint: q, run: () => create('note', { title: q }) },
          ...matches,
        ]
      : [
          { icon: 'plus', label: 'New note', run: () => create('note') },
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
  else if (['', '#today'].includes(location.hash) && shownDay !== toKey()) show();
});

if (settings().theme !== 'system') applyTheme();
await store.open();
store.onSaveError(() => toast('Couldn’t save. This device may be out of space.'));
store.onExternalChange(() => { if (!isEditing()) show(); });
if (preview && !store.all().length) for (const n of preview.notes(store.make, addDays, toKey())) await store.save(n, { touch: false });
await show();

if (!store.isPersistent()) toast('This browser isn’t allowing storage, so notes won’t be kept.');
if (!preview) {
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
}
