import { api, connectSocket, clientId } from './api.js';
import { confirmDialog } from './dialog.js';
import { initSetup, obsProblem } from './setup.js';
import { initSidebar, probeDuration, DEFAULT_INSTANCE_MS } from './sidebar.js';
import { initTemplateEditor, templateClipToClip } from './template-editor.js';
import { Timeline, uid, describeSpan } from './timeline.js';
import { openInstanceModal, isBrowserLayer, isTextLayer, isMpvLayer, isVideoBlockLayer } from './modal.js';
import { instanceFiles, pickForOccurrence } from '/shared/media-order.js';
import { planVideo, programTitle, DEFAULT_VIDEO_BLOCK_MS } from '/shared/video-plan.js';

const $ = (sel) => document.querySelector(sel);
const MIN = 60_000;

let config = null;
let status = { connected: false, streaming: false };
let timeline;
let sidebar;
let editor;

// ---------- toast ----------
let toastTimer;
function toast(msg, isError = false, ms = isError ? 5000 : 2500) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ---------- clock ----------
const pad2 = (n) => String(n).padStart(2, '0');
function ordinal(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
function tickClock() {
  const d = new Date();
  $('#clock-time').textContent = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  // short on the bar; the full date is in the title, also of the clock itself
  // because a narrow window hides the date
  const full = `${d.toLocaleDateString('en-GB', { weekday: 'long' })}, ${ordinal(d.getDate())} ${d.toLocaleDateString('en-GB', { month: 'long' })} ${d.getFullYear()}`;
  if ($('#clock-date').title === full) return;
  $('#clock-date').textContent = `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'short' })} ${d.getFullYear()}`;
  $('#clock-date').title = full;
  $('#clock-time').title = full;
}
setInterval(tickClock, 250);
tickClock();

// ---------- status ----------
let obsSeen = false;        // OBS was connected since the server was last reached
let noticeHidden = false;   // "Hide" pressed on the OBS notice, until the state changes
let serverLost = false;
let offlineDialog = null;   // the open "Go offline?" question

const obsAddress = () => ({ host: config?.obs?.host || '127.0.0.1', port: config?.obs?.port || 4455 });

function renderStatus() {
  if (status.connected) { obsSeen = true; noticeHidden = false; }
  // without OBS, or without the server that reports on it, the stream may be running or not
  const known = !!status.connected && !serverLost;
  const live = known && !!status.streaming;
  if (!live) offlineDialog?.close();
  $('#air-dot').className = `air-dot ${!known ? 'unknown' : live ? 'on' : 'off'}`;
  $('#air-text').textContent = !known ? 'Air status unknown' : live ? 'On Air' : 'Off Air';
  const btn = $('#btn-live');
  btn.textContent = live ? 'Go Offline' : (status.starting ? 'Starting…' : 'Go Live');
  btn.classList.toggle('streaming', live);
  btn.disabled = !known || !!status.starting || btn.classList.contains('busy');
  btn.title = known || serverLost ? '' : 'Connect OBS to go live';
  const conn = $('#obs-conn');
  const offline = !known && (!!status.error || obsSeen);
  conn.textContent = known ? 'OBS connected' : serverLost ? 'OBS status unknown' : offline ? 'OBS offline' : 'Connecting to OBS…';
  conn.className = `conn-badge ${known ? 'ok' : offline && !serverLost ? 'bad' : ''}`;
  conn.title = !known && status.error ? `Details: ${status.error}` : '';
  renderNotice(offline);
}

// The line under the top bar. Rebuilt only when it says something else, so a
// focused button in it survives the status messages that keep coming.
let noticeKey = '';
function renderNotice(obsOffline) {
  let cls = '', text = '';
  const actions = [];
  if (serverLost) {
    cls = 'lost';
    text = 'Lost the scheduler server. Edits are not being saved and playout may have stopped. Reconnecting…';
  } else if (obsOffline && !noticeHidden) {
    cls = 'offline';
    text = `${obsProblem(status.error, obsAddress())} Cards will not play until it reconnects.`;
    actions.push(['Open settings', openSettings], ['Hide', () => { noticeHidden = true; renderStatus(); }]);
  }
  if (text === noticeKey) return;
  noticeKey = text;
  const el = $('#notice');
  el.className = `notice ${cls || 'hidden'}`;
  const span = document.createElement('span');
  span.textContent = text;
  el.replaceChildren(span, ...actions.map(([label, run]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.onclick = run;
    return b;
  }));
}
function openSettings() { $('#view-main').classList.add('hidden'); setup.show(config, 'settings'); }

// ---------- helpers ----------
const active = () => (editor?.isOpen() ? editor.timeline : timeline);
const layers = () => active().layers;
const roundUpMinute = (t) => Math.ceil(t / MIN) * MIN;
function defaultStart() { return editor?.isOpen() ? editor.origin : roundUpMinute(Date.now() + MIN); }
function defaultLayerFor(file) {
  const L = layers();
  const want = file?.type === 'image' ? 'image_source' : 'ffmpeg_source';
  return (L.find((l) => (l.inputKind || '').startsWith(want)) || L.find((l) => !isBrowserLayer(l)) || L[0])?.id;
}
const COMMERCIAL_LABEL = { none: '', within_only: 'ads within', after_only: 'ads after', both: 'ads within + after' };
function describeOcc(occ) {
  if (occ.clip.kind === 'video') {
    const plan = planVideo(occ.clip, occ.index, sidebar.media());
    if (!plan.programs.length) return plan.warnings[0] || '(no videos)';
    // the same text the app sends to program_title, not the file names
    const label = (f) => programTitle(occ.clip, f) || String(f.name || '').replace(/\.[^.]+$/, '');
    const name = label(plan.programs[0]);
    const ads = plan.adCount ? ` · ${plan.adCount} ad${plan.adCount === 1 ? '' : 's'}${COMMERCIAL_LABEL[plan.mode] ? ' (' + COMMERCIAL_LABEL[plan.mode] + ')' : ''}` : '';
    if (plan.programs.length > 1) return `rnd ${plan.programs.length} videos: ${plan.programs.map(label).join(', ')}${ads}`;
    return `${occ.clip.video?.order === 'random' ? 'rnd' : 'ep'} ${plan.episode}/${plan.total} ${name}${ads}`;
  }
  const m = occ.clip.media;
  if (!m || (m.mode !== 'sequence' && m.mode !== 'random')) return '';
  const pick = pickForOccurrence(instanceFiles(sidebar.media(), m), m, occ.index, occ.clip.seedId || occ.clip.id);
  return pick ? `${m.mode === 'sequence' ? 'ep' : 'rnd'} ${pick.episode}/${pick.total} ${pick.name}` : '(empty folder)';
}

function mediaDraft(file, layerId, start, duration) {
  return { id: uid(), kind: 'media', layerId, start, duration, offset: 0, name: file.name, media: { mode: 'file', path: file.path, name: file.name, type: file.type }, repeat: { type: 'none' }, settings: {} };
}
function folderDraft(folder, layerId, start) {
  return { id: uid(), kind: 'media', layerId, start, duration: DEFAULT_INSTANCE_MS, offset: 0, name: folder.name, media: { mode: 'sequence', path: folder.path, name: folder.name, type: 'folder', startIndex: 0 }, repeat: { type: 'daily' }, settings: {} };
}
function browserDraft(layerId, start) {
  return { id: uid(), kind: 'browser', layerId, start, duration: DEFAULT_INSTANCE_MS, offset: 0, name: 'Browser', browser: null, repeat: { type: 'none' }, settings: {} };
}
function textDraft(layerId, start) {
  return { id: uid(), kind: 'text', layerId, start, duration: DEFAULT_INSTANCE_MS, offset: 0, name: 'Text', text: null, repeat: { type: 'none' }, settings: {} };
}
function countdownDraft(layerId, start) {
  return { id: uid(), kind: 'countdown', layerId, start, duration: 5 * 60000, offset: 0, name: 'Countdown', countdown: { from: '05:00' }, repeat: { type: 'none' }, settings: {} };
}
function videoDraft(layerId, start) {
  return { id: uid(), kind: 'video', layerId, start, duration: DEFAULT_VIDEO_BLOCK_MS, offset: 0, name: 'Video', video: null, repeat: { type: 'none' }, settings: {} };
}
function mpvDraft(layerId, start) {
  return { id: uid(), kind: 'mpv', layerId, start, duration: DEFAULT_INSTANCE_MS, offset: 0, name: 'MPV', mpv: null, repeat: { type: 'none' }, settings: {} };
}
function showDraft(layerId, start) {
  const layer = layers().find((l) => l.id === layerId);
  return { id: uid(), kind: 'show', layerId, start, duration: DEFAULT_INSTANCE_MS, offset: 0, name: layer?.sourceName || 'Show', repeat: { type: 'none' }, settings: {} };
}

// Expand a template into grouped clips on the active timeline.
function expandTemplate(t, { start, duration, offset = 0, repeat = { type: 'none' }, baseLi = 0 }) {
  const L = layers();
  const groupId = uid('g');
  // Ids that tie cards together belong to one placement: placed twice, a
  // template gives two playlist runs and two sets of random picks.
  const ids = new Map();
  const placed = (prefix, old) => { const k = `${prefix}:${old}`; if (!ids.has(k)) ids.set(k, uid(prefix)); return ids.get(k); };
  const end = start + duration;
  const clips = [];
  for (const tc of t.clips) {
    let layer = L.find((l) => l.sourceName === tc.sourceName);
    if (!layer) layer = L[Math.max(0, Math.min(L.length - 1, baseLi + (tc.layerOffset || 0)))];
    if (!layer) continue;
    let s = start + tc.offset - offset, d = tc.duration, seek = tc.mediaOffset || 0;
    if (s < start) { const cut = start - s; if (cut >= d) continue; seek += cut; d -= cut; s = start; }
    if (s >= end) continue;
    if (s + d > end) d = end - s;
    const place = { id: uid(), layerId: layer.id, start: Math.round(s), duration: Math.round(d), offset: seek, repeat, groupId, templateId: t.id };
    if (tc.playlistId) place.playlistId = placed('pl', tc.playlistId);
    if (tc.seedId) place.seedId = placed('s', tc.seedId);
    clips.push(structuredClone(templateClipToClip(tc, place)));
  }
  if (!clips.length) { toast('Nothing of the template fits in that time range', true); return; }
  active().addClips(clips);
}

// ---------- modals ----------
function modalFor(kind, clip, onSubmit, mode = 'add') {
  openInstanceModal({ kind, mode, clip, layers: layers(), files: sidebar.media(), onSubmit });
}
// Length for a new card: the file's real length for video/audio, the default otherwise.
async function cardLength(file) {
  if (file.type === 'image') return DEFAULT_INSTANCE_MS;
  const ms = await probeDuration(file);
  if (ms == null) toast(`Could not read the length of ${file.name}; using ${DEFAULT_INSTANCE_MS / 60000} min — adjust it on the card.`, true);
  return ms ?? DEFAULT_INSTANCE_MS;
}
function openFile(file, layerId, start) {
  cardLength(file).then((dur) => {
    modalFor('media', mediaDraft(file, layerId || defaultLayerFor(file), start || defaultStart(), dur), (c) => active().addClips([c]));
  });
}
function openFolder(folder, layerId, start) {
  modalFor('folder', folderDraft(folder, layerId || defaultLayerFor({ type: 'video' }), start || defaultStart()), (c) => active().addClips([c]));
}
function openBrowser(layerId, start) {
  const L = layers();
  const target = layerId && isBrowserLayer(L.find((l) => l.id === layerId)) ? layerId : L.find(isBrowserLayer)?.id;
  if (!target) { toast('The OBS scene has no Browser Source. Add one in OBS and press Sync.', true); return; }
  modalFor('browser', browserDraft(target, start || defaultStart()), (c) => active().addClips([c]));
}
function openText(layerId, start) {
  const L = layers();
  const target = layerId && isTextLayer(L.find((l) => l.id === layerId)) ? layerId : L.find(isTextLayer)?.id;
  if (!target) { toast('The OBS scene has no Text source. Add one in OBS and press Sync.', true); return; }
  modalFor('text', textDraft(target, start || defaultStart()), (c) => active().addClips([c]));
}
function openCountdown(layerId, start) {
  const L = layers();
  const target = layerId && isTextLayer(L.find((l) => l.id === layerId)) ? layerId : L.find(isTextLayer)?.id;
  if (!target) { toast('The OBS scene has no Text source. Add one in OBS and press Sync.', true); return; }
  modalFor('countdown', countdownDraft(target, start || defaultStart()), (c) => active().addClips([c]));
}
function openVideo(layerId, start) {
  const L = layers();
  const target = layerId && isVideoBlockLayer(L.find((l) => l.id === layerId)) ? layerId : L.find(isVideoBlockLayer)?.id;
  if (!target) { toast('The OBS scene has no Media Source or VLC Source. Add one in OBS and press Sync.', true); return; }
  modalFor('video', videoDraft(target, start || defaultStart()), (c) => active().addClips([c]));
}
function openMpv(layerId, start) {
  const L = layers();
  const target = layerId && isMpvLayer(L.find((l) => l.id === layerId)) ? layerId : L.find(isMpvLayer)?.id;
  if (!target) { toast('The OBS scene has no mpv Media source. Add one in OBS (obs-mpv plugin) and press Sync.', true); return; }
  // playlist mode hands over one card per song
  modalFor('mpv', mpvDraft(target, start || defaultStart()), (c, x) => active().addClips(x?.cards || [c]));
}
function openShow(layerId, start) {
  const target = layerId || layers()[0]?.id;
  if (!target) { toast('No layers. Press Sync first.', true); return; }
  modalFor('show', showDraft(target, start || defaultStart()), (c) => active().addClips([c]));
}
function openTemplate(t, start, baseLi = 0) {
  const draft = { id: uid(), kind: 'template', template: { id: t.id, name: t.name }, start: start || defaultStart(), duration: t.span, offset: 0, repeat: { type: 'none' } };
  modalFor('template', draft, (c) => expandTemplate(t, { start: c.start, duration: c.duration, offset: c.offset, repeat: c.repeat, baseLi }));
}
function editClip(clip) {
  const tl = active();
  const kind = ['browser', 'text', 'countdown', 'show', 'mpv', 'video'].includes(clip.kind) ? clip.kind : (clip.media?.mode && clip.media.mode !== 'file' ? 'folder' : 'media');
  modalFor(kind, clip, (c, x) => (x?.cards ? tl.replaceWith(clip.id, x.cards) : tl.replaceClip(clip.id, c)), 'edit');
}

// ---------- drop onto a timeline ----------
async function handleDrop(payload, li, time) {
  const L = layers();
  const layerId = L[li]?.id;
  if ((payload.kind === 'media' || payload.kind === 'folder') && isTextLayer(L[li])) {
    const name = (payload.file || payload.folder).name;
    toast(`“${L[li].sourceName}” is a Text source and cannot play “${name}”. Drop it on a media layer.`, true);
    return;
  }
  if (payload.kind === 'media') {
    // Put the card down right away; if the length is not known yet, start
    // with the default and stretch the card once the server has read it.
    const file = payload.file;
    const tl = active();
    const known = file.type === 'image' ? DEFAULT_INSTANCE_MS : (file.duration ?? null);
    const clip = mediaDraft(file, layerId, Math.round(time), known ?? DEFAULT_INSTANCE_MS);
    tl.addClips([clip]);
    if (known == null) {
      cardLength(file).then((dur) => {
        const current = tl.clipById(clip.id);
        if (current && current.duration === DEFAULT_INSTANCE_MS && dur !== DEFAULT_INSTANCE_MS) tl.updateClip(clip.id, { duration: dur });
      });
    }
  } else if (payload.kind === 'folder') {
    openFolder(payload.folder, layerId, Math.round(time));
  } else if (payload.kind === 'browser') {
    openBrowser(layerId, Math.round(time));
  } else if (payload.kind === 'text') {
    openText(layerId, Math.round(time));
  } else if (payload.kind === 'countdown') {
    openCountdown(layerId, Math.round(time));
  } else if (payload.kind === 'video') {
    openVideo(layerId, Math.round(time));
  } else if (payload.kind === 'mpv') {
    openMpv(layerId, Math.round(time));
  } else if (payload.kind === 'show') {
    if (layerId) active().addClips([showDraft(layerId, Math.round(time))]);
  } else if (payload.kind === 'template') {
    expandTemplate(payload.template, { start: Math.round(time), duration: payload.template.span, baseLi: li });
  }
}

// ---------- views ----------
const setup = initSetup({
  // the server may sync the layers while it saves: give it the last edits first
  beforeSave: () => flushSaves().catch(() => {}),
  onSaved: async (cfg, st) => {
    config = cfg;
    if (st) status = { ...status, ...st };
    noticeHidden = false;
    setup.hide();
    try { await showMain(); toast('Settings saved'); } catch (e) { toast(`Settings saved, but the timeline could not be loaded: ${e.message}`, true); }
  },
  onCancel: () => { setup.hide(); $('#view-main').classList.remove('hidden'); },
});

async function showMain() {
  $('#view-main').classList.remove('hidden');
  renderStatus();
  const [{ schedule }] = await Promise.all([api.getSchedule(), sidebar.load().catch((e) => toast(e.message, true))]);
  if (pending) applyRemote(schedule); else setMainSchedule(schedule, { keepHistory: false });
  if (!pending) setSaveState('saved');
  timeline.resize();
  if (!schedule.layers.length && status.connected) doSync(true);
}

// ---------- saving ----------
// Edits are saved a moment after they are made, one request at a time, always
// the newest state. `pending` is set from the edit until the server has it.
let pending = null;     // newest schedule the server does not have yet
let saving = null;      // promise of the save loop while it runs
let syncing = false;    // Sync is running: saves wait, or they would undo it
let deferred = null;    // schedule from the server, waiting for a drag to end
let recheck = false;    // another browser saved while a save of ours was on its way
let saveTimer, retryTimer, slowTimer, settleTimer;
let socketUp = true;

function scheduleSave(sched) {
  pending = structuredClone(sched);   // the timeline changes its cards in place
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { save().catch(() => {}); }, 250);
}

