// Canvas timeline: a 24-hour (zoomable) window that keeps scrolling so the
// "Now" pin stays put while the past slides off to the left.
// In `static` mode (template editor) the origin is fixed and there is no pin.
import { occurrencesBetween, isRepeating } from '/shared/occurrences.js';
import { programTitle } from '/shared/video-plan.js';
import { closePlaylistGaps, reorderPlaylistCard, playlistCards } from '/shared/mpv-playlist.js';
import { TYPE_ICONS } from './type-icons.js';

// A programme part on a Video Instance card is labelled with exactly what the
// app sends to program_title for it (the title template, in capitals).
const titleCache = new Map();
function cardTitle(clip, seg) {
  const key = JSON.stringify([clip.video?.overlay?.titleTemplate ?? null, clip.video?.folder || '', seg.path, seg.part || 1]);
  let n = titleCache.get(key);
  if (n == null) {
    // empty title template: fall back to the file name
    n = programTitle(clip, seg) || String(seg.name || '').replace(/\.[^.]+$/, '');
    if (titleCache.size > 5000) titleCache.clear();
    titleCache.set(key, n);
  }
  return n;
}

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const DEFAULT_SPAN = DAY;
const MIN_SPAN = 30 * SEC;
const MAX_SPAN = 7 * DAY;
const ZOOM_LEVELS = [30 * SEC, MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 3 * DAY, 7 * DAY];
const TICK_STEPS = [SEC, 2 * SEC, 5 * SEC, 10 * SEC, 15 * SEC, 30 * SEC, MIN, 2 * MIN, 5 * MIN, 10 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY];

const HEADER_W = 184;
const TOGGLE_W = 30;   // per-layer auto-hide switch in the header
const LABEL_H = 26;
const RULER_H = 34;
const TRACK_H = 88;
const MIN_TRACK_H = 40;
const PIN_FRACTION = 0.22;
const SNAP_PX = 8;
const EDGE_PX = 7;
const BADGE_R = 8;
const BADGE_INSET = 3;     // gap between the × badge and the card's top / right edge
const BADGE_ROOM = 22;     // text keeps this clear beside a visible badge
const PAD_R = 3;   // card corner radius
const MIN_CARD_PX = 8;
const TOOLTIP_MAX_W = 480;
const ICON_PX = 12;
const TRACKS_FOOT = 28;    // free space under the last layer (the pin's foot)
const SCROLLBAR_W = 10;
const SCROLL_EDGE_PX = 24; // dragging this close to the top / bottom scrolls the layers
const SCROLL_STEP_PX = 8;  // ...by this much per frame
const VIDEO_HEAD_H = 20;   // name strip of a video card
const VIDEO_FOOT_H = 16;   // its time strip

const COLORS = {
  video: { fill: '#2f58b8', edge: '#6f9bff', text: '#eaf0ff' },
  image: { fill: '#23804f', edge: '#5fd396', text: '#e8fff1' },
  audio: { fill: '#6b43c9', edge: '#b08cff', text: '#f1e9ff' },
  folder: { fill: '#a3561a', edge: '#ffb067', text: '#fff3e8' },
  browser: { fill: '#1a7688', edge: '#5fd6ea', text: '#e8fbff' },
  text: { fill: '#a8326f', edge: '#ff7ab8', text: '#fff0f7' },
  countdown: { fill: '#b03a3a', edge: '#ff8a7a', text: '#fff0ee' },
  show: { fill: '#4a5563', edge: '#9aa6b8', text: '#f2f5f9' },
  mpv: { fill: '#8a3fb5', edge: '#d08cff', text: '#f7ecff' },
  tv: { fill: '#2b4a8f', edge: '#7fa6ff', text: '#eef3ff' },
  other: { fill: '#555c68', edge: '#8a93a1', text: '#eef' },
};

export const uid = (p = 'c') => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

const pad2 = (n) => String(n).padStart(2, '0');
export function fmtTime(t, withSeconds) {
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}${withSeconds ? ':' + pad2(d.getSeconds()) : ''}`;
}
function fmtDay(t) {
  return new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}
function startOfLocalDay(t) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }

// Ruler ticks every `step` from just before `from` up to `to`. Days are 23 or
// 25 hours long when the clocks change, so every local day is walked on its
// own: steps of hours sit on clock hours, shorter ones count from midnight.
function* dayTicks(step, from, to) {
  for (let day = startOfLocalDay(from); day <= to;) {
    const d = new Date(day);
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    if (step > HOUR) {
      for (let h = 0; h < 24; h += step / HOUR) {
        const t = h ? new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime() : day;
        if (h && new Date(t).getHours() !== h) continue;   // an hour the clocks skip
        if (t + step > from && t <= to) yield t;
      }
    } else {
      for (let t = day + Math.max(0, Math.floor((from - day) / step)) * step; t < next && t <= to; t += step) yield t;
    }
    day = next;
  }
}
export function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}h${pad2(m)}m${pad2(r)}s` : m ? `${m}m${pad2(r)}s` : `${r}s`;
}
export function describeSpan(ms) {
  if (ms >= DAY) { const d = +(ms / DAY).toFixed(1); return d === 1 ? '24h' : `${d}d`; }
  if (ms >= HOUR) return `${+(ms / HOUR).toFixed(1)}h`;
  if (ms >= MIN) return `${+(ms / MIN).toFixed(1)}m`;
  return `${Math.round(ms / SEC)}s`;
}
export function clipColorKey(clip) {
  if (clip.kind === 'video') return 'tv';
  if (['browser', 'text', 'countdown', 'show', 'mpv'].includes(clip.kind)) return clip.kind;
  const m = clip.media;
  if (!m) return 'other';
  if (m.mode === 'sequence' || m.mode === 'random') return 'folder';
  return m.type || 'other';
}
// Only these can start part-way in; a seek means nothing for a text, a page,
// an image, a shown source or a Video Instance (it plans its own content).
function canSeek(clip) {
  if (clip.kind === 'mpv' || clip.kind === 'countdown') return true;
  return (!clip.kind || clip.kind === 'media') && !!clip.media && clip.media.type !== 'image';
}
const seekOf = (clip) => (canSeek(clip) && clip.offset > 0 ? Math.round(clip.offset) : 0);

// The glyph of a card's type (none for media files and folders).
const iconPaths = new Map();
function iconPath(key) {
  if (!TYPE_ICONS[key]) return null;
  if (!iconPaths.has(key)) iconPaths.set(key, new Path2D(TYPE_ICONS[key]));
  return iconPaths.get(key);
}

// Text cut with "…" to a width. Remembered, because the same labels are drawn
// again every frame. `chars` is how much of the text is left.
const fitCache = new Map();
function fitString(ctx, text, maxW) {
  const t = String(text ?? '');
  const max = Math.floor(maxW);
  const key = `${max}|${ctx.font}|${t}`;
  let fit = fitCache.get(key);
  if (fit) return fit;
  if (ctx.measureText(t).width <= max) fit = { text: t, cut: false, chars: t.length };
  else {
    let lo = 0, hi = t.length - 1;   // the longest start that fits with the "…"
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(t.slice(0, mid) + '…').width <= max) lo = mid; else hi = mid - 1;
    }
    if (/[\uD800-\uDBFF]/.test(t[lo - 1] || '')) lo--;   // never half an emoji
    const head = t.slice(0, Math.max(0, lo)).trimEnd();
    fit = { text: head ? head + '…' : '', cut: true, chars: head.length };
  }
  if (fitCache.size > 5000) fitCache.clear();
  fitCache.set(key, fit);
  return fit;
}

