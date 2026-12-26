// Dialogs and settings for versions, templates, encryption and sync.
import { h, icon, iconButton, toast, askSecret, confirmDialog } from './ui.js';
import { shortDate, clock } from './dates.js';
import { render, countWords } from './markdown.js';
import { showImages } from './files.js';
import { canEncrypt } from './crypto.js';
import { templates, fill, NOTEBOOK } from './templates.js';
import { flush } from './editor.js';
import * as backup from './backup.js';
import { APP_KEY, signIn } from './dropbox.js';
import * as store from './store.js';
import * as sync from './sync.js';

function sheet(title, ...content) {
  const dialog = h('dialog.sheet', { 'aria-label': title, onclose: () => dialog.remove(), onclick: (e) => { if (e.target === dialog) dialog.close(); } },
    h('header', h('h2', title), iconButton('close', 'Close', () => dialog.close())), ...content);
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export async function historyDialog(note, bringBack) {
  const list = await store.versions(note.id);
  if (!list.length) {
    sheet('Earlier versions', h('p.sheet-text', 'None yet. As you edit, Aurelius keeps earlier versions of the note here, on this device.'));
    return;
  }
  const view = h('div.prose');
  let chosen;
  const buttons = list.map((v) => h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => choose(v) },
    h('span', `${shortDate(v.at)}, ${clock(v.at)}`), h('span.hint', `${countWords(v.body)} words`)));
  function choose(v) {
    chosen = v;
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(list[i] === v)));
    view.innerHTML = render(v.body);
    for (const box of view.querySelectorAll('input')) box.disabled = true;
    view.scrollTop = 0;
    showImages(view);
  }
  const dialog = sheet('Earlier versions',
    h('div.history', h('div.history-list', { role: 'group', 'aria-label': 'Versions, by when they were replaced' }, buttons), view),
    h('footer.row', h('button.primary', { type: 'button', onclick: () => { dialog.close(); bringBack(chosen); } }, 'Bring back this version')));
  choose(list[0]);
}

export function templateDialog(create) {
  const dialog = sheet('Start from a template',
    h('ul.choices', templates().map((t) => h('li', h('button', { type: 'button', onclick: () => {
      dialog.close();
      create({ title: fill(t.title), body: fill(t.body), private: Boolean(t.private) });
    } }, icon('notes'), h('span', t.title))))),
    h('p.sheet-text', `To make your own, keep a note in a notebook called “${NOTEBOOK}”. {{date}} and {{time}} are filled in for you.`));
}

/** Waits for the right passphrase before anything is shown. */
export function unlockPage(main) {
  return new Promise((resolve) => {
    const input = h('input', { id: 'unlock', type: 'password', autocomplete: 'current-password' });
    const button = h('button.primary', { type: 'submit' }, 'Unlock');
    const message = h('p.error', { role: 'alert' });
    main.replaceChildren(h('div.page.unlock',
      h('h1', 'Aurelius'),
      h('form', { onsubmit: async (e) => {
        e.preventDefault();
        if (!input.value || button.disabled) return;
        button.disabled = true;
        message.textContent = '';
        try { await store.unlock(input.value); resolve(); } catch (err) {
          message.textContent = err.message;
          button.disabled = false;
          input.select();
        }
      } }, h('div.field', h('label', { for: 'unlock' }, 'Passphrase'), input), message, h('div.row', button,
        h('button.quiet', { type: 'button', onclick: async () => {
          if (!(await confirmDialog({ title: 'Start over?', text: 'Without the passphrase the notes on this device can’t be opened by anyone. Starting over deletes them here. You can then import a backup or connect sync again.', action: 'Delete and start over' }))) return;
          await store.wipe();
          location.reload();
        } }, 'I forgot it')))));
    input.focus();
  });
}

/** A settings section that redraws itself. */
function section(title, draw) {
  const el = h('section.setting');
  const redraw = () => el.replaceChildren(h('h2', title), ...draw(redraw).flat(2).filter(Boolean));
  redraw();
  return [el, redraw];
}

/** Runs a button's job once at a time, and says what went wrong. */
const button = (label, job, kind = 'button') => {
  const b = h(kind, { type: 'button', onclick: async () => {
    b.disabled = true;
    try { await job(); } catch (err) { toast(err.message || 'That didn’t work.'); } finally { b.disabled = false; }
  } }, label);
  return b;
};

