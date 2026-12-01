import { api, connectSocket, clientId } from './api.js';
import { initSetup } from './setup.js';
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
let saveTimer = null;

// ---------- toast ----------
let toastTimer;
function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), isError ? 5000 : 2500);
}

// ---------- clock ----------
const pad2 = (n) => String(n).padStart(2, '0');
function ordinal(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
function tickClock() {
  const d = new Date();
  $('#clock-time').textContent = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  $('#clock-date').textContent = `${d.toLocaleDateString('en-GB', { weekday: 'long' })}, ${ordinal(d.getDate())} ${d.toLocaleDateString('en-GB', { month: 'long' })} ${d.getFullYear()}`;
}
setInterval(tickClock, 250);
tickClock();

// ---------- status ----------
function renderStatus() {
  const live = !!status.streaming;
  $('#air-dot').className = `air-dot ${live ? 'on' : 'off'}`;
  $('#air-text').textContent = live ? 'On Air' : 'Off Air';
  const btn = $('#btn-live');
  btn.textContent = live ? 'Go Offline' : (status.starting ? 'Starting…' : 'Go Live');
  btn.classList.toggle('streaming', live);
  btn.disabled = !status.connected || !!status.starting;
  const conn = $('#obs-conn');
  conn.textContent = status.connected ? 'OBS connected' : `OBS offline${status.error ? ' · ' + status.error : ''}`;
  conn.className = `conn-badge ${status.connected ? 'ok' : 'bad'}`;
  conn.title = status.error || '';
}

// ---------- helpers ----------
const active = () => (editor?.isOpen() ? editor.timeline : timeline);
const layers = () => timeline.layers;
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
  const pick = pickForOccurrence(instanceFiles(sidebar.media(), m), m, occ.index, occ.clip.id);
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
    clips.push(templateClipToClip(tc, { id: uid(), layerId: layer.id, start: Math.round(s), duration: Math.round(d), offset: seek, repeat, groupId, templateId: t.id }));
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
  onSaved: async (cfg, st) => {
    config = cfg;
    if (st) status = { ...status, ...st };
    setup.hide();
    await showMain();
    toast('Settings saved');
  },
  onCancel: () => { setup.hide(); $('#view-main').classList.remove('hidden'); },
});

async function showMain() {
  $('#view-main').classList.remove('hidden');
  renderStatus();
  const [{ schedule }] = await Promise.all([api.getSchedule(), sidebar.load().catch((e) => toast(e.message, true))]);
  timeline.setSchedule(schedule, { keepHistory: false });
  timeline.resize();
  if (!schedule.layers.length && status.connected) doSync(true);
}

function scheduleSave(sched) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { api.putSchedule(sched).catch((e) => toast(`Save failed: ${e.message}`, true)); }, 250);
}

async function doSync(quiet = false) {
  const btn = $('#btn-sync');
  btn.disabled = true;
  try {
    const { schedule } = await api.sync();
    timeline.setSchedule(schedule);
    if (!quiet) toast(`Synced ${schedule.layers.length} layer${schedule.layers.length === 1 ? '' : 's'} from “${config.scene}”`);
  } catch (e) { toast(`Sync failed: ${e.message}`, true); }
  finally { btn.disabled = false; }
}

// ---------- context menu ----------
const ctx = $('#ctx-menu');
function openContext(clip, ev) {
  ctx.classList.remove('hidden');
  ctx.style.left = `${Math.min(ev.clientX, window.innerWidth - 220)}px`;
  ctx.style.top = `${Math.min(ev.clientY, window.innerHeight - 200)}px`;
  ctx.dataset.clip = clip.id;
}
document.addEventListener('pointerdown', (e) => { if (!ctx.contains(e.target)) ctx.classList.add('hidden'); });
ctx.addEventListener('click', (e) => {
  const act = e.target.closest('li')?.dataset.act;
  ctx.classList.add('hidden');
  const tl = active();
  if (act === 'edit') { const c = tl.clipById(ctx.dataset.clip); if (c) editClip(c); }
  if (act === 'delete') tl.deleteSelected();
  if (act === 'duplicate') tl.duplicateSelected();
  if (act === 'split') tl.splitSelectedAtNow();
  if (act === 'template') templateFromSelection();
});