export class Timeline {
  constructor(canvas, handlers = {}, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.h = handlers;              // onChange, onSelect, onEdit, onContext, onDrop, onZoom, onView, onHistory, describe
    this.static = !!options.static;
    this.origin = options.origin ?? startOfLocalDay(Date.now());
    this.layers = [];
    this.clips = [];
    this.selection = new Set();
    this.tool = 'select';
    this.snap = true;
    this.span = options.span ?? DEFAULT_SPAN;
    this.defaultSpan = this.span;
    this.offset = 0;                // pan relative to "now" (ms)
    this.scrollY = 0;               // layers scrolled off the top (px)
    this.history = [];
    this.future = [];
    this.drag = null;
    this.hover = null;
    this.dropHint = null;
    this.playing = {};
    this.occCache = null;
    this.dpr = window.devicePixelRatio || 1;

    this.bindEvents();
    this.resize();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    // Redraw only when something changed or the clock moved the content by
    // at least half a pixel (every ~40 s at the 24 h zoom, every frame when
    // zoomed right in). Interaction and data changes mark the view dirty.
    this.dirty = true;
    this.lastDrawNow = null;
    const loop = () => {
      if (this.canvas.isConnected && this.canvas.offsetParent !== null) {
        this.autoScroll();
        // The pin is fixed and the content slides, so measure how far the
        // content has moved (in pixels) since the last frame: a fraction of a
        // pixel every ~40 s at the 24 h zoom, every frame when zoomed right in.
        const moved = this.lastDrawNow == null ? Infinity : Math.abs(this.now() - this.lastDrawNow) * this.pxPerMs;
        // ...and at least once a second so live/past styling flips on time.
        if (this.dirty || moved >= 0.25 || Date.now() - (this.lastDrawAt || 0) > 1000) this.draw();
      }
      this.raf = requestAnimationFrame(loop);
    };
    loop();
  }

  // ------------------------------------------------------------ data
  setSchedule({ layers, clips }, { keepHistory = true } = {}) {
    if (this.editDrag()) this.drag = null;   // the new schedule wins over a half-done drag
    this.layers = layers || [];
    this.clips = (clips || []).map((c) => ({ ...c }));
    if (!keepHistory) { this.history = []; this.future = []; }
    this.refreshSelection();
    this.historyChanged();
  }
  // A copy, so a save that waits a moment never picks up the half-way
  // positions of a drag started meanwhile (during one: the state before it).
  schedule() {
    return { layers: structuredClone(this.layers), clips: this.editDrag() ? JSON.parse(this.lastSnap) : structuredClone(this.clips) };
  }
  // After the cards were swapped as a whole: forget selected ones that are gone.
  refreshSelection() {
    this.dirty = true;
    this.occCache = null;
    const ids = new Set(this.clips.map((c) => c.id));
    for (const id of [...this.selection]) if (!ids.has(id)) this.selection.delete(id);
    this.h.onSelect?.(this.selected());
  }
  selected() { return this.clips.filter((c) => this.selection.has(c.id)); }
  setPlaying(map) { this.playing = map || {}; this.dirty = true; }
  clipById(id) { return this.clips.find((c) => c.id === id); }

  snapshot() { return JSON.stringify(this.clips); }
  pushHistory(snap) {
    if (snap == null) return;
    this.history.push(snap);
    if (this.history.length > 60) this.history.shift();
    this.future = [];
    this.historyChanged();
  }
  historyChanged() { this.h.onHistory?.({ canUndo: this.history.length > 0, canRedo: this.future.length > 0 }); }
  commit(snapBefore) {
    this.dirty = true;
    if (snapBefore !== this.snapshot()) {
      this.pushHistory(snapBefore);
      this.h.onChange?.(this.schedule());
    }
  }
  undo() { this.stepHistory(this.history, this.future); }
  redo() { this.stepHistory(this.future, this.history); }
  stepHistory(from, to) {
    this.dropEditDrag();
    if (!from.length) return;
    to.push(this.snapshot());
    this.clips = JSON.parse(from.pop());
    this.refreshSelection();
    this.historyChanged();
    this.h.onChange?.(this.schedule());
  }

  // ------------------------------------------------------------ drags
  isDragging() { return !!this.drag; }
  // The drag when it is one that changes cards (move or trim), else null.
  editDrag() { return this.drag?.orig ? this.drag : null; }
  // Drop the drag and put everything back as it was before it.
  // Returns true when there was one.
  cancelDrag() {
    const d = this.drag;
    if (!d) return false;
    this.drag = null;
    this.dirty = true;
    if (d.mode === 'pan') { this.offset = d.offset0; this.viewChanged(); }
    else if (d.mode === 'vscroll') this.scrollTo(d.scroll0);
    else {
      if (d.mode === 'marquee') this.selection = d.selBefore; else this.clips = JSON.parse(this.lastSnap);
      this.refreshSelection();
    }
    return true;
  }
  // Called before anything else changes the cards.
  dropEditDrag() { if (this.editDrag()) this.cancelDrag(); }

  addClips(list) {
    this.dropEditDrag();
    const before = this.snapshot();
    this.clips.push(...list);
    this.selection = new Set(list.map((c) => c.id));
    this.commit(before);
    this.h.onSelect?.(this.selected());
  }
  deleteSelected() {
    this.dropEditDrag();
    if (!this.selection.size) return;
    const before = this.snapshot();
    const removed = this.clips.filter((c) => this.selection.has(c.id));
    this.clips = this.clips.filter((c) => !this.selection.has(c.id));
    closePlaylistGaps(this.clips, removed);   // the rest of an MPV playlist closes up
    this.selection.clear();
    this.commit(before);
    this.h.onSelect?.([]);
  }
  deleteClip(id) {
    this.dropEditDrag();
    const before = this.snapshot();
    const removed = this.clips.filter((c) => c.id === id);
    this.clips = this.clips.filter((c) => c.id !== id);
    closePlaylistGaps(this.clips, removed);
    this.selection.delete(id);
    this.commit(before);
    this.h.onSelect?.(this.selected());
  }
  // The copies go right after the selection as a whole, keeping their spacing.
  duplicateSelected() {
    this.dropEditDrag();
    const sel = this.selected();
    if (!sel.length) return;
    const before = this.snapshot();
    const span = Math.max(...sel.map((c) => c.start + c.duration)) - Math.min(...sel.map((c) => c.start));
    const idMap = new Map();
    // cards that shared a group, playlist or random seed share a new one
    const remap = (copy, field, prefix) => {
      if (!copy[field]) return;
      const k = `${field}:${copy[field]}`;
      if (!idMap.has(k)) idMap.set(k, uid(prefix));
      copy[field] = idMap.get(k);
    };
    const copies = sel.map((c) => {
      const copy = { ...structuredClone(c), id: uid(), start: c.start + span };
      remap(copy, 'groupId', 'g');
      remap(copy, 'playlistId', 'pl');
      remap(copy, 'seedId', 'c');
      return copy;
    });
    this.clips.push(...copies);
    this.selection = new Set(copies.map((c) => c.id));
    this.commit(before);
    this.h.onSelect?.(this.selected());
  }
  // Split a clip at absolute time `at` within occurrence `occ` (defaults to the base occurrence).
  // The right half keeps playing from where the split happened (seek offset).
  splitClip(clip, at, occ = null) {
    const before = this.snapshot();
    this.cutClip(clip, at, occ);
    this.commit(before);
  }
  // One undo step for the whole selection.
  splitSelectedAtNow() {
    this.dropEditDrag();
    const now = this.now();
    const before = this.snapshot();
    for (const c of this.selected()) {
      const occ = occurrencesBetween(c, now, now + 1)[0];
      if (occ) this.cutClip(c, now, occ);
    }
    this.commit(before);
  }
  cutClip(clip, at, occ) {
    const occStart = occ ? occ.start : clip.start;
    const rel = Math.round(at - occStart);
    if (rel <= 0 || rel >= clip.duration) return;
    // a random folder picks by seed: both halves must keep playing the same file
    if (clip.kind !== 'video') clip.seedId = clip.seedId || clip.id;
    clip.offset = seekOf(clip);
    const right = { ...structuredClone(clip), id: uid(), start: clip.start + rel, duration: clip.duration - rel, offset: canSeek(clip) ? clip.offset + rel : 0 };
    clip.duration = rel;
    this.clips.push(right);
  }
  updateClip(id, patch) {
    const clip = this.clipById(id);
    if (!clip) return;
    const d = this.editDrag();
    if (d) {
      // A dropped file's length can arrive while a card is being dragged: it
      // goes in underneath, as its own undo step, and the drag carries on.
      const base = JSON.parse(this.lastSnap);
      this.pushHistory(this.lastSnap);
      Object.assign(base.find((c) => c.id === id) || {}, patch);
      this.lastSnap = JSON.stringify(base);
      Object.assign(clip, patch);
      if (d.orig.has(id)) Object.assign(d.orig.get(id), patch);
      this.dirty = true;
      this.h.onChange?.(this.schedule());
      return;
    }
    const before = this.snapshot();
    Object.assign(clip, patch);
    this.commit(before);
  }
  // Swap one clip for several (an MPV playlist card edited into playlist mode).
  replaceWith(id, list) {
    this.dropEditDrag();
    const i = this.clips.findIndex((c) => c.id === id);
    if (i < 0) return;
    const before = this.snapshot();
    this.clips.splice(i, 1, ...list);
    this.selection = new Set(list.map((c) => c.id));
    this.commit(before);
  }
  replaceClip(id, next) {
    this.dropEditDrag();
    const i = this.clips.findIndex((c) => c.id === id);
    if (i < 0) return;
    const before = this.snapshot();
    this.clips[i] = { ...next, id };
    this.commit(before);
  }
  selectAll() { this.dirty = true; this.selection = new Set(this.clips.map((c) => c.id)); this.h.onSelect?.(this.selected()); }
  clearSelection() { this.dirty = true; this.selection.clear(); this.h.onSelect?.([]); }
  selectGroup(clip, additive = false) {
    const ids = clip.groupId ? this.clips.filter((c) => c.groupId === clip.groupId).map((c) => c.id) : [clip.id];
    this.dirty = true;
    if (!additive) this.selection = new Set(ids);
    else for (const id of ids) this.selection.add(id);
  }