export function safetySettings() {
  const [folder] = section('Daily backup', (redraw) => !backup.canUseFolder()
    ? [h('p.hint', 'This browser can’t save to a folder by itself, so Aurelius reminds you to save a backup every two weeks. Chrome and Edge on a computer can do it daily.')]
    : backup.folderName()
      ? [h('p.hint', `A backup is saved to “${backup.folderName()}” on days you use Aurelius. The last 14 are kept.`),
        h('div.row', button('Save one now', async () => { if (await backup.allowFolder()) toast('Backup saved'); }), button('Stop', async () => { await backup.forgetFolder(); redraw(); }, 'button.quiet'))]
      : [h('p.hint', 'Choose a folder, and Aurelius saves a backup there on days you use it. A folder that a service like iCloud or Dropbox copies is a good choice.'),
        h('div.row', button('Choose a folder', async () => { if (await backup.chooseFolder()) { toast('Backup saved'); redraw(); } }))]);

  const [lock] = section('Encryption', (redraw) => {
    if (!canEncrypt()) return [h('p.hint', 'Encryption needs a secure (https) address.')];
    if (!store.isEncrypted()) return [
      h('p.hint', 'Encrypt the notes on this device with a passphrase, which you type each time you open Aurelius. If you forget it, nobody can get the notes back.'),
      h('div.row', button('Turn on encryption', async () => {
        const passphrase = await askSecret({ title: 'Choose a passphrase', text: 'Write it down somewhere safe. There is no way to reset it. Backups you saved before this stay readable, so delete the ones you don’t need.', action: 'Encrypt notes', again: true });
        if (!passphrase) return;
        await flush();
        await store.encrypt(passphrase);
        toast('Your notes are encrypted');
        redraw();
      }))];
    return [
      h('p.hint', 'Notes, images, versions and backups are encrypted. Markdown exports and any AI key are not, and someone with this browser could still see which days have a daily note.'),
      h('div.row',
        button('Lock now', async () => { await flush(); location.reload(); }),
        button('Change passphrase', async () => {
          const from = await askSecret({ title: 'Your current passphrase', action: 'Next' });
          if (!from) return;
          const to = await askSecret({ title: 'Choose a new passphrase', text: 'Backups you saved before still open with the old one.', action: 'Change it', again: true });
          if (!to) return;
          await store.changePassphrase(from, to);
          toast('Passphrase changed');
        }),
        button('Turn off', async () => {
          if (!(await confirmDialog({ title: 'Turn off encryption?', text: 'Anyone who can use this browser will be able to read your notes.', action: 'Turn off' }))) return;
          await flush();
          await store.decrypt();
          redraw();
        }, 'button.quiet'))];
  });
  return [folder, lock];
}

const outside = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

const dropboxKey = () => globalThis.AURELIUS_DROPBOX_KEY || APP_KEY;

/** After signing in to Dropbox: a new passphrase on the first device, the same one on the others. */
function passphraseStep(field, again) {
  const box = h('div', h('p.hint', { role: 'status' }, 'Dropbox is connected. Looking for your notes…'));
  const cancel = button('Cancel', async () => { await sync.cancelPending(); again(); }, 'button.quiet');
  const load = async () => {
    let known;
    try { known = await sync.hasNotes(); } catch (err) {
      box.replaceChildren(h('p.error', { role: 'alert' }, err.message), h('div.row', button('Try again', load), cancel));
      return;
    }
    const message = h('p.error', { role: 'alert' });
    const submit = h('button.primary', { type: 'submit' }, known ? 'Get my notes' : 'Start syncing');
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const [first, second] = [...form.querySelectorAll('input')].map((x) => x.value);
      if (!known && first.length < 10) { message.textContent = 'Use at least 10 characters. A few unrelated words work well.'; return; }
      if (!known && first !== second) { message.textContent = 'The two don’t match.'; return; }
      if (!first) return;
      submit.disabled = true;
      message.textContent = '';
      try {
        const joined = await sync.connect({ passphrase: first });
        toast(joined ? 'Connected. Getting your notes.' : 'Connected. Sending your notes.');
        again();
        sync.syncNow();
      } catch (err) {
        message.textContent = err.message;
        submit.disabled = false;
      }
    } },
      known
        ? field('sync-pass', 'Sync passphrase', { type: 'password' }, 'Your notes are here. Type the passphrase you chose on your first device.')
        : [field('sync-pass', 'Choose a sync passphrase', { type: 'password' }, 'It encrypts your notes before they reach Dropbox. You need it on each new device. Nobody can reset it, so write it down.'),
          field('sync-again', 'Type it again', { type: 'password' })],
      message, h('div.row', submit, cancel));
    box.replaceChildren(form);
  };
  load();
  return [box];
}

