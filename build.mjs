// Copies only what the app needs into dist/, ready for any static host: `npm run build`
import { cp, mkdir, rm } from 'node:fs/promises';

const out = new URL('dist/', import.meta.url);
await rm(out, { recursive: true, force: true });
await mkdir(out);
for (const name of ['index.html', 'manifest.webmanifest', 'sw.js', 'css', 'js', 'fonts', 'icons']) {
  await cp(new URL(name, import.meta.url), new URL(name, out), { recursive: true });
}
console.log('Built dist/');