  // MPV playlist cards after a drag: one card dropped inside its playlist's
  // run takes that slot and the run is repacked back to back; dropped outside
  // the run it leaves the playlist and the run closes up. Trimming a card's
  // end moves the songs after it along.
  finishPlaylistEdit(d) {
    const clip = this.clipById(d.grabbed);
    const o = d.orig.get(d.grabbed);
    if (!clip?.playlistId || !o) return;
    if (d.mode === 'trimR') {
      const delta = clip.duration - o.duration;
      for (const c of playlistCards(this.clips, clip.playlistId, clip.layerId)) if (c.id !== clip.id && c.start >= o.start + o.duration) c.start += delta;
      return;
    }
    if (d.mode !== 'move' || d.ids.length !== 1) return;
    const siblings = playlistCards(this.clips, clip.playlistId, o.layerId).filter((c) => c.id !== clip.id);
    if (!siblings.length) return;
    const runStart = Math.min(o.start, siblings[0].start);
    if (clip.layerId === o.layerId && reorderPlaylistCard(this.clips, clip, runStart)) return;
    // pulled out of the playlist
    closePlaylistGaps(siblings, [{ ...clip, start: o.start, layerId: o.layerId }]);
    delete clip.playlistId;
  }

  // ------------------------------------------------------------ geometry
  now() { return this.static ? this.origin : Date.now(); }
  get trackX() { return HEADER_W; }
  get trackW() { return Math.max(50, this.w - HEADER_W - 4 - (this.maxScroll ? SCROLLBAR_W + 2 : 0)); }
  get rulerY() { return LABEL_H; }
  get tracksY() { return LABEL_H + RULER_H; }
  get trackH() {
    const n = Math.max(1, this.layers.length);
    const avail = this.hgt - this.tracksY - TRACKS_FOOT;
    return Math.max(MIN_TRACK_H, Math.min(TRACK_H, Math.floor(avail / n)));
  }
  // Where the first layer starts and the last one ends on screen: the layers
  // scroll under the ruler when they do not all fit.
  get tracksTop() { return this.tracksY - this.scrollY; }
  get tracksBottom() { return this.tracksTop + this.layers.length * this.trackH; }
  get maxScroll() { return Math.max(0, this.layers.length * this.trackH + TRACKS_FOOT - (this.hgt - this.tracksY)); }
  get pxPerMs() { return this.trackW / this.span; }
  get viewStart() { return this.now() - this.span * this.pinFraction + this.offset; }
  get viewEnd() { return this.viewStart + this.span; }
  timeToX(t) { return this.trackX + (t - this.viewStart) * this.pxPerMs; }
  xToTime(x) { return this.viewStart + (x - this.trackX) / this.pxPerMs; }
  layerAtY(y) {
    if (y < this.tracksY) return -1;
    const i = Math.floor((y - this.tracksTop) / this.trackH);
    return i >= 0 && i < this.layers.length ? i : -1;
  }
  layerIndex(layerId) { return this.layers.findIndex((l) => l.id === layerId); }

  // Occurrences visible in the current view (recomputed each frame).
  visibleOccurrences() {
    const vs = this.viewStart, ve = this.viewEnd;
    const out = [];
    for (const clip of this.clips) {
      if (this.layerIndex(clip.layerId) < 0) continue;
      for (const occ of occurrencesBetween(clip, vs, ve)) out.push(occ);
    }
    return out;
  }
  occRect(occ) {
    const li = this.layerIndex(occ.clip.layerId);
    if (li < 0) return null;
    const x1 = this.timeToX(occ.start);
    const x2 = this.timeToX(occ.end);
    const y = this.tracksTop + li * this.trackH + 7;
    // Never thinner than MIN_CARD_PX so short clips (a 13 s sting at the 24 h
    // zoom is 0.2 px) stay visible and grabbable.
    return { x: x1, y, w: Math.max(MIN_CARD_PX, x2 - x1), h: this.trackH - 14, li, trueW: x2 - x1 };
  }

  // "♫ 3/12 " for the third of twelve cards of an MPV playlist
  playlistMark(clip) {
    const key = `${clip.playlistId}|${clip.layerId}`;
    let run = this.runCache?.get(key);   // looked up once per redraw, not per card
    if (!run) { run = playlistCards(this.clips, clip.playlistId, clip.layerId); this.runCache?.set(key, run); }
    return `♫ ${run.findIndex((c) => c.id === clip.id) + 1}/${run.length} `;
  }

  // The × badge sits inside the card's top right corner: always on wide cards,
  // on hover or selection on narrow ones. Drawing and clicking both ask here,
  // so a badge that does not show can never delete.
  badgeVisible(occ, r) {
    if (r.w >= 96) return true;
    return r.w >= 27 && (this.selection.has(occ.clip.id) || this.isHovered(occ));
  }
  badgeCentre(r) { return { x: r.x + r.w - BADGE_INSET - BADGE_R, y: r.y + BADGE_INSET + BADGE_R }; }
  isHovered(occ) { const h = this.hover?.occ; return !!h && h.clip.id === occ.clip.id && h.index === occ.index; }