// Save what is pending now. Rejects when the server did not take it; the
// edits then stay pending and are tried again.
function save() {
  clearTimeout(saveTimer);
  clearTimeout(retryTimer);
  if (!saving) saving = saveLoop().finally(() => { saving = null; });
  return saving;
}
async function saveLoop() {
  slowTimer = setTimeout(() => setSaveState('saving'), 400);
  try {
    while (pending && !syncing && !deferred) {
      const sent = pending;
      await api.putSchedule(sent);
      if (pending === sent) pending = null;
    }
    if (pending) return;   // picked up again when the sync or the drag is over
    setSaveState('saved');
    if (recheck) { recheck = false; api.getSchedule().then((r) => applyRemote(r.schedule)).catch(() => {}); }
  } catch (e) {
    if (saveState !== 'failed') toast(`Save failed: ${e.message}`, true);
    setSaveState('failed', e.message);
    if (socketUp) retryTimer = setTimeout(() => { save().catch(() => {}); }, 5000);
    throw e;
  } finally { clearTimeout(slowTimer); }
}
async function flushSaves() {
  while (pending || saving) {
    await save();
    if (pending && (syncing || deferred)) throw new Error('the last edits are still being saved');
  }
}

let saveState = '';
function setSaveState(state, reason = '') {
  const el = $('#save-state');
  if (state === saveState) return;
  saveState = state;
  el.className = `save-state ${state === 'saved' ? 'idle' : state}`;
  el.textContent = state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : '';
  if (state !== 'failed') return;
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = 'Not saved. Retry'; b.title = `Details: ${reason}`;
  b.onclick = () => { save().catch(() => {}); };
  el.append(b);
}
window.addEventListener('beforeunload', (e) => {
  if (!pending) return;
  save().catch(() => {});   // do not wait out the delay, the page may be gone
  e.preventDefault();
  e.returnValue = '';
});