function templateFromSelection() {
  const sel = timeline.selected();
  if (!sel.length) { toast('Select one or more clips on the timeline first', true); return; }
  editor.show(null, layers(), sel);
}

// ---------- boot ----------
async function boot() {
  sidebar = initSidebar({
    onOpenFile: (f) => openFile(f),
    onOpenFolder: (f) => openFolder(f),
    onOpenTemplate: (t) => openTemplate(t),
    onEditTemplate: (t) => editor.show(t, layers()),
    onCreateTemplate: () => editor.show(null, layers()),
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
    onZoom: (span) => { $('#zoom-label').textContent = describeSpan(span); },
    describe: describeOcc,
    segments: (occ) => planVideo(occ.clip, occ.index, sidebar.media()).segments,
  };
  timeline = new Timeline($('#timeline'), { ...common, onChange: (sched) => scheduleSave(sched) });
  editor = initTemplateEditor({
    ...common,
    onSave: async (t) => { await sidebar.upsertTemplate(t); toast(`Template “${t.name}” saved`); $('#zoom-label').textContent = describeSpan(timeline.span); timeline.resize(); },
    onCancel: () => { $('#zoom-label').textContent = describeSpan(timeline.span); timeline.resize(); },
    onToggle: (open) => { $('#btn-follow').classList.toggle('hidden', open); $('#btn-zoom-reset').textContent = open ? '1h' : '24h'; },
  });
  $('#zoom-label').textContent = describeSpan(timeline.span);

  $('#btn-live').onclick = async () => {
    const btn = $('#btn-live');
    btn.disabled = true; btn.classList.add('busy');
    try {
      const r = await api.stream(status.streaming ? 'stop' : 'start');
      status = { ...status, ...r };
      renderStatus();
    } catch (e) { toast(e.message, true); btn.disabled = false; }
    finally { btn.classList.remove('busy'); }
  };
  $('#btn-sync').onclick = () => doSync();
  $('#btn-settings').onclick = () => { $('#view-main').classList.add('hidden'); setup.show(config, 'settings'); };

  const setTool = (tool) => {
    timeline.tool = tool; editor.timeline.tool = tool;
    document.querySelectorAll('.tool[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
    active().updateCursor();
  };
  document.querySelectorAll('.tool[data-tool]').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
  $('#btn-snap').onclick = () => { const v = !timeline.snap; timeline.snap = v; editor.timeline.snap = v; $('#btn-snap').classList.toggle('active', v); };
  $('#btn-undo').onclick = () => active().undo();
  $('#btn-redo').onclick = () => active().redo();
  $('#btn-zoom-in').onclick = () => active().zoomStep(-1);
  $('#btn-zoom-out').onclick = () => active().zoomStep(1);
  $('#btn-zoom-reset').onclick = () => active().resetZoom();
  $('#btn-follow').onclick = () => active().goToNow();

  document.addEventListener('keydown', (e) => {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || !$('#view-setup').classList.contains('hidden') || document.querySelector('.modal-backdrop')) return;
    const tl = active();
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? tl.redo() : tl.undo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); tl.redo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'd') { e.preventDefault(); tl.duplicateSelected(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'a') { e.preventDefault(); tl.selectAll(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'k') { e.preventDefault(); tl.splitSelectedAtNow(); return; }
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
      case 'escape': tl.clearSelection(); ctx.classList.add('hidden'); break;
      default: return;
    }
    e.preventDefault();
  });

  connectSocket((msg) => {
    if (msg.type === 'status') { status = { ...status, ...msg }; renderStatus(); if (msg.streamError) toast(msg.streamError, true); }
    else if (msg.type === 'schedule' && msg.origin !== clientId) timeline.setSchedule(msg.schedule);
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