export function syncSettings() {
  const said = () => (sync.status.busy ? 'Syncing…' : sync.status.error ? sync.status.error : sync.status.last ? `Last synced at ${clock(sync.status.last)}.` : 'Not synced yet.');
  const line = h('p.hint', { role: 'status' });
  const [el, redraw] = section('Sync', (again) => {
    if (!canEncrypt()) return [h('p.hint', 'Sync needs a secure (https) address.')];
    line.textContent = said();
    if (sync.status.on) return [
      h('p.hint', 'Notes, images and notebooks stay on this device, with an encrypted copy in ', sync.isDropbox() ? 'your Dropbox' : outside(`https://github.com/${sync.repoName()}`, sync.repoName()), '. If a note changes on two devices at once, both versions are kept.'),
      line,
      h('div.row', button('Sync now', () => sync.syncNow()), button('Turn off on this device', async () => { await sync.disconnect(); again(); }, 'button.quiet'))];

    const field = (id, label, props, ...hint) => h('div.field', h('label', { for: id }, label), h('input', { id, autocomplete: 'off', spellcheck: false, ...props }), hint.length ? h('p.hint', ...hint) : null);
    if (sync.isPending()) return passphraseStep(field, again);

    const message = h('p.form-message', { role: 'status' });
    const submit = h('button.primary', { type: 'submit' }, 'Connect');
    const form = h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const value = (id) => form.querySelector(`#${id}`).value;
      const repo = sync.readRepo(value('sync-repo')), token = value('sync-token').trim(), passphrase = value('sync-pass');
      if (!repo) { message.textContent = 'Write the repository as your-name/repository.'; return; }
      if (!token) { message.textContent = 'Paste a token first.'; return; }
      if (passphrase.length < 10) { message.textContent = 'Use a passphrase of at least 10 characters.'; return; }
      submit.disabled = true;
      message.textContent = 'Connecting…';
      try {
        const joined = await sync.connect({ repo, token, passphrase });
        toast(joined ? 'Connected. Getting your notes.' : 'Connected. Sending your notes.');
        again();
        sync.syncNow();
      } catch (err) {
        message.textContent = err.message;
        submit.disabled = false;
      }
    } },
      field('sync-repo', 'Private repository', { placeholder: 'your-name/my-notes' }, outside('https://github.com/new', 'Make a new private repository'), ' just for this.'),
      field('sync-token', 'Access token', { type: 'password' }, outside('https://github.com/settings/personal-access-tokens/new', 'Make a fine-grained token'), ' for only that repository, with Contents set to “Read and write”.'),
      field('sync-pass', 'Sync passphrase', { type: 'password' }, 'Encrypts your notes before they are sent. Use the same one on every device. It can’t be reset, so write it down. The token is kept in this browser, and is encrypted only if you turn on Encryption below.'),
      h('div.row', submit), message);
    if (!dropboxKey()) return [
      h('p.hint', 'Keep notes the same on your phone and computer through a private GitHub repository you own. GitHub stores only encrypted files.'),
      h('details', h('summary', 'Set up sync'), form)];
    return [
      h('p.hint', 'Notes stay on this device. Connect your Dropbox to keep an encrypted copy there, so they survive a lost phone and appear on your other devices. Aurelius can only use its own folder.'),
      h('div.row', button('Connect Dropbox', async () => { await flush(); await signIn(dropboxKey()); }, 'button.primary')),
      h('details', h('summary', 'Use GitHub instead'), form)];
  });
  const stage = () => `${sync.status.on} ${sync.isPending()}`;
  let shown = stage();
  const stop = sync.onStatus(() => {
    if (!el.isConnected) { stop(); return; }
    line.textContent = said();
    if (shown !== stage()) { shown = stage(); redraw(); }
  });
  return el;
}