// ---------- schedules from the server ----------
function setMainSchedule(schedule, opts) {
  timeline.setSchedule(schedule, opts);
  if (editor.isOpen()) updateEditorLayers();
}
// Keep the template editor on the current layers. A layer that is gone stays
// at the end while cards in the editor are on it, so no work disappears.
function updateEditorLayers() {
  const tl = editor.timeline;
  const now = timeline.layers;
  const used = new Set(tl.clips.map((c) => c.layerId));
  tl.layers = [...now, ...tl.layers.filter((l) => used.has(l.id) && !now.some((n) => n.id === l.id))];
  tl.invalidate();
}

// A schedule that came from the server. Never replaces cards while they are
// being dragged, and never edits that are not saved yet: those win, on the
// layers the server has now.
function applyRemote(schedule) { deferred = schedule; settleRemote(); }
function settleRemote() {
  clearTimeout(settleTimer);
  if (!deferred) return;
  if (timeline.isDragging() || editor.timeline.isDragging()) { settleTimer = setTimeout(settleRemote, 100); return; }
  const remote = deferred;
  deferred = null;
  if (!pending) { setMainSchedule(remote); return; }
  if (saving) recheck = true;   // which of the two saves came last? ask afterwards
  const shape = (list) => JSON.stringify(list.map((l) => [l.id, l.sceneItemId, l.sourceName, l.inputKind]));
  if (shape(remote.layers) !== shape(timeline.layers)) {
    const mine = new Map(timeline.layers.map((l) => [l.id, l]));
    const merged = remote.layers.map((l) => (mine.has(l.id) ? { ...l, autoHide: mine.get(l.id).autoHide } : l));
    setMainSchedule({ layers: merged, clips: timeline.clips.filter((c) => merged.some((l) => l.id === c.layerId)) });
    pending = structuredClone(timeline.schedule());
  }
  save().catch(() => {});
}

