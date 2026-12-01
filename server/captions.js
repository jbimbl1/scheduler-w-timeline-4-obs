// Music captions: "now" / "next" lower-thirds for music layers.
//
// A music video gets the caption sequence twice: shortly after it starts and
// shortly before it ends. Each sequence is: show the NOW bug (image + title +
// artist), hold, hide, pause, show the NEXT bug for the following song, hold,
// hide. The scheduler only writes the `text` of the two text sources and the
// `file` of the image source; font, size, colour and the show/hide
// transitions stay whatever was set in OBS.
import path from 'node:path';

export const DEFAULT_CLEANUP = [
  // bracketed groups that contain a noise word: (Official Video) [HD] (Lyric Video) …
  '\\s*[\\(\\[\\{][^()\\[\\]{}]*\\b(official|music\\s*video|lyric(s)?(\\s*video)?|video|audio|visuali[sz]er|hd|hq|4k|1080p|720p|60fps|remaster(ed)?|explicit|m\\/v|mv)\\b[^()\\[\\]{}]*[\\)\\]\\}]',
  // "| Official Video", "| Channel Name"
  '\\s*\\|.*$',
  // "- Official Video" at the end
  '\\s+[-\u2013\u2014]\\s*(official\\s*(music\\s*)?video|official\\s*audio|lyric\\s*video|music\\s*video)\\s*$',
  // bare phrases
  '\\b(official\\s+music\\s+video|official\\s+video|official\\s+audio|lyric\\s+video|music\\s+video)\\b',
  // quality tags
  '\\b(hd|hq|4k|1080p|720p|60fps)\\b',
];

export const DEFAULT_CAPTIONS = {
  enabled: false,
  layerIds: [],
  titleSource: 'music_title',
  subtitleSource: 'music_subtitle',
  imageSource: 'now_next',
  bugsFolder: '',
  nowImage: 'now.png',
  nextImage: 'next.png',
  startDelaySec: 5,
  endOffsetSec: 30,
  holdSec: 8,
  gapSec: 3,
  titlePrefix: '    ',
  cleanupPatterns: DEFAULT_CLEANUP,
};

const SEPARATORS = /^\s*[-\u2013\u2014|]+\s*|\s*[-\u2013\u2014|]+\s*$/g;

// Removes noise from a video title using a list of regex sources (case-insensitive).
export function cleanTitle(raw, patterns = DEFAULT_CLEANUP) {
  let s = String(raw || '');
  for (const p of patterns || []) {
    let re;
    try { re = new RegExp(p, 'gi'); } catch { continue; }
    s = s.replace(re, ' ');
  }
  s = s.replace(/\s+/g, ' ').trim();
  // strip stray leading/trailing separators left behind (possibly several)
  for (let i = 0; i < 3; i++) s = s.replace(SEPARATORS, '').trim();
  return s;
}

// "Artist - Title" → parts; no " - " → everything is the title.
export function splitArtistTitle(s) {
  const m = /^(.*?)\s+[-\u2013\u2014]\s+(.*)$/.exec(String(s || '').trim());
  if (!m) return { artist: '', title: String(s || '').trim() };
  return { artist: m[1].trim(), title: m[2].trim() };
}

// File name or path → { artist, title } from the cleaned base name.
export function describeFromName(nameOrPath, patterns = DEFAULT_CLEANUP) {
  const base = String(nameOrPath || '').split(/[\\/]/).pop() || '';
  const stem = base.replace(/\.[^.]+$/, '');
  return splitArtistTitle(cleanTitle(stem, patterns));
}

// Tags from the file when available (music-metadata), else the file name.
const tagCache = new Map();
let mm = null;
export async function describeMedia(media, patterns = DEFAULT_CLEANUP) {
  const fromName = describeFromName(media?.name || media?.path || '', patterns);
  if (!media?.path) return fromName;
  if (tagCache.has(media.path)) return tagCache.get(media.path) || fromName;
  let result = null;
  try {
    mm = mm || (await import('music-metadata'));
    const meta = await mm.parseFile(media.path, { duration: false, skipCovers: true, skipPostHeaders: true });
    const title = cleanTitle(meta?.common?.title || '', patterns);
    const artist = String(meta?.common?.artist || (meta?.common?.artists || []).join(', ') || '').trim();
    if (title) result = { artist: artist || fromName.artist, title };
  } catch { /* unreadable or no tags */ }
  tagCache.set(media.path, result);
  return result || fromName;
}

