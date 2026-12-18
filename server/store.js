// Simple JSON persistence for config, schedule and templates.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CAPTIONS } from './captions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(__dirname, '..', 'data');

function filePath(name, dir = DATA_DIR) {
  return path.join(dir, `${name}.json`);
}

// The saved value, or a copy of `fallback` when there is none. A file that is
// there but cannot be read as JSON is copied aside first: the next save
// would overwrite it.
export function load(name, fallback, dir = DATA_DIR) {
  const file = filePath(name, dir);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') keepCorrupt(name, file, dir, err);
    return structuredClone(fallback);
  }
}

function keepCorrupt(name, file, dir, err) {
  const backup = path.join(dir, `${name}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  try {
    fs.copyFileSync(file, backup);
    console.warn(`${file} could not be read (${err.message}); using the defaults. The old file was kept as ${backup}`);
  } catch (copyErr) {
    console.warn(`${file} could not be read (${err.message}); using the defaults. Keeping a copy failed too: ${copyErr.message}`);
  }
}

export function save(name, value) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = filePath(name) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, filePath(name));
}

export const DEFAULT_CONFIG = {
  obs: { host: '127.0.0.1', port: 4455, password: '' },
  scene: '',
  mediaFolders: [],
  captions: DEFAULT_CAPTIONS,
  setupComplete: false,
};

export const DEFAULT_SCHEDULE = { layers: [], clips: [] };
export const DEFAULT_TEMPLATES = { templates: [] };
