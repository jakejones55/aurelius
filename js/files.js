// Adding images and files to a note, and showing them while reading.
import { h, toast } from './ui.js';
import * as store from './store.js';

const LARGEST = 10 * 1024 * 1024;
const LONGEST_SIDE = 2000;

/** Makes a photo smaller. Drawing it again also leaves out its hidden details, such as where it was taken. */
async function shrink(file) {
  const picture = await createImageBitmap(file);
  const scale = Math.min(1, LONGEST_SIDE / Math.max(picture.width, picture.height));
  const canvas = h('canvas', { width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale)) });
  canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  // Browsers that can't write WebP answer with PNG, which is fine too.
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error())), 'image/webp', 0.85));
}

/** Stores files and returns the Markdown that shows them. */
export async function keepFiles(files) {
  const out = [];
  for (const file of files) {
    const image = file.type.startsWith('image/');
    try {
      let blob = file;
      if (image && file.type !== 'image/gif') {
        try { blob = await shrink(file); } catch { throw new Error(`${file.name} is a kind of image this browser can’t read.`); }
      }
      if (blob.size > LARGEST) throw new Error(`${file.name} is larger than 10 MB.`);
      const name = (file.name || 'Image').replace(/[[\]\n]/g, ' ').trim();
      const kept = await store.addFile({ name, type: blob.type, data: new Uint8Array(await blob.arrayBuffer()) });
      out.push(image ? `![${name.replace(/\.[^.]+$/, '')}](file:${kept.id})` : `[${name}](file:${kept.id})`);
    } catch (err) { toast(err.message || 'That file couldn’t be added.'); }
  }
  return out.join('\n');
}

let shown = [];
/** Fills in the images of a rendered note. */
export async function showImages(view) {
  for (const url of shown) URL.revokeObjectURL(url);
  shown = [];
  for (const img of view.querySelectorAll('img[data-file]')) {
    const file = await store.getFile(img.dataset.file).catch(() => null);
    if (!img.isConnected && !view.contains(img)) continue;
    if (!file || !file.type.startsWith('image/')) {
      img.replaceWith(h('span.missing', `${img.alt || 'Image'} isn’t on this device yet`));
      continue;
    }
    const url = URL.createObjectURL(new Blob([file.data], { type: file.type }));
    shown.push(url);
    img.src = url;
  }
}

export function download(name, type, data) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function saveFile(id) {
  const file = await store.getFile(id);
  if (!file) { toast('That file isn’t on this device yet'); return; }
  download(file.name, 'application/octet-stream', file.data); // Never opened as a page inside the app.
}
