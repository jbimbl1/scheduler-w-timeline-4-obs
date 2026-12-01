// Simple JSON persistence for config, schedule and templates.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CAPTIONS } from './captions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(__dirname, '..', 'data');

function filePath(name) {
  return path.join(DATA_DIR, `${name}.json`);
}

export function load(name, fallback) {
  try {
    const raw = fs.readFileSync(filePath(name), 'utf8');
    return JSON.parse(raw);
  } catch {
    return structuredClone(fallback);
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
