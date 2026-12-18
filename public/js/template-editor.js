// A separate page with an empty, static timeline for composing a template.
import { Timeline, uid } from './timeline.js';
import { confirmDialog } from './dialog.js';

const $ = (sel) => document.querySelector(sel);
const HOUR = 3600_000;

function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }

// Template clip → timeline clip (absolute on the editor's origin)
function toEditorClips(template, layers, origin) {
  const out = [];
  for (const tc of template.clips) {
    let layer = layers.find((l) => l.sourceName === tc.sourceName);
    if (!layer) layer = layers[Math.max(0, Math.min(layers.length - 1, tc.layerOffset || 0))];
    if (!layer) continue;
    out.push(templateClipToClip(tc, { id: uid(), layerId: layer.id, start: origin + tc.offset }));
  }
  return out;
}

// A template clip stores everything a timeline clip has (kind, media, text,
// browser, source settings, audio, filters, transform…) except what is
// specific to one placement: id, layer, absolute start, repeat, group. Cards of
// one MPV playlist keep their shared playlistId (and halves of a split random
// folder their seedId) here; placing the template hands out fresh ones.
// Both ways copy, so a card never shares its settings with the template.
// Timeline clip → template clip
export function clipToTemplateClip(c, { t0, layers, li0 }) {
  const { id, layerId, start, offset, repeat, groupId, templateId, ...rest } = c;
  return {
    ...structuredClone(rest),
    offset: start - t0,
    duration: c.duration,
    name: c.name || c.media?.name,
    kind: c.kind || 'media',
    mediaOffset: offset || 0,
    settings: structuredClone(c.settings || {}),
    sourceName: layers.find((l) => l.id === layerId)?.sourceName,
    layerOffset: layers.findIndex((l) => l.id === layerId) - li0,
  };
}

// Template clip → timeline clip; `place` gives id, layerId, start and may
// override duration / offset (seek) / repeat / groupId / templateId.
export function templateClipToClip(tc, place) {
  const { offset, duration, mediaOffset, sourceName, layerOffset, ...rest } = tc;
  return { ...structuredClone(rest), kind: tc.kind || 'media', settings: structuredClone(tc.settings || {}), duration, offset: mediaOffset || 0, repeat: { type: 'none' }, ...place };
}

// Timeline clips → template clips (offsets from the earliest clip)
export function toTemplateClips(clips, layers) {
  if (!clips.length) return { clips: [], span: 0 };
  const t0 = Math.min(...clips.map((c) => c.start));
  const li0 = Math.min(...clips.map((c) => layers.findIndex((l) => l.id === c.layerId)));
  const out = clips.map((c) => clipToTemplateClip(c, { t0, layers, li0 }));
  const span = Math.max(...clips.map((c) => c.start + c.duration)) - t0;
  return { clips: out, span };
}

export function initTemplateEditor(h = {}) {
  const bar = $('#template-bar');
  const wrap = $('#timeline-wrap-template');
  const mainWrap = $('#timeline-wrap');
  const nameInput = $('#template-name');
  const errorEl = $('#template-error');
  const origin = startOfToday();
  const saveBtn = $('#btn-template-save');
  let editing = null;      // template being edited (or null for a new one)
  let newId = null;        // id for a new one: the same again when a save is retried
  let open = false;
  let opened = '';         // state() when it was opened or last saved
  let saving = false;
  let asking = null;       // the "Discard changes?" question, while it shows
  let visit = 0;           // counts show() and close(), to spot a save that outlived its template

  const state = () => JSON.stringify([nameInput.value, timeline.schedule().clips]);
  const isDirty = () => open && state() !== opened;
  // True when what is open may be thrown away.
  async function mayDiscard() {
    if (!isDirty()) return true;
    if (asking) return false;
    asking = confirmDialog({ title: 'Discard changes?', body: 'Your edits to this template will be lost.', confirm: 'Discard', cancel: 'Keep editing', danger: true });
    const at = visit;
    const yes = await asking;
    asking = null;
    return yes && at === visit;
  }

  const timeline = new Timeline($('#timeline-template'), {
    onChange: () => {},
    onEdit: (clip, occ, e) => h.onEdit?.(clip, occ, e),
    onContext: (clip, e) => h.onContext?.(clip, e),
    onDrop: (payload, li, time, e) => h.onDrop?.(payload, li, time, e),
    onZoom: (span) => h.onZoom?.(span),
    onView: (v) => h.onView?.(v),
    onHistory: (s) => h.onHistory?.(s),
    describe: (occ) => h.describe?.(occ),
    segments: (occ) => h.segments?.(occ),
  }, { static: true, origin, span: HOUR });

  saveBtn.onclick = async () => {
    if (saving) return;
    timeline.cancelDrag();
    errorEl.textContent = '';
    const name = nameInput.value.trim();
    if (!name) { errorEl.textContent = 'Give the template a name.'; nameInput.focus(); return; }
    const { clips, span } = toTemplateClips(timeline.clips, timeline.layers);
    if (!clips.length) { errorEl.textContent = 'Add at least one item to the template.'; return; }
    const t = { id: editing?.id || newId, name, span, clips, created: editing?.created || Date.now(), updated: Date.now() };
    const sent = state(), at = visit;
    saving = saveBtn.disabled = true;
    try {
      await h.onSave?.(t);
      if (at !== visit) return;
      // edited while it was being saved: stay open with the newer work
      if (state() !== sent) { editing = t; opened = sent; return; }
      asking?.close();
      close();
    } catch (e) {
      if (at === visit) errorEl.textContent = `Not saved: ${e?.message || e}`;
    } finally { saving = saveBtn.disabled = false; }
  };
  $('#btn-template-cancel').onclick = async () => {
    if (!open || !(await mayDiscard())) return;
    close();
    h.onCancel?.();
  };
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (!e.repeat) saveBtn.click(); }
    if (e.key === 'Escape') { e.preventDefault(); if (!e.repeat) $('#btn-template-cancel').click(); }
  });

  function close() {
    open = false;
    visit++;
    bar.classList.add('hidden');
    wrap.classList.add('hidden');
    mainWrap.classList.remove('hidden');
    editing = null;
    h.onToggle?.(false);
  }

  return {
    timeline,
    origin,
    isOpen: () => open,
    isDirty,
    // template: existing template to edit, or null; seedClips: clips (from a selection) to start from
    // Asks first when the template that is open has unsaved changes; resolves
    // false when it stays.
    async show(template, layers, seedClips = null) {
      if (open && !(await mayDiscard())) return false;
      editing = template;
      newId = uid('t');
      open = true;
      visit++;
      nameInput.value = template?.name || '';
      errorEl.textContent = '';
      let clips = [];
      if (template) clips = toEditorClips(template, layers, origin);
      else if (seedClips?.length) {
        const { clips: tcs } = toTemplateClips(seedClips, layers);
        clips = toEditorClips({ clips: tcs }, layers, origin);
      }
      timeline.cancelDrag();
      timeline.setSchedule({ layers, clips }, { keepHistory: false });
      timeline.goToNow();
      timeline.scrollTo(0);
      opened = state();
      mainWrap.classList.add('hidden');
      wrap.classList.remove('hidden');
      bar.classList.remove('hidden');
      timeline.resize();
      h.onToggle?.(true);
      nameInput.focus();
      return true;
    },
    close,
  };
}