  // ------------------------------------------------------------ zoom / pan
  get pinFraction() { return this.static ? 0.04 : PIN_FRACTION; }
  setSpan(span, anchorX) {
    span = Math.min(MAX_SPAN, Math.max(MIN_SPAN, span));
    if (anchorX != null) {
      this.offset += (this.span - span) * ((anchorX - this.trackX) / this.trackW - this.pinFraction);
      // zooming around the pin leaves it home, not a fraction of a ms away
      if (Math.abs(this.offset) < 1) this.offset = 0;
    }
    this.span = span;
    this.h.onZoom?.(this.span);
    this.viewChanged();
  }
  // To the next level in or out, around Now while it shows, else the middle.
  zoomStep(dir) {
    const next = dir > 0 ? ZOOM_LEVELS.find((z) => z > this.span * 1.001) ?? MAX_SPAN
      : ZOOM_LEVELS.findLast((z) => z < this.span * 0.999) ?? MIN_SPAN;
    const nowX = this.timeToX(this.now());
    const visible = nowX >= this.trackX && nowX <= this.trackX + this.trackW;
    this.setSpan(next, visible ? nowX : this.trackX + this.trackW / 2);
  }
  resetZoom() { this.span = this.defaultSpan; this.offset = 0; this.h.onZoom?.(this.span); this.viewChanged(); }
  goToNow() { this.offset = 0; this.viewChanged(); }
  viewChanged() {
    this.dirty = true;
    const v = this.lastView;
    if (v && v.span === this.span && v.offset === this.offset) return;
    this.lastView = { span: this.span, defaultSpan: this.defaultSpan, offset: this.offset };
    this.h.onView?.({ ...this.lastView });
  }

  // ------------------------------------------------------------ vertical scroll
  scrollTo(y) {
    y = Math.round(Math.max(0, Math.min(this.maxScroll, y)));
    if (y === this.scrollY) return false;
    this.scrollY = y;
    this.dirty = true;
    return true;
  }
  scrollPage(dir) { return this.scrollTo(this.scrollY + dir * Math.max(this.trackH, this.hgt - this.tracksY - this.trackH)); }
  // The scrollbar thumb, or null when every layer fits.
  scrollThumb() {
    const max = this.maxScroll;
    if (!max) return null;
    const track = this.hgt - this.tracksY;
    const h = Math.min(track, Math.max(32, track * track / (track + max)));
    return { x: this.w - SCROLLBAR_W + 2, y: this.tracksY + (track - h) * (this.scrollY / max), w: 6, h, perPx: max / Math.max(1, track - h) };
  }
  // Every frame: a card, a marquee or something from the sidebar held near the
  // top or bottom edge scrolls the layers.
  autoScroll() {
    const d = this.drag;
    const p = this.dropPos || (d && ((d.mode === 'move' && d.moved) || d.mode === 'marquee') ? d.last : null);
    if (!p || !this.maxScroll) return;
    const dir = p.y < this.tracksY + SCROLL_EDGE_PX ? -1 : p.y > this.hgt - SCROLL_EDGE_PX ? 1 : 0;
    if (!dir || !this.scrollTo(this.scrollY + dir * SCROLL_STEP_PX)) return;
    if (this.dropPos) this.updateDropHint(p); else this.dragTo(p);
  }

  // ------------------------------------------------------------ snapping
  snapTime(t, exclude = new Set()) {
    if (!this.snap) return t;
    const tol = SNAP_PX / this.pxPerMs;
    let best = t, bestD = tol;
    const consider = (target) => { const d = Math.abs(target - t); if (d < bestD) { bestD = d; best = target; } };
    consider(this.now());
    for (const occ of this.occCache || this.visibleOccurrences()) {
      if (exclude.has(occ.clip.id)) continue;
      consider(occ.start); consider(occ.end);
    }
    return best;
  }

  // ------------------------------------------------------------ hit testing
  hitTest(x, y) {
    if (this.maxScroll && y >= this.tracksY && x >= this.w - SCROLLBAR_W - 2) return { kind: 'scrollbar' };
    if (x < this.trackX) {
      const li = this.layerAtY(y);
      if (!this.static && li >= 0 && y >= this.tracksY && x >= this.trackX - TOGGLE_W - 12) return { kind: 'layerToggle', li };
      return { kind: y >= this.tracksY ? 'header' : 'corner', li };
    }
    if (y < this.tracksY) return { kind: 'ruler', time: this.xToTime(x) };
    const li = this.layerAtY(y);
    const time = this.xToTime(x);
    if (li < 0) return { kind: 'empty', li: -1, time };
    const layerId = this.layers[li].id;
    const occs = (this.occCache || this.visibleOccurrences()).filter((o) => o.clip.layerId === layerId);
    for (let i = occs.length - 1; i >= 0; i--) {
      const occ = occs[i];
      const r = this.occRect(occ);
      if (!r) continue;
      const b = this.badgeCentre(r);
      if (Math.hypot(x - b.x, y - b.y) <= BADGE_R && this.badgeVisible(occ, r)) return { kind: 'badge', clip: occ.clip, occ, li, time };
      if (x >= r.x - 2 && x <= r.x + r.w + 2 && y >= r.y && y <= r.y + r.h) {
        if (r.w > 3 * EDGE_PX) {
          if (x - r.x <= EDGE_PX) return { kind: 'edgeL', clip: occ.clip, occ, li, time };
          if (r.x + r.w - x <= EDGE_PX) return { kind: 'edgeR', clip: occ.clip, occ, li, time };
        }
        return { kind: 'clip', clip: occ.clip, occ, li, time };
      }
    }
    return { kind: 'empty', li, time };
  }

