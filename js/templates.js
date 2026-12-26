// Templates are ordinary notes kept in a notebook called "Templates", plus a few to start from.
import { toKey, fullDate, clock } from './dates.js';
import * as store from './store.js';

export const NOTEBOOK = 'Templates';
const STARTERS = [
  { title: 'Meeting', body: '{{date}}, {{time}}\n\n## Who\n\n\n## Notes\n\n\n## Next steps\n\n- [ ] ' },
  { title: 'Week in review', body: 'Week of {{date}}\n\n## What went well\n\n\n## What was hard\n\n\n## Next week\n\n- [ ] ' },
  { title: 'Project', body: '## What done looks like\n\n\n## Steps\n\n- [ ] \n\n## Notes\n\n' },
];

export const fill = (text, now = Date.now()) => text.replaceAll('{{date}}', fullDate(toKey(new Date(now)))).replaceAll('{{time}}', clock(now));

export function templates() {
  const book = store.findNotebook(NOTEBOOK);
  const own = book ? store.search('', { notebook: book, sort: 'title' }).map((n) => ({ title: n.title.trim() || 'Untitled', body: n.body, private: n.private, own: true })) : [];
  return [...own, ...STARTERS.filter((s) => !own.some((o) => o.title.toLowerCase() === s.title.toLowerCase()))];
}
