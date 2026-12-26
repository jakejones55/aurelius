// The Ask panel. It is only added to the page while AI is turned on.
import { h, icon, iconButton, toast } from './ui.js';
import { render } from './markdown.js';
import { fullDate, toKey } from './dates.js';
import { flush } from './editor.js';
import { settings } from './settings.js';
import * as store from './store.js';
import * as ai from './ai.js';

let panel = null;
let abort = null;
let returnFocus = null;

export function closeAsk() {
  abort?.abort();
  panel?.remove();
  panel = null;
  document.body.classList.remove('asking');
  if (returnFocus?.isConnected) returnFocus.focus();
}

let detach = null;
/** Called on navigation. A conversation about one note closes with it; one about all notes stays beside the page. */
export function leaveNote() {
  if (panel) detach();
}

/** @param current { note, setBody } for the open note, or null */
export function openAsk(current, { openNote, onWiki, goSettings }) {
  closeAsk();
  returnFocus = document.activeElement;
  const history = [];
  let scope = current ? 'note' : 'all';
  const log = h('div.ask-log', { 'aria-live': 'polite' });
  const input = h('textarea', { id: 'ask-input', rows: 1, 'aria-label': 'Your question', enterkeyhint: 'send' });
  const send = h('button.primary', { type: 'submit' }, 'Ask');
  const sent = h('p.sent');
  const quick = h('div.quick');

  detach = () => {
    if (scope === 'note' || matchMedia('(max-width: 1099px)').matches) { closeAsk(); return; }
    current = null;
    scopes?.remove();
    panel.classList.add('detached');
  };

  const allowed = () => scope === 'all' || ai.canShare(current.note);

  function refresh() {
    const ok = allowed();
    const never = settings().aiJournal ? 'Locked notes' : 'Journal entries and locked notes';
    input.placeholder = scope === 'note' ? 'Ask about this note' : 'Ask across your notes';
    input.disabled = send.disabled = !ok;
    sent.textContent = !ok
      ? current.note.private ? 'This note is kept from AI. Use the lock button on the note to change that.' : 'AI can’t read journal entries. You can allow it in Settings.'
      : scope === 'note'
        ? `Asking sends this note to ${ai.destination()}.`
        : `Asking sends the most relevant notes to ${ai.destination()}. ${never} are never sent.`;
    const names = current?.note.type === 'journal' ? ['reflect', 'summarize'] : ['summarize', 'tasks', 'tidy', 'tags'];
    quick.replaceChildren(...(scope === 'note' && ok
      ? names.map((name) => h('button', { type: 'button', onclick: () => ask(ai.ACTIONS[name].prompt, ai.ACTIONS[name]) }, ai.ACTIONS[name].label))
      : []));
    quick.hidden = !quick.children.length;
  }

  async function ask(question, action) {
    if (!question.trim() || abort) return;
    await flush();
    if (!allowed()) { refresh(); return; }
    const shared = scope === 'note' ? [current.note] : ai.pickNotes(question, store.all().filter((n) => ai.canShare(n)));
    const mine = { note: current?.note, before: current?.note.body };
    history.push({ role: 'user', content: question });

    const answer = h('div.prose', { onclick: (e) => { const w = e.target.closest('[data-wiki]'); if (w) onWiki(w.dataset.wiki); } }, h('p.thinking', 'Reading…'));
    const foot = h('div.answer-foot');
    const item = h('article.exchange', h('p.question', action ? action.label : question), answer, foot);
    log.append(item);
    item.scrollIntoView({ block: 'start' });

    const run = (abort = new AbortController());
    send.textContent = 'Stop';
    let text = '';
    let frame = 0;
    const paint = () => { frame = 0; answer.innerHTML = render(text); for (const b of answer.querySelectorAll('input')) b.disabled = true; };
    try {
      for await (const piece of ai.chat({ system: ai.systemPrompt(shared, fullDate(toKey())), messages: history, signal: run.signal })) {
        text += piece;
        frame ||= requestAnimationFrame(paint);
      }
      if (!text.trim()) throw new Error('The reply was empty. Try asking again.');
    } catch (err) {
      if (!run.signal.aborted) foot.append(h('p.error', { role: 'alert' }, err.message));
      else foot.append(h('p.sent', 'Stopped.'));
      action = null; // Never offer to replace a note with a partial rewrite.
    } finally {
      cancelAnimationFrame(frame);
      if (text) paint();
      else answer.remove();
      if (abort === run) abort = null;
      send.textContent = 'Ask';
    }
    if (text.trim()) history.push({ role: 'assistant', content: text });
    else history.pop();
    if (!text.trim()) return;

    const buttons = h('div.row');
    const apply = (body, message) => {
      const before = mine.note.body;
      current.setBody(body);
      toast(message, { label: 'Undo', run: () => current.setBody(before) });
    };
    if (current && mine.note) {
      if (action?.replaces) buttons.append(h('button.needs-note', { type: 'button', onclick: () => {
        if (mine.note.body !== mine.before) { toast('The note changed since this was written. Ask again first.'); return; }
        apply(text.trim(), 'Note replaced');
      } }, 'Replace note'));
      buttons.append(h('button.needs-note', { type: 'button', onclick: () => apply(`${mine.note.body.trimEnd()}\n\n${text.trim()}`.trimStart(), 'Added to note') }, 'Add to note'));
    }
    buttons.append(h('button', { type: 'button', onclick: async () => {
      const note = store.make('note', { title: question.slice(0, 60), body: text.trim() });
      if (action) note.title = `${action.label}: ${mine.note?.title || fullDate(mine.note.date)}`;
      await store.save(note);
      openNote(note);
    } }, 'Save as note'));
    foot.append(buttons);
    if (scope === 'all' && shared.length) {
      foot.append(h('details', h('summary', `${shared.length} ${shared.length === 1 ? 'note was' : 'notes were'} sent`),
        h('ul', shared.map((n) => h('li', h('button.linkish', { type: 'button', onclick: () => openNote(n) }, n.title || fullDate(n.date)))))));
    }
  }

  const form = h('form', { onsubmit: (e) => {
    e.preventDefault();
    if (abort) { abort.abort(); return; }
    const q = input.value;
    input.value = '';
    ask(q);
  } }, input, send);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });

  const scopes = current && h('div.segmented', { role: 'group', 'aria-label': 'What to ask about' },
    ...[['note', 'This note'], ['all', 'All notes']].map(([id, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(scope === id), onclick: (e) => {
        if (abort) return;
        scope = id;
        history.length = 0; // A new scope starts a new conversation.
        for (const b of e.target.parentNode.children) b.setAttribute('aria-pressed', String(b === e.target));
        refresh();
      } }, label)));

  panel = h('aside.ask', { 'aria-label': 'Ask', onkeydown: (e) => { if (e.key === 'Escape') closeAsk(); } },
    h('header', h('h2', 'Ask'), scopes, iconButton('close', 'Close', closeAsk)),
    ...(ai.isReady()
      ? [log, h('div.composer', quick, form, sent)]
      : [h('div.ask-empty', icon('ask'), h('p', 'Choose a provider and model to start asking.'), h('button.primary', { type: 'button', onclick: () => { closeAsk(); goSettings(); } }, 'Finish setup'))]));
  document.body.append(panel);
  document.body.classList.add('asking');
  if (ai.isReady()) {
    refresh();
    if (matchMedia('(hover: hover)').matches) input.focus();
  }
}
