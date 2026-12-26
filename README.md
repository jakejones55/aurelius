# Aurelius

A calm notes app for daily notes, journaling and everything in between. AI is there if you want it, and completely absent if you don't.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer. There is nothing to install.

```
npm start
```

Open http://localhost:4173. Run the tests with `npm test`.

Aurelius is a static site, so any static host can serve this folder. Once it is on an `https://` address you can add it to a phone's home screen, and it works offline.

## What it does

- **Notes** is where the app opens. Keep notes in notebooks, filter by `#tags`, pin the important ones, sort them, and view them as a list or cards. Select several to move them at once; on a computer you can also drag a note onto a notebook, and the notes around the open one stay beside it.
- **Today** opens a note for the day. The soil layers above it show how much you wrote on recent days; tap one to go there.
- **Write or find** (the + button, or Ctrl/⌘ K) is one box for adding a thought to today, starting a note, or finding one.
- **Writing** supports Markdown, checklists, `#tags` and `[[links to other notes]]`, with a "Mentioned in" list.
- **Journal** keeps entries by month and offers a question when you want one.
- Trash with a 30-day restore, backup and import, Markdown export, light and dark themes.

## AI is a choice

AI is off until you turn it on in Settings. While it is off there are no AI buttons and the app makes no AI requests.

When it is on, you bring your own key for Claude or OpenAI, or point it at a model on your own computer (Ollama, LM Studio). Then:

- Notes are sent only when you press Ask or one of its actions, and the panel says where they go.
- Journal entries are never sent unless you allow it.
- The lock on a note keeps that note out of every request.
- AI never changes a note by itself. You choose to add or replace, and can undo.

## Good to know

- Notes are stored in the browser on one device. There is no account or sync yet, so save a backup now and then.
- Notes and the API key are not encrypted. Anyone who can use the browser profile can read them. The key is left out of backups.

## Where things are

| File | What it holds |
| --- | --- |
| `js/app.js` | Pages, navigation, write or find |
| `js/editor.js` | Writing and reading a note |
| `js/ask.js`, `js/ai.js` | The Ask panel, and the AI providers |
| `js/store.js` | Saving, search, trash, backup |
| `js/markdown.js` | Markdown to safe HTML |
| `css/app.css` | The whole design; colors are at the top |

Fonts: Cardo and National Park, both under the SIL Open Font License (see `fonts/`).