async function doSync(quiet = false) {
  if (syncing) return;
  const btn = $('#btn-sync');
  btn.disabled = true;
  try {
    await flushSaves();   // Sync works on the schedule the server has
    syncing = true;
    const { schedule, removed } = await api.sync();
    syncing = false;
    applyRemote(schedule);
    const n = schedule.layers.length;
    const done = `Synced ${n} layer${n === 1 ? '' : 's'} from “${config.scene}”`;
    if (removed > 0) toast(`${done}. ${removed === 1 ? '1 card was removed because its' : `${removed} cards were removed because their`} source is no longer in the scene.`, false, 8000);
    else if (!quiet) toast(done);
  } catch (e) { toast(`Sync failed: ${e.message}`, true); }
  finally {
    syncing = false;
    btn.disabled = false;
    if (pending) save().catch(() => {});
  }
}

// ---------- connection to the scheduler server ----------
let lostTimer;
function onSocket(connected) {
  socketUp = connected;
  if (!connected) {
    // a short hiccup is not worth a message
    lostTimer ??= setTimeout(() => { serverLost = true; renderStatus(); }, 1500);
    return;
  }
  if (lostTimer == null) return;   // the first connection: boot() loads everything
  clearTimeout(lostTimer);
  lostTimer = null;
  const told = serverLost;
  serverLost = false;
  obsSeen = false;                 // a restarted server has to find OBS again
  renderStatus();
  catchUp().then(() => { if (told) toast('Reconnected'); }, (e) => toast(`Could not reload after reconnecting: ${e.message}`, true));
}
// Unsaved edits go to the server, everything else comes from it.
async function catchUp() {
  if (!config?.setupComplete) return;
  const [{ schedule }, st] = await Promise.all([api.getSchedule(), api.obsStatus(), sidebar.load(false)]);
  status = { ...status, ...st };
  renderStatus();
  applyRemote(schedule);
}

