/** Builds an element: h('button.primary', { onclick }, 'Save'). Text is always inserted as text. */
export function h(spec, props, ...children) {
  if (props instanceof Node || typeof props !== 'object' || Array.isArray(props) || props === null) {
    children.unshift(props);
    props = {};
  }
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // Only ever given markdown.render() output or icons.
    else if (k in el && !k.includes('-') && !['list', 'form', 'type'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(3).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const PATHS = {
  today: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>',
  notes: '<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"/>',
  journal: '<path d="M5 4.5A1.5 1.5 0 0 1 6.500 3H19v18H6.500A1.500 1.500 0 0 1 5 19.500zM5 18h14M9 7.500h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6.500 7l1 13h9l1-13"/>',
  pin: '<path d="M9 3h6l-1 7 3 3H7l3-3zM12 13v8"/>',
  lock: '<path d="M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3"/>',
  ask: '<path d="M4 5h16v11h-8l-5 4v-4H4zM8.500 10.500h7"/>',
  left: '<path d="m14 6-6 6 6 6"/>',
  right: '<path d="m10 6 6 6-6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  heading: '<path d="M6 5v14M18 5v14M6 12h12"/>',
  bold: '<path d="M7 5h6a3.500 3.500 0 0 1 0 7H7zM7 12h7a3.500 3.500 0 0 1 0 7H7z"/>',
  bullet: '<path d="M10 7h10M10 12h10M10 17h10M5 7h.01M5 12h.01M5 17h.01"/>',
  check: '<path d="M4 4h16v16H4zM8 12l3 3 5-6"/>',
  quote: '<path d="M5 5v14M10 8h9M10 12h9M10 16h6"/>',
  book: '<path d="M7 3h12v18H7zM7 3H5v18h2M11 8h4"/>',
  list: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  cards: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>',
  image: '<path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4"/><circle cx="15.500" cy="9" r="1.200"/>',
  history: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3.500 2"/>',
  link: '<path d="M8 4H4v16h4M16 4h4v16h-4"/>',
};
export const icon = (name) =>
  h('span.icon', { 'aria-hidden': 'true', html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${PATHS[name]}</svg>` });

export const iconButton = (name, label, onclick, props = {}) =>
  h('button.icon-button', { type: 'button', 'aria-label': label, title: label, onclick, ...props }, icon(name));

let timer;
export function toast(message, action) {
  const box = document.getElementById('toast');
  clearTimeout(timer);
  box.replaceChildren(h('span', message));
  if (action) box.append(h('button', { type: 'button', onclick: () => { box.replaceChildren(); action.run(); } }, action.label));
  timer = setTimeout(() => box.replaceChildren(), action ? 8000 : 4000);
}

/** Asks for a short piece of text. Resolves to '' when cancelled. */
export function askText({ title, label, value = '', action }) {
  return new Promise((resolve) => {
    const input = h('input', { id: 'dialog-text', value, maxLength: 60, autocomplete: 'off' });
    const dialog = h('dialog.confirm', { 'aria-label': title, onclose: () => { dialog.remove(); resolve(dialog.returnValue === 'yes' ? input.value.trim() : ''); } },
      h('h2', title),
      h('form', { onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) dialog.close('yes'); } },
        h('div.field', h('label', { for: 'dialog-text' }, label), input),
        h('div.row',
          h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
          h('button.primary', { type: 'submit' }, action))));
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  });
}

/** Asks for a passphrase. With `again`, it is typed twice. Resolves to '' when cancelled. */
export function askSecret({ title, text, action, again = false }) {
  return new Promise((resolve) => {
    const field = (id, label) => [h('label', { for: id }, label), h('input', { id, type: 'password', autocomplete: again ? 'new-password' : 'current-password' })];
    const first = h('div.field', field('secret', 'Passphrase'));
    const second = again && h('div.field', field('secret-again', 'Type it again'));
    const problem = h('p.error', { role: 'alert' });
    const dialog = h('dialog.confirm', { 'aria-label': title, onclose: () => { dialog.remove(); resolve(dialog.returnValue === 'yes' ? first.querySelector('input').value : ''); } },
      h('h2', title), text && h('p', text),
      h('form', { onsubmit: (e) => {
        e.preventDefault();
        const value = first.querySelector('input').value;
        if (!value) return;
        if (again && value.length < 10) problem.textContent = 'Use at least 10 characters. A few unrelated words work well.';
        else if (again && value !== second.querySelector('input').value) problem.textContent = 'The two don’t match.';
        else dialog.close('yes');
      } }, first, second, problem,
        h('div.row',
          h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
          h('button.primary', { type: 'submit' }, action))));
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Asks before something that can't be undone. */
export function confirmDialog({ title, text, action }) {
  return new Promise((resolve) => {
    const dialog = h('dialog.confirm', { 'aria-label': title, onclose: () => { dialog.remove(); resolve(dialog.returnValue === 'yes'); } },
      h('h2', title), h('p', text),
      h('div.row',
        h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
        h('button.danger', { type: 'button', onclick: () => dialog.close('yes') }, action)));
    document.body.append(dialog);
    dialog.showModal();
  });
}
