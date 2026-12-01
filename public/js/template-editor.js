// A separate page with an empty, static timeline for composing a template.
import { Timeline, uid } from './timeline.js';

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
// specific to one placement: id, layer, absolute start, repeat, group.
// Timeline clip → template clip
export function clipToTemplateClip(c, { t0, layers, li0 }) {
  const { id, layerId, start, offset, repeat, groupId, templateId, ...rest } = c;
  return {
    ...rest,
    offset: start - t0,
    duration: c.duration,
    name: c.name || c.media?.name,
    kind: c.kind || 'media',
    mediaOffset: offset || 0,
    settings: c.settings || {},
    sourceName: layers.find((l) => l.id === layerId)?.sourceName,
    layerOffset: layers.findIndex((l) => l.id === layerId) - li0,
  };
}

// Template clip → timeline clip; `place` gives id, layerId, start and may
// override duration / offset (seek) / repeat / groupId / templateId.
export function templateClipToClip(tc, place) {
  const { offset, duration, mediaOffset, sourceName, layerOffset, ...rest } = tc;
  return { ...rest, kind: tc.kind || 'media', settings: tc.settings || {}, duration, offset: mediaOffset || 0, repeat: { type: 'none' }, ...place };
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
  let editing = null;      // template being edited (or null for a new one)
  let open = false;

  const timeline = new Timeline($('#timeline-template'), {
    onChange: () => {},
    onEdit: (clip, occ, e) => h.onEdit?.(clip, occ, e),
    onContext: (clip, e) => h.onContext?.(clip, e),
    onDrop: (payload, li, time, e) => h.onDrop?.(payload, li, time, e),
    onZoom: (span) => h.onZoom?.(span),
    describe: (occ) => h.describe?.(occ),
    segments: (occ) => h.segments?.(occ),
  }, { static: true, origin, span: HOUR });

  $('#btn-template-save').onclick = () => {
    errorEl.textContent = '';
    const name = nameInput.value.trim();
    if (!name) { errorEl.textContent = 'Give the template a name.'; nameInput.focus(); return; }
    const { clips, span } = toTemplateClips(timeline.clips, timeline.layers);
    if (!clips.length) { errorEl.textContent = 'Add at least one item to the template.'; return; }
    const t = { id: editing?.id || uid('t'), name, span, clips, created: editing?.created || Date.now(), updated: Date.now() };
    close();
    h.onSave?.(t);
  };
  $('#btn-template-cancel').onclick = () => { close(); h.onCancel?.(); };
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#btn-template-save').click(); }
    if (e.key === 'Escape') { e.preventDefault(); $('#btn-template-cancel').click(); }
  });

  function close() {
    open = false;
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
    // template: existing template to edit, or null; seedClips: clips (from a selection) to start from
    show(template, layers, seedClips = null) {
      editing = template;
      open = true;
      nameInput.value = template?.name || '';
      errorEl.textContent = '';
      let clips = [];
      if (template) clips = toEditorClips(template, layers, origin);
      else if (seedClips?.length) {
        const { clips: tcs } = toTemplateClips(seedClips, layers);
        clips = toEditorClips({ clips: tcs }, layers, origin);
      }
      timeline.setSchedule({ layers, clips }, { keepHistory: false });
      timeline.offset = 0;
      mainWrap.classList.add('hidden');
      wrap.classList.remove('hidden');
      bar.classList.remove('hidden');
      timeline.resize();
      h.onToggle?.(true);
      nameInput.focus();
    },
    close,
  };
}
