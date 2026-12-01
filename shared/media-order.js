// Ordering of media files and folder-based (sequence / random) selection.
// Shared by server and browser.

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const naturalCompare = (a, b) => collator.compare(a, b);

const SEP = /[\\/]+/;
export function normalizePath(p) { return String(p || '').replace(/[\\/]+$/, ''); }

export function isUnder(file, folder) {
  const f = normalizePath(file).toLowerCase();
  const d = normalizePath(folder).toLowerCase();
  return f.startsWith(d + '\\') || f.startsWith(d + '/');
}

// Files inside `folder` (recursive), ordered naturally by their path parts so
// "Season 2/Episode 10" follows "Season 2/Episode 9".
// Memoized per media list (the list is replaced on every rescan): the timeline
// and the playout engine ask for the same folder many times per second.
const memo = new WeakMap();
export function folderFiles(allFiles, folder, types = null) {
  let byKey = memo.get(allFiles);
  if (!byKey) { byKey = new Map(); memo.set(allFiles, byKey); }
  const key = `${normalizePath(folder).toLowerCase()}|${types ? types.join(',') : '*'}`;
  const hit = byKey.get(key);
  if (hit) return hit;
  const result = folderFilesUncached(allFiles, folder, types);
  byKey.set(key, result);
  return result;
}

function folderFilesUncached(allFiles, folder, types) {
  const list = allFiles.filter((f) => isUnder(f.path, folder) && (!types || types.includes(f.type)));
  const rel = (f) => normalizePath(f.path).slice(normalizePath(folder).length + 1).split(SEP);
  return list.sort((a, b) => {
    const pa = rel(a), pb = rel(b);
    const n = Math.min(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
      // folders (non-last parts) sort before files at the same level
      const aIsDir = i < pa.length - 1, bIsDir = i < pb.length - 1;
      if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
      const c = naturalCompare(pa[i], pb[i]);
      if (c) return c;
    }
    return pa.length - pb.length;
  });
}

// ---- TV episode numbering ----------------------------------------------
// Reads season/episode numbers from a file's path relative to the show folder:
//   "Show.S01E02.mkv", "s1e2", "S01 E02", "S01.E02", "1x02",
//   "Season 1/03 - Title.mkv", "Season 1/Episode 3.mkv", "Season 1/E03.mkv",
//   "Show/Series 2/Ep 4.mkv". Multi-episode files (S01E01E02, S01E01-E02)
//   count as their first episode. Season 0 / "Specials" is season 0.
// Returns { season, episode } or null.
export const SXE = /(?:^|[^a-z0-9])s(\d{1,3})[ ._-]*e(\d{1,4})(?![0-9])/i;
export const NXN = /(?:^|[^a-z0-9])(\d{1,2})x(\d{1,4})(?![0-9])/i;
export const SEASON_DIR = /^(?:season|series|staffel|saison|temporada|s)[ ._-]*(\d{1,3})(?:\D.*)?$/i;
export const SPECIALS_DIR = /^specials?$/i;
export const EP_ONLY = /(?:^|[^a-z0-9])(?:e|ep|episode)[ ._-]*(\d{1,4})(?![0-9])/i;
export const LEADING_NUM = /^(\d{1,3})(?![0-9])(?:[ ._)-]|$)/;

export function episodeInfo(relPath) {
  const parts = String(relPath || '').split(SEP).filter(Boolean);
  if (!parts.length) return null;
  const file = parts[parts.length - 1].replace(/\.[^.]+$/, '');
  let m = file.match(SXE) || file.match(NXN);
  if (m) return { season: +m[1], episode: +m[2] };
  // season from the nearest folder named like "Season 2" / "Specials"
  let season = null;
  for (let i = parts.length - 2; i >= 0 && season === null; i--) {
    const sm = parts[i].match(SEASON_DIR);
    if (sm) season = +sm[1];
    else if (SPECIALS_DIR.test(parts[i])) season = 0;
    else {
      const dm = parts[i].match(SXE); // e.g. a folder per episode "Show S01E02/"
      if (dm) return { season: +dm[1], episode: +dm[2] };
    }
  }
  if (season === null) return null;
  m = file.match(EP_ONLY) || file.match(LEADING_NUM);
  return m ? { season, episode: +m[1] } : null;
}

// Short label like "S01E02", or '' when the path has no episode numbering.
export function episodeLabel(relPath) {
  const e = episodeInfo(relPath);
  return e ? `S${String(e.season).padStart(2, '0')}E${String(e.episode).padStart(2, '0')}` : '';
}

// Orders a show folder's files for TV playback: numbered episodes first, by
// season then episode (specials, season 0, after the regular seasons), then
// any files without numbering in natural path order. `files` must already be
// in natural path order (folderFiles); the sort is stable.
export function episodeOrder(files, folder) {
  const base = normalizePath(folder).length + 1;
  const keyed = files.map((f, i) => ({ f, i, e: episodeInfo(normalizePath(f.path).slice(base)) }));
  const seasonRank = (s) => (s === 0 ? Infinity : s);
  keyed.sort((a, b) => {
    if (!a.e || !b.e) return (a.e ? 0 : 1) - (b.e ? 0 : 1) || a.i - b.i;
    return seasonRank(a.e.season) - seasonRank(b.e.season) || a.e.episode - b.e.episode || a.i - b.i;
  });
  return keyed.map((k) => k.f);
}

// folderFiles in episode order (see episodeOrder), memoized the same way.
const episodeMemo = new WeakMap();
export function episodeFiles(allFiles, folder, types = null) {
  const list = folderFiles(allFiles, folder, types);
  let hit = episodeMemo.get(list);
  if (!hit) { hit = episodeOrder(list, folder); episodeMemo.set(list, hit); }
  return hit;
}

// The file list a folder instance picks from: Sequence plays in episode
// order; Random keeps the plain folder order (its picks stay as they were).
export const INSTANCE_TYPES = ['video', 'audio', 'image'];
export function instanceFiles(allFiles, media) {
  return media?.mode === 'sequence'
    ? episodeFiles(allFiles, media.path, INSTANCE_TYPES)
    : folderFiles(allFiles, media?.path, INSTANCE_TYPES);
}

// Deterministic pseudo-random in [0, 1) from a string seed.
export function seededRandom(seed) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// Which file plays for occurrence `index` of a clip.
//   mode 'file'     → the file itself
//   mode 'sequence' → episode (startIndex + index) mod N
//   mode 'random'   → seeded pick, so UI and playout agree
export function pickForOccurrence(files, media, index, seedKey = '') {
  if (!media) return null;
  if (media.mode !== 'sequence' && media.mode !== 'random') return media;
  if (!files.length) return null;
  let i;
  if (media.mode === 'sequence') i = ((media.startIndex || 0) + index) % files.length;
  else i = Math.floor(seededRandom(`${seedKey}:${index}`) * files.length);
  const f = files[i];
  return { ...media, mode: media.mode, path: f.path, name: f.name, type: f.type, episode: i + 1, total: files.length, folder: media.path };
}
