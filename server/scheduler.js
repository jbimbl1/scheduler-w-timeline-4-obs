// Playout engine: watches the wall clock and plays whichever instance is under
// the "now" pin on each layer by sending commands to OBS.
import { occurrenceAt, seriesEndedBefore } from '../shared/occurrences.js';
import { instanceFiles, pickForOccurrence } from '../shared/media-order.js';
import { describeClip } from './captions.js';
import { countdownText } from '../shared/countdown.js';
import { planVideo, segmentAt, overlayAt } from '../shared/video-plan.js';
import { loadPadMs, MAX_LOAD_PAD_SEC } from '../shared/mpv-playlist.js';

export const PAST_RETENTION_MS = 24 * 60 * 60 * 1000;
const SEEK_DELAY_MS = 150;
// OBS starts a file a few hundred ms after it is told to (open + decoder
// start), so the media runs a little behind its card. Rather than cutting the
// tail off, a media clip whose card ends where the file ends is allowed to
// finish before the layer moves on, for at most this long.
export const FINISH_GRACE_MS = 2000;
// Lateness below this is treated as normal start-up delay (grace above, tick
// jitter) and the clip plays from its own seek point; above it the server
// joined mid-clip (restart, schedule edit) and seeks forward to catch up.
export const LATE_JOIN_MS = 3000;
// A start (or stop) that failed, e.g. an empty folder, is tried again this often.
export const RETRY_MS = 5000;

// Pure: should the layer wait for the media it is playing to finish?
// status = GetMediaInputStatus result (or null), waitedMs = time past the
// scheduled end of the current clip, graceMs = how long it may overrun.
// `stream` (mpv playing a URL): mpv first has to resolve the URL with yt-dlp
// and buffer it, so it may still be opening / buffering, and a stream may
// not report its length; keep waiting while it has not ended.
export function shouldLetFinish(status, waitedMs, graceMs = FINISH_GRACE_MS, { stream = false } = {}) {
  if (waitedMs > graceMs) return false;
  if (!status) return false;
  // the stream leniency only once the card has actually ended (waitedMs >= 0):
  // an edit in the middle of a card must switch right away
  const lenient = stream && waitedMs >= 0;
  const busy = status.mediaState === 'OBS_MEDIA_STATE_PLAYING'
    || (lenient && (status.mediaState === 'OBS_MEDIA_STATE_OPENING' || status.mediaState === 'OBS_MEDIA_STATE_BUFFERING'));
  if (!busy) return false;
  const known = (status.mediaDuration || 0) > 0;
  if (!known) return lenient;
  const remaining = status.mediaDuration - (status.mediaCursor || 0);
  return remaining > 0 && remaining <= graceMs + 250;
}

export function effectiveLate(late) {
  return late > LATE_JOIN_MS ? late : 0;
}