// Title/artist for whatever a clip plays, or null when it is not a song:
// media clips (video/audio files) and MPV instances with a single video.
// Playlist URLs play many songs the scheduler cannot see, so no captions.
export async function describeClip(clip, media, patterns = DEFAULT_CLEANUP) {
  if (!clip) return null;
  if (clip.kind === 'mpv') {
    const m = clip.mpv || {};
    if (m.kind === 'playlist' || !m.url) return null;
    const cleaned = cleanTitle(m.title || m.url, patterns);
    const parts = splitArtistTitle(cleaned);
    const artist = (m.artist || '').trim();
    if (!artist) return parts;
    // title already split by Fetch info ("Song - Remix" stays whole); an older
    // card may still hold "Artist - Song" with the artist repeated in front
    return { artist, title: parts.artist && parts.artist.toLowerCase() === artist.toLowerCase() ? parts.title : cleaned };
  }
  if (media?.role === 'ad' || media?.role === 'bumper') return null; // no now/next bugs over commercials or bumpers
  if (['browser', 'text', 'countdown', 'show'].includes(clip.kind)) return null;
  if (!media || media.type === 'image') return null;
  return describeMedia(media, patterns);
}

// Timeline of show/hide events for one clip. `now` drops events already past.
export function planCaptionSequence({ start, end, now, hasNext }, cfg) {
  const hold = Math.max(0, Number(cfg.holdSec)) * 1000;
  const gap = Math.max(0, Number(cfg.gapSec)) * 1000;
  const seqLen = hasNext ? 2 * hold + gap : hold;
  const seq = (t0) => {
    const ev = [{ at: t0, which: 'now', action: 'show' }, { at: t0 + hold, which: 'now', action: 'hide' }];
    if (hasNext) ev.push({ at: t0 + hold + gap, which: 'next', action: 'show' }, { at: t0 + 2 * hold + gap, which: 'next', action: 'hide' });
    return ev;
  };
  const events = [];
  const startAt = start + Math.max(0, Number(cfg.startDelaySec)) * 1000;
  if (startAt + seqLen <= end) events.push(...seq(startAt));
  const endAt = end - Math.max(0, Number(cfg.endOffsetSec)) * 1000;
  if (endAt >= startAt + seqLen + gap && endAt + seqLen <= end) events.push(...seq(endAt));
  return events.filter((e) => e.at >= now);
}

function num(v, def, { min = 0, allowZero = true } = {}) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || (!allowZero && n === 0)) return def;
  return n;
}

// Config from the settings form / file → complete, typed captions config.
export function sanitizeCaptions(c) {
  const d = DEFAULT_CAPTIONS;
  const src = c && typeof c === 'object' ? c : {};
  const str = (k) => (src[k] != null && String(src[k]).trim() !== '' ? String(src[k]).trim() : d[k]);
  let patterns = src.cleanupPatterns;
  if (typeof patterns === 'string') patterns = patterns.split(/\r?\n/);
  if (!Array.isArray(patterns)) patterns = d.cleanupPatterns;
  patterns = patterns.map((p) => String(p).trim()).filter(Boolean);
  let titlePrefix = d.titlePrefix;
  if (typeof src.titlePrefix === 'string') titlePrefix = src.titlePrefix;
  else if (src.titleIndent != null && src.titleIndent !== '') titlePrefix = ' '.repeat(num(src.titleIndent, d.titlePrefix.length));
  return {
    enabled: src.enabled === true || src.enabled === 'true' || src.enabled === 'yes' || src.enabled === 1,
    layerIds: Array.isArray(src.layerIds) ? src.layerIds.map(String) : [],
    titleSource: str('titleSource'),
    subtitleSource: str('subtitleSource'),
    imageSource: str('imageSource'),
    bugsFolder: src.bugsFolder != null ? String(src.bugsFolder).trim().replace(/^"|"$/g, '') : '',
    nowImage: str('nowImage'),
    nextImage: str('nextImage'),
    startDelaySec: num(src.startDelaySec, d.startDelaySec),
    endOffsetSec: num(src.endOffsetSec, d.endOffsetSec),
    holdSec: num(src.holdSec, d.holdSec, { allowZero: false }),
    gapSec: num(src.gapSec, d.gapSec),
    titlePrefix,
    cleanupPatterns: patterns,
  };
}