// ---------- context menu ----------
const ctx = $('#ctx-menu');
let ctxReturn = null;   // what had the focus before the menu opened
function openContext(clip, ev) { showContext(clip, ev.clientX, ev.clientY); }
function showContext(clip, x, y, fromKeyboard = false) {
  if (ctx.classList.contains('hidden')) ctxReturn = document.activeElement;
  const editing = editor.isOpen();   // no Now to split at, no template in a template
  for (const act of ['split', 'template']) ctx.querySelector(`[data-act=${act}]`).disabled = editing;
  ctx.dataset.clip = clip.id;
  ctx.classList.remove('hidden');
  ctx.style.left = `${Math.max(8, Math.min(x, window.innerWidth - ctx.offsetWidth - 8))}px`;
  ctx.style.top = `${Math.max(8, Math.min(y, window.innerHeight - ctx.offsetHeight - 8))}px`;
  (fromKeyboard ? ctx.querySelector('button') : ctx).focus({ preventScroll: true });
}
function closeContext() {
  if (ctx.classList.contains('hidden')) return false;
  const inside = ctx.contains(document.activeElement);
  ctx.classList.add('hidden');
  if (inside) ctxReturn?.focus?.({ preventScroll: true });
  return true;
}
// Shift+F10 or the Menu key: the menu of the one selected card, at the card.
function openContextByKey() {
  const tl = active();
  const sel = tl.selected();
  if (sel.length !== 1) return false;
  const occ = tl.visibleOccurrences().find((o) => o.clip.id === sel[0].id);
  const r = occ && tl.occRect(occ);
  const box = tl.canvas.getBoundingClientRect();
  const x = r ? Math.max(r.x, tl.trackX) + 12 : tl.trackX + 12;
  const y = r ? r.y + r.h / 2 : tl.tracksY + 12;
  showContext(sel[0], box.left + Math.min(x, box.width - 12), box.top + Math.max(0, Math.min(y, box.height - 12)), true);
  return true;
}
document.addEventListener('pointerdown', (e) => { if (!ctx.contains(e.target)) closeContext(); });
ctx.addEventListener('keydown', (e) => {
  const items = [...ctx.querySelectorAll('button:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  const to = { ArrowDown: (i + 1) % items.length, ArrowUp: i < 0 ? items.length - 1 : (i - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
  if (to != null) { items[to].focus(); e.preventDefault(); e.stopPropagation(); return; }
  if (e.key === 'Tab') { closeContext(); e.preventDefault(); e.stopPropagation(); return; }
  // Enter / Space press the focused item. The rest are the shortcuts shown
  // in the menu: they act on the timeline, and the menu is done.
  if (i >= 0 && (e.key === 'Enter' || e.key === ' ')) return;
  if (!['Escape', 'Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) closeContext();
});
ctx.addEventListener('contextmenu', (e) => e.preventDefault());
ctx.addEventListener('click', (e) => {
  const act = e.target.closest('button')?.dataset.act;
  if (!act) return;
  closeContext();
  const tl = active();
  if (act === 'edit') { const c = tl.clipById(ctx.dataset.clip); if (c) editClip(c); }
  if (act === 'delete') tl.deleteSelected();
  if (act === 'duplicate') tl.duplicateSelected();
  if (act === 'split') tl.splitSelectedAtNow();
  if (act === 'template') templateFromSelection();
});

function templateFromSelection() {
  if (editor.isOpen()) return;
  const sel = timeline.selected();
  if (!sel.length) { toast('Select one or more clips on the timeline first', true); return; }
  editor.show(null, timeline.layers, sel);
}

// ---------- toolbar ----------
// Everything here describes the timeline that is showing.
function refreshTools() {
  if (!timeline || !editor) return;   // still being built
  const tl = active();
  const editing = editor.isOpen();
  $('#btn-undo').disabled = !tl.history.length;
  $('#btn-redo').disabled = !tl.future.length;
  const home = describeSpan(tl.defaultSpan);
  $('#zoom-label').textContent = describeSpan(tl.span);
  $('#btn-zoom-reset').title = `Showing ${describeSpan(tl.span)}. Click for ${home} (0)`;
  $('#btn-zoom-reset').classList.toggle('away', Math.abs(tl.span - tl.defaultSpan) > 1);
  $('#btn-follow').classList.toggle('away', tl.offset !== 0);
  $('#btn-follow').classList.toggle('hidden', editing);
  const from = $('#btn-template-from-selection');
  from.disabled = editing;
  from.title = editing ? 'Not while editing a template' : 'Make a template from the cards selected on the timeline';
}

// ---------- boot ----------
async function boot() {
  sidebar = initSidebar({
    onOpenFile: (f) => openFile(f),
    onOpenFolder: (f) => openFolder(f),
    onOpenTemplate: (t) => openTemplate(t),
    onEditTemplate: (t) => editor.show(t, timeline.layers),
    onCreateTemplate: () => editor.show(null, timeline.layers),
    onTemplateFromSelection: templateFromSelection,
    onOpenBrowser: () => openBrowser(),
    onOpenText: () => openText(),
    onOpenCountdown: () => openCountdown(),
    onOpenMpv: () => openMpv(),
    onOpenVideo: () => openVideo(),
    onOpenShow: () => openShow(),
    onToast: toast,
  });
  const common = {
    onEdit: (clip) => editClip(clip),
    onEmptyDblClick: (li, time) => openShow(layers()[li]?.id, Math.round(time)),
    onContext: openContext,
    onDrop: handleDrop,
    onView: () => refreshTools(),
    onHistory: () => refreshTools(),
    describe: describeOcc,
    segments: (occ) => planVideo(occ.clip, occ.index, sidebar.media()).segments,
  };
  timeline = new Timeline($('#timeline'), { ...common, onChange: (sched) => scheduleSave(sched) });
  editor = initTemplateEditor({
    ...common,
    // rejects when the template could not be saved: the editor then stays open
    onSave: async (t) => { await sidebar.upsertTemplate(t); toast(`Template “${t.name}” saved`); },
    onToggle: (open) => { refreshTools(); if (!open) timeline.resize(); },
  });
  refreshTools();

  $('#btn-live').onclick = async () => {
    const action = status.streaming ? 'stop' : 'start';
    if (action === 'stop') {
      if (offlineDialog) return;
      offlineDialog = confirmDialog({ title: 'Go offline?', body: 'OBS stops streaming now and viewers lose the channel. Your schedule is not changed.', confirm: 'Go Offline', cancel: 'Keep streaming' });
      const yes = await offlineDialog;
      offlineDialog = null;
      if (!yes) return;
    }
    const btn = $('#btn-live');
    btn.disabled = true; btn.classList.add('busy');
    try { status = { ...status, ...(await api.stream(action)) }; } catch (e) { toast(e.message, true); }
    finally { btn.classList.remove('busy'); renderStatus(); }
  };
  $('#btn-sync').onclick = () => doSync();
  $('#btn-settings').onclick = openSettings;

  const setTool = (tool) => {
    timeline.tool = tool; editor.timeline.tool = tool;
    document.querySelectorAll('.tool[data-tool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === tool);
      b.setAttribute('aria-pressed', String(b.dataset.tool === tool));
    });
    active().updateCursor();
  };
  document.querySelectorAll('.tool[data-tool]').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
  $('#btn-snap').onclick = () => { const v = !timeline.snap; timeline.snap = v; editor.timeline.snap = v; $('#btn-snap').classList.toggle('active', v); $('#btn-snap').setAttribute('aria-pressed', String(v)); };
  $('#btn-undo').onclick = () => active().undo();
  $('#btn-redo').onclick = () => active().redo();
  $('#btn-zoom-in').onclick = () => active().zoomStep(-1);
  $('#btn-zoom-out').onclick = () => active().zoomStep(1);
  $('#btn-zoom-reset').onclick = () => active().resetZoom();
  $('#btn-follow').onclick = () => active().goToNow();

  let menuKeyAt = 0;
  document.addEventListener('contextmenu', (e) => { if (Date.now() - menuKeyAt < 1000) e.preventDefault(); });
  document.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || !$('#view-setup').classList.contains('hidden') || document.querySelector('.modal-backdrop, dialog[open]')) return;
    // a focused button is what Enter and Space press, not the selected card
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('button, summary, [role=menuitem]')) return;
    const tl = active();
    const k = e.key.toLowerCase();
    if (k === 'escape') {   // one thing at a time
      if (!closeContext() && !tl.cancelDrag()) tl.clearSelection();
      e.preventDefault();
      return;
    }
    if (k === 'contextmenu' || (k === 'f10' && e.shiftKey)) {
      if (!tl.isDragging() && openContextByKey()) { menuKeyAt = Date.now(); e.preventDefault(); }
      return;
    }
    // no editing under a card that is being dragged
    const edits = e.ctrlKey || e.metaKey ? ['z', 'y', 'd', 'a', 'k'] : ['enter', 'delete', 'backspace'];
    if (edits.includes(k) && tl.isDragging()) { e.preventDefault(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? tl.redo() : tl.undo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); tl.redo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'd') { e.preventDefault(); tl.duplicateSelected(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'a') { e.preventDefault(); tl.selectAll(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'k') { e.preventDefault(); if (!editor.isOpen()) tl.splitSelectedAtNow(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    switch (k) {
      case 'v': setTool('select'); break;
      case 'c': setTool('razor'); break;
      case 'h': setTool('hand'); break;
      case 's': $('#btn-snap').click(); break;
      case 'n': tl.goToNow(); break;
      case '=': case '+': tl.zoomStep(-1); break;
      case '-': case '_': tl.zoomStep(1); break;
      case '0': tl.resetZoom(); break;
      case 'enter': { const sel = tl.selected(); if (sel.length === 1) editClip(sel[0]); break; }
      case 'delete': case 'backspace': tl.deleteSelected(); break;
      default: return;
    }
    e.preventDefault();
  });

  connectSocket((msg) => {
    if (msg.type === 'status') { status = { ...status, ...msg }; renderStatus(); if (msg.streamError) toast(msg.streamError, true); }
    else if (msg.type === 'socket') onSocket(msg.connected);
    else if (msg.type === 'schedule' && msg.origin !== clientId) applyRemote(msg.schedule);
    else if (msg.type === 'playout') timeline.setPlaying(msg.active);
    else if (msg.type === 'templates') sidebar.setTemplates(msg.templates);
    // The server already rescanned; just reload the list (asking for another
    // rescan here would broadcast again and loop forever).
    else if (msg.type === 'media') sidebar.load(false).catch(() => {});
  });

  const { config: cfg } = await api.getConfig();
  config = cfg;
  try { status = { ...status, ...(await api.obsStatus()) }; } catch { /* ignore */ }
  if (!config.setupComplete) setup.show(config, 'setup');
  else await showMain();
}

boot().catch((e) => { console.error(e); toast(e.message, true); });
