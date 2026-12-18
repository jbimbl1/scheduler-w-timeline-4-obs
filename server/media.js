// Scans the configured media folders and classifies files.
import fs from 'node:fs/promises';
import path from 'node:path';

const VIDEO = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v', '.mpg', '.mpeg', '.ts', '.flv', '.wmv']);
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.tif', '.tiff', '.svg']);
const AUDIO = new Set(['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma', '.opus']);

export function classify(file) {
  const ext = path.extname(file).toLowerCase();
  if (VIDEO.has(ext)) return 'video';
  if (IMAGE.has(ext)) return 'image';
  if (AUDIO.has(ext)) return 'audio';
  return null;
}

async function walk(dir, root, out) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full, root, out);
    } else if (entry.isFile()) {
      const type = classify(entry.name);
      if (!type) continue;
      let size = 0;
      let mtime = 0;
      try {
        const st = await fs.stat(full);
        size = st.size;
        mtime = st.mtimeMs;
      } catch { /* ignore */ }
      out.push({
        path: full,
        name: entry.name,
        type,
        size,
        mtime,
        root,
        relative: path.relative(root, full),
      });
    }
  }
}

export async function scanFolders(folders) {
  const out = [];
  for (const folder of folders) {
    await walk(folder, folder, out);
  }
  out.sort((a, b) => a.relative.localeCompare(b.relative, undefined, { sensitivity: 'base' }));
  return out;
}

// ---------- durations ----------
// Reads the length of a video/audio file with music-metadata (MP4/MOV/M4V,
// MKV/WebM, MP3, FLAC, WAV, OGG, AAC, …) and falls back to ffprobe when it is
// on the PATH. Returns milliseconds, or null when unreadable.
const FULL_SCAN_MAX_BYTES = 200 * 1024 * 1024;
let mm = null;
// Quick pass reads container headers only; the full pass (which may read the
// whole file, e.g. MP3 without a duration header) is limited to smaller files.
async function parseWithMusicMetadata(file, size = 0) {
  try {
    mm = mm || (await import('music-metadata'));
    const quick = await mm.parseFile(file, { duration: false, skipCovers: true, skipPostHeaders: true });
    let s = quick?.format?.duration;
    if (!(Number.isFinite(s) && s > 0) && size > 0 && size <= FULL_SCAN_MAX_BYTES) {
      s = (await mm.parseFile(file, { duration: true, skipCovers: true, skipPostHeaders: true }))?.format?.duration;
    }
    return Number.isFinite(s) && s > 0 ? Math.round(s * 1000) : null;
  } catch {
    return null;
  }
}

// ffprobe: the bundled binary (@ffprobe-installer) or one on the PATH.
let ffprobeBin;
async function ffprobePath() {
  if (ffprobeBin !== undefined) return ffprobeBin;
  try { ffprobeBin = (await import('@ffprobe-installer/ffprobe')).default.path; } catch { ffprobeBin = 'ffprobe'; }
  return ffprobeBin;
}
let ffprobeBroken = false;
async function parseWithFfprobe(file) {
  if (ffprobeBroken) return null;
  const bin = await ffprobePath();
  const { execFile } = await import('node:child_process');
  return new Promise((resolve) => {
    // format duration first; fall back to the longest stream duration
    execFile(bin, ['-v', 'error', '-show_entries', 'format=duration:stream=duration', '-of', 'default=noprint_wrappers=1', file], { timeout: 30000, windowsHide: true }, (err, stdout) => {
      if (err && err.code === 'ENOENT') { ffprobeBroken = true; return resolve(null); }
      if (err) return resolve(null);
      let best = 0;
      for (const line of String(stdout).split(/\r?\n/)) {
        const m = /^duration=([\d.]+)/.exec(line.trim());
        if (m) best = Math.max(best, parseFloat(m[1]));
      }
      resolve(best > 0 ? Math.round(best * 1000) : null);
    });
  });
}

export async function probeDuration(file, size = 0) {
  return (await parseWithFfprobe(file)) ?? (await parseWithMusicMetadata(file, size));
}

const cacheKey = (f) => `${f.path}|${f.size}|${Math.round(f.mtime)}`;

// Fill `duration` on each file from the cache; returns the files still unknown.
export function applyCachedDurations(files, cache) {
  const missing = [];
  for (const f of files) {
    if (f.type === 'image') continue;
    const hit = cache[cacheKey(f)];
    if (hit !== undefined) f.duration = hit; else missing.push(f);
  }
  return missing;
}

// Probe the unknown files a few at a time, updating the cache as it goes.
export async function probeMissingDurations(files, cache, { concurrency = 3, onProgress } = {}) {
  const queue = [...files];
  let changed = false;
  const worker = async () => {
    while (queue.length) {
      const f = queue.shift();
      const ms = await probeDuration(f.path, f.size);
      f.duration = ms;
      cache[cacheKey(f)] = ms;
      changed = true;
      onProgress?.(f);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  return changed;
}

// The media list of the configured folders, with lengths read in the
// background. `onChange` runs when there is a new list or new lengths.
export class MediaLibrary {
  constructor({ getFolders, durations = {}, saveDurations = () => {}, onChange = () => {}, scan = scanFolders, probe = probeMissingDurations, log = console }) {
    this.getFolders = getFolders;
    this.durations = durations;
    this.saveDurations = saveDurations;
    this.onChange = onChange;
    this.scan = scan;
    this.probe = probe;
    this.log = log;
    this.files = [];
    this.scanned = false;  // has any scan completed? (the list may well be empty)
    this.scanning = null;  // the latest scan while it runs
    this.probing = null;
    this.scanCount = 0;
    this.shownScan = 0;    // number of the scan `files` comes from
  }

  // The current list. Scans only when no scan has completed yet; callers that
  // arrive meanwhile wait for the same one.
  async list() {
    if (!this.scanned) await (this.scanning || this.rescan());
    return this.files;
  }

  rescan() {
    const run = this.runScan().finally(() => { if (this.scanning === run) this.scanning = null; });
    this.scanning = run;
    return run;
  }

  async runScan() {
    const id = ++this.scanCount;
    const files = await this.scan(this.getFolders());
    if (id < this.shownScan) return this.files; // a scan started later was faster
    this.shownScan = id;
    this.files = files;
    this.scanned = true;
    const missing = applyCachedDurations(files, this.durations);
    this.onChange();
    this.probeMissing(missing);
    return this.files;
  }

  // Read the unknown lengths, one run at a time. Files that turn up while a
  // run is busy are picked up when it ends; unreadable ones are cached as
  // null, so they are not tried again.
  probeMissing(missing) {
    if (!missing.length || this.probing) return;
    this.probing = this.probe(missing, this.durations, { concurrency: 3 })
      .then((changed) => {
        this.probing = null;
        // a fresh array: plans made without the lengths are remembered per list
        this.files = [...this.files];
        const left = applyCachedDurations(this.files, this.durations);
        if (!changed) return;
        this.saveDurations();
        this.onChange();
        this.probeMissing(left);
      })
      .catch((err) => { this.probing = null; this.log.warn('duration probe:', err.message); });
  }
}

export function isInsideFolders(file, folders) {
  const resolved = path.resolve(file);
  return folders.some((f) => {
    const root = path.resolve(f);
    return resolved === root || resolved.startsWith(root + path.sep);
  });
}
