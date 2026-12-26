# Aurelius

A calm notes app for daily notes, journaling and everything in between. AI is there if you want it, and completely absent if you don't.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer. There is nothing to install.

```
npm start
```

Open http://localhost:4173. Run the tests with `npm test`.

`npm run test:browser` tries the whole app in a real browser, and needs Playwright.

## Put it online

`npm run build` copies the app into `dist/`, which any static host can serve. Once it is on an `https://` address you can add it to a phone's home screen, and it works offline. The address is public, but your notes are never part of the site.

- **GitHub Pages:** in the repository choose Settings, Pages, Source, GitHub Actions. Then run "Publish" from the Actions tab. A private repository needs a paid GitHub plan for this.
- **Cloudflare Pages or Netlify:** connect the repository, with `npm run build` as the build command and `dist` as the output folder. These work with private repositories on their free plans.

Notes belong to the address they were written at. To move them to a new address, save a backup and import it there, or use sync.

## What it does

- **Notes** is where the app opens. Keep notes in notebooks, filter by `#tags`, pin the important ones, sort them, and view them as a list or cards. Select several to move them at once; on a computer you can also drag a note onto a notebook, and the notes around the open one stay beside it.
- **Today** opens a note for the day. The soil layers above it show how much you wrote on recent days; tap one to go there.
- **Write or find** (the + button, or Ctrl/⌘ K) is one box for adding a thought to today, starting a note, or finding one.
- **Writing** supports Markdown, checklists, `#tags` and `[[links to other notes]]`, with a "Mentioned in" list.
- **Journal** keeps entries by month and offers a question when you want one.
- **Images and files** can be pasted, dropped or picked. Photos are made smaller, which also removes their location.
- **Templates** for new notes. Any note in a notebook called "Templates" becomes one.
- **Earlier versions** of each note, to look at and bring back.
- Trash with a 30-day restore, backup and import, Markdown export, light and dark themes.

## AI is a choice

AI is off until you turn it on in Settings. While it is off there are no AI buttons and the app makes no AI requests.

When it is on, you bring your own key for Claude or OpenAI, or point it at a model on your own computer (Ollama, LM Studio). Then:

- Notes are sent only when you press Ask or one of its actions, and the panel says where they go.
- Journal entries are never sent unless you allow it.
- The lock on a note keeps that note out of every request.
- AI never changes a note by itself. You choose to add or replace, and can undo.

## Good to know

- Notes are stored in the browser. Without sync they are on that one device only, so Aurelius reminds you to save a backup. Chrome and Edge on a computer can save one to a folder each day you use it.
- Notes are not encrypted unless you turn on Encryption in Settings. Then notes, files, versions and backups need your passphrase. A forgotten passphrase can't be reset. Dates of daily notes stay visible in the browser's storage.
- The AI key is never encrypted, and is left out of backups and sync.
- The sync token is kept in the browser too, and is encrypted only while Encryption is on. If you lose a device, remove Aurelius from your connected apps on Dropbox, or delete its token on GitHub.
- Every site on the same address shares browser storage. On `name.github.io`, only publish other projects you trust.
- Earlier versions stay on the device where they were made.

## Sync

Notes always live on the device. Sync adds an encrypted copy in **storage you own**, which also keeps your devices the same. There is no Aurelius server.

### Dropbox

Press Connect Dropbox in Settings, sign in, and choose a sync passphrase. On other devices do the same, with the same passphrase. Aurelius can only use its own folder there.

Whoever hosts Aurelius sets this up once, at https://www.dropbox.com/developers/apps:

1. Create an app with **Scoped access** and **App folder**.
2. Under Permissions, turn on `files.metadata.read`, `files.content.read` and `files.content.write`.
3. Under OAuth 2, add the exact address of the site as a redirect URI, such as `https://name.github.io/aurelius/`, and allow public clients (PKCE).
4. Put the **App key** in `APP_KEY` in `js/dropbox.js`. It is public by design. Never put the App secret anywhere in this code.

Until there is a key, the button is hidden. Dropbox limits how many people can use a new app until it has approved it.

### GitHub

1. Make a new, empty, private repository just for notes. Don't use the one that holds this code.
2. Make a fine-grained access token for only that repository, with Contents set to "Read and write".
3. In Settings, Sync, enter both and a sync passphrase. Do the same on each device, with the same passphrase.

Everything is encrypted on your device first. Dropbox or GitHub can see when you sync and how large the files are, but not what they say. On GitHub, because Git keeps history, notes and files you delete remain there, encrypted, until you delete the repository. When a note changes on two devices before they sync, the newer one stays and the other is kept beside it as "(other version)".

## Where things are

| File | What it holds |
| --- | --- |
| `js/app.js` | Pages, navigation, write or find |
| `js/editor.js` | Writing and reading a note |
| `js/ask.js`, `js/ai.js` | The Ask panel, and the AI providers |
| `js/store.js` | Saving, search, trash, backup |
| `js/sync.js`, `js/dropbox.js`, `js/crypto.js` | Sync and merging, Dropbox, and encryption |
| `js/backup.js`, `js/files.js`, `js/templates.js` | Backups, images and files, templates |
| `js/panels.js` | Dialogs and settings for the features above |
| `js/markdown.js` | Markdown to safe HTML |
| `css/app.css` | The whole design; colors are at the top |

Fonts: Cardo and National Park, both under the SIL Open Font License (see `fonts/`).
