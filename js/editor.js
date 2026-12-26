// Writing view (plain Markdown) and reading view (rendered) for one note.
import { h, icon, toast } from './ui.js';
import { render, toggleTask } from './markdown.js';
import * as store from './store.js';

let flushCurrent = null;
/** Writes any pending keystrokes now. Called before navigating, hiding the page or using the note elsewhere. */
export const flush = () => flushCurrent?.();
export const isEditing = () => document.activeElement?.closest?.('.editor') !== null && document.activeElement?.matches('textarea, input');

const LIST = /^(\s*)([-*+]|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?/;

function insert(area, text) {
  // execCommand keeps the browser's own undo history working.
  if (!document.execCommand('insertText', false, text)) {
    area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function lineBounds(area) {
  const v = area.value;
  const start = v.lastIndexOf('\n', area.selectionStart - 1) + 1;
  const end = v.indexOf('\n', area.selectionEnd);
  return [start, end < 0 ? v.length : end];
}

function toggleLines(area, prefix) {
  const [start, end] = lineBounds(area);
  const lines = area.value.slice(start, end).split('\n');
  const on = lines.every((l) => l.startsWith(prefix));
  const next = lines
    .map((l) => (on ? l.slice(prefix.length) : prefix + l.replace(/^(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?)/, '')))
    .join('\n');
  area.setSelectionRange(start, end);
  if (next) insert(area, next);
  else document.execCommand('delete');
}

function wrap(area, before, after = before) {
  const { selectionStart: a, selectionEnd: b, value } = area;
  insert(area, before + value.slice(a, b) + after);
  if (a === b) area.setSelectionRange(a + before.length, a + before.length);
}

function onKey(e, area, done) {
  if (e.key === 'Escape') { e.preventDefault(); done(); return; }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); wrap(area, '**'); return; }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); wrap(area, '*'); return; }
  if (e.isComposing || area.selectionStart !== area.selectionEnd) return;
  const [start, end] = lineBounds(area);
  const line = area.value.slice(start, end);
  const m = line.match(LIST);
  if (!m) return;
  if (e.key === 'Enter' && !e.shiftKey && area.selectionStart >= start + m[0].length) {
    e.preventDefault();
    if (line.length === m[0].length) { // Enter on an empty item ends the list.
      area.setSelectionRange(start, end);
      document.execCommand('delete');
    } else {
      const marker = m[3] ? `${Number(m[3]) + 1}${m[4]}` : m[2];
      insert(area, `\n${m[1]}${marker}${m[5]}${m[6] ? '[ ] ' : ''}`);
    }
  } else if (e.key === 'Tab') {
    const caret = area.selectionStart;
    if (e.shiftKey && !line.startsWith('  ')) return;
    e.preventDefault();
    area.setSelectionRange(start, e.shiftKey ? start + 2 : start);
    if (e.shiftKey) document.execCommand('delete');
    else insert(area, '  ');
    const at = Math.max(start, caret + (e.shiftKey ? -2 : 2));
    area.setSelectionRange(at, at);
  }
}

/**
 * @param note the note object, changed in place
 * @param options.title show a title field
 * @param options.onWiki,onTag called when a [[link]] or #tag is chosen in the reading view
 */
export function editor(note, { title = false, placeholder = '', focus = false, onWiki, onTag, onSaved }) {
  let timer = null;
  const root = h('div.editor');
  const status = h('span.saved', { role: 'status' });
  const area = h('textarea.body', { id: 'note-body', 'aria-label': 'Note text', placeholder, value: note.body, spellcheck: true });
  const heading = title ? h('input.title', { id: 'note-title', 'aria-label': 'Title', placeholder: title, value: note.title, autocomplete: 'off' }) : null;

  const saveNow = async () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    try {
      await store.save(note);
      status.textContent = store.isPersistent() ? 'Saved' : 'Not saved: storage is off';
      onSaved?.();
    } catch {
      status.textContent = 'Couldn’t save';
    }
  };
  const changed = () => {
    note.body = area.value;
    if (heading) note.title = heading.value;
    status.textContent = 'Saving…';
    clearTimeout(timer);
    timer = setTimeout(saveNow, 350);
  };
  flushCurrent = saveNow;

  const grow = () => {
    if (CSS.supports('field-sizing', 'content')) return;
    const y = scrollY;
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight}px`;
    scrollTo(0, y);
  };
  area.addEventListener('input', () => { changed(); grow(); });
  area.addEventListener('keydown', (e) => onKey(e, area, read));
  heading?.addEventListener('input', changed);
  heading?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); write(); }
  });

  const tool = (name, label, run) =>
    // Keeping focus in the text stops the phone keyboard from closing.
    h('button.icon-button', { type: 'button', 'aria-label': label, title: label, onpointerdown: (e) => e.preventDefault(), onclick: () => { area.focus(); run(); } }, icon(name));
  const tools = h('div.tools', { role: 'toolbar', 'aria-label': 'Formatting' },
    tool('heading', 'Heading', () => toggleLines(area, '## ')),
    tool('bold', 'Bold', () => wrap(area, '**')),
    tool('bullet', 'List', () => toggleLines(area, '- ')),
    tool('check', 'Checklist', () => toggleLines(area, '- [ ] ')),
    tool('quote', 'Quote', () => toggleLines(area, '> ')),
    tool('link', 'Link to a note', () => wrap(area, '[[', ']]')),
    status,
    h('button.done', { type: 'button', onclick: () => read() }, 'Done'));

  const view = h('div.prose', {
    onclick: (e) => {
      const el = e.target;
      const wiki = el.closest('[data-wiki]');
      const tag = el.closest('[data-tag]');
      if (wiki) onWiki(wiki.dataset.wiki);
      else if (tag) onTag(tag.dataset.tag);
      else if (el.matches('input[data-line]')) {
        note.body = toggleTask(note.body, Number(el.dataset.line));
        area.value = note.body;
        store.save(note).then(onSaved, () => toast('Couldn’t save that change'));
        el.closest('li').classList.toggle('done', el.checked);
      } else if (!el.closest('a, label') && !String(getSelection())) write();
    },
  });
  const edit = h('button.quiet', { type: 'button', onclick: () => write() }, 'Edit');

  function write() {
    root.replaceChildren(...[heading, area, tools].filter(Boolean));
    root.classList.add('writing');
    grow();
    area.focus();
    area.setSelectionRange(area.value.length, area.value.length);
  }
  function read() {
    saveNow();
    if (!note.body.trim()) { area.blur(); return; }
    view.innerHTML = render(note.body);
    root.classList.remove('writing');
    root.replaceChildren(...[heading, view, edit].filter(Boolean));
  }

  if (note.body.trim() && !focus) read();
  else {
    root.classList.add('writing');
    root.append(...[heading, area, tools].filter(Boolean));
    requestAnimationFrame(() => {
      grow();
      if (focus) (heading && !note.title && !note.body ? heading : area).focus();
    });
  }

  return {
    el: root,
    setBody(text) {
      note.body = text;
      area.value = text;
      timer = timer || setTimeout(saveNow, 0);
      if (text.trim()) read();
      else write();
      return saveNow();
    },
  };
}
