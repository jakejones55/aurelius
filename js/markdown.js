// A small Markdown renderer. All text is escaped before any markup is added, only
// http(s) and mailto links are allowed, and images from the web are never loaded.
// Images and files kept in Aurelius are written as ![name](file:id) and [name](file:id).

export const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const TAG = /(^|[\s(])#(\p{L}[\p{L}\p{N}_/-]*)/gu;
const WIKI = /\[\[([^[\]\n]+)\]\]/g;
const FILE = /(!?)\[([^\]\n]*)\]\(file:([\w-]{8,64})\)/g;
const TASK = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s?)/;

const withoutCode = (src) => src.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');

export function extractTags(src) {
  return [...new Set([...withoutCode(src).matchAll(TAG)].map((m) => m[2].toLowerCase()))];
}

export function extractLinks(src) {
  return [...new Set([...withoutCode(src).matchAll(WIKI)].map((m) => m[1].trim()))];
}

/** Ids of the images and files a note uses. */
export const extractFiles = (src) => [...new Set([...withoutCode(src).matchAll(FILE)].map((m) => m[3]))];

export const countWords = (src) => (src.replace(FILE, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;

/** Plain-text preview used in lists. */
export function excerpt(src, max = 160) {
  const text = src
    .replace(/```[a-z]*\n?/gi, '')
    .replace(FILE, '$2')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*\[[ xX]\]\s*/gm, '')
    .replace(WIKI, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]{1,3}(?=\S)|(?<=\S)[*_`~]{1,3}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? text.slice(0, max).replace(/\s+\S*$/, '') + '…' : text;
}

/** Flips the checkbox on one line of the source. */
export function toggleTask(src, line) {
  const lines = src.split('\n');
  if (lines[line] === undefined) return src;
  lines[line] = lines[line].replace(TASK, (_, a, mark, b) => a + (mark === ' ' ? 'x' : ' ') + b);
  return lines.join('\n');
}

function inline(raw) {
  const stash = [];
  const keep = (html) => `\u0000${stash.push(html) - 1}\u0000`;
  const anchor = (url, label) =>
    keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">`) + label + keep('</a>');

  let s = raw.replace(/\u0000/g, '');
  s = s.replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${escapeHtml(code)}</code>`));
  s = s.replace(WIKI, (_, t) =>
    keep(`<button type="button" class="wiki" data-wiki="${escapeHtml(t.trim())}">${escapeHtml(t.trim())}</button>`));
  s = s.replace(FILE, (_, image, name, id) => keep(image
    ? `<img data-file="${id}" alt="${escapeHtml(name)}">`
    : `<button type="button" class="file" data-file="${id}">${escapeHtml(name || 'File')}</button>`));
  s = s.replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, (_, label, url) => anchor(escapeHtml(url), label));
  s = s.replace(/\bhttps?:\/\/[^\s<>"\u0000]+[^\s<>"\u0000.,;:!?)\]]/g, (url) =>
    keep(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`));
  s = s.replace(TAG, (_, lead, tag) =>
    lead + keep(`<button type="button" class="tag" data-tag="${escapeHtml(tag.toLowerCase())}">#${escapeHtml(tag)}</button>`));
  s = escapeHtml(s)
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<del>$1</del>');
  // Kept fragments never contain other kept fragments, so one pass is enough.
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[i]);
}

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const indentOf = (s) => s.replace(/\t/g, '  ').length;

function list(lines, start) {
  const base = indentOf(lines[start].match(ITEM)[1]);
  const ordered = /\d/.test(lines[start].match(ITEM)[2]);
  const first = ordered ? parseInt(lines[start].match(ITEM)[2], 10) : 1;
  const items = [];
  let i = start;
  while (i < lines.length) {
    const m = lines[i].match(ITEM);
    if (!m) break;
    const depth = indentOf(m[1]);
    if (depth < base) break;
    if (depth > base) {
      const nested = list(lines, i);
      items[items.length - 1].child += nested.html;
      i = nested.next;
      continue;
    }
    if (/\d/.test(m[2]) !== ordered) break;
    const task = m[3].match(/^\[([ xX])\](?:\s+(.*))?$/);
    if (task) {
      const done = task[1] !== ' ';
      items.push({
        cls: done ? ' class="task done"' : ' class="task"',
        html: `<label><input type="checkbox" data-line="${i}"${done ? ' checked' : ''}><span>${inline(task[2] || '')}</span></label>`,
        child: '',
      });
    } else items.push({ cls: '', html: inline(m[3]), child: '' });
    i++;
  }
  const tag = ordered ? 'ol' : 'ul';
  const attr = ordered && first !== 1 ? ` start="${first}"` : '';
  return { html: `<${tag}${attr}>${items.map((x) => `<li${x.cls}>${x.html}${x.child}</li>`).join('')}</${tag}>`, next: i };
}

export function render(src) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  const special = (l) => /^\s*$|^#{1,6}\s|^```|^>|^\s*([-*_])(\s*\1){2,}\s*$/.test(l) || ITEM.test(l);
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (/^\s*$/.test(line)) i++;
    else if (/^```/.test(line)) {
      const code = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
    } else if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      // The note title is the page's h1, so headings inside a note start at h2.
      const level = Math.min(m[1].length + 1, 6);
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push('<hr>');
      i++;
    } else if (/^>/.test(line)) {
      const quote = [];
      for (; i < lines.length && /^>/.test(lines[i]); i++) quote.push(inline(lines[i].replace(/^>\s?/, '')));
      out.push(`<blockquote><p>${quote.join('<br>')}</p></blockquote>`);
    } else if (ITEM.test(line)) {
      const result = list(lines, i);
      out.push(result.html);
      i = result.next;
    } else {
      const para = [];
      do para.push(inline(lines[i++]));
      while (i < lines.length && !special(lines[i]));
      out.push(`<p>${para.join('<br>')}</p>`);
    }
  }
  return out.join('\n');
}