// Drives the OBS sources according to a plan. One runner per server.
export class CaptionRunner {
  constructor({ obs, getScene, log = console }) {
    this.obs = obs;
    this.getScene = getScene;
    this.log = log;
    this.timers = new Map();   // layerId → timer ids
    this.items = null;         // { title, subtitle, image } scene item ids
    this.itemsKey = '';
    this.visible = false;
    this.lastCfg = null;
    this.warnedMissing = '';
  }

  // Schedules the caption events for the clip that just started on a music layer.
  start({ layerId, start, end, now, next, cfg, at = Date.now() }) {
    this.cancel(layerId);
    this.lastCfg = cfg;
    const events = planCaptionSequence({ start, end, now: at, hasNext: !!next }, cfg);
    const ids = [];
    for (const ev of events) {
      const info = ev.which === 'now' ? now : next;
      const id = setTimeout(() => {
        const run = ev.action === 'show' ? this.show(info, ev.which, cfg) : this.hide(cfg);
        run.catch((err) => this.log.warn(`captions: ${err.message}`));
      }, Math.max(0, ev.at - at));
      ids.push(id);
    }
    this.timers.set(layerId, ids);
    if (events.length) this.log.info(`captions on ${layerId}: ${events.length} events, now "${now?.title}"${next ? `, next "${next.title}"` : ''}`);
  }

  cancel(layerId) {
    for (const id of this.timers.get(layerId) || []) clearTimeout(id);
    this.timers.delete(layerId);
  }

  // Cancels pending events for the layer and hides the captions if showing.
  async stop(layerId) {
    this.cancel(layerId);
    if (this.visible && this.lastCfg) await this.hide(this.lastCfg);
  }

  async resolveItems(cfg) {
    const key = `${cfg.titleSource}|${cfg.subtitleSource}|${cfg.imageSource}`;
    if (this.items && this.itemsKey === key) return this.items;
    const sources = await this.obs.getSceneSources(this.getScene());
    const byName = new Map(sources.map((s) => [s.sourceName, s.sceneItemId]));
    const items = { title: byName.get(cfg.titleSource), subtitle: byName.get(cfg.subtitleSource), image: byName.get(cfg.imageSource) };
    const missing = [['title', cfg.titleSource], ['subtitle', cfg.subtitleSource], ['image', cfg.imageSource]].filter(([k]) => items[k] == null).map(([, n]) => n);
    if (missing.length) {
      if (this.warnedMissing !== key) {
        this.warnedMissing = key;
        this.log.warn(`captions: source(s) not found in scene "${this.getScene()}": ${missing.join(', ')}`);
      }
      return null;
    }
    this.items = items;
    this.itemsKey = key;
    return items;
  }

  async show(info, which, cfg) {
    const items = await this.resolveItems(cfg);
    if (!items) return;
    const file = path.join(cfg.bugsFolder || '', which === 'now' ? cfg.nowImage : cfg.nextImage);
    const scene = this.getScene();
    const set = (inputName, inputSettings) => this.obs.call('SetInputSettings', { inputName, inputSettings, overlay: true });
    await set(cfg.imageSource, { file });
    await set(cfg.titleSource, { text: `${cfg.titlePrefix || ''}${info?.title || ''}` });
    await set(cfg.subtitleSource, { text: info?.artist || '' });
    await this.obs.setItemEnabled(scene, items.image, true);
    await this.obs.setItemEnabled(scene, items.title, true);
    await this.obs.setItemEnabled(scene, items.subtitle, true);
    this.visible = true;
  }

  async hide(cfg) {
    const items = this.items || (await this.resolveItems(cfg));
    this.visible = false;
    if (!items) return;
    const scene = this.getScene();
    for (const id of [items.image, items.title, items.subtitle]) {
      try { await this.obs.setItemEnabled(scene, id, false); } catch { /* ignore */ }
    }
  }

  // Forget cached scene item ids (after a scene sync).
  reset() { this.items = null; this.itemsKey = ''; this.warnedMissing = ''; }
}
