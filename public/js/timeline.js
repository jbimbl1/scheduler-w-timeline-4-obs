// Canvas timeline: a 24-hour (zoomable) window that keeps scrolling so the
// "Now" pin stays put while the past slides off to the left.
// In `static` mode (template editor) the origin is fixed and there is no pin.
import { occurrencesBetween, isRepeating } from '/shared/occurrences.js';
import { programTitle } from '/shared/video-plan.js';
import { closePlaylistGaps, reorderPlaylistCard, playlistCards } from '/shared/mpv-playlist.js';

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

const HEADER_W = 170;
const TOGGLE_W = 30;   // per-layer auto-hide switch in the header
const LABEL_H = 26;
const RULER_H = 34;
const TRACK_H = 64;
const MIN_TRACK_H = 40;
const PIN_FRACTION = 0.22;
const SNAP_PX = 8;
const EDGE_PX = 7;
const BADGE_R = 9;
const PAD_R = 3;   // card corner radius
const MIN_CARD_PX = 8;
const TOOLTIP_BELOW_PX = 90;   // cards narrower than this get a hover tooltip

const COLORS = {
  video: { fill: '#2f58b8', edge: '#6f9bff', text: '#eaf0ff' },
  image: { fill: '#23804f', edge: '#5fd396', text: '#e8fff1' },
  audio: { fill: '#6b43c9', edge: '#b08cff', text: '#f1e9ff' },
  folder: { fill: '#b8641f', edge: '#ffb067', text: '#fff3e8' },
  browser: { fill: '#1f8a9e', edge: '#5fd6ea', text: '#e8fbff' },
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
export function fmtDur(ms) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}h${pad2(m)}m${pad2(r)}s` : m ? `${m}m${pad2(r)}s` : `${r}s`;
}
export function describeSpan(ms) {
  if (ms >= DAY) return `${+(ms / DAY).toFixed(1)}d`;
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

export class Timeline {
  constructor(canvas, handlers = {}, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.h = handlers;              // onChange, onSelect, onEdit, onContext, onDrop, onZoom, describe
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
    this.dirty = true;
    this.layers = layers || [];
    this.clips = (clips || []).map((c) => ({ ...c }));
    for (const id of [...this.selection]) if (!this.clips.find((c) => c.id === id)) this.selection.delete(id);
    if (!keepHistory) { this.history = []; this.future = []; }
    this.h.onSelect?.(this.selected());
  }
  schedule() { return { layers: this.layers, clips: this.clips }; }
  selected() { return this.clips.filter((c) => this.selection.has(c.id)); }
  setPlaying(map) { this.playing = map || {}; this.dirty = true; }
  clipById(id) { return this.clips.find((c) => c.id === id); }

  snapshot() { return JSON.stringify(this.clips); }
  pushHistory(snap) {
    if (snap == null) return;
    this.history.push(snap);
    if (this.history.length > 60) this.history.shift();
    this.future = [];
  }
  commit(snapBefore) {
    this.dirty = true;
    if (snapBefore !== this.snapshot()) {
      this.pushHistory(snapBefore);
      this.h.onChange?.(this.schedule());
    }
  }
  undo() {
    this.dirty = true;
    if (!this.history.length) return;
    this.future.push(this.snapshot());
    this.clips = JSON.parse(this.history.pop());
    this.h.onChange?.(this.schedule());
  }
  redo() {
    this.dirty = true;
    if (!this.future.length) return;
    this.history.push(this.snapshot());
    this.clips = JSON.parse(this.future.pop());
    this.h.onChange?.(this.schedule());
  }

  addClips(list) {
    const before = this.snapshot();
    this.clips.push(...list);
    this.selection = new Set(list.map((c) => c.id));
    this.commit(before);
    this.h.onSelect?.(this.selected());
  }
  deleteSelected() {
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
    const before = this.snapshot();
    const removed = this.clips.filter((c) => c.id === id);
    this.clips = this.clips.filter((c) => c.id !== id);
    closePlaylistGaps(this.clips, removed);
    this.selection.delete(id);
    this.commit(before);
    this.h.onSelect?.(this.selected());
  }
  duplicateSelected() {
    const sel = this.selected();
    if (!sel.length) return;
    const before = this.snapshot();
    const groupMap = new Map();
    const copies = sel.map((c) => {
      const copy = { ...c, id: uid(), start: c.start + c.duration };
      if (c.groupId) { if (!groupMap.has(c.groupId)) groupMap.set(c.groupId, uid('g')); copy.groupId = groupMap.get(c.groupId); }
      if (c.playlistId) { const k = `pl:${c.playlistId}`; if (!groupMap.has(k)) groupMap.set(k, uid('pl')); copy.playlistId = groupMap.get(k); }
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
    const occStart = occ ? occ.start : clip.start;
    const rel = Math.round(at - occStart);
    if (rel <= 0 || rel >= clip.duration) return;
    const before = this.snapshot();
    const right = { ...clip, id: uid(), start: clip.start + rel, duration: clip.duration - rel, offset: (clip.offset || 0) + rel };
    clip.duration = rel;
    this.clips.push(right);
    this.commit(before);
  }
  splitSelectedAtNow() {
    const now = this.now();
    for (const c of this.selected()) {
      const occ = occurrencesBetween(c, now, now + 1)[0];
      if (occ) this.splitClip(c, now, occ);
    }
  }
  updateClip(id, patch) {
    const clip = this.clipById(id);
    if (!clip) return;
    const before = this.snapshot();
    Object.assign(clip, patch);
    this.commit(before);
  }
  // Swap one clip for several (an MPV playlist card edited into playlist mode).
  replaceWith(id, list) {
    const i = this.clips.findIndex((c) => c.id === id);
    if (i < 0) return;
    const before = this.snapshot();
    this.clips.splice(i, 1, ...list);
    this.selection = new Set(list.map((c) => c.id));
    this.commit(before);
  }
  replaceClip(id, next) {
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
  get trackW() { return Math.max(50, this.w - HEADER_W - 4); }
  get rulerY() { return LABEL_H; }
  get tracksY() { return LABEL_H + RULER_H; }
  get trackH() {
    const n = Math.max(1, this.layers.length);
    const avail = this.hgt - this.tracksY - 28;
    return Math.max(MIN_TRACK_H, Math.min(TRACK_H, Math.floor(avail / n)));
  }
  get tracksBottom() { return this.tracksY + this.layers.length * this.trackH; }
  get pxPerMs() { return this.trackW / this.span; }
  get viewStart() { return this.now() - this.span * (this.static ? 0.04 : PIN_FRACTION) + this.offset; }
  get viewEnd() { return this.viewStart + this.span; }
  timeToX(t) { return this.trackX + (t - this.viewStart) * this.pxPerMs; }
  xToTime(x) { return this.viewStart + (x - this.trackX) / this.pxPerMs; }
  layerAtY(y) {
    if (y < this.tracksY) return -1;
    const i = Math.floor((y - this.tracksY) / this.trackH);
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
    const y = this.tracksY + li * this.trackH + 7;
    // Never thinner than MIN_CARD_PX so short clips (a 13 s sting at the 24 h
    // zoom is 0.2 px) stay visible and grabbable.
    return { x: x1, y, w: Math.max(MIN_CARD_PX, x2 - x1), h: this.trackH - 14, li, trueW: x2 - x1 };
  }

  // "♫ 3/12 " for the third of twelve cards of an MPV playlist
  playlistMark(clip) {
    const run = playlistCards(this.clips, clip.playlistId, clip.layerId);
    return `♫ ${run.findIndex((c) => c.id === clip.id) + 1}/${run.length} `;
  }

  // ------------------------------------------------------------ zoom / pan
  setSpan(span, anchorX) {
    this.dirty = true;
    span = Math.min(MAX_SPAN, Math.max(MIN_SPAN, span));
    const anchorT = anchorX != null ? this.xToTime(anchorX) : null;
    this.span = span;
    if (anchorT != null) this.offset += anchorT - this.xToTime(anchorX);
    this.h.onZoom?.(this.span);
  }
  zoomStep(dir) {
    const i = ZOOM_LEVELS.findIndex((z) => z >= this.span - 1);
    const next = ZOOM_LEVELS[Math.min(ZOOM_LEVELS.length - 1, Math.max(0, (i < 0 ? ZOOM_LEVELS.length - 1 : i) + dir))];
    this.setSpan(next, this.timeToX(this.now()));
  }
  resetZoom() { this.dirty = true; this.span = this.defaultSpan; this.offset = 0; this.h.onZoom?.(this.span); }
  goToNow() { this.offset = 0; this.dirty = true; }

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
      const bx = r.x + r.w - 2, by = r.y + 2;
      if (r.w > 26 && Math.hypot(x - bx, y - by) <= BADGE_R + 2) return { kind: 'badge', clip: occ.clip, occ, li, time };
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
      this.dirty = true;
      if (e.button === 1) e.preventDefault();
      const p = pos(e);
      const hit = this.hitTest(p.x, p.y);
      c.setPointerCapture(e.pointerId);
      this.lastSnap = this.snapshot();
      const panStart = () => { this.drag = { mode: 'pan', x0: p.x, offset0: this.offset }; };
      if (hit.kind === 'layerToggle') { if (e.button === 0) this.toggleLayerHide(hit.li); return; }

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
        const ids = hit.kind === 'clip' ? [...this.selection] : [hit.clip.id];
        const orig = new Map(ids.map((id) => { const k = this.clipById(id); return [id, { start: k.start, duration: k.duration, layerId: k.layerId, offset: k.offset || 0 }]; }));
        this.drag = { mode: hit.kind === 'clip' ? 'move' : (hit.kind === 'edgeL' ? 'trimL' : 'trimR'), x0: p.x, y0: p.y, t0: hit.time, li0: hit.li, ids, orig, moved: false, occ: hit.occ, grabbed: hit.clip.id };
        return;
      }
      if (hit.kind === 'empty' || hit.kind === 'header') {
        if (!e.shiftKey) { this.selection.clear(); this.h.onSelect?.([]); }
        if (hit.kind === 'empty') this.drag = { mode: 'marquee', x0: p.x, y0: p.y, x1: p.x, y1: p.y, base: new Set(this.selection) };
      }
    });

    c.addEventListener('pointermove', (e) => {
      this.dirty = true;
      const p = pos(e);
      const d = this.drag;
      if (!d) { this.hover = this.hitTest(p.x, p.y); this.hoverPos = p; this.updateCursor(); return; }
      if (d.mode === 'pan') { this.offset = d.offset0 - (p.x - d.x0) / this.pxPerMs; return; }
      if (d.mode === 'marquee') {
        d.x1 = p.x; d.y1 = p.y;
        const x1 = Math.min(d.x0, d.x1), x2 = Math.max(d.x0, d.x1), y1 = Math.min(d.y0, d.y1), y2 = Math.max(d.y0, d.y1);
        const sel = new Set(d.base);
        for (const occ of this.occCache || []) {
          const r = this.occRect(occ);
          if (r && r.x < x2 && r.x + r.w > x1 && r.y < y2 && r.y + r.h > y1) sel.add(occ.clip.id);
        }
        this.selection = sel;
        return;
      }
      const dt = (p.x - d.x0) / this.pxPerMs;
      if (!d.moved && Math.abs(p.x - d.x0) < 3 && Math.abs(p.y - d.y0) < 3) return;
      d.moved = true;
      const exclude = new Set(d.ids);
      // the grabbed occurrence's absolute start/end are what snap
      const occShift = d.occ ? d.occ.start - d.orig.get(d.grabbed).start : 0;
      if (d.mode === 'move') {
        const lead = d.orig.get(d.grabbed);
        let delta = dt;
        const a = lead.start + occShift + delta, b = a + lead.duration;
        const s1 = this.snapTime(a, exclude), s2 = this.snapTime(b, exclude);
        const d1 = Math.abs(s1 - a), d2 = Math.abs(s2 - b);
        if (d1 > 0 && (d2 === 0 || d1 <= d2)) delta += s1 - a; else if (d2 > 0) delta += s2 - b;
        const li = this.layerAtY(p.y);
        const dli = li < 0 ? 0 : li - d.li0;
        const lis = [...d.orig.values()].map((o) => this.layerIndex(o.layerId));
        const minLi = Math.min(...lis), maxLi = Math.max(...lis);
        const clampedDli = Math.max(-minLi, Math.min(this.layers.length - 1 - maxLi, dli));
        for (const id of d.ids) {
          const clip = this.clipById(id);
          const o = d.orig.get(id);
          clip.start = Math.round(o.start + delta);
          clip.layerId = this.layers[this.layerIndex(o.layerId) + clampedDli].id;
        }
      } else if (d.mode === 'trimL') {
        const clip = this.clipById(d.grabbed);
        const o = d.orig.get(d.grabbed);
        let ns = this.snapTime(o.start + occShift + dt, exclude) - occShift;
        ns = Math.min(ns, o.start + o.duration - SEC);
        clip.start = Math.round(ns);
        clip.duration = Math.round(o.start + o.duration - ns);
        clip.offset = Math.max(0, o.offset + (ns - o.start));
      } else if (d.mode === 'trimR') {
        const clip = this.clipById(d.grabbed);
        const o = d.orig.get(d.grabbed);
        let ne = this.snapTime(o.start + occShift + o.duration + dt, exclude) - occShift;
        ne = Math.max(ne, o.start + SEC);
        clip.duration = Math.round(ne - o.start);
      }
    });

    const endDrag = () => {
      this.dirty = true;
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      if (d.mode === 'marquee') { this.h.onSelect?.(this.selected()); return; }
      if (d.mode === 'pan') return;
      if (d.moved) this.finishPlaylistEdit(d);
      if (d.moved) this.commit(this.lastSnap);
    };
    c.addEventListener('pointerup', endDrag);
    c.addEventListener('pointercancel', endDrag);
    c.addEventListener('lostpointercapture', endDrag);

    c.addEventListener('dblclick', (e) => {
      const p = pos(e);
      const hit = this.hitTest(p.x, p.y);
      if (hit.clip && hit.kind !== 'badge') this.h.onEdit?.(hit.clip, hit.occ, e);
      else if (hit.kind === 'empty' && hit.li >= 0 && this.tool === 'select') this.h.onEmptyDblClick?.(hit.li, this.snapTime(hit.time), e);
    });

    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const p = pos(e);
      const hit = this.hitTest(p.x, p.y);
      if (hit.clip) this.h.onContext?.(hit.clip, e);
    });

    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.dirty = true;
      const p = pos(e);
      if (e.ctrlKey || e.metaKey) this.setSpan(this.span * Math.exp(e.deltaY * 0.0015), p.x);
      else this.offset += (e.shiftKey ? e.deltaY : (e.deltaX || e.deltaY)) / this.pxPerMs * 1.2;
    }, { passive: false });

    // drag & drop from the sidebar
    c.addEventListener('dragover', (e) => {
      this.dirty = true;
      if (![...e.dataTransfer.types].includes('application/x-timeline')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      const p = pos(e);
      const li = this.layerAtY(p.y);
      if (li < 0) { this.dropHint = null; return; }
      this.dropHint = { li, time: this.snapTime(this.xToTime(p.x)) };
    });
    c.addEventListener('dragleave', () => { this.dropHint = null; this.dirty = true; });
    c.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dirty = true;
      const raw = e.dataTransfer.getData('application/x-timeline');
      this.dropHint = null;
      if (!raw) return;
      const p = pos(e);
      const li = this.layerAtY(p.y);
      if (li < 0) return;
      let payload;
      try { payload = JSON.parse(raw); } catch { return; }
      this.h.onDrop?.(payload, li, this.snapTime(this.xToTime(p.x)), e);
    });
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

  updateCursor() {
    const h = this.hover;
    let cur = 'default';
    const L = h?.kind === 'layerToggle' ? this.layers[h.li] : null;
    this.canvas.title = L ? `Auto-hide ${L.autoHide === false ? 'off' : 'on'}: ${L.autoHide === false ? 'the source is left as it is when nothing is scheduled' : 'the source is hidden while nothing is scheduled on this layer'}. Click to switch.` : '';
    if (h?.kind === 'layerToggle') cur = 'pointer';
    else if (this.tool === 'hand') cur = 'grab';
    else if (this.tool === 'razor') cur = h?.clip ? 'crosshair' : 'default';
    else if (h?.kind === 'edgeL' || h?.kind === 'edgeR') cur = 'ew-resize';
    else if (h?.kind === 'badge') cur = 'pointer';
    else if (h?.kind === 'clip') cur = 'move';
    else if (h?.kind === 'ruler') cur = 'grab';
    this.canvas.style.cursor = cur;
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

    const now = this.now();
    const nowX = this.timeToX(now);
    const tX = this.trackX, tW = this.trackW, tY = this.tracksY, tH = this.trackH, tB = this.tracksBottom;
    const vs = this.viewStart, ve = this.viewEnd;
    this.occCache = this.visibleOccurrences();

    for (let i = 0; i < this.layers.length; i++) {
      ctx.fillStyle = i % 2 ? '#171a1f' : '#1b1f25';
      ctx.fillRect(tX, tY + i * tH, tW, tH);
    }
    if (!this.layers.length) {
      ctx.fillStyle = '#6b717c';
      ctx.font = '14px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('No layers yet — press ⟳ Sync to pull the sources of your OBS scene.', tX + tW / 2, tY + 60);
      ctx.textAlign = 'left';
    }
    if (!this.static && nowX > tX) {
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.fillRect(tX, tY, Math.min(nowX, tX + tW) - tX, Math.max(0, tB - tY));
    }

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
    const dayStart = startOfLocalDay(vs);
    for (let t = dayStart + Math.floor((vs - dayStart) / minor) * minor; t <= ve; t += minor) {
      const x = Math.round(this.timeToX(t)) + .5;
      ctx.moveTo(x, tY - 6); ctx.lineTo(x, tY);
    }
    ctx.stroke();
    ctx.font = '11px "Cascadia Mono", Consolas, monospace';
    ctx.textAlign = 'center';
    for (let t = dayStart + Math.floor((vs - dayStart) / major) * major; t <= ve; t += major) {
      const x = Math.round(this.timeToX(t)) + .5;
      const isMidnight = (t - startOfLocalDay(t)) === 0;
      ctx.strokeStyle = isMidnight ? '#5a6472' : '#3a4049';
      ctx.beginPath(); ctx.moveTo(x, tY - 14); ctx.lineTo(x, tY); ctx.stroke();
      ctx.strokeStyle = isMidnight ? 'rgba(120,135,160,.45)' : 'rgba(60,66,75,.5)';
      ctx.beginPath(); ctx.moveTo(x, tY); ctx.lineTo(x, tB); ctx.stroke();
      ctx.fillStyle = isMidnight ? '#e8eaed' : '#a4a9b3';
      const label = this.static ? fmtTime(t, major < MIN) : (isMidnight && major >= HOUR ? fmtDay(t) : fmtTime(t, major < MIN));
      ctx.fillText(label, x, tY - 18);
    }

    for (const occ of this.occCache) {
      const r = this.occRect(occ);
      if (r) this.drawOcc(ctx, occ, r, now);
    }

    // tooltip for cards too narrow to show their label
    if (!this.drag && this.hover?.occ && this.hoverPos) {
      const r = this.occRect(this.hover.occ);
      if (r && r.w < TOOLTIP_BELOW_PX) this.drawTooltip(ctx, this.hover.occ, r);
    }

    if (this.dropHint) {
      const y = tY + this.dropHint.li * tH + 7;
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
      const x = Math.min(d.x0, d.x1), y = Math.min(d.y0, d.y1);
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
    for (let i = 0; i < this.layers.length; i++) {
      const L = this.layers[i];
      const y = tY + i * tH;
      ctx.beginPath(); ctx.moveTo(0, y + tH - .5); ctx.lineTo(tX, y + tH - .5); ctx.stroke();
      ctx.fillStyle = this.playing[L.id] ? '#3ccb7f' : '#3a4049';
      ctx.beginPath(); ctx.arc(14, y + tH / 2, 4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#e8eaed';
      ctx.font = '600 13px system-ui';
      const textW = this.static ? tX - 36 : tX - 36 - TOGGLE_W - 8;
      this.fitText(ctx, L.sourceName, 26, y + tH / 2 - 3, textW);
      ctx.fillStyle = '#6b717c';
      ctx.font = '11px system-ui';
      this.fitText(ctx, (L.inputKind || (L.isGroup ? 'group' : 'source')).replace(/_source.*$/, '').replace(/_/g, ' '), 26, y + tH / 2 + 13, textW);
      if (!this.static) this.drawHideToggle(ctx, L, tX - TOGGLE_W - 8, y + tH / 2);
    }
    ctx.fillStyle = '#6b717c';
    ctx.font = '11px system-ui';
    ctx.fillText(`${this.layers.length} layer${this.layers.length === 1 ? '' : 's'}`, 10, tY - 10);
    if (this.layers.length) { ctx.beginPath(); ctx.moveTo(0, tB + .5); ctx.lineTo(tX, tB + .5); ctx.stroke(); }
  }

  // Small switch in the layer header: on (green) = hide the source while
  // nothing is scheduled, off (grey) = leave it alone.
  drawHideToggle(ctx, L, x, cy) {
    const on = L.autoHide !== false;
    const hot = this.hover?.kind === 'layerToggle' && this.layers[this.hover.li] === L;
    ctx.save();
    ctx.fillStyle = on ? (hot ? '#4fd990' : '#3ccb7f') : (hot ? '#5a616c' : '#454b55');
    ctx.beginPath(); ctx.roundRect(x, cy - 7, TOGGLE_W, 14, 7); ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(on ? x + TOGGLE_W - 7 : x + 7, cy, 5, 0, Math.PI * 2); ctx.fill();
    // eye glyph: open when hiding is on (we manage visibility), struck when off
    ctx.strokeStyle = on ? '#1a1d22' : '#c6cad2';
    ctx.lineWidth = 1.2;
    const ex = on ? x + 9 : x + TOGGLE_W - 9;
    ctx.beginPath(); ctx.ellipse(ex, cy, 4, 2.6, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(ex, cy, 1.1, 0, Math.PI * 2); ctx.stroke();
    if (!on) { ctx.beginPath(); ctx.moveTo(ex - 5, cy + 4); ctx.lineTo(ex + 5, cy - 4); ctx.stroke(); }
    ctx.restore();
  }

  drawTooltip(ctx, occ, r) {
    const clip = occ.clip;
    const name = clip.kind === 'text' ? (clip.text?.text || 'Text') : clip.kind === 'countdown' ? `Countdown from ${clip.countdown?.from || ''}` : (clip.name || clip.media?.name || clip.browser?.url || clip.mpv?.url || 'Show');
    const extra = this.h.describe?.(occ) || '';
    const lines = [`${name}${extra ? ' · ' + extra : ''}`, `${fmtTime(occ.start, true)} – ${fmtTime(occ.end, true)} · ${fmtDur(clip.duration)}${clip.offset > 0 ? ` · seek ${fmtDur(clip.offset)}` : ''}`];
    ctx.save();
    ctx.font = '600 12px system-ui';
    const w1 = ctx.measureText(lines[0]).width;
    ctx.font = '11px "Cascadia Mono", Consolas, monospace';
    const w2 = ctx.measureText(lines[1]).width;
    const w = Math.min(Math.max(w1, w2) + 20, this.trackW - 10), h = 44;
    let x = Math.min(Math.max(this.trackX + 4, r.x + r.w / 2 - w / 2), this.trackX + this.trackW - w - 4);
    let y = r.y - h - 8;
    if (y < this.tracksY) y = r.y + r.h + 8;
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

  fitText(ctx, text, x, y, maxW) {
    let t = String(text ?? '');
    if (ctx.measureText(t).width <= maxW) { ctx.fillText(t, x, y); return; }
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    ctx.fillText(t + '…', x, y);
  }

  drawOcc(ctx, occ, r, now) {
    const clip = occ.clip;
    const col = COLORS[clipColorKey(clip)] || COLORS.other;
    const selected = this.selection.has(clip.id);
    const isPast = !this.static && occ.end <= now;
    const isLive = !this.static && occ.start <= now && now < occ.end;
    ctx.save();
    ctx.globalAlpha = isPast ? 0.45 : 1;
    const rad = Math.min(PAD_R, r.w / 2, r.h / 2);
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, rad);
    ctx.fillStyle = col.fill;
    ctx.fill();
    if (isLive) { ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke(); }
    if (selected) { ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 2; ctx.stroke(); }
    else if (!isLive) { ctx.strokeStyle = col.edge; ctx.lineWidth = 1; ctx.stroke(); }

    // video block: commercial stretches as hatched bands, part boundaries as ticks
    const segs = clip.kind === 'video' && r.w > 12 ? this.h.segments?.(occ) : null;
    if (segs?.length) {
      ctx.save();
      ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, rad); ctx.clip();
      const span = occ.end - occ.start;
      for (const s of segs) {
        const x0 = r.x + (s.start / span) * r.w, x1 = r.x + (s.end / span) * r.w;
        if (s.role === 'ad' || s.role === 'bumper') {
          ctx.fillStyle = s.role === 'ad' ? 'rgba(255, 196, 0, 0.28)' : 'rgba(80, 230, 200, 0.45)';
          ctx.fillRect(x0, r.y, Math.max(1, x1 - x0), r.h);
        } else if (x1 - x0 > 2) {
          ctx.fillStyle = 'rgba(255,255,255,0.18)';
          ctx.fillRect(x0, r.y + r.h - 4, 1, 4);
        }
      }
      // the video's (short) name across the top of each programme part; it
      // is cut with "…" to the part's width, so zoom in to read it in full
      if (r.h >= 38) {
        ctx.font = '600 10px system-ui';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillStyle = col.text;
        ctx.globalAlpha *= 0.85;
        for (const s of segs) {
          if (s.role !== 'program') continue;
          const x0 = Math.max(r.x + (s.start / span) * r.w, this.trackX), x1 = r.x + (s.end / span) * r.w;
          const w = x1 - x0 - 8;
          if (w < 14) continue;
          ctx.save();
          ctx.beginPath(); ctx.rect(x0, r.y, x1 - x0, r.h); ctx.clip();
          this.fitText(ctx, cardTitle(clip, s), x0 + 4, r.y + 9, w);
          ctx.restore();
        }
      }
      ctx.restore();
    }

    const lx = Math.max(r.x, this.trackX) + 8;
    ctx.save();
    ctx.beginPath(); ctx.rect(r.x + 4, r.y, Math.max(0, r.w - 8 - (r.w > 40 ? BADGE_R + 2 : 0)), r.h); ctx.clip();
    ctx.fillStyle = col.text;
    ctx.font = '600 12px system-ui';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const extra = this.h.describe?.(occ) || '';
    const marks = `${isRepeating(clip) ? '↻ ' : ''}${clip.offset > 0 ? '⇥ ' : ''}`;
    const label = clip.kind === 'text' ? `T  ${(clip.text?.text || '').replace(/\s+/g, ' ').trim() || clip.name || 'Text'}`
      : clip.kind === 'countdown' ? `⏱ ${clip.countdown?.from || ''}${clip.name && clip.name !== 'Countdown' ? ' · ' + clip.name : ''}`
      : clip.kind === 'show' ? `👁 ${clip.name || 'Show'}`
        : clip.kind === 'mpv' ? `▶ ${clip.playlistId ? this.playlistMark(clip) : ''}${clip.name || clip.mpv?.title || clip.mpv?.url || 'MPV'}`
        : clip.kind === 'video' ? `📺 ${clip.name || 'Video'}`
          : (clip.name || clip.media?.name || clip.browser?.url || '');
    ctx.fillText(`${marks}${label}${extra ? ' · ' + extra : ''}`, lx, r.y + r.h / 2);
    if (r.h >= 40) {
      ctx.font = '10px "Cascadia Mono", Consolas, monospace';
      ctx.globalAlpha *= 0.8;
      const seek = clip.offset > 0 ? ` · seek ${fmtDur(clip.offset)}` : '';
      ctx.fillText(`${fmtTime(occ.start, true)} · ${fmtDur(clip.duration)}${seek}`, lx, r.y + r.h / 2 + 15);
    }
    ctx.restore();

    if (r.w > 26) {
      const bx = r.x + r.w - 2, by = r.y + 2;
      ctx.beginPath(); ctx.arc(bx, by, BADGE_R, 0, Math.PI * 2);
      ctx.fillStyle = '#121417'; ctx.fill();
      ctx.strokeStyle = this.hover?.kind === 'badge' && this.hover.clip?.id === clip.id ? '#e5484d' : '#8a93a1';
      ctx.lineWidth = 1.2; ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.font = '600 11px system-ui';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('×', bx, by + .5);
    }
    ctx.restore();
  }
}