  // ------------------------------------------------------------ events
  bindEvents() {
    const c = this.canvas;
    const pos = (e) => { const r = c.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

    c.addEventListener('pointerdown', (e) => {
      if (this.drag) return;   // a second finger or pen while one is dragging
      this.dirty = true;
      this.pointer = e.pointerId;
      if (e.button === 1) e.preventDefault();
      const p = pos(e);
      const hit = this.hitTest(p.x, p.y);
      c.setPointerCapture(e.pointerId);
      this.lastSnap = this.snapshot();
      const panStart = () => { this.drag = { mode: 'pan', x0: p.x, offset0: this.offset }; };
      if (hit.kind === 'layerToggle') { if (e.button === 0) this.toggleLayerHide(hit.li); return; }
      if (hit.kind === 'scrollbar') {
        const th = this.scrollThumb();
        if (e.button !== 0 || !th) return;
        if (p.y < th.y) this.scrollPage(-1);
        else if (p.y > th.y + th.h) this.scrollPage(1);
        else this.drag = { mode: 'vscroll', y0: p.y, scroll0: this.scrollY, perPx: th.perPx };
        return;
      }

      if (e.button === 1 || this.tool === 'hand' || hit.kind === 'ruler') { panStart(); return; }
      if (e.button === 2) {
        if (hit.clip && !this.selection.has(hit.clip.id)) { this.selectGroup(hit.clip); this.h.onSelect?.(this.selected()); }
        this.drag = null;
        return;
      }
      if (e.button !== 0) return;

      if (this.tool === 'razor') {
        if (hit.clip) this.splitClip(hit.clip, this.snapTime(hit.time, new Set([hit.clip.id])), hit.occ);
        return;
      }

      if (hit.kind === 'badge') {
        if (this.selection.has(hit.clip.id) && this.selection.size > 1) this.deleteSelected();
        else if (hit.clip.groupId && !e.altKey) { this.selectGroup(hit.clip); this.deleteSelected(); }
        else this.deleteClip(hit.clip.id);
        return;
      }
      if (hit.clip) {
        if (e.shiftKey) {
          if (this.selection.has(hit.clip.id)) this.selection.delete(hit.clip.id); else this.selectGroup(hit.clip, true);
        } else if (!this.selection.has(hit.clip.id)) {
          if (e.altKey) this.selection = new Set([hit.clip.id]); else this.selectGroup(hit.clip);
        }
        this.h.onSelect?.(this.selected());
        if (hit.kind === 'clip' && !this.selection.has(hit.clip.id)) return;   // shift-click took it out
        const ids = hit.kind === 'clip' ? this.selected().map((k) => k.id) : [hit.clip.id];
        const orig = new Map(ids.map((id) => { const k = this.clipById(id); return [id, { start: k.start, duration: k.duration, layerId: k.layerId, offset: k.offset || 0 }]; }));
        this.drag = { mode: hit.kind === 'clip' ? 'move' : (hit.kind === 'edgeL' ? 'trimL' : 'trimR'), x0: p.x, y0: p.y, t0: hit.time, li0: hit.li, ids, orig, moved: false, occShift: hit.occ ? hit.occ.start - hit.clip.start : 0, grabbed: hit.clip.id };
        return;
      }
      if (hit.kind === 'empty' || hit.kind === 'header') {
        const selBefore = new Set(this.selection);
        if (!e.shiftKey) { this.selection.clear(); this.h.onSelect?.([]); }
        // its y is kept in scrolled coordinates, so the corner stays on its layer
        const y = p.y + this.scrollY;
        if (hit.kind === 'empty') this.drag = { mode: 'marquee', x0: p.x, y0: y, x1: p.x, y1: y, base: new Set(this.selection), selBefore };
      }
    });

    c.addEventListener('pointermove', (e) => {
      const p = pos(e);
      if (this.drag) { if (e.pointerId === this.pointer) this.dragTo(p); return; }
      this.dirty = true;
      this.hoverPos = p;
      this.updateHover();
    });
    c.addEventListener('pointerleave', () => {
      if (this.drag) return;
      this.dirty = true;
      this.hoverPos = null;
      this.updateHover();
    });

    const endDrag = (e) => {
      if (e.pointerId !== this.pointer) return;
      this.dirty = true;
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      if (d.mode === 'marquee') { this.refreshSelection(); return; }
      if (!d.orig) return;   // panning, scrollbar
      if (d.moved) this.finishPlaylistEdit(d);
      if (d.moved) this.commit(this.lastSnap);
    };
    c.addEventListener('pointerup', endDrag);
    c.addEventListener('pointercancel', (e) => { if (e.pointerId === this.pointer) this.cancelDrag(); });
    c.addEventListener('lostpointercapture', endDrag);

    c.addEventListener('dblclick', (e) => {
      const p = pos(e);
      const hit = this.hitTest(p.x, p.y);
      if (hit.clip && hit.kind !== 'badge') this.h.onEdit?.(hit.clip, hit.occ, e);
      else if (hit.kind === 'empty' && hit.li >= 0 && this.tool === 'select') this.h.onEmptyDblClick?.(hit.li, this.snapTime(hit.time), e);
    });

    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.drag) return;
      const p = pos(e);
      const hit = this.hitTest(p.x, p.y);
      if (hit.clip) this.h.onContext?.(hit.clip, e);
    });

    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const p = pos(e);
      // some browsers and mice report lines or pages instead of pixels
      const px = (v, page) => v * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? page : 1);
      if (e.ctrlKey || e.metaKey) { this.setSpan(this.span * Math.exp(px(e.deltaY, 400) * 0.0015), Math.max(this.trackX, p.x)); return; }
      const offTracks = p.x < this.trackX || this.hitTest(p.x, p.y).kind === 'scrollbar';
      if (this.maxScroll && (e.altKey || offTracks)) { this.scrollTo(this.scrollY + px(e.deltaY || e.deltaX, this.hgt - this.tracksY)); return; }
      this.offset += px(e.shiftKey ? e.deltaY || e.deltaX : e.deltaX || e.deltaY, this.trackW) / this.pxPerMs * 1.2;
      this.viewChanged();
    }, { passive: false });

    // PageUp / PageDown scroll the layers, unless the key is meant for something
    // else that scrolls (a field, the sidebar, a dialog).
    window.addEventListener('keydown', (e) => {
      if ((e.key !== 'PageUp' && e.key !== 'PageDown') || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (!c.isConnected || c.offsetParent === null || !this.maxScroll) return;
      if (e.target.closest?.('input, select, textarea, [contenteditable], .sidebar') || document.querySelector('.modal-backdrop, dialog[open]')) return;
      e.preventDefault();
      this.scrollPage(e.key === 'PageUp' ? -1 : 1);
    });

    // drag & drop from the sidebar
    c.addEventListener('dragover', (e) => {
      this.dirty = true;
      if (![...e.dataTransfer.types].includes('application/x-timeline')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      this.dropPos = pos(e);
      this.updateDropHint(this.dropPos);
    });
    c.addEventListener('dragleave', () => { this.dropHint = this.dropPos = null; this.dirty = true; });
    c.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dirty = true;
      const raw = e.dataTransfer.getData('application/x-timeline');
      this.dropHint = this.dropPos = null;
      if (!raw) return;
      const p = pos(e);
      const li = this.layerAtY(p.y);
      if (li < 0) return;
      let payload;
      try { payload = JSON.parse(raw); } catch { return; }
      this.h.onDrop?.(payload, li, this.snapTime(this.xToTime(p.x)), e);
    });
  }

  updateDropHint(p) {
    const li = this.layerAtY(p.y);
    this.dropHint = li < 0 ? null : { li, time: this.snapTime(this.xToTime(p.x)) };
  }

  // The pointer is at `p` while something is being dragged.
  dragTo(p) {
    const d = this.drag;
    this.dirty = true;
    d.last = this.hoverPos = p;
    if (d.mode === 'pan') { this.offset = d.offset0 - (p.x - d.x0) / this.pxPerMs; this.viewChanged(); return; }
    if (d.mode === 'vscroll') { this.scrollTo(d.scroll0 + (p.y - d.y0) * d.perPx); return; }
    if (d.mode === 'marquee') {
      d.x1 = p.x; d.y1 = p.y + this.scrollY;
      const x1 = Math.min(d.x0, d.x1), x2 = Math.max(d.x0, d.x1);
      const y1 = Math.min(d.y0, d.y1) - this.scrollY, y2 = Math.max(d.y0, d.y1) - this.scrollY;
      const sel = new Set(d.base);
      for (const occ of this.occCache || this.visibleOccurrences()) {
        const r = this.occRect(occ);
        if (r && r.x < x2 && r.x + r.w > x1 && r.y < y2 && r.y + r.h > y1) sel.add(occ.clip.id);
      }
      this.selection = sel;
      return;
    }
    const dt = (p.x - d.x0) / this.pxPerMs;
    if (!d.moved && Math.abs(p.x - d.x0) < 3 && Math.abs(p.y - d.y0) < 3) return;
    const clip = this.clipById(d.grabbed);
    if (!clip) { this.cancelDrag(); return; }
    d.moved = true;
    const exclude = new Set(d.ids);
    const o = d.orig.get(d.grabbed);
    // the grabbed occurrence's absolute start/end are what snap
    if (d.mode === 'move') {
      let delta = dt;
      const a = o.start + d.occShift + delta, b = a + o.duration;
      const s1 = this.snapTime(a, exclude), s2 = this.snapTime(b, exclude);
      const d1 = Math.abs(s1 - a), d2 = Math.abs(s2 - b);
      if (d1 > 0 && (d2 === 0 || d1 <= d2)) delta += s1 - a; else if (d2 > 0) delta += s2 - b;
      // while the layers scroll, a pointer past the edge means the layer at the edge
      const li = this.layerAtY(this.maxScroll ? Math.max(this.tracksY, Math.min(Math.min(this.hgt, this.tracksBottom) - 1, p.y)) : p.y);
      const dli = li < 0 ? 0 : li - d.li0;
      // a selected card whose layer is gone keeps it
      const lis = [...d.orig.values()].map((k) => this.layerIndex(k.layerId)).filter((i) => i >= 0);
      const clampedDli = Math.max(-Math.min(...lis), Math.min(this.layers.length - 1 - Math.max(...lis), dli));
      for (const id of d.ids) {
        const c = this.clipById(id);
        const k = d.orig.get(id);
        if (!c) continue;
        c.start = Math.round(k.start + delta);
        const from = this.layerIndex(k.layerId);
        if (from >= 0) c.layerId = this.layers[from + clampedDli].id;
      }
    } else if (d.mode === 'trimL') {
      const ns = this.snapTime(o.start + d.occShift + dt, exclude) - d.occShift;
      clip.start = Math.round(Math.min(ns, o.start + o.duration - SEC));
      clip.duration = Math.round(o.start + o.duration - clip.start);
      clip.offset = canSeek(clip) ? Math.max(0, Math.round(o.offset + (clip.start - o.start))) : 0;
    } else if (d.mode === 'trimR') {
      const ne = this.snapTime(o.start + d.occShift + o.duration + dt, exclude) - d.occShift;
      clip.duration = Math.round(Math.max(ne, o.start + SEC) - o.start);
    }
  }

  // Per-layer switch: hide the source while nothing is scheduled (default) or
  // leave it alone. Stored on the layer and saved with the schedule.
  toggleLayerHide(li) {
    const L = this.layers[li];
    if (!L) return;
    L.autoHide = L.autoHide === false;
    this.dirty = true;
    this.h.onChange?.(this.schedule());
  }

  // What is under the pointer. Asked again on every redraw, because the content
  // slides, scrolls and changes under a pointer that stays still.
  updateHover() {
    const p = this.hoverPos;
    this.hover = p ? this.hitTest(p.x, p.y) : null;
    // hovering a narrow card brings out its badge, and that may be what is hit
    if (this.hover?.occ) this.hover = this.hitTest(p.x, p.y);
    this.updateCursor();
  }

  updateCursor() {
    const h = this.hover;
    let cur = 'default';
    const L = h?.kind === 'layerToggle' ? this.layers[h.li] : null;
    const title = L ? `Auto-hide ${L.autoHide === false ? 'off' : 'on'}: ${L.autoHide === false ? 'the source is left as it is when nothing is scheduled' : 'the source is hidden while nothing is scheduled on this layer'}. Click to switch.` : '';
    if (this.canvas.title !== title) this.canvas.title = title;
    if (h?.kind === 'layerToggle') cur = 'pointer';
    else if (this.tool === 'hand') cur = 'grab';
    else if (this.tool === 'razor') cur = h?.clip ? 'crosshair' : 'default';
    else if (h?.kind === 'edgeL' || h?.kind === 'edgeR') cur = 'ew-resize';
    else if (h?.kind === 'badge') cur = 'pointer';
    else if (h?.kind === 'clip') cur = 'move';
    else if (h?.kind === 'ruler') cur = 'grab';
    if (this.canvas.style.cursor !== cur) this.canvas.style.cursor = cur;
  }

  // ------------------------------------------------------------ drawing
  resize() {
    this.dirty = true;
    const parent = this.canvas.parentElement;
    this.w = parent.clientWidth;
    this.hgt = parent.clientHeight;
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.floor(this.w * this.dpr);
    this.canvas.height = Math.floor(this.hgt * this.dpr);
  }

  pickTickStep(minPx) {
    for (const s of TICK_STEPS) if (s * this.pxPerMs >= minPx) return s;
    return DAY;
  }

  invalidate() { this.dirty = true; }

  draw() {
    const ctx = this.ctx;
    const { w, hgt } = this;
    if (!w || !hgt) return;
    this.dirty = false;
    this.lastDrawNow = this.now();
    this.lastDrawAt = Date.now();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, hgt);
    ctx.fillStyle = '#121417';
    ctx.fillRect(0, 0, w, hgt);

    this.scrollY = Math.max(0, Math.min(this.maxScroll, this.scrollY));
    const now = this.now();
    const nowX = this.timeToX(now);
    // tY: where the layers' area starts; tT: the first layer, scrolled
    const tX = this.trackX, tW = this.trackW, tY = this.tracksY, tT = this.tracksTop, tH = this.trackH, tB = this.tracksBottom;
    const vs = this.viewStart, ve = this.viewEnd;
    this.runCache = new Map();
    this.occCache = this.visibleOccurrences();
    if (!this.drag) this.updateHover();

    ctx.save();
    ctx.beginPath(); ctx.rect(tX, tY, tW, hgt - tY); ctx.clip();
    for (let i = 0; i < this.layers.length; i++) {
      ctx.fillStyle = i % 2 ? '#171a1f' : '#1b1f25';
      ctx.fillRect(tX, tT + i * tH, tW, tH);
    }
    if (!this.static && nowX > tX) {
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.fillRect(tX, tY, Math.min(nowX, tX + tW) - tX, Math.max(0, tB - tY));
    }
    ctx.restore();

    // ruler
    ctx.fillStyle = '#1e2228';
    ctx.fillRect(tX, this.rulerY, tW, RULER_H);
    ctx.strokeStyle = '#2e333b';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(tX, tY + .5); ctx.lineTo(tX + tW, tY + .5); ctx.stroke();

    const major = this.pickTickStep(90);
    const minor = this.pickTickStep(10);
    ctx.save();
    ctx.beginPath(); ctx.rect(tX, 0, tW, hgt); ctx.clip();
    ctx.strokeStyle = '#3a4049';
    ctx.beginPath();
    for (const t of this.ticks(minor, vs, ve)) {
      const x = Math.round(this.timeToX(t)) + .5;
      ctx.moveTo(x, tY - 6); ctx.lineTo(x, tY);
    }
    ctx.stroke();
    ctx.font = '11px "Cascadia Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    for (const t of this.ticks(major, vs, ve)) {
      const x = Math.round(this.timeToX(t)) + .5;
      const isMidnight = t === (this.static ? this.origin : startOfLocalDay(t));
      ctx.strokeStyle = isMidnight ? '#5a6472' : '#3a4049';
      ctx.beginPath(); ctx.moveTo(x, tY - 14); ctx.lineTo(x, tY); ctx.stroke();
      ctx.strokeStyle = isMidnight ? 'rgba(120,135,160,.45)' : 'rgba(60,66,75,.5)';
      ctx.beginPath(); ctx.moveTo(x, tY); ctx.lineTo(x, tB); ctx.stroke();
      ctx.fillStyle = isMidnight ? '#e8eaed' : '#a4a9b3';
      const label = !this.static && isMidnight && major >= HOUR ? fmtDay(t) : this.clock(t, major < MIN);
      ctx.fillText(label, x, tY - 18);
    }

    // everything on the layers stays below the ruler when scrolled
    ctx.beginPath(); ctx.rect(tX, tY, tW, hgt - tY); ctx.clip();
    this.drawEmptyState(ctx);
    const rings = [];
    for (const occ of this.occCache) {
      const r = this.occRect(occ);
      if (!r || r.y + r.h < tY || r.y > hgt) continue;
      this.drawOcc(ctx, occ, r, now);
      if (this.selection.has(occ.clip.id)) rings.push(r);
    }
    // around the card, after all of them, so a neighbour never covers it
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 2;
    for (const r of rings) { ctx.beginPath(); ctx.roundRect(r.x - 1, r.y - 1, r.w + 2, r.h + 2, PAD_R + 1); ctx.stroke(); }
    ctx.lineWidth = 1;

    if (this.dropHint) {
      const y = tT + this.dropHint.li * tH + 7;
      const x = this.timeToX(this.dropHint.time);
      ctx.fillStyle = 'rgba(79,140,255,.25)';
      ctx.fillRect(x, y, 4, tH - 14);
      ctx.strokeStyle = '#4f8cff';
      ctx.strokeRect(tX + .5, y + .5, tW - 1, tH - 15);
    }
    if (this.drag?.mode === 'marquee') {
      const d = this.drag;
      ctx.fillStyle = 'rgba(79,140,255,.15)';
      ctx.strokeStyle = '#4f8cff';
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1) - this.scrollY;
      ctx.fillRect(x, y, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
      ctx.strokeRect(x + .5, y + .5, Math.abs(d.x1 - d.x0), Math.abs(d.y1 - d.y0));
    }
    ctx.restore();

    // the NOW pin
    if (!this.static && nowX >= tX && nowX <= tX + tW) {
      const x = Math.round(nowX) + .5;
      const top = 10, bottom = tB + 14;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
      ctx.fillStyle = '#121417';
      for (const cy of [top, bottom]) { ctx.beginPath(); ctx.arc(x, cy, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
      ctx.lineWidth = 1;
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 13px system-ui';
      ctx.textAlign = 'left';
      ctx.fillText('Now', x + 10, 15);
    }
    // tooltip for a card that does not show all of its text
    if (!this.drag && this.hover?.occ?.cut) this.drawTooltip(ctx, this.hover.occ, this.occRect(this.hover.occ));

    ctx.fillStyle = '#a4a9b3';
    ctx.font = '13px system-ui';
    ctx.textAlign = 'left'; ctx.fillText(this.static ? 'Template start' : 'Past', tX + 4, 15);
    ctx.textAlign = 'right'; ctx.fillText(this.static ? '' : 'Future', tX + tW - 4, 15);
    ctx.textAlign = 'left';

    // header column
    ctx.fillStyle = '#1a1d22';
    ctx.fillRect(0, 0, tX, hgt);
    ctx.strokeStyle = '#2e333b';
    ctx.beginPath(); ctx.moveTo(tX - .5, 0); ctx.lineTo(tX - .5, hgt); ctx.stroke();
    ctx.save();
    ctx.beginPath(); ctx.rect(0, tY, tX, hgt - tY); ctx.clip();
    for (let i = 0; i < this.layers.length; i++) {
      const L = this.layers[i];
      const y = tT + i * tH;
      if (y + tH < tY || y > hgt) continue;
      ctx.beginPath(); ctx.moveTo(0, y + tH - .5); ctx.lineTo(tX, y + tH - .5); ctx.stroke();
      ctx.fillStyle = this.playing[L.id] ? '#3ccb7f' : '#3a4049';
      ctx.beginPath(); ctx.arc(14, y + tH / 2, 4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#e8eaed';
      ctx.font = '600 13px system-ui';
      const textW = this.static ? tX - 36 : tX - 36 - TOGGLE_W - 8;
      this.fitText(ctx, L.sourceName, 26, y + tH / 2 - 3, textW);
      ctx.fillStyle = '#8b929e';
      ctx.font = '11px system-ui';
      this.fitText(ctx, (L.inputKind || (L.isGroup ? 'group' : 'source')).replace(/_source.*$/, '').replace(/_/g, ' '), 26, y + tH / 2 + 13, textW);
      if (!this.static) this.drawHideToggle(ctx, L, tX - TOGGLE_W - 8, y + tH / 2);
    }
    if (this.layers.length) { ctx.beginPath(); ctx.moveTo(0, tB + .5); ctx.lineTo(tX, tB + .5); ctx.stroke(); }
    ctx.restore();
    ctx.fillStyle = '#8b929e';
    ctx.font = '11px system-ui';
    ctx.fillText(`${this.layers.length} layer${this.layers.length === 1 ? '' : 's'}`, 10, tY - 10);
    if (!this.static && this.layers.length) { ctx.textAlign = 'right'; ctx.fillText('Auto-hide', tX - 8, tY - 10); ctx.textAlign = 'left'; }

    const thumb = this.scrollThumb();
    if (thumb) {
      ctx.fillStyle = this.hover?.kind === 'scrollbar' || this.drag?.mode === 'vscroll' ? '#6f7886' : '#4a515c';
      ctx.beginPath(); ctx.roundRect(thumb.x, thumb.y, thumb.w, thumb.h, 3); ctx.fill();
    }
  }

  // Template times count from the template start, whatever the clocks do today.
  ticks(step, from, to) {
    if (!this.static) return dayTicks(step, from, to);
    const out = [];
    for (let t = this.origin + Math.floor((from - this.origin) / step) * step; t <= to; t += step) out.push(t);
    return out;
  }
  clock(t, withSeconds) {
    if (!this.static) return fmtTime(t, withSeconds);
    const s = Math.floor((((t - this.origin) % DAY) + DAY) % DAY / SEC);
    return `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor(s / 60) % 60)}${withSeconds ? ':' + pad2(s % 60) : ''}`;
  }

  // What to do next when there is nothing to see yet.
  drawEmptyState(ctx) {
    const cx = this.trackX + this.trackW / 2;
    const note = (y, title, sub) => {
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      if (title) { ctx.fillStyle = '#e8eaed'; ctx.font = '14px system-ui'; ctx.fillText(title, cx, y - 10); }
      ctx.fillStyle = '#8b929e'; ctx.font = '12px system-ui'; ctx.fillText(sub, cx, title ? y + 11 : y);
      ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    };
    if (!this.layers.length) { note(this.tracksY + 60, 'No layers yet', 'Press Sync to load the sources of your OBS scene.'); return; }
    if (!this.clips.length && !this.dropHint) {
      const y = (this.tracksY + Math.min(this.hgt, this.tracksBottom)) / 2;
      if (this.static) note(y, 'Empty template', 'Drag media onto the layers. Times count from the template start.');
      else note(y, 'Nothing scheduled', 'Drag media onto a layer, or double-click a layer to show its source.');
    }
    if (!this.static && this.hgt - this.tracksBottom >= 56) note(this.tracksBottom + 38, '', 'Layers come from the OBS scene. Add a source in OBS, then press Sync.');
  }

  // Small switch in the layer header: on (blue) = hide the source while
  // nothing is scheduled, off (grey) = leave it alone.
  drawHideToggle(ctx, L, x, cy) {
    const on = L.autoHide !== false;
    const hot = this.hover?.kind === 'layerToggle' && this.layers[this.hover.li] === L;
    ctx.fillStyle = on ? (hot ? '#7092d4' : '#5b7fc4') : (hot ? '#5a616c' : '#454b55');
    ctx.beginPath(); ctx.roundRect(x, cy - 7, TOGGLE_W, 14, 7); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(on ? x + TOGGLE_W - 7 : x + 7, cy, 5, 0, Math.PI * 2); ctx.fill();
  }

  // The name as it is written on the card (the type is shown by its glyph).
  cardName(clip) {
    if (clip.kind === 'text') return (clip.text?.text || '').replace(/\s+/g, ' ').trim() || clip.name || 'Text';
    if (clip.kind === 'countdown') return `${clip.countdown?.from || ''}${clip.name && clip.name !== 'Countdown' ? ' · ' + clip.name : ''}`;
    if (clip.kind === 'show') return clip.name || 'Show';
    if (clip.kind === 'mpv') return clip.name || clip.mpv?.title || clip.mpv?.url || 'MPV';
    if (clip.kind === 'video') return clip.name || 'Video';
    return clip.name || clip.media?.name || clip.browser?.url || '';
  }
  // ↻ repeats, ⇥ starts part-way in, ♫ place in an MPV playlist
  cardMarks(clip) {
    return `${isRepeating(clip) ? '↻ ' : ''}${seekOf(clip) ? '⇥ ' : ''}${clip.kind === 'mpv' && clip.playlistId ? this.playlistMark(clip) : ''}`;
  }

  drawTooltip(ctx, occ, r) {
    const clip = occ.clip;
    const name = `${this.cardMarks(clip)}${clip.kind === 'countdown' ? 'Countdown from ' : ''}${this.cardName(clip)}`;
    const seek = seekOf(clip);
    const extra = this.h.describe?.(occ) || '';
    const lines = [`${name}${extra ? ' · ' + extra : ''}`, `${this.clock(occ.start, true)} – ${this.clock(occ.end, true)} · ${fmtDur(clip.duration)}${seek ? ` · seek ${fmtDur(seek)}` : ''}`];
    ctx.save();
    ctx.font = '600 12px system-ui';
    const w1 = ctx.measureText(lines[0]).width;
    ctx.font = '11px "Cascadia Mono", Consolas, monospace';
    const w2 = ctx.measureText(lines[1]).width;
    const w = Math.min(Math.ceil(Math.max(w1, w2)) + 20, TOOLTIP_MAX_W, this.trackW - 10), h = 44;
    let x = Math.min(Math.max(this.trackX + 4, r.x + r.w / 2 - w / 2), this.trackX + this.trackW - w - 4);
    let y = r.y - h - 8;
    if (y < this.tracksY) y = Math.min(r.y + r.h + 8, this.hgt - h - 4);
    ctx.fillStyle = 'rgba(20, 23, 28, 0.96)';
    ctx.strokeStyle = '#4a515c';
    ctx.beginPath(); ctx.roundRect(x + .5, y + .5, w, h, 6); ctx.fill(); ctx.stroke();
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e8eaed';
    ctx.font = '600 12px system-ui';
    this.fitText(ctx, lines[0], x + 10, y + 15, w - 20);
    ctx.fillStyle = '#a4a9b3';
    ctx.font = '11px "Cascadia Mono", Consolas, monospace';
    this.fitText(ctx, lines[1], x + 10, y + 31, w - 20);
    ctx.restore();
  }

  // Returns true when the text was cut.
  fitText(ctx, text, x, y, maxW) {
    const fit = fitString(ctx, text, maxW);
    if (fit.text) ctx.fillText(fit.text, x, y);
    return fit.cut;
  }

  drawOcc(ctx, occ, r, now) {
    const clip = occ.clip;
    const key = clipColorKey(clip);
    const col = COLORS[key] || COLORS.other;
    const isPast = !this.static && occ.end <= now;
    const isLive = !this.static && occ.start <= now && now < occ.end;
    // the part of the card that shows; text is laid out inside it
    const view = { x1: Math.max(r.x, this.trackX), x2: Math.min(r.x + r.w, this.trackX + this.trackW) };
    const rad = Math.min(PAD_R, r.w / 2, r.h / 2);
    const textAlpha = isPast ? 0.85 : 1;
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.globalAlpha = isPast ? 0.45 : 1;
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, rad);
    ctx.fillStyle = col.fill;
    ctx.fill();
    occ.cut = false;   // set when some of its text does not show
    if (clip.kind === 'video' && r.w > 12) this.drawSegments(ctx, occ, r, view, col, rad);
    ctx.beginPath();
    if (isLive) { ctx.roundRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2, rad); ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; }
    else { ctx.roundRect(r.x, r.y, r.w, r.h, rad); ctx.strokeStyle = col.edge; ctx.lineWidth = 1; }
    ctx.stroke();

    ctx.globalAlpha = textAlpha;
    const badge = this.badgeVisible(occ, r);
    this.drawLabel(ctx, occ, r, view, key, col, badge);
    if (badge) {
      const b = this.badgeCentre(r);
      ctx.fillStyle = this.hover?.kind === 'badge' && this.isHovered(occ) ? '#d13438' : 'rgba(18,20,23,.72)';
      ctx.beginPath(); ctx.arc(b.x, b.y, BADGE_R, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#e8eaed';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(b.x - 3, b.y - 3); ctx.lineTo(b.x + 3, b.y + 3);
      ctx.moveTo(b.x + 3, b.y - 3); ctx.lineTo(b.x - 3, b.y + 3);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Video card: commercials (amber) and bumpers (teal) as bands, part
  // boundaries as ticks, and each programme part's title. They keep clear of
  // the card's own name and times: between them on a tall card, along the
  // bottom edge on a low one.
  drawSegments(ctx, occ, r, view, col, rad) {
    const segs = this.h.segments?.(occ);
    if (!segs?.length) return;
    const tall = r.h >= 50;
    const top = tall ? r.y + VIDEO_HEAD_H : r.y + r.h - 8;
    const bottom = r.y + r.h - (r.h >= 66 ? VIDEO_FOOT_H : 0);
    const span = occ.end - occ.start;
    const alpha = ctx.globalAlpha;
    ctx.save();
    ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, rad); ctx.clip();
    ctx.font = '600 10px system-ui';
    // commercials back to back are one band: drawn one by one, their
    // see-through colour would add up where they are thinner than a pixel
    let band = null;
    const flush = () => {
      if (!band) return;
      ctx.fillStyle = band.role === 'ad' ? 'rgba(255, 196, 0, 0.55)' : 'rgba(80, 230, 200, 0.45)';
      ctx.fillRect(band.x0, top, band.x1 - band.x0, bottom - top);
      band = null;
    };
    for (const s of segs) {
      const x0 = r.x + (s.start / span) * r.w, x1 = r.x + (s.end / span) * r.w;
      if (x1 < view.x1 || x0 > view.x2) continue;
      if (s.role === 'ad' || s.role === 'bumper') {
        const end = Math.max(x0 + 1, x1);
        if (band?.role === s.role && x0 <= band.x1 + 0.5) { band.x1 = Math.max(band.x1, end); continue; }
        flush();
        band = { role: s.role, x0, x1: end };
        continue;
      }
      if (x1 - x0 > 2) { ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(x0, bottom - 4, 1, 4); }
      // the video's (short) name in each programme part; it is cut with "…"
      // to the part's width, so zoom in to read it in full
      const tx = Math.max(x0, view.x1), w = Math.min(x1, view.x2) - tx - 8;
      if (!tall || s.role !== 'program' || w < 14) continue;
      ctx.fillStyle = col.text;
      ctx.globalAlpha = 0.85;
      if (this.fitText(ctx, cardTitle(occ.clip, s), tx + 4, (top + bottom) / 2, w)) occ.cut = true;
      ctx.globalAlpha = alpha;
    }
    flush();
    ctx.restore();
  }

  // Glyph, name and times, as much as the visible width holds in readable form:
  // nothing, the glyph, the name, name and time, then everything.
  drawLabel(ctx, occ, r, view, key, col, badge) {
    const clip = occ.clip;
    const vw = view.x2 - view.x1;
    const video = clip.kind === 'video';
    const cy = !video ? r.y + r.h / 2 : r.h >= 50 ? r.y + VIDEO_HEAD_H / 2 : r.y + (r.h - 8) / 2;
    const badgeBeside = badge && cy - 8 < r.y + BADGE_INSET + 2 * BADGE_R;
    const right = badgeBeside ? Math.min(view.x2, r.x + r.w - BADGE_ROOM) : view.x2;
    const icon = iconPath(key);
    const drawIcon = (x) => {
      ctx.save();
      ctx.translate(x, cy - ICON_PX / 2);
      ctx.scale(ICON_PX / 24, ICON_PX / 24);
      ctx.strokeStyle = col.text; ctx.lineWidth = 2; ctx.lineCap = ctx.lineJoin = 'round';
      ctx.stroke(icon);
      ctx.restore();
    };
    const iconOnly = () => { if (icon && right - view.x1 >= ICON_PX + 4) drawIcon((view.x1 + right - ICON_PX) / 2); };
    const named = vw >= 96, full = vw >= 160;
    if (!full) occ.cut = true;
    if (vw < 28) return;
    if (vw < 56) { iconOnly(); return; }

    const x = view.x1 + 8;
    const textX = icon ? x + ICON_PX + 5 : x;
    const textW = (badgeBeside && right < view.x2 ? right : view.x2 - 8) - textX;
    const extra = full ? this.h.describe?.(occ) || '' : '';
    ctx.fillStyle = col.text;
    ctx.font = '600 12px system-ui';
    const fit = fitString(ctx, `${named ? this.cardMarks(clip) : ''}${this.cardName(clip)}${extra ? ' · ' + extra : ''}`, textW);
    if (!named && fit.cut && fit.chars < 4) { iconOnly(); return; }
    if (icon) drawIcon(x);
    ctx.fillText(fit.text, textX, cy);
    if (fit.cut) occ.cut = true;

    if (!(video ? r.h >= 66 : r.h >= 40)) { occ.cut = true; return; }
    if (!named) return;
    ctx.font = '10px "Cascadia Mono", Consolas, monospace';
    const seek = seekOf(clip);
    const times = full ? `${this.clock(occ.start, true)} · ${fmtDur(clip.duration)}${seek ? ` · seek ${fmtDur(seek)}` : ''}` : this.clock(occ.start);
    if (this.fitText(ctx, times, x, video ? r.y + r.h - VIDEO_FOOT_H / 2 : cy + 15, view.x2 - 8 - x)) occ.cut = true;
  }
}