function tinyHash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (Math.imul(h, 31) + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// Pure: which occurrence should be active on a layer at time `now`.
// When occurrences overlap, the one that started most recently wins.
export function resolveActive(clips, layerId, now) {
  let best = null;
  for (const clip of clips) {
    if (clip.layerId !== layerId) continue;
    const occ = occurrenceAt(clip, now);
    if (occ && (!best || occ.start > best.start)) best = occ;
  }
  return best;
}

// Pure: resolve the concrete file for an occurrence (sequence / random, or
// the programme / commercial segment of a video block at `now`).
export function resolveMedia(occ, allFiles, now = occ.start) {
  const clip = occ.clip;
  if (clip.kind === 'video') {
    const plan = planVideo(clip, occ.index, allFiles);
    const s = segmentAt(plan, now - occ.start);
    if (!s) return null;
    return { mode: 'video', path: s.path, name: s.name, type: 'video', role: s.role, part: s.part, seek: s.seek, segIndex: s.index, segStart: occ.start + s.start, segEnd: occ.start + s.end };
  }
  if (['browser', 'text', 'countdown', 'show', 'mpv'].includes(clip.kind)) return null;
  const media = clip.media;
  if (!media) return null;
  if (media.mode === 'sequence' || media.mode === 'random') {
    // the parts of a split card share a seed, so they play the same random file
    return pickForOccurrence(instanceFiles(allFiles, media), media, occ.index, clip.seedId || clip.id);
  }
  return media;
}

// Pure: what the overlay sources of every playing Video Instance should show
// (bug, programme title / subtitle, ads label): { [sourceName]: { visible, text? } }.
// Those sources are driven by the instance, not by their own layers.
export function overlayTargets(layers, clips, now, allFiles = []) {
  const desired = {};
  for (const layer of layers) {
    const occ = resolveActive(clips, layer.id, now);
    if (!occ || occ.clip.kind !== 'video' || !occ.clip.video?.overlay?.enabled) continue;
    const want = overlayAt(occ.clip, planVideo(occ.clip, occ.index, allFiles), now - occ.start);
    for (const [name, st] of Object.entries(want || {})) {
      if (desired[name]?.visible && !st.visible) continue;
      desired[name] = st;
    }
  }
  return desired;
}

// Pure: compare previously-active keys per layer to the new ones and return
// the list of actions needed.
export function diffActive(layers, clips, previous, now, allFiles = []) {
  const actions = [];
  const next = {};
  for (const layer of layers) {
    const occ = resolveActive(clips, layer.id, now);
    // undefined = state unknown (first tick / after reset), null = known idle.
    const prev = Object.hasOwn(previous, layer.id) ? previous[layer.id] : undefined;
    let key = null;
    let media = null;
    if (occ) {
      media = resolveMedia(occ, allFiles, now);
      const sig = tinyHash(JSON.stringify([occ.clip.kind || 'media', occ.clip.settings || null, occ.clip.browser || null, occ.clip.text || null, occ.clip.countdown || null, occ.clip.mpv || null, occ.clip.video || null, occ.clip.offset || 0]));
      key = `${occ.clip.id}:${occ.index}:${media?.path || ''}:${media?.segIndex ?? ''}:${sig}`;
    }
    next[layer.id] = key;
    if (key === prev) continue;
    if (occ) actions.push({ type: 'start', layer, clip: occ.clip, occ, media, late: now - (media?.segStart ?? occ.start) });
    else actions.push({ type: 'stop', layer });
  }
  return { actions, next };
}

// Pure: drop clips whose whole series ended before the retention window.
export function pruneSchedule(schedule, now) {
  const cutoff = now - PAST_RETENTION_MS;
  return { ...schedule, clips: schedule.clips.filter((c) => !seriesEndedBefore(c, cutoff)) };
}

function layerFromSource(src, id, existing) {
  return {
    id,
    sceneItemId: src.sceneItemId,
    sourceName: src.sourceName,
    inputKind: src.inputKind,
    isGroup: src.isGroup,
    color: existing?.color || null,
    autoHide: existing?.autoHide ?? true,
  };
}

// Pure: the layers for the sources of an OBS scene, with the clips still
// attached to the source NAME they were on. A layer whose source is still
// there keeps its id; a new one gets an id no kept or previous layer has
// (scene item ids repeat between scenes). `removed` counts the clips dropped
// because their source is gone.
export function rebuildLayers(schedule, sources) {
  const owners = new Map(); // layer id → the previous layer clips with that id are on
  for (const l of schedule.layers) if (!owners.has(l.id)) owners.set(l.id, l);
  const used = new Set(owners.keys());
  const newId = (src) => {
    const base = `layer_${src.sceneItemId}`;
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
    used.add(id);
    return id;
  };

  const left = new Set(schedule.layers);
  const moved = new Map(); // previous layer → its new layer
  const layers = sources.map((src) => {
    // a source can be in the scene more than once: each one takes its own
    // previous layer while there are any
    const same = [...left].filter((l) => l.sourceName === src.sourceName);
    const prev = same.find((l) => l.sceneItemId === src.sceneItemId) || same[0];
    left.delete(prev);
    const layer = layerFromSource(src, prev && owners.get(prev.id) === prev ? prev.id : newId(src), prev);
    if (prev) moved.set(prev, layer);
    return layer;
  });

  const clips = [];
  for (const c of schedule.clips) {
    const owner = owners.get(c.layerId);
    const layer = owner && (moved.get(owner) || layers.find((l) => l.sourceName === owner.sourceName));
    if (layer) clips.push(layer.id === c.layerId ? c : { ...c, layerId: layer.id });
  }
  return { layers, clips, removed: schedule.clips.length - clips.length };
}

export class Scheduler {
  constructor({ obs, getSchedule, getScene, getMedia = () => [], onPlayout, tickMs = 100, log = console, captions = null, getCaptions = () => null }) {
    this.obs = obs;
    this.getSchedule = getSchedule;
    this.getScene = getScene;
    this.getMedia = getMedia;
    this.onPlayout = onPlayout;
    this.captions = captions;       // CaptionRunner (music now/next bugs) or null
    this.getCaptions = getCaptions; // () => captions config
    this.tickMs = tickMs;
    this.log = log;
    this.previous = {};
    this.current = {};   // per layer: what the layer is playing now (for the finish grace)
    this.failed = {};    // per layer: { key, at } of the action that last failed
    this.overlay = {};   // overlay source → { visible, text } last sent to OBS
    this.overlayWarned = new Set();
    this.timer = null;
    this.busy = false;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch((e) => this.log.error('tick', e)), this.tickMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // Forget what was playing so the next tick re-sends everything.
  reset() { this.previous = {}; this.current = {}; this.failed = {}; this.overlay = {}; }

  activeState() { return { ...this.previous }; }

  async tick(now = Date.now()) {
    if (this.busy) return;
    if (!this.obs.connected) return;
    this.busy = true;
    try {
      const schedule = this.getSchedule();
      const scene = this.getScene();
      const files = this.getMedia();
      const overlay = overlayTargets(schedule.layers, schedule.clips, now, files);
      // a source a Video Instance uses as its bug / title / ads label is
      // shown and hidden by that instance, not by its own (empty) layer
      const layers = schedule.layers.filter((l) => !Object.hasOwn(overlay, l.sourceName) && !Object.hasOwn(this.overlay, l.sourceName));
      // a reset() during this tick replaces these, so what was sent before it
      // is not remembered as playing
      const { previous, failed } = this;
      const { actions: wanted, next } = diffActive(layers, schedule.clips, previous, now, files);
      const actions = wanted.filter(({ layer }) => {
        const last = failed[layer.id];
        return !last || last.key !== next[layer.id] || Math.abs(now - last.at) >= RETRY_MS;
      });
      for (const action of actions) {
        try {
          if (await this.letFinish(action, now)) continue;
          // it already waited for the previous video: start this one from its
          // beginning, and let it overrun its own card by that much more
          if (this.current[action.layer.id]?.waiting) { action.carry = Math.max(0, action.late || 0); action.late = 0; }
          await this.apply(action, scene, schedule, now);
          previous[action.layer.id] = next[action.layer.id];
          delete failed[action.layer.id];
        } catch (err) {
          failed[action.layer.id] = { key: next[action.layer.id], at: now };
          this.log.error(`playout ${action.type} on ${action.layer.sourceName}: ${err.message}`);
        }
      }
      if (actions.length && this.onPlayout) this.onPlayout(this.activeState());
      await this.updateOverlay(overlay, scene, schedule.layers);
      await this.updateCountdowns(now);
    } finally {
      this.busy = false;
    }
  }

  // Rewrite the text of every live countdown whose shown value changed.
  async updateCountdowns(now = Date.now()) {
    for (const cur of Object.values(this.current)) {
      const cd = cur.countdown;
      if (!cd) continue;
      const text = countdownText(cd.clip.countdown, cd.occStart, now, cd.clip.offset);
      if (text === cd.last) continue;
      cd.last = text;
      try { await this.obs.setText(cd.sourceName, text); } catch (err) { this.log.warn(`countdown on ${cd.sourceName}: ${err.message}`); cd.last = null; }
    }
  }

  // Send the overlay changes: texts first, then visibility. A source that no
  // playing instance uses any more is hidden and handed back to its layer.
  async updateOverlay(desired, scene, layers) {
    const byName = new Map(layers.map((l) => [l.sourceName, l]));
    const names = new Set([...Object.keys(desired), ...Object.keys(this.overlay)]);
    for (const name of names) {
      const want = desired[name] || { visible: false };
      const had = this.overlay[name];
      const layer = byName.get(name);
      if (!layer) {
        if (!this.overlayWarned.has(name)) { this.overlayWarned.add(name); this.log.warn(`video overlay: source "${name}" is not in scene "${scene}"`); }
        delete this.overlay[name];
        continue;
      }
      try {
        const fontKey = want.font ? JSON.stringify(want.font) : '';
        if (want.visible && want.text != null && (want.text !== had?.text || fontKey !== (had?.fontKey ?? ''))) await this.obs.setText(name, want.text, want.font);
        if (want.visible && want.file && want.file !== had?.file) await this.obs.setImageFile(name, want.file);
        if (want.visible !== had?.visible) await this.obs.setItemEnabled(scene, layer.sceneItemId, want.visible);
        if (desired[name]) this.overlay[name] = want.visible ? { visible: true, text: want.text ?? had?.text, fontKey: want.text != null ? fontKey : had?.fontKey, file: want.file ?? had?.file } : { visible: false, text: had?.text, fontKey: had?.fontKey, file: had?.file };
        else {
          delete this.overlay[name];
          // the layer's own schedule takes over again from the next tick
          delete this.previous[layer.id];
        }
      } catch (err) {
        this.log.warn(`video overlay on ${name}: ${err.message}`);
      }
    }
  }

  // True while the media currently on the layer should be left to reach its
  // natural end before the pending action is applied.
  async letFinish(action, now) {
    const { layer } = action;
    const cur = this.current[layer.id];
    if (!cur?.media || !this.obs.isMediaKind(layer.inputKind)) return false;
    const waited = now - cur.end;
    const grace = cur.grace ?? FINISH_GRACE_MS;
    if (waited > grace) return false;
    const status = await this.obs.mediaStatus(layer.sourceName);
    const wait = shouldLetFinish(status, waited, grace, { stream: !!cur.stream });
    if (wait && !cur.waiting) {
      cur.waiting = true;
      const remaining = (status.mediaDuration || 0) - (status.mediaCursor || 0);
      this.log.info(`⏳ ${layer.sourceName}: letting ${cur.name} finish (${remaining > 0 ? `${(remaining / 1000).toFixed(1)}s left` : 'still loading / playing'})${cur.stream ? ' — mpv took longer to load than the card allows; raise the load time allowance if this happens often' : ''}`);
    }
    return wait;
  }

  async apply(action, scene, schedule = this.getSchedule(), now = Date.now()) {
    const { layer } = action;
    const obs = this.obs;
    if (action.type === 'stop') {
      delete this.current[layer.id];
      await this.stopCaptions(layer);
      if (layer.autoHide === false) {
        // the user wants this source left as it is when nothing is scheduled
        await obs.clearFilters(layer.sourceName);
        this.log.info(`□ ${layer.sourceName} (left visible)`);
        return;
      }
      await obs.setItemEnabled(scene, layer.sceneItemId, false);
      await obs.stopMedia(layer.sourceName, layer.inputKind);
      await obs.clearFilters(layer.sourceName);
      this.log.info(`■ ${layer.sourceName}`);
      return;
    }

    const { clip, media, occ } = action;
    const late = effectiveLate(action.late || 0);
    const settings = clip.settings || {};
    let countdown = null;
    const isMediaClip = !['browser', 'text', 'countdown', 'show'].includes(clip.kind) && obs.isMediaKind(layer.inputKind);
    if (clip.kind === 'browser') {
      await obs.loadBrowser(layer.sourceName, clip.browser, settings.source || {});
    } else if (clip.kind === 'mpv') {
      if (!clip.mpv?.url) throw new Error(`no URL in "${clip.name}"`);
      await obs.loadMpv(layer.sourceName, layer.inputKind, clip.mpv, settings.source || {});
    } else if (clip.kind === 'text') {
      await obs.loadText(layer.sourceName, layer.inputKind, clip.text, settings.source || {});
    } else if (clip.kind === 'countdown') {
      const occStart = occ?.start ?? clip.start;
      countdown = { clip, occStart, sourceName: layer.sourceName, last: countdownText(clip.countdown, occStart, now, clip.offset) };
      await obs.loadText(layer.sourceName, layer.inputKind, { ...clip.countdown, text: countdown.last }, settings.source || {});
    } else if (clip.kind === 'show') {
      // visibility-only instance: nothing to load, just show the source
    } else {
      if (!media) throw new Error(`no file to play for "${clip.name}" (empty folder?)`);
      await obs.loadMedia(layer.sourceName, layer.inputKind, media.path, media.type, settings.source || {});
    }
    await obs.applyAudio(layer.sourceName, settings.audio);
    await obs.applyFilters(layer.sourceName, settings.filters || []);
    await obs.applyTransform(scene, layer.sceneItemId, settings.transform);
    await obs.setItemEnabled(scene, layer.sceneItemId, true);
    // mpv may lag its card by the URL's load time: let it overrun by up to
    // the card's load allowance (at least the usual grace) before cutting.
    // A song started late because the previous one was let finish carries
    // that delay (bounded, so a run cannot drift without limit).
    const mpvGrace = clip.kind === 'mpv' ? Math.min(Math.max(FINISH_GRACE_MS, loadPadMs(clip.mpv)) + (action.carry || 0), MAX_LOAD_PAD_SEC * 1000) : null;
    this.current[layer.id] = { media: isMediaClip, end: media?.segEnd ?? occ?.end ?? (clip.start + clip.duration), name: media?.name || clip.name, countdown, grace: mpvGrace ?? FINISH_GRACE_MS, stream: clip.kind === 'mpv' };
    this.startCaptions(layer, clip, occ, isMediaClip ? media : null, schedule).catch((err) => this.log.warn(`captions: ${err.message}`));

    // seek = the instance's own seek (e.g. right half of a razor split) plus
    // however late we are if the server started mid-clip.
    // A video block's segment carries its own seek (resume after a break).
    const baseSeek = clip.kind === 'video' ? (media?.seek || 0) : (clip.offset || 0);
    const occStart = Date.now() - Math.max(0, late || 0);
    const seekMs = baseSeek + Math.max(0, late || 0);
    if (seekMs > 500 && obs.isMediaKind(layer.inputKind)) {
      const targetAt = (t) => baseSeek + (t - occStart);
      setTimeout(() => {
        obs.seekWhenPlaying(layer.sourceName, targetAt)
          .then((ok) => { if (!ok) this.log.warn(`seek on ${layer.sourceName} did not take`); })
          .catch(() => {});
      }, SEEK_DELAY_MS);
    }
    const what = clip.kind === 'browser' ? clip.browser?.url
      : clip.kind === 'mpv' ? `mpv ${clip.mpv?.title || clip.mpv?.url}`
        : clip.kind === 'text' ? `"${(clip.text?.text || '').slice(0, 40)}"`
          : clip.kind === 'countdown' ? `countdown from ${clip.countdown?.from}`
          : clip.kind === 'show' ? 'show'
            : clip.kind === 'video' ? `${media.role === 'ad' ? 'commercial ' : media.role === 'bumper' ? 'bumper ' : ''}${media.name}${media.part ? ` (part ${media.part})` : ''}`
            : `${media.name}${media.episode ? ` (ep ${media.episode}/${media.total})` : ''}`;
    this.log.info(`▶ ${layer.sourceName}: ${what}${seekMs > 500 ? ` @${Math.round(seekMs / 1000)}s` : ''}`);
  }

  // ---------- music captions (now / next bugs) ----------
  captionsFor(layer) {
    const cfg = this.getCaptions?.();
    if (!this.captions || !cfg?.enabled || !cfg.layerIds?.includes(layer.id)) return null;
    return cfg;
  }

  async stopCaptions(layer) {
    if (this.captionsFor(layer)) await this.captions.stop(layer.id);
  }

  // Plans the now/next sequence for the media that just started on a music
  // layer. "Next" is whatever the timeline plays on that layer right after
  // this occurrence ends.
  async startCaptions(layer, clip, occ, media, schedule) {
    const cfg = this.captionsFor(layer);
    if (!cfg) return;
    const now = await describeClip(clip, media, cfg.cleanupPatterns);
    if (!now) { await this.captions.stop(layer.id); return; }
    const start = occ?.start ?? clip.start;
    const end = occ?.end ?? (clip.start + clip.duration);
    const nextOcc = resolveActive(schedule.clips, layer.id, end + 1);
    const nextMedia = nextOcc ? resolveMedia(nextOcc, this.getMedia(), end + 1) : null;
    const next = nextOcc ? await describeClip(nextOcc.clip, nextMedia, cfg.cleanupPatterns) : null;
    this.captions.start({ layerId: layer.id, start, end, now, next, cfg, at: Date.now() });
  }
}
