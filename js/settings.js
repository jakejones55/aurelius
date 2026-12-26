// Preferences stay on this device and are never part of a backup, because they can hold an API key.
const KEY = 'aurelius.settings';
const defaults = {
  theme: 'system',
  sort: 'edited',
  view: 'list',
  ai: false,
  aiAsked: false,
  provider: 'anthropic',
  keys: {},
  models: {},
  localUrl: 'http://localhost:11434/v1',
  aiJournal: false,
  backupAt: 0,
  backupSnooze: 0,
};

let current = { ...defaults };
try {
  current = { ...defaults, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
} catch { /* storage unavailable: use defaults */ }

export const settings = () => current;

export function update(changes) {
  current = { ...current, ...changes };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch { /* kept for this visit only */ }
  applyTheme();
}

export function applyTheme() {
  if (current.theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = current.theme;
}
