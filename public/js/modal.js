// Instance modal: everything about one instance on the timeline — schedule,
// seek, repeat rule, playback mode, OBS source settings, audio, filters and
// transform. Also used (in reduced form) for template instances.
import { normalizeRepeat, occurrenceCount } from '/shared/occurrences.js';
import { instanceFiles, episodeLabel as epLabel } from '/shared/media-order.js';
import { api } from './api.js';
import { confirmDialog } from './dialog.js';
import { parseCountdown, formatCountdown, displayFormat } from '/shared/countdown.js';
import { normalizeVideo, normalizeOverlay, overlayAt, planVideo, videoSources, videoFolders, episodeLabel, splitPoints } from '/shared/video-plan.js';
import { DEFAULT_LOAD_PAD_SEC, MAX_LOAD_PAD_SEC, loadPadMs, mpvCardLength, playlistLength, expandMpvPlaylist } from '/shared/mpv-playlist.js';

const newId = (p = 'c') => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

const pad2 = (n) => String(n).padStart(2, '0');
export function toLocalInput(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
export function fromLocalInput(v) { const t = new Date(v).getTime(); return Number.isFinite(t) ? t : NaN; }
export function fmtSeek(ms) {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  return `${Math.floor(s / 3600)}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
}
// "90" (seconds), "2:30" or "1:00:00" → ms; empty = 0. NaN for anything else
// (a sign, an empty part, letters, more than three parts).
export function parseSeek(str) {
  const v = String(str ?? '').trim() || '0';
  if (!/^\d+(\.\d+)?(:\d+(\.\d+)?){0,2}$/.test(v)) return NaN;
  return Math.round(v.split(':').reduce((t, p) => t * 60 + Number(p), 0) * 1000);
}

// ---------- specs ----------
export const SOURCE_SETTINGS = {
  ffmpeg_source: [
    { key: 'looping', label: 'Loop', type: 'checkbox', def: false },
    { key: 'restart_on_activate', label: 'Restart playback when source becomes active', type: 'checkbox', def: true },
    { key: 'clear_on_media_end', label: 'Show nothing when playback ends', type: 'checkbox', def: true },
    { key: 'close_when_inactive', label: 'Close file when inactive', type: 'checkbox', def: false },
    { key: 'hw_decode', label: 'Use hardware decoding when available', type: 'checkbox', def: false },
    { key: 'speed_percent', label: 'Speed (%)', type: 'number', min: 1, max: 200, def: 100 },
    { key: 'color_range', label: 'YUV color range', type: 'select', options: [[0, 'Auto'], [1, 'Partial'], [2, 'Full']], def: 0 },
  ],
  image_source: [
    { key: 'unload', label: 'Unload image when not showing', type: 'checkbox', def: false },
    { key: 'linear_alpha', label: 'Apply alpha in linear space', type: 'checkbox', def: false },
  ],
  vlc_source: [
    { key: 'loop', label: 'Loop playlist', type: 'checkbox', def: false },
    { key: 'shuffle', label: 'Shuffle playlist', type: 'checkbox', def: false },
    { key: 'playback_behavior', label: 'Visibility behavior', type: 'select', options: [['stop_restart', 'Stop when not visible, restart when visible'], ['pause_unpause', 'Pause when not visible, unpause when visible'], ['always_play', 'Always play even when not visible']], def: 'stop_restart' },
    { key: 'network_caching', label: 'Network caching (ms)', type: 'number', min: 100, max: 60000, def: 400 },
    { key: 'track', label: 'Audio track', type: 'number', min: 1, max: 10, def: 1 },
    { key: 'subtitle_enable', label: 'Enable subtitles', type: 'checkbox', def: false },
  ],
  slideshow: [
    { key: 'slide_time', label: 'Time between slides (ms)', type: 'number', min: 50, max: 3600000, def: 8000 },
    { key: 'transition_speed', label: 'Transition speed (ms)', type: 'number', min: 0, max: 20000, def: 700 },
    { key: 'loop', label: 'Loop', type: 'checkbox', def: true },
    { key: 'randomize', label: 'Randomize playback', type: 'checkbox', def: false },
  ],
  // obs-mpv "mpv Media" source (files dropped onto an mpv layer)
  obs_mpv_source: [
    { key: 'loop', label: 'Loop playlist', type: 'checkbox', def: false },
    { key: 'shuffle', label: 'Shuffle playlist', type: 'checkbox', def: false },
    { key: 'hw_decode', label: 'Hardware decoding (GPU decode, CPU copy)', type: 'checkbox', def: false },
    { key: 'yt_quality', label: 'YouTube quality', type: 'select', options: [['best', 'Best available'], ['1080', 'Up to 1080p'], ['720', 'Up to 720p'], ['480', 'Up to 480p']], def: '1080' },
    { key: 'subtitles', label: 'Enable subtitles', type: 'checkbox', def: false },
  ],
};

export const MPV_FIELDS = [
  { key: 'url', label: 'URL or file', type: 'text', def: '', wide: true, placeholder: 'https://www.youtube.com/watch?v=…  or  https://www.youtube.com/playlist?list=…' },
  { key: 'title', label: 'Title (for captions)', type: 'text', def: '', wide: true, placeholder: 'Filled by “Fetch info”, or type it' },
  { key: 'artist', label: 'Artist (for captions)', type: 'text', def: '', wide: true },
  { key: 'quality', label: 'YouTube quality', type: 'select', options: [['best', 'Best available'], ['1080', 'Up to 1080p'], ['720', 'Up to 720p'], ['480', 'Up to 480p']], def: '1080' },
  { key: 'loadPadSec', label: 'Load time allowance (seconds added to each card)', type: 'number', min: 0, max: MAX_LOAD_PAD_SEC, def: DEFAULT_LOAD_PAD_SEC },
  { key: 'loop', label: 'Loop', type: 'checkbox', def: false },
  { key: 'shuffle', label: 'Shuffle (playlists)', type: 'checkbox', def: false },
];
// shown only for a plain video / stream, or a playlist played as one card
const MPV_SINGLE_ONLY = new Set(['title', 'artist', 'loop', 'shuffle']);

export const BROWSER_FIELDS = [
  { key: 'url', label: 'URL', type: 'text', def: 'https://', wide: true },
  { key: 'width', label: 'Width', type: 'number', min: 1, max: 8192, def: 1920 },
  { key: 'height', label: 'Height', type: 'number', min: 1, max: 8192, def: 1080 },
  { key: 'fps', label: 'FPS (0 = OBS default)', type: 'number', min: 0, max: 240, def: 0 },
  { key: 'css', label: 'Custom CSS', type: 'textarea', def: 'body { background-color: rgba(0, 0, 0, 0); margin: 0px auto; overflow: hidden; }', wide: true },
  { key: 'shutdown', label: 'Shutdown source when not visible', type: 'checkbox', def: false },
  { key: 'restartWhenActive', label: 'Refresh browser when scene becomes active', type: 'checkbox', def: false },
  { key: 'rerouteAudio', label: 'Control audio via OBS', type: 'checkbox', def: false },
];

export const TEXT_FIELDS = [
  { key: 'text', label: 'Text', type: 'textarea', def: '', wide: true },
  { key: 'fontFace', label: 'Font', type: 'text', def: 'Arial', placeholder: 'Arial' },
  { key: 'fontSize', label: 'Size', type: 'number', min: 1, max: 1000, def: 72 },
  { key: 'color', label: 'Color', type: 'color', def: '#ffffff' },
  { key: 'align', label: 'Alignment', type: 'select', options: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']], def: 'left' },
  { key: 'bold', label: 'Bold', type: 'checkbox', def: false },
  { key: 'italic', label: 'Italic', type: 'checkbox', def: false },
];

// Countdown: the time to count from, how to show it, then the Text look.
export const COUNTDOWN_FIELDS = [
  { key: 'from', label: 'Count down from', type: 'text', def: '05:00', placeholder: 'HH:MM:SS, MM:SS or SS' },
  { key: 'format', label: 'Display as', type: 'select', options: [['auto', 'Same as typed'], ['hms', 'HH:MM:SS'], ['ms', 'MM:SS'], ['s', 'SS (seconds)']], def: 'auto' },
  ...TEXT_FIELDS.filter((f) => f.key !== 'text'),
];

export const AUDIO_FIELDS = [
  { key: 'volumeDb', label: 'Volume (dB)', type: 'number', min: -100, max: 26, step: 0.1, def: 0 },
  { key: 'muted', label: 'Mute', type: 'checkbox', def: false },
  { key: 'monitor', label: 'Audio monitoring', type: 'select', options: [['none', 'Monitor off'], ['monitorOnly', 'Monitor only (mute output)'], ['monitorAndOutput', 'Monitor and output']], def: 'none' },
];

export const TRANSFORM_FIELDS = [
  { key: 'positionX', label: 'Position X', type: 'number', def: 0 },
  { key: 'positionY', label: 'Position Y', type: 'number', def: 0 },
  { key: 'scale', label: 'Scale (%)', type: 'number', min: 1, max: 1000, def: 100 },
  { key: 'rotation', label: 'Rotation (°)', type: 'number', min: -360, max: 360, def: 0 },
  { key: 'cropLeft', label: 'Crop left', type: 'number', min: 0, def: 0 },
  { key: 'cropTop', label: 'Crop top', type: 'number', min: 0, def: 0 },
  { key: 'cropRight', label: 'Crop right', type: 'number', min: 0, def: 0 },
  { key: 'cropBottom', label: 'Crop bottom', type: 'number', min: 0, def: 0 },
];

export const FILTERS = [
  { id: 'color', kind: 'color_filter_v2', label: 'Color Correction', media: 'video', params: [
    { key: 'gamma', label: 'Gamma', min: -3, max: 3, step: 0.01, def: 0 },
    { key: 'contrast', label: 'Contrast', min: -4, max: 4, step: 0.01, def: 0 },
    { key: 'brightness', label: 'Brightness', min: -1, max: 1, step: 0.01, def: 0 },
    { key: 'saturation', label: 'Saturation', min: -1, max: 5, step: 0.01, def: 0 },
    { key: 'hue_shift', label: 'Hue shift', min: -180, max: 180, step: 1, def: 0 },
    { key: 'opacity', label: 'Opacity', min: 0, max: 1, step: 0.01, def: 1 },
  ] },
  { id: 'crop', kind: 'crop_filter', label: 'Crop / Pad', media: 'video', fixed: { relative: true }, params: [
    { key: 'left', label: 'Left', min: -4096, max: 4096, step: 1, def: 0 },
    { key: 'top', label: 'Top', min: -4096, max: 4096, step: 1, def: 0 },
    { key: 'right', label: 'Right', min: -4096, max: 4096, step: 1, def: 0 },
    { key: 'bottom', label: 'Bottom', min: -4096, max: 4096, step: 1, def: 0 },
  ] },
  { id: 'sharp', kind: 'sharpness_filter', label: 'Sharpen', media: 'video', params: [
    { key: 'sharpness', label: 'Sharpness', min: 0, max: 1, step: 0.01, def: 0.08 },
  ] },
  { id: 'gain', kind: 'gain_filter', label: 'Gain', media: 'audio', params: [
    { key: 'db', label: 'Gain (dB)', min: -30, max: 30, step: 0.1, def: 0 },
  ] },
  { id: 'comp', kind: 'compressor_filter', label: 'Compressor', media: 'audio', params: [
    { key: 'ratio', label: 'Ratio (X:1)', min: 1, max: 32, step: 0.5, def: 10 },
    { key: 'threshold', label: 'Threshold (dB)', min: -60, max: 0, step: 0.5, def: -18 },
    { key: 'attack_time', label: 'Attack (ms)', min: 1, max: 500, step: 1, def: 6 },
    { key: 'release_time', label: 'Release (ms)', min: 1, max: 1000, step: 1, def: 60 },
    { key: 'output_gain', label: 'Output gain (dB)', min: -32, max: 32, step: 0.1, def: 0 },
  ] },
  { id: 'lim', kind: 'limiter_filter', label: 'Limiter', media: 'audio', params: [
    { key: 'threshold', label: 'Threshold (dB)', min: -60, max: 0, step: 0.5, def: -6 },
    { key: 'release_time', label: 'Release (ms)', min: 1, max: 1000, step: 1, def: 60 },
  ] },
  { id: 'ns', kind: 'noise_suppress_filter', label: 'Noise Suppression', media: 'audio', params: [
    { key: 'method', label: 'Method', type: 'select', options: [['speex', 'Speex (low CPU, low quality)'], ['rnnoise', 'RNNoise (good quality, more CPU)']], def: 'speex' },
    { key: 'suppress_level', label: 'Suppression level (dB, Speex)', min: -60, max: 0, step: 1, def: -30 },
  ] },
];

const WEEKDAYS = [['1', 'Mon'], ['2', 'Tue'], ['3', 'Wed'], ['4', 'Thu'], ['5', 'Fri'], ['6', 'Sat'], ['0', 'Sun']];

function kindOf(inputKind) {
  const k = inputKind || '';
  for (const key of Object.keys(SOURCE_SETTINGS)) if (k.startsWith(key)) return key;
  return k.startsWith('browser_source') ? 'browser_source' : null;
}
export const isBrowserLayer = (layer) => (layer?.inputKind || '').startsWith('browser_source');
export const isTextLayer = (layer) => (layer?.inputKind || '').startsWith('text_');
export const isMpvLayer = (layer) => (layer?.inputKind || '').startsWith('obs_mpv_source');
// Video blocks play through Media Source (ffmpeg) or VLC Source layers.
export const isVideoBlockLayer = (layer) => /^(ffmpeg_source|vlc_source)/.test(layer?.inputKind || '');

const COMMERCIAL_OPTIONS = [
  ['none', 'None — no commercials'],
  ['within_only', 'Within only — cut into the video, then resume'],
  ['after_only', 'After only — fill the time after the video'],
  ['both', 'Both — breaks within and fill after'],
];
function fmtShort(ms) {
  const s = Math.round((ms || 0) / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${pad2(m)}:${pad2(r)}` : `${m}:${pad2(r)}`;
}
const lastPart = (p) => String(p || '').split(/[\\/]/).pop();
// "Media / TV Shows / Season 1" for a folder under a media root
function folderLabel(path, roots) {
  const root = roots.find((r) => path.toLowerCase().startsWith(r.toLowerCase()));
  if (!root || root.length >= path.length) return lastPart(path);
  return [lastPart(root), ...path.slice(root.length).split(/[\\/]/).filter(Boolean)].join(' / ');
}

// Which media aspects an instance has (for audio section / filters).
function aspects(clip) {
  if (clip.kind === 'browser' || clip.kind === 'show' || clip.kind === 'mpv' || clip.kind === 'video') return { video: true, audio: true };
  if (clip.kind === 'text' || clip.kind === 'countdown') return { video: true, audio: false };
  const t = clip.media?.type;
  if (clip.media?.mode === 'sequence' || clip.media?.mode === 'random') return { video: true, audio: true };
  return { video: t === 'video' || t === 'image', audio: t === 'video' || t === 'audio' };
}

// ---------- DOM helpers ----------
const el = (tag, attrs = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v != null) n.setAttribute(k, v);
  }
  for (const c of children) if (c != null) n.append(c);
  return n;
};

// A labelled control. `key` is how a re-render and the error messages find the
// field again inside its section. `box` wraps the control (slider), `extra`
// follows it (datalist).
let fieldSeq = 0;
function labelled({ key, label, wide, title }, input, box = input, extra = null) {
  input.id = `mf-${++fieldSeq}`;
  return el('div', { class: 'field' + (wide ? ' wide' : ''), 'data-key': key }, el('label', { class: 'flabel', for: input.id, title }, label), box, extra);
}

function fieldInput(spec, value, onChange) {
  let input;
  if (spec.type === 'checkbox') {
    input = el('input', { type: 'checkbox' });
    input.checked = !!value;
    input.addEventListener('change', () => onChange(input.checked));
    return el('label', { class: 'check', 'data-key': spec.key }, input, ' ', spec.label);
  }
  if (spec.type === 'select') {
    input = el('select');
    for (const [v, label] of spec.options) input.append(el('option', { value: String(v) }, label));
    input.value = String(value ?? spec.def);
    input.addEventListener('change', () => { const raw = input.value; const opt = spec.options.find((o) => String(o[0]) === raw); onChange(opt ? opt[0] : raw); });
  } else if (spec.type === 'textarea') {
    input = el('textarea', { rows: 3 });
    input.value = value ?? '';
    input.addEventListener('input', () => onChange(input.value));
  } else if (spec.type === 'weekdays') {
    const wrap = el('div', { class: 'weekdays' });
    const set = new Set((value || []).map(String));
    for (const [v, label] of WEEKDAYS) {
      const cb = el('input', { type: 'checkbox', value: v });
      cb.checked = set.has(v);
      cb.addEventListener('change', () => { if (cb.checked) set.add(v); else set.delete(v); onChange([...set].map(Number)); });
      wrap.append(el('label', { class: 'day' }, cb, label));
    }
    wrap.setAttribute('role', 'group');
    wrap.setAttribute('aria-label', spec.label);
    return el('div', { class: 'field wide', 'data-key': spec.key }, el('span', { class: 'flabel' }, spec.label), wrap);
  } else {
    input = el('input', { type: spec.type === 'datetime' ? 'datetime-local' : (spec.type || 'text'), step: spec.type === 'datetime' ? '1' : spec.step, min: spec.min, max: spec.max, placeholder: spec.placeholder });
    input.value = value ?? '';
    input.addEventListener('input', () => onChange(spec.type === 'number' ? (input.value === '' ? null : Number(input.value)) : input.value));
    if (spec.type === 'number' && spec.min != null && spec.max != null && spec.step != null && (spec.max - spec.min) / spec.step <= 2000) {
      const range = el('input', { type: 'range', min: spec.min, max: spec.max, step: spec.step, 'aria-label': spec.label });
      range.value = value ?? spec.def ?? 0;
      range.addEventListener('input', () => { input.value = range.value; onChange(Number(range.value)); });
      input.addEventListener('input', () => { range.value = input.value; });
      return labelled(spec, input, el('div', { class: 'slider' }, range, input));
    }
  }
  return labelled(spec, input);
}

// The controls of one field: its own element, or the ones inside it.
const CONTROLS = 'input, select, textarea, button';
const controlsOf = (f) => (!f ? [] : f.matches(CONTROLS) ? [f] : [...f.querySelectorAll(CONTROLS)]);

// What is wrong with a control's value ('' = nothing). `input.check` is the
// field's own rule; number fields also keep to their min / max. An empty
// number falls back to its default, so that is fine.
function problemOf(input) {
  const own = input.check?.();
  if (own) return own;
  const name = input.labels?.[0]?.textContent || 'This field';
  if (input.type === 'datetime-local') return input.value ? '' : `${name} needs a full date and time.`;
  if (input.type !== 'number') return '';
  if (input.validity.badInput) return `${name} must be a number.`;
  if (input.value === '') return '';
  const n = Number(input.value), { min, max } = input;
  if ((min === '' || n >= Number(min)) && (max === '' || n <= Number(max))) return '';
  return min === '' ? `${name} must be ${max} or less.` : max === '' ? `${name} must be ${min} or more.` : `${name} must be between ${min} and ${max}.`;
}
const isWhole = (v, min) => v !== '' && Number.isInteger(Number(v)) && Number(v) >= min;

const shortDay = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const shortTime = (t) => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

// ---------- the modal ----------
let current = null;   // closes the open modal
// Closes it without asking; Esc, × and the backdrop ask first when there are changes.
export function closeModal() { current?.(); }

/**
 * opts: { clip, layers, files, mode: 'add'|'edit', kind: 'media'|'folder'|'browser'|'template',
 *         lockLayer, onSubmit(clip) }
 * `clip` is a draft or an existing clip; a modified copy is handed to onSubmit.
 */
export function openInstanceModal(opts) {
  closeModal();
  const { layers = [], files = [], mode = 'add', kind, lockLayer = false } = opts;
  const c = structuredClone(opts.clip);
  c.repeat = normalizeRepeat(c.repeat);
  c.settings = c.settings || {};
  c.settings.source = c.settings.source || {};
  c.settings.audio = c.settings.audio || {};
  c.settings.transform = c.settings.transform || { enabled: false };
  c.settings.filters = c.settings.filters || [];
  if (c.kind === 'browser') c.browser = { ...Object.fromEntries(BROWSER_FIELDS.map((f) => [f.key, f.def])), ...(c.browser || {}) };
  if (c.kind === 'text') c.text = { ...Object.fromEntries(TEXT_FIELDS.map((f) => [f.key, f.def])), ...(c.text || {}) };
  if (c.kind === 'countdown') c.countdown = { ...Object.fromEntries(COUNTDOWN_FIELDS.map((f) => [f.key, f.def])), ...(c.countdown || {}) };
  if (c.kind === 'mpv') c.mpv = { ...Object.fromEntries(MPV_FIELDS.map((f) => [f.key, f.def])), ...(c.mpv || {}) };
  const allFolders = c.kind === 'video' ? videoFolders(files) : [];
  if (c.kind === 'video') {
    const first = !c.video;
    c.video = normalizeVideo(c.video || {});
    if (first) {
      // first guesses: a "Commercials" / "Ads" folder for ads, a show/movie folder for the programme
      c.video.adsFolder = allFolders.find((p) => /commercial|advert|\bads?\b|promo/i.test(lastPart(p))) || '';
      c.video.folder = allFolders.find((p) => p !== c.video.adsFolder && /tv|show|movie|film|series/i.test(lastPart(p))) || '';
      if (c.video.folder && (!c.name || c.name === 'Video')) c.name = lastPart(c.video.folder);
    }
  }
  if (!Number.isFinite(c.offset)) c.offset = 0;
  let end = c.start + c.duration;
  const isTemplate = kind === 'template';

  const body = el('div', { class: 'modal-body' });
  const errorEl = el('p', { class: 'error', id: 'modal-error', role: 'alert' });
  const kindTitle = { browser: 'browser', text: 'text', countdown: 'countdown', show: 'show/hide', mpv: 'MPV', video: 'video' }[c.kind] || 'media';
  const title = mode === 'edit' ? (isTemplate ? 'Template instance' : 'Edit instance') : (isTemplate ? 'Add template instance' : `Add ${kindTitle} instance`);
  const subtitle = isTemplate ? c.template?.name
    : c.kind === 'browser' ? 'Browser source'
      : c.kind === 'text' ? 'Text source'
        : c.kind === 'countdown' ? 'Countdown on a Text source'
        : c.kind === 'mpv' ? 'mpv Media source — URL (YouTube, stream) or file'
        : c.kind === 'video' ? 'Videos from a folder, with optional commercials, inside this card’s time'
          : c.kind === 'show' ? 'Shows the source while the pin is inside the card'
            : `${c.media?.name || ''}${c.media?.mode && c.media.mode !== 'file' ? ' (folder)' : ''}`;

  const closeBtn = el('button', { class: 'btn round close', type: 'button', onclick: requestClose, title: 'Close', 'aria-label': 'Close' }, '×');
  const submitBtn = el('button', { class: 'btn primary', type: 'button', onclick: submit, title: 'Ctrl+Enter' }, mode === 'edit' ? 'Apply' : 'Add instance');
  const dialog = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'modal-title', tabindex: '-1' },
    el('header', { class: 'modal-head' }, el('h2', { id: 'modal-title' }, title), el('span', { class: 'sub' }, subtitle), closeBtn),
    body,
    el('footer', { class: 'modal-foot' }, errorEl, el('button', { class: 'btn ghost', type: 'button', onclick: closeModal }, 'Cancel'), submitBtn));
  // a press that starts inside (selecting text) and ends on the backdrop does not close
  let pressedOutside = false;
  const modal = el('div', {
    class: 'modal-backdrop',
    onpointerdown: (e) => { pressedOutside = e.target === modal; },
    onclick: (e) => { if (pressedOutside && e.target === modal) requestClose(); },
  }, dialog);

  // --- closing, with a question when something was changed
  const opener = document.activeElement;
  let closed = false;
  let question = null;
  let clean = '';   // the state after the first render, so automatic defaults are not changes
  const stateOf = () => JSON.stringify([c, end, rawText, splitDraft]);
  function close() {
    if (closed) return;
    closed = true;
    current = null;
    document.removeEventListener('keydown', onKey, true);
    question?.close();
    // only fades out from here: it no longer counts as an open modal
    modal.className = 'modal-closing';
    modal.inert = true;
    setTimeout(() => modal.remove(), 120);
    if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
  }
  async function requestClose() {
    if (closed || question) return;
    if (stateOf() === clean) { close(); return; }
    question = confirmDialog({ title: 'Discard changes?', body: 'Your edits to this instance will be lost.', confirm: 'Discard', cancel: 'Keep editing' });
    const discard = await question;
    question = null;
    if (discard) close();
  }

  // --- keys: listened to on the document, so they work wherever the focus is
  function onKey(e) {
    if (document.querySelector('dialog[open]')) return;   // a question on top comes first
    if (e.key === 'Tab') {
      const a = document.activeElement;
      const to = !dialog.contains(a) ? (e.shiftKey ? submitBtn : closeBtn)
        : e.shiftKey && (a === closeBtn || a === dialog) ? submitBtn
          : !e.shiftKey && a === submitBtn ? closeBtn : null;
      if (to) { e.preventDefault(); to.focus(); }
      return;
    }
    if (e.isComposing || (e.key !== 'Escape' && e.key !== 'Enter')) return;
    const t = e.target;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    const oneLine = plain && t.tagName === 'INPUT' && /^(text|number|datetime-local)$/.test(t.type) && dialog.contains(t);
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !oneLine) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;   // e.g. the Enter that opened the modal, still held down
    if (e.key === 'Escape') requestClose();
    else if (oneLine && c.kind === 'mpv' && t.closest('[data-key]')?.dataset.key === 'url') fetchInfo();
    else submit();
  }

  function layerOf() { return layers.find((l) => l.id === c.layerId); }
  let endInput = null;
  let lengthInput = null;
  // Length (h:mm:ss) is End − Start; leave it alone while it is being typed in.
  const syncLength = () => {
    if (!lengthInput || document.activeElement === lengthInput) return;
    delete rawText.length;
    lengthInput.removeAttribute('aria-invalid');
    lengthInput.value = end > c.start ? fmtSeek(end - c.start) : '';
  };
  const setEnd = (t) => { end = Math.round(t); if (endInput) endInput.value = toLocalInput(end); syncLength(); refreshPreviews(); };

  // The Video, Splits and On-screen graphics previews of the current render:
  // all of them follow Start, End, Length and each other's fields.
  let previews = [];
  const refreshPreviews = () => previews.forEach((show) => show());

  // A time typed as text. While it does not parse, the last good value stays
  // in the card and the text is kept here: submit refuses it, a re-render
  // shows it again.
  const rawText = {};
  function timeField(spec, value, parse, onTime, problem) {
    const f = fieldInput({ type: 'text', ...spec }, rawText[spec.key] ?? value, (v) => {
      const ms = parse(v);
      if (Number.isFinite(ms)) { delete rawText[spec.key]; onTime(ms); } else rawText[spec.key] = v;
    });
    f.querySelector('input').check = () => (spec.key in rawText ? problem : '');
    return f;
  }

  // --- sections: each says what is in it, also while closed
  const openState = new Map();   // sections the user opened or closed; overrides the default
  function section(id, title, open, ...content) {
    const summary = el('summary', {}, el('span', { class: 'mtitle' }, title), el('span', { class: 'msum' }));
    const d = el('details', { class: 'msection', 'data-sec': id }, summary, el('div', { class: 'mbody' }, ...content));
    d.open = openState.get(id) ?? !!open;
    summary.addEventListener('click', () => openState.set(id, !d.open));
    return d;
  }
  const changedFrom = (spec, values) => (spec || []).filter((f) => values[f.key] != null && values[f.key] !== f.def).length;
  const filtersOn = (media) => {
    const n = FILTERS.filter((f) => f.media === media && c.settings.filters.find((x) => x.id === f.id)?.enabled).length;
    return n ? `${n} on` : 'Off';
  };
  const digests = {
    instance: () => layerOf()?.sourceName,
    schedule: () => (end > c.start ? `${shortDay(c.start)} ${shortTime(c.start)}, ${fmtSeek(end - c.start)}` : ''),
    repeat: () => {
      const r = c.repeat;
      if (r.type === 'none') return 'Does not repeat';
      const days = (r.days || []).map(String);
      return r.type[0].toUpperCase() + r.type.slice(1)
        + (r.type === 'weekly' && days.length ? `, ${WEEKDAYS.filter(([v]) => days.includes(v)).map(([, d]) => d).join(' ')}` : '')
        + (ends === 'until' ? `, until ${shortDay(r.until)}` : ends === 'count' && r.count ? `, ${r.count} time${r.count === 1 ? '' : 's'}` : '');
    },
    browser: () => String(c.browser.url || '').replace(/^\w+:\/\//, ''),
    text: () => String(c.text.text || '').trim().split('\n')[0],
    countdown: () => c.countdown.from,
    mpv: () => c.mpv.title || c.mpv.url,
    playlist: () => { const items = c.mpv.items || []; return `${items.length} song${items.length === 1 ? '' : 's'}, ${fmtSeek(playlistLength(items, c.mpv))}`; },
    video: () => lastPart(c.video.folder),
    splits: () => (c.video.commercials !== 'within_only' && c.video.commercials !== 'both' ? 'Off' : `${c.video.breaks} per video`),
    overlay: () => (c.video.overlay?.enabled ? 'On' : 'Off'),
    source: () => {
      if (c.kind === 'show') return layerOf()?.sourceName;
      const n = changedFrom(SOURCE_SETTINGS[kindOf(layerOf()?.inputKind)], c.settings.source);
      return n ? `${n} changed` : 'Default';
    },
    audio: () => {
      const a = c.settings.audio;
      return [`${String(a.volumeDb ?? 0).replace('-', '−')} dB`, a.muted && 'muted', a.monitor && a.monitor !== 'none' && 'monitored'].filter(Boolean).join(', ');
    },
    vfilters: () => filtersOn('video'),
    afilters: () => filtersOn('audio'),
    transform: () => (c.settings.transform.enabled ? 'On' : 'Off'),
  };
  function refreshDigests() {
    for (const s of body.querySelectorAll('[data-sec]')) s.querySelector('.msum').textContent = digests[s.dataset.sec]?.() || '';
  }
  // one listener for every field: digests follow, an error goes once its field is touched
  const onEdit = (e) => {
    refreshDigests();
    const invalid = controlsOf(e.target.closest('[data-key]')).filter((i) => i.hasAttribute('aria-invalid'));
    if (!invalid.length) return;
    invalid.forEach((i) => { i.removeAttribute('aria-invalid'); i.removeAttribute('aria-describedby'); });
    errorEl.textContent = '';
  };
  body.addEventListener('input', onEdit);
  body.addEventListener('change', onEdit);

  // Where the user is in the form, so that rebuilding it does not lose the place.
  const findField = (sec, key) => [...body.querySelectorAll(`[data-sec="${sec}"] [data-key]`)].find((f) => f.dataset.key === key);
  function keepPlace() {
    const a = document.activeElement;
    const s = body.contains(a) ? a.closest('[data-sec]') : null;
    if (s?.open) openState.set(s.dataset.sec, true);   // do not fold up the section being used
    const f = s && a.closest('[data-key]');
    return { sec: s?.dataset.sec, key: f?.dataset.key, nth: controlsOf(f).indexOf(a), from: a?.selectionStart, to: a?.selectionEnd, top: body.scrollTop, pills: pillWrap?.scrollTop };
  }
  function restorePlace(p) {
    body.scrollTop = p.top;
    if (pillWrap?.isConnected && p.pills) pillWrap.scrollTop = p.pills;
    if (!p.sec) return;
    const target = controlsOf(findField(p.sec, p.key))[Math.max(0, p.nth)] || body.querySelector(`[data-sec="${p.sec}"] > summary`) || dialog;
    target.focus({ preventScroll: true });
    if (p.from != null && target.type === 'text') target.setSelectionRange(p.from, p.to);
  }

  let ends = c.repeat.until ? 'until' : c.repeat.count ? 'count' : 'never';
  function render() {
    const place = keepPlace();
    errorEl.textContent = '';
    previews = [];
    body.innerHTML = '';
    build();
    refreshDigests();
    restorePlace(place);
  }

  function build() {
    const layer = layerOf();
    const asp = aspects(c);

    // --- instance
    const instFields = [];
    if (!isTemplate) instFields.push(fieldInput({ key: 'name', label: 'Name', type: 'text' }, c.name, (v) => { c.name = v; }));
    if (!isTemplate && !lockLayer) {
      const candidates = c.kind === 'browser' ? layers.filter(isBrowserLayer) : (c.kind === 'text' || c.kind === 'countdown') ? layers.filter(isTextLayer) : c.kind === 'mpv' ? layers.filter(isMpvLayer) : c.kind === 'video' ? layers.filter(isVideoBlockLayer) : layers;
      const sel = el('select');
      for (const l of candidates) sel.append(el('option', { value: l.id }, `${l.sourceName}  (${(l.inputKind || 'source').replace(/_source.*/, '')})`));
      if (!candidates.find((l) => l.id === c.layerId)) c.layerId = candidates[0]?.id;
      sel.value = c.layerId || '';
      sel.addEventListener('change', () => { c.layerId = sel.value; render(); });
      instFields.push(labelled({ key: 'layer', label: 'Layer (OBS source)' }, sel));
      if (!candidates.length) instFields.push(el('p', { class: 'hint bad' }, c.kind === 'browser' ? 'The scene has no Browser Source. Add one in OBS and press Sync.' : (c.kind === 'text' || c.kind === 'countdown') ? 'The scene has no Text source. Add one in OBS and press Sync.' : c.kind === 'mpv' ? 'The scene has no mpv Media source. Add one in OBS (obs-mpv plugin) and press Sync.' : c.kind === 'video' ? 'The scene has no Media Source or VLC Source. Add one in OBS and press Sync.' : 'No layers. Press Sync first.'));
    }
    if (kind === 'folder' || (c.media && c.media.mode !== 'file' && c.kind !== 'browser')) {
      const list = instanceFiles(files, c.media);
      instFields.push(fieldInput({ key: 'mode', label: 'Playback mode', type: 'select', options: [['sequence', 'Sequence — next episode each occurrence'], ['random', 'Random — random file each occurrence']], wide: true }, c.media.mode, (v) => { c.media.mode = v; render(); }));
      if (c.media.mode === 'sequence') {
        // every file in play order (season folders included), with its episode number
        const base = String(c.media.path || '').replace(/[\\/]+$/, '').length + 1;
        const opts = list.map((f, i) => {
          const rel = f.path.slice(base);
          const ep = epLabel(rel);
          return [String(i), `${i + 1}. ${ep ? `${ep} · ` : ''}${rel}`];
        });
        if (!opts.length) opts.push(['0', '1. (no files found yet)']);
        const startVal = String(Math.min(c.media.startIndex || 0, Math.max(0, list.length - 1)));
        instFields.push(fieldInput({ key: 'startIndex', label: 'Start at episode', type: 'select', options: opts, wide: true }, startVal, (v) => { c.media.startIndex = Math.max(0, +v || 0); }));
      }
      instFields.push(el('p', { class: 'hint wide' }, `${list.length} playable file${list.length === 1 ? '' : 's'} in this folder${list.length ? ` — first: ${list[0].relative || list[0].name}` : ''}.`));
    }
    if (instFields.length) body.append(section('instance', 'Instance', true, ...instFields));

    // --- schedule
    const startF = fieldInput({ key: 'start', label: 'Start', type: 'datetime' }, toLocalInput(c.start), (v) => {
      const t = fromLocalInput(v);
      if (!Number.isFinite(t)) return;
      end = t + (end - c.start);
      c.start = t;
      endInput.value = toLocalInput(end);
      refreshPreviews();
    });
    const endF = fieldInput({ key: 'end', label: 'End', type: 'datetime' }, toLocalInput(end), (v) => { const t = fromLocalInput(v); if (Number.isFinite(t)) { end = t; syncLength(); refreshPreviews(); } });
    endInput = endF.querySelector('input');
    endInput.check = () => (endInput.value && end <= c.start ? 'End must be after start.' : '');
    // Length moves End (Start stays put)
    const lengthF = timeField({ key: 'length', label: 'Length', placeholder: 'h:mm:ss' }, end > c.start ? fmtSeek(end - c.start) : '', (v) => parseSeek(v) || NaN, (ms) => {
      end = c.start + ms;
      endInput.value = toLocalInput(end);
      refreshPreviews();
    }, 'Length must look like h:mm:ss and be longer than 0.');
    lengthInput = lengthF.querySelector('input');
    lengthInput.addEventListener('blur', () => { if (!('length' in rawText)) syncLength(); });
    const schedFields = [startF, endF, lengthF];
    const hasSeek = isTemplate || (c.kind !== 'browser' && c.kind !== 'text' && c.kind !== 'countdown' && c.kind !== 'show' && c.kind !== 'video' && c.media?.type !== 'image');
    if (hasSeek) schedFields.push(timeField({ key: 'seek', label: 'Seek', placeholder: 'h:mm:ss', title: isTemplate ? 'Where in the template to start' : 'Where in the media to start' }, fmtSeek(c.offset), parseSeek, (ms) => { c.offset = ms; }, 'Seek must look like h:mm:ss.'));
    const schedule = section('schedule', 'Schedule', true, ...schedFields);
    schedule.querySelector('.mbody').classList.add('sched', hasSeek ? 'sched-4' : 'sched-3');
    body.append(schedule);

    // --- repeat
    const r = c.repeat;
    const repFields = [fieldInput({ key: 'rtype', label: 'Repeat', type: 'select', options: [['none', 'Does not repeat'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['yearly', 'Yearly']] }, r.type, (v) => {
      c.repeat = normalizeRepeat({ ...r, type: v, days: r.days || [new Date(c.start).getDay()] });
      if (v === 'none') ends = 'never';
      render();
    })];
    if (r.type === 'weekly') {
      const daysF = fieldInput({ key: 'days', label: 'On days', type: 'weekdays' }, r.days || [new Date(c.start).getDay()], (v) => { c.repeat.days = v; });
      daysF.querySelector('input').check = () => (daysF.querySelector('input:checked') ? '' : 'Pick at least one weekday.');
      repFields.push(daysF);
    }
    if (r.type !== 'none') {
      repFields.push(fieldInput({ key: 'ends', label: 'Ends', type: 'select', options: [['never', 'Never'], ['until', 'On date'], ['count', 'After N occurrences']] }, ends, (v) => {
        ends = v;
        c.repeat.until = v === 'until' ? (r.until || c.start + 7 * 86400000) : null;
        c.repeat.count = v === 'count' ? (r.count || 2) : null;
        render();
      }));
      if (ends === 'until') {
        const untilF = fieldInput({ key: 'until', label: 'Until', type: 'datetime' }, toLocalInput(r.until), (v) => { const t = fromLocalInput(v); if (Number.isFinite(t)) c.repeat.until = t; });
        const input = untilF.querySelector('input');
        // an end date that leaves no occurrence would make the card vanish
        input.check = () => {
          if (!input.value || occurrenceCount({ start: c.start, duration: end - c.start, repeat: c.repeat }) > 0) return '';
          return c.repeat.until < c.start ? 'The repeat ends before it starts. Set Until to the Start or later.' : 'None of the chosen weekdays falls between Start and Until.';
        };
        repFields.push(untilF);
      }
      if (ends === 'count') {
        const countF = fieldInput({ key: 'count', label: 'Occurrences', type: 'number', min: 1, max: 100000 }, r.count, (v) => { c.repeat.count = v; });
        const input = countF.querySelector('input');
        input.check = () => (isWhole(input.value, 1) ? '' : 'Occurrences must be a whole number, 1 or more.');
        repFields.push(countF);
      }
    }
    body.append(section('repeat', 'Repeat', r.type !== 'none', ...repFields));

    if (isTemplate) return;

    if (c.kind === 'video') body.append(videoSection(), splitsSection(), overlaySection());

    // the sections most cards leave alone, kept together at the end
    const optional = [];

    // --- OBS source settings
    if (c.kind === 'browser') {
      body.append(section('browser', 'Browser source', true, ...BROWSER_FIELDS.map((f) => fieldInput(f, c.browser[f.key], (v) => { c.browser[f.key] = v; }))));
    } else if (c.kind === 'text') {
      body.append(section('text', 'Text source', true, ...TEXT_FIELDS.map((f) => fieldInput(f, c.text[f.key], (v) => { c.text[f.key] = v; }))));
    } else if (c.kind === 'countdown') {
      const preview = el('p', { class: 'hint wide' });
      const showPreview = () => {
        const ms = parseCountdown(c.countdown.from);
        preview.className = 'hint wide' + (Number.isFinite(ms) ? '' : ' bad');
        preview.textContent = Number.isFinite(ms)
          ? `Shows ${formatCountdown(ms, displayFormat(c.countdown))} → ${formatCountdown(0, displayFormat(c.countdown))}. The card's End is set to match; a longer card holds at ${formatCountdown(0, displayFormat(c.countdown))}.`
          : 'Type a time like 1:30:00, 05:00 or 45.';
      };
      const fields = COUNTDOWN_FIELDS.map((f) => fieldInput(f, c.countdown[f.key], (v) => {
        c.countdown[f.key] = v;
        if (f.key === 'from') {
          // keep the card as long as the countdown
          const ms = parseCountdown(v);
          if (Number.isFinite(ms)) setEnd(c.start + ms);
        }
        showPreview();
      }));
      showPreview();
      body.append(section('countdown', 'Countdown', true, ...fields, preview));
    } else if (c.kind === 'mpv') {
      body.append(...mpvSections());
    } else if (c.kind === 'show') {
      optional.push(section('source', 'Source', false, el('p', { class: 'hint' }, `${layer?.sourceName || 'The source'} is shown while the pin is inside this card and hidden otherwise. Nothing else is changed.`)));
    } else {
      const k = kindOf(layer?.inputKind);
      const spec = SOURCE_SETTINGS[k];
      if (spec) {
        optional.push(section('source', `${layer.sourceName} settings (${k.replace(/_source/, '').replace('ffmpeg', 'Media Source')})`, false,
          ...spec.map((f) => fieldInput(f, c.settings.source[f.key] ?? f.def, (v) => { c.settings.source[f.key] = v; }))));
      } else if (layer) {
        optional.push(section('source', 'Source settings', false, el('p', { class: 'hint' }, `No extra settings for ${layer.inputKind || 'this source type'}; the file will be assigned and the source enabled.`)));
      }
    }

    // --- audio
    if (asp.audio) {
      optional.push(section('audio', 'Audio', false, ...AUDIO_FIELDS.map((f) => fieldInput(f, c.settings.audio[f.key] ?? f.def, (v) => { c.settings.audio[f.key] = v; }))));
    }

    // --- filters
    const byId = new Map(c.settings.filters.map((f) => [f.id, f]));
    const renderFilter = (spec) => {
      const existing = byId.get(spec.id);
      const state = existing || { id: spec.id, kind: spec.kind, enabled: false, settings: Object.fromEntries(spec.params.map((p) => [p.key, p.def])) };
      if (!existing) { c.settings.filters.push(state); byId.set(spec.id, state); }
      const paramsWrap = el('div', { class: 'fparams' + (state.enabled ? '' : ' hidden') });
      for (const p of spec.params) paramsWrap.append(fieldInput({ ...p, key: `${spec.id}-${p.key}`, type: p.type || 'number' }, state.settings[p.key] ?? p.def, (v) => { state.settings[p.key] = v; }));
      const toggle = fieldInput({ key: spec.id, label: spec.label, type: 'checkbox' }, state.enabled, (v) => { state.enabled = v; paramsWrap.classList.toggle('hidden', !v); });
      return el('div', { class: 'filter' }, toggle, paramsWrap);
    };
    const videoFilters = FILTERS.filter((f) => f.media === 'video');
    const audioFilters = FILTERS.filter((f) => f.media === 'audio');
    const anyOn = (list) => list.some((f) => byId.get(f.id)?.enabled);
    if (asp.video) optional.push(section('vfilters', 'Video filters', anyOn(videoFilters), ...videoFilters.map(renderFilter)));
    if (asp.audio) optional.push(section('afilters', 'Audio filters', anyOn(audioFilters), ...audioFilters.map(renderFilter)));

    // --- transform
    const t = c.settings.transform;
    const tFields = el('div', { class: 'grid' + (t.enabled ? '' : ' hidden') }, ...TRANSFORM_FIELDS.map((f) => fieldInput(f, t[f.key] ?? f.def, (v) => { t[f.key] = v; })));
    optional.push(section('transform', 'Transform', !!t.enabled, fieldInput({ key: 'enabled', label: 'Override position / scale / crop for this instance', type: 'checkbox' }, t.enabled, (v) => { t.enabled = v; tFields.classList.toggle('hidden', !v); }), tFields));
    body.append(el('div', { class: 'mgroup', role: 'group', 'aria-labelledby': 'modal-optional' }, el('p', { class: 'mgroup-cap', id: 'modal-optional' }, 'Optional'), ...optional));
  }

  // --- video block: folder, order, commercials, breaks + a live preview of the plan
  function videoSection() {
    const v = c.video;
    const roots = [...new Set(files.map((f) => f.root).filter(Boolean))];
    const folderSelect = (key, label, value, onChange) => {
      const sel = el('select');
      sel.append(el('option', { value: '' }, '— choose a folder —'));
      for (const p of allFolders) sel.append(el('option', { value: p }, folderLabel(p, roots)));
      sel.value = value || '';
      sel.addEventListener('change', () => onChange(sel.value));
      return labelled({ key, label, wide: true }, sel);
    };
    const preview = el('p', { class: 'hint wide' });
    const showPreview = () => {
      const dur = end - c.start;
      if (!v.folder || !(dur > 0)) { preview.className = 'hint wide bad'; preview.textContent = !v.folder ? 'Choose the folder to play from.' : 'Set an End after the Start.'; return; }
      const plan = planVideo({ ...c, video: { ...v }, duration: dur }, 0, files);
      const lines = [];
      if (plan.programs.length) {
        const progTime = plan.segments.filter((s) => s.role === 'program').reduce((t, s) => t + (s.end - s.start), 0);
        const names = plan.programs.map((f) => f.name);
        if (names.length > 1) lines.push(`First occurrence plays ${names.length} random videos (${fmtShort(progTime)} on air): ${names.join(', ')}.`);
        else lines.push(`First occurrence plays video ${plan.episode} of ${plan.total}${plan.episodeLabel ? ` (${plan.episodeLabel})` : ''}: ${names[0]} (${fmtShort(progTime)} on air).`);
        if (plan.adCount) {
          const after = plan.segments.at(-1)?.role === 'ad' && plan.mode !== 'within_only';
          lines.push(`${plan.adCount} commercial${plan.adCount === 1 ? '' : 's'} (${fmtShort(plan.adTime)})${plan.breakCount ? ` in ${plan.breakCount} break${plan.breakCount === 1 ? '' : 's'} within` : ''}${after ? (plan.breakCount ? ' and after' : ' after') : ''}${plan.bumperCount ? `, ${plan.bumperCount} bumper${plan.bumperCount === 1 ? '' : 's'}` : ''}.`);
        }
        const last = plan.segments.filter((s) => s.role === 'program').at(-1);
        const lastLeft = last ? last.fileDuration - last.seek - (last.end - last.start) : 0;
        if (lastLeft > 1000) lines.push(`${last.name} is cut ${fmtShort(lastLeft)} before its end to fit the card.`);
      }
      lines.push(...plan.warnings);
      preview.className = 'hint wide' + (plan.warnings.length ? ' bad' : '');
      preview.textContent = lines.join(' ');
    };
    const set = (k, rerender = false) => (val) => { v[k] = val; if (rerender) render(); else refreshPreviews(); };
    const { programs } = videoSources(v, files);
    const fields = [
      folderSelect('folder', 'Video folder (e.g. TV Shows, Movies)', v.folder, (p) => {
        const auto = !c.name || c.name === 'Video' || c.name === lastPart(v.folder);
        v.folder = p;
        if (auto) c.name = p ? lastPart(p) : 'Video';
        render();
      }),
      fieldInput({ key: 'order', label: 'Order within the time frame', type: 'select', options: [['sequential', 'Sequential — next episode each occurrence (S01E01, S01E02 …)'], ['random', 'Random — random videos each occurrence']], wide: true }, v.order, set('order', true)),
    ];
    if (v.order === 'sequential') {
      // every video in play order (season folders included), labelled with its episode number
      const base = (v.folder || '').replace(/[\\/]+$/, '').length + 1;
      const opts = programs.map((f, i) => {
        const rel = f.path.slice(base);
        const ep = episodeLabel(rel);
        return [String(i), `${i + 1}. ${ep ? `${ep} · ` : ''}${rel}`];
      });
      if (!opts.length) opts.push(['0', '1. (no videos found yet)']);
      const startVal = String(Math.min(v.startIndex, Math.max(0, programs.length - 1)));
      fields.push(fieldInput({ key: 'startIndex', label: 'Start at episode', type: 'select', options: opts, wide: true }, startVal, (val) => { v.startIndex = Math.max(0, +val || 0); refreshPreviews(); }));
    }
    fields.push(fieldInput({ key: 'commercials', label: 'Commercials', type: 'select', options: COMMERCIAL_OPTIONS, wide: true }, v.commercials, set('commercials', true)));
    if (v.commercials !== 'none') {
      fields.push(folderSelect('adsFolder', 'Commercials folder (picked at random)', v.adsFolder, set('adsFolder')));
      // bumpers: any video file in the media folders
      const videoFiles = files.filter((f) => f.type === 'video').sort((a, b) => String(a.relative || a.name).localeCompare(String(b.relative || b.name), undefined, { numeric: true }));
      const fileSelect = (key, label, value, onChange) => {
        const sel = el('select');
        sel.append(el('option', { value: '' }, '— none —'));
        for (const f of videoFiles) sel.append(el('option', { value: f.path }, `${f.relative || f.name}${f.duration ? ` (${fmtShort(f.duration)})` : ''}`));
        if (value && !videoFiles.some((f) => f.path === value)) sel.append(el('option', { value }, `${lastPart(value)} (missing)`));
        sel.value = value || '';
        sel.addEventListener('change', () => onChange(sel.value));
        return labelled({ key, label, wide: true }, sel);
      };
      fields.push(fileSelect('bumperOut', 'Bumper before commercials (going to break)', v.bumperOut, set('bumperOut')));
      fields.push(fileSelect('bumperIn', v.commercials === 'after_only' ? 'Return ident (after the commercials)' : 'Bumper coming back from break', v.bumperIn, set('bumperIn')));
      if (v.commercials === 'both' || v.order === 'random') {
        fields.push(timeField({ key: 'breakLength', label: 'Length of each break (m:ss)', placeholder: '2:00' }, fmtShort(v.breakLength), (val) => { const ms = parseSeek(val); return ms >= 5000 ? ms : NaN; }, (ms) => { v.breakLength = ms; refreshPreviews(); }, 'Length of each break must look like m:ss and be 0:05 or longer.'));
      }
      fields.push(el('p', { class: 'hint wide' }, v.order === 'random' ? (
        v.commercials === 'within_only' ? 'As many random videos as fit play, each with the breaks above inside it; time left over makes the breaks a little longer.'
          : v.commercials === 'after_only' ? 'As many random videos as fit play, each followed by a break of the length above; time left over goes to the last break.'
            : 'As many random videos as fit play, each with the breaks above inside it and one after it; time left over goes to the last break.')
        : v.commercials === 'within_only' ? 'Whole videos that fit play with a break at each split (see Splits); the time left is shared by the breaks.'
        : v.commercials === 'after_only' ? 'Whole videos that fit play first; commercials fill the rest of the card.'
          : 'Breaks of the length above play inside each video; whatever time is left plays as commercials after.'));
      fields.push(el('p', { class: 'hint wide' }, 'Only whole commercials play, so a break can end a little early or late. Bumpers always play and are not counted in the break length.'));
    }
    if (v.order === 'random' && v.commercials === 'none') fields.push(el('p', { class: 'hint wide' }, 'As many random videos as fit play back to back; the layer is empty for whatever time is left.'));
    showPreview();
    previews.push(showPreview);
    return section('video', 'Video', true, ...fields, preview);
  }

  // --- splits: how many breaks go inside each video and where (seek into the
  // video). Each part resumes where the one before it was split; the list
  // below works out when every part goes on air.
  let splitDraft = null;   // the split inputs as typed (ms or NaN) once edited
  let splitText = {};      // index → text of a split that does not parse, for a re-render
  let splitError = '', splitBad = -1;
  function splitsSection() {
    const v = c.video;
    if (v.commercials !== 'within_only' && v.commercials !== 'both') {
      return section('splits', 'Splits', false, el('p', { class: 'hint wide' }, 'Splitting a video puts a commercial break between its parts. Set Commercials (above) to “Within only” or “Both” to choose the splits.'));
    }
    const rows = el('div', { class: 'split-rows wide' });
    const parts = el('div', { class: 'split-parts wide' });
    const msg = el('p', { class: 'hint wide' });
    const clock = (rel) => { const d = new Date(c.start + rel); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; };
    // the first occurrence's plan, and the segments of its first video up to the next video
    const firstVideo = () => {
      const plan = planVideo({ ...c, video: normalizeVideo(v), duration: end - c.start }, 0, files);
      const first = plan.segments.find((s) => s.role === 'program');
      const segs = [];
      for (const s of plan.segments) {
        if (s.role === 'program' && first && s.path !== first.path) break;
        segs.push(s);
      }
      const playLen = segs.filter((s) => s.role === 'program').reduce((t, s) => t + (s.end - s.start), 0);
      return { plan, first, segs, playLen };
    };
    // the split times in use: what was typed, else the planner's (custom or even)
    const currentPoints = (playLen) => splitDraft || splitPoints(normalizeVideo(v), playLen || 0);
    const commit = () => {
      splitError = '';
      splitBad = -1;
      if (!splitDraft) return;
      if ((splitBad = splitDraft.findIndex((p) => !(p > 0))) >= 0) splitError = 'Every split must be a time after 0:00:00, like 0:12:30.';
      else if ((splitBad = splitDraft.findIndex((p, i) => i && p <= splitDraft[i - 1])) >= 0) splitError = 'Each split must come after the one before it.';
      if (!splitError) v.splitAt = splitDraft.slice();
    };
    const modeLabel = el('span', { class: 'flabel' });
    const showParts = () => {
      const { first, segs, playLen } = firstVideo();
      modeLabel.textContent = v.breaks && v.splitAt?.length === v.breaks ? 'Split times are set by hand' : 'Split times are spaced evenly';
      parts.innerHTML = '';
      msg.className = 'hint wide' + (splitError ? ' bad' : '');
      if (splitError) { msg.textContent = splitError; return; }
      if (!first) { msg.className = 'hint wide bad'; msg.textContent = 'Choose a video folder (with known lengths) to see where each part starts.'; return; }
      const fileLen = first.fileDuration || playLen;
      const late = (v.splitAt || []).filter((p) => p >= playLen);
      msg.textContent = `${first.name}: ${v.breaks + 1} part${v.breaks ? 's' : ''} from a ${fmtSeek(fileLen)} video${playLen < fileLen - 1000 ? ` (cut to ${fmtSeek(playLen)} to fit the card)` : ''}.`
        + (late.length ? ` ⚠ ${late.length} split${late.length === 1 ? ' is' : 's are'} past the end of this video, so that break plays after it.` : '')
        + ' The same split times apply to every video this card plays.';
      if (late.length) msg.className = 'hint wide bad';
      let brk = null;
      const flushBreak = () => {
        if (!brk) return;
        parts.append(el('div', { class: 'split-part brk' }, el('span', { class: 'pname' }, 'Break'), el('span', {}, fmtShort(brk.end - brk.start)), el('span', { class: 'pair' }, `${clock(brk.start)} → ${clock(brk.end)}`)));
        brk = null;
      };
      for (const s of segs) {
        if (s.role !== 'program') { brk = brk ? { ...brk, end: s.end } : { start: s.start, end: s.end }; continue; }
        flushBreak();
        parts.append(el('div', { class: 'split-part' },
          el('span', { class: 'pname' }, `Part ${s.part || 1}`),
          el('span', { title: 'Position in the video' }, `${fmtSeek(s.seek)} → ${fmtSeek(s.seek + (s.end - s.start))}`),
          el('span', { class: 'pair', title: 'On air (first occurrence)' }, `${clock(s.start)} → ${clock(s.end)}`)));
      }
      flushBreak();
    };
    const buildRows = () => {
      rows.innerHTML = '';
      const pts = currentPoints(firstVideo().playLen);
      pts.forEach((p, i) => {
        const inp = el('input', { type: 'text', placeholder: '0:00:00' });
        inp.value = Number.isFinite(p) ? fmtSeek(p) : splitText[i] ?? '';
        inp.check = () => (splitError && splitBad === i ? `Splits: ${splitError}` : '');
        inp.addEventListener('input', () => {
          // first edit: freeze the shown times as custom splits
          if (!splitDraft) splitDraft = currentPoints(firstVideo().playLen).slice();
          splitDraft[i] = inp.value.trim() ? parseSeek(inp.value) : NaN;
          splitText[i] = inp.value;
          commit(); refreshPreviews();
        });
        rows.append(labelled({ key: `split-${i}`, label: `Split ${i + 1} at (h:mm:ss into the video)` }, inp));
      });
    };
    const count = fieldInput({ key: 'breaks', label: 'Number of splits (breaks within each video)', type: 'number', min: 0, max: 20 }, v.breaks, (val) => {
      const n = Math.max(0, Math.min(20, Math.floor(val ?? 0)));
      if (n === v.breaks) return;
      const { playLen } = firstVideo();
      const custom = splitDraft || (v.splitAt?.length === v.breaks ? v.splitAt.slice() : null);
      v.breaks = n;
      splitText = {};
      if (custom) {
        // keep the splits already chosen; new ones share the rest of the video
        const kept = custom.slice(0, n);
        const last = kept.length ? kept.at(-1) : 0;
        const add = n - kept.length;
        for (let i = 1; i <= add; i++) kept.push(Math.round(last + ((Math.max(playLen, last) - last) * i) / (add + 1)));
        splitDraft = kept;
        commit();
        if (splitError) { splitDraft = null; splitError = ''; v.splitAt = []; }   // no room left: back to even
      } else { splitDraft = null; v.splitAt = []; }
      buildRows(); refreshPreviews();
    });
    const countInput = count.querySelector('input');
    countInput.check = () => (countInput.value === '' || isWhole(countInput.value, 0) ? '' : 'Number of splits must be a whole number, 0 to 20.');
    const evenBtn = el('button', { class: 'btn small', type: 'button', 'data-key': 'even', title: 'Put the splits evenly through each video' }, 'Space evenly');
    evenBtn.onclick = () => { splitDraft = null; splitText = {}; splitError = ''; v.splitAt = []; errorEl.textContent = ''; buildRows(); refreshPreviews(); };
    buildRows(); showParts();
    previews.push(() => { if (!splitDraft && !v.splitAt?.length) buildRows(); showParts(); });
    return section('splits', 'Splits', true, count, el('div', { class: 'field' }, modeLabel, evenBtn), rows, msg, parts);
  }

  // --- MPV: URL, Fetch info, and playlist mode (one card per song)
  const isPlaylistMode = () => c.mpv.kind === 'playlist' && Array.isArray(c.mpv.items) && c.mpv.split !== false;
  // End follows what yt-dlp reported plus the load allowance.
  function mpvEnd() {
    const m = c.mpv;
    if (isPlaylistMode()) { if (m.items.length) setEnd(c.start + playlistLength(m.items, m)); return; }
    if (m.duration) setEnd(c.start + m.duration + loadPadMs(m) * Math.max(1, m.kind === 'playlist' ? Number(m.entries) || 1 : 1));
  }
  // yt-dlp's flat playlist listing sometimes lacks a length: ask per song.
  let filling = false;
  async function fillMissingLengths(onUpdate) {
    if (filling) return;
    filling = true;
    try {
      // looked up again each time: the list may be reordered, trimmed or fetched anew meanwhile
      let it;
      while ((it = (c.mpv.items || []).find((x) => !x.duration && !x.lookedUp))) {
        it.lookedUp = true;
        let r = null, failed = null;
        try { r = await api.mpvProbe(it.url); } catch (err) { failed = err.message || 'yt-dlp could not read it'; }   // e.g. an offline live stream
        if (closed) return;
        if (!(c.mpv.items || []).includes(it)) continue;
        if (failed) it.error = failed;
        if (r?.duration) it.duration = r.duration;
        if (!it.title && r?.title) it.title = r.title;
        if (!it.artist && r?.artist) it.artist = r.artist;
        onUpdate();
      }
    } finally { filling = false; }
  }

  // "Fetch info": an answer only counts while the modal is open and the URL is
  // still the one that was asked about.
  let fetching = null;   // the lookup in progress
  let fetchBtn = null, fetchInfoEl = null;
  function showFetch(text = '', bad = false) {
    if (!fetchBtn) return;
    fetchInfoEl.textContent = text;
    fetchInfoEl.className = 'hint wide' + (bad ? ' bad' : '');
    // not `disabled`: that would drop the keyboard focus
    fetchBtn.setAttribute('aria-disabled', String(!!fetching));
  }
  async function fetchInfo() {
    if (fetching) return;
    const m = c.mpv;
    const job = fetching = {};
    showFetch('Asking yt-dlp…');
    let r;
    try { r = await api.mpvProbe(m.url); } catch (err) {
      if (closed || fetching !== job) return;
      fetching = null;
      showFetch(err.message, true);
      return;
    }
    if (closed || fetching !== job) return;
    fetching = null;
    m.kind = r.kind;
    m.entries = r.entries;
    m.duration = r.duration;
    if (r.kind === 'playlist') {
      // playlist mode: every song becomes its own card
      m.playlistTitle = r.title;
      m.items = (r.items || []).map((it) => ({ url: it.url, title: it.title || '', artist: it.artist || '', duration: it.duration || null }));
      m.split = true;
      if (!c.name || c.name === 'MPV') c.name = r.title || c.name;
    } else {
      delete m.items;
      m.title = r.title || m.title;
      m.artist = r.artist || m.artist;
      if (!c.name || c.name === 'MPV') c.name = r.artist && r.title ? `${r.artist} - ${r.title}` : (r.title || c.name);
    }
    mpvEnd();
    render();
  }

  function mpvSections() {
    const m = c.mpv;
    fetchInfoEl = el('p', { class: 'hint wide', role: 'status' });
    fetchBtn = el('button', { class: 'btn small', type: 'button', onclick: fetchInfo, 'data-key': 'fetch' }, 'Fetch info');
    showFetch(fetching ? 'Asking yt-dlp…' : '');
    const playlist = isPlaylistMode();
    const fields = MPV_FIELDS.filter((f) => !(playlist && MPV_SINGLE_ONLY.has(f.key))).map((f) => fieldInput(f, m[f.key], (v) => {
      m[f.key] = v;
      if (f.key === 'url') { fetching = null; showFetch(); }   // a lookup of the old URL no longer counts
      if (f.key === 'url' && m.items) {
        // a new URL: the fetched playlist no longer applies, fetch again
        delete m.items; m.kind = 'video'; m.duration = null;
        render();
      }
      if (f.key === 'loadPadSec') { mpvEnd(); if (playlist) renderPills(); }
    }));
    const tail = [];
    if (m.kind === 'playlist' && Array.isArray(m.items)) {
      tail.push(fieldInput({ key: 'split', label: 'Playlist mode: one card per song (reorder or remove them here or on the timeline)', type: 'checkbox' }, m.split !== false, (v) => { m.split = v; mpvEnd(); render(); }));
    }
    if (!playlist) {
      tail.push(el('p', { class: 'hint wide' }, m.kind === 'playlist'
        ? `Playlist with ${m.entries || '?'} videos, played by mpv as one card.${m.duration ? ` Length ${fmtSeek(m.duration)} + load allowance.` : ''}`
        : m.duration ? `Length from yt-dlp: ${fmtSeek(m.duration)} + ${loadPadMs(m) / 1000} s load allowance (applied to End).` : 'Press “Fetch info” to fill title, artist and the real length from yt-dlp. A playlist URL switches to playlist mode.'));
    }
    const out = [section('mpv', 'mpv Media source', true, ...fields, el('div', { class: 'field wide' }, fetchBtn), fetchInfoEl, ...tail)];
    if (playlist) out.push(section('playlist', `Playlist${m.playlistTitle ? ` — ${m.playlistTitle}` : ''}`, true, pillList()));
    return out;
  }

  // The playlist's songs as pills: drag (or ↑ ↓) to reorder, × to remove,
  // title and artist editable (they feed the music captions).
  let pillWrap = null, pillSummary = null;
  let pillItems = [];                          // the songs as last drawn
  let pillDrag = false, pillsStale = false;    // a lookup that returns during a drag redraws after it
  function pillList() {
    pillDrag = false;
    pillItems = [];
    pillWrap = el('div', { class: 'mpv-pills' });
    pillSummary = el('p', { class: 'hint' });
    renderPills();
    fillMissingLengths(() => { mpvEnd(); renderPills(); });
    return el('div', { class: 'wide' }, pillSummary, pillWrap);
  }
  function renderPills() {
    if (!pillWrap || !isPlaylistMode()) return;
    pillsStale = pillDrag;
    if (pillDrag) return;
    const m = c.mpv;
    const items = m.items;
    // the focus stays with its song, also when that moved
    const act = document.activeElement;
    const [, row, part] = pillWrap.contains(act) ? (act.dataset.key || '').split('-') : [];
    const focus = part ? { row: +row, it: pillItems[row], part, from: act.selectionStart, to: act.selectionEnd } : null;
    const top = pillWrap.scrollTop;
    pillItems = items.slice();
    pillWrap.innerHTML = '';
    let dragFrom = null;
    const move = (from, to) => {
      if (from == null || from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return;
      const [it] = items.splice(from, 1);
      items.splice(to, 0, it);
      mpvEnd(); renderPills();
    };
    items.forEach((it, i) => {
      const row = el('div', { class: 'mpv-pill' + (it.error ? ' bad' : ''), title: it.error ? `yt-dlp: ${it.error} — this one will probably not play; remove it with ×` : '' });
      const grip = el('span', { class: 'grip', title: 'Drag to reorder' }, '⠿');
      grip.addEventListener('pointerdown', () => { row.draggable = true; });
      grip.addEventListener('pointerup', () => { row.draggable = false; });
      row.addEventListener('dragstart', (e) => { dragFrom = i; pillDrag = true; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); });
      row.addEventListener('dragend', () => { row.draggable = false; row.classList.remove('dragging'); pillDrag = false; if (pillsStale) renderPills(); });
      row.addEventListener('dragover', (e) => { if (dragFrom == null) return; e.preventDefault(); row.classList.add('over'); });
      row.addEventListener('dragleave', () => row.classList.remove('over'));
      row.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); const from = dragFrom; dragFrom = null; pillDrag = false; move(from, i); });
      const titleIn = el('input', { type: 'text', placeholder: 'Title', title: 'Title', 'data-key': `pill-${i}-title` });
      titleIn.value = it.title || '';
      titleIn.addEventListener('input', () => { it.title = titleIn.value; });
      const artistIn = el('input', { type: 'text', placeholder: 'Artist', title: 'Artist', 'data-key': `pill-${i}-artist` });
      artistIn.value = it.artist || '';
      artistIn.addEventListener('input', () => { it.artist = artistIn.value; });
      const len = el('span', { class: 'len', title: it.duration ? 'Length from yt-dlp (the card adds the load allowance)' : 'Length unknown' }, it.duration ? fmtSeek(it.duration) : it.error ? '⚠' : (it.lookedUp ? '?' : '…'));
      const btn = (key, label, tip, fn, disabled) => { const b = el('button', { class: 'btn small ghost', type: 'button', title: tip, 'aria-label': tip, 'data-key': `pill-${i}-${key}` }, label); b.disabled = !!disabled; b.onclick = fn; return b; };
      row.append(grip, el('span', { class: 'num' }, String(i + 1)), titleIn, artistIn, len,
        btn('up', '↑', 'Move up', () => move(i, i - 1), i === 0),
        btn('down', '↓', 'Move down', () => move(i, i + 1), i === items.length - 1),
        btn('del', '×', 'Remove from the playlist', () => { items.splice(i, 1); mpvEnd(); renderPills(); }));
      pillWrap.append(row);
    });
    pillWrap.scrollTop = top;
    if (focus) {
      const at = items.includes(focus.it) ? items.indexOf(focus.it) : Math.min(focus.row, items.length - 1);
      const get = (k) => pillWrap.querySelector(`[data-key="pill-${at}-${k}"]`);
      let to = get(focus.part);
      if (to?.disabled) to = get(focus.part === 'up' ? 'down' : 'up');   // reached the end of the list
      if (!to || to.disabled) to = items.length ? get('del') : fetchBtn;
      to.focus({ preventScroll: true });
      if (focus.from != null) to.setSelectionRange(focus.from, focus.to);
      if (at !== focus.row) to.scrollIntoView({ block: 'nearest' });
    }
    refreshDigests();
    const unknown = items.filter((it) => !it.duration).length;
    const broken = items.filter((it) => it.error).length;
    pillSummary.className = 'hint' + (items.length ? '' : ' bad');
    pillSummary.textContent = items.length
      ? `${items.length} song${items.length === 1 ? '' : 's'} → ${items.length} cards back to back, ${fmtSeek(playlistLength(items, m))} in all (each card = song + ${loadPadMs(m) / 1000} s load allowance).${unknown ? ` ${unknown} without a known length use ${fmtSeek(mpvCardLength(null, { loadPadSec: 0 }))}.` : ''}${broken ? ` ⚠ ${broken} could not be read by yt-dlp (offline / unavailable) — hover it, and remove it with ×.` : ''}`
      : 'No songs left. Fetch the playlist again, or turn playlist mode off.';
  }

  // --- on-screen graphics: bug, programme title / subtitle, ads label
  function overlaySection() {
    const v = c.video;
    v.overlay = normalizeOverlay(v.overlay);
    const o = v.overlay;
    const names = layers.map((l) => l.sourceName);
    const sourceSelect = (label, key) => {
      const sel = el('select');
      sel.append(el('option', { value: '' }, '— none —'));
      for (const n of names) sel.append(el('option', { value: n }, n));
      if (o[key] && !names.includes(o[key])) sel.append(el('option', { value: o[key] }, `${o[key]} (not in scene)`));
      sel.value = o[key] || '';
      sel.addEventListener('change', () => { o[key] = sel.value; showPreview(); });
      return labelled({ key, label }, sel);
    };
    const tpl = (label, key, placeholder) => fieldInput({ key, label, type: 'text', placeholder, wide: true }, o[key], (val) => { o[key] = val; showPreview(); });
    const preview = el('p', { class: 'hint wide' });
    const showPreview = () => {
      const dur = end - c.start;
      if (!v.folder || !(dur > 0)) { preview.textContent = ''; return; }
      const draft = { ...c, video: { ...v, overlay: { ...o, enabled: true } }, duration: dur };
      const plan = planVideo(draft, 0, files);
      const prog = plan.segments.find((s) => s.role === 'program');
      const ad = plan.segments.find((s) => s.role === 'ad');
      const lines = [];
      if (prog) {
        const st = overlayAt(draft, plan, prog.start);
        const shown = (name) => (st[name]?.text ? `"${st[name].text}"` : '(empty template — stays hidden)');
        lines.push(`Programme → title: ${shown(o.titleSource)}, subtitle: ${shown(o.subtitleSource)}.`);
      }
      if (ad) lines.push(`Commercials → ads label: "${overlayAt(draft, plan, ad.start)[o.adsLabelSource]?.text ?? ''}".`);
      const missing = [o.bugSource, o.titleSource, o.subtitleSource, o.adsLabelSource].filter((n) => n && !names.includes(n));
      if (missing.length) lines.push(`Not in the scene: ${missing.join(', ')} (add them in OBS and press Sync).`);
      preview.className = 'hint wide' + (missing.length ? ' bad' : '');
      preview.textContent = lines.join(' ');
    };
    const fields = el('div', { class: 'grid' + (o.enabled ? '' : ' hidden') },
      sourceSelect('Bug source (shown during the programme)', 'bugSource'),
      (() => {
        // the bug image: any image from the media folders, or a full path typed in
        const listId = `bugfiles-${Math.random().toString(36).slice(2)}`;
        const list = el('datalist', { id: listId });
        for (const f of files.filter((x) => x.type === 'image').sort((a, b) => String(a.relative || a.name).localeCompare(String(b.relative || b.name), undefined, { numeric: true }))) {
          list.append(el('option', { value: f.path }, f.relative || f.name));
        }
        const inp = el('input', { type: 'text', list: listId, placeholder: 'Pick a png from the media folders, or type a full path' });
        inp.value = o.bugFile || '';
        inp.addEventListener('input', () => { o.bugFile = inp.value.trim().replace(/^"|"$/g, ''); });
        return labelled({ key: 'bugFile', label: 'Bug image (empty = keep the image set in OBS)', wide: true }, inp, inp, list);
      })(),
      sourceSelect('Programme title text source', 'titleSource'),
      sourceSelect('Programme subtitle text source', 'subtitleSource'),
      sourceSelect('Ads label text source', 'adsLabelSource'),
      tpl('Title template', 'titleTemplate', '{title}'),
      tpl('Subtitle template', 'subtitleTemplate', '{episode} · {episode_title} · {year}'),
      fieldInput({ key: 'titleFont', label: 'Title font (empty = keep OBS font)', type: 'text', placeholder: 'Tw Cen MT Std SemiBold' }, o.titleFont, (val) => { o.titleFont = val.trim(); }),
      fieldInput({ key: 'titleSize', label: 'Title size', type: 'number', min: 1 }, o.titleSize, (val) => { if (val > 0) o.titleSize = Math.round(val); }),
      fieldInput({ key: 'subtitleFont', label: 'Subtitle font (empty = keep OBS font)', type: 'text', placeholder: 'Tw Cen MT Std SemiBold' }, o.subtitleFont, (val) => { o.subtitleFont = val.trim(); }),
      fieldInput({ key: 'subtitleSize', label: 'Subtitle size', type: 'number', min: 1 }, o.subtitleSize, (val) => { if (val > 0) o.subtitleSize = Math.round(val); }),
      fieldInput({ key: 'titleHoldSec', label: 'Show titles for (seconds, 0 = always)', type: 'number', min: 0 }, o.titleHoldSec, (val) => { o.titleHoldSec = Math.max(0, Number(val) || 0); }),
      tpl('Ads label template', 'adsLabelTemplate', '{title} will be right back · {remaining}'),
      el('p', { class: 'hint wide' }, 'Placeholders: {title} {show} {episode} {season} {ep} {episode_title} {year} {name} {folder} {part}. Ads label also: {ad_name} {ad_number} {ad_count} {remaining} (time left in the break). Separators next to empty values are dropped, so one template works for shows and movies.'),
      preview);
    showPreview();
    previews.push(showPreview);
    return section('overlay', 'On-screen graphics', o.enabled,
      fieldInput({ key: 'enabled', label: 'Show a bug and programme titles (not over commercials or bumpers), and the ads label during commercials', type: 'checkbox' }, o.enabled, (val) => { o.enabled = val; fields.classList.toggle('hidden', !val); }),
      fields);
  }

  // Show what is wrong on the field itself: its section open, the field focused.
  function fail(message, sec, key, control = controlsOf(findField(sec, key))[0]) {
    errorEl.textContent = message;
    if (!control) return;
    const d = control.closest('[data-sec]');
    d.open = true;
    openState.set(d.dataset.sec, true);
    if (control.tagName !== 'BUTTON') { control.setAttribute('aria-invalid', 'true'); control.setAttribute('aria-describedby', 'modal-error'); }
    control.focus();
    control.scrollIntoView({ block: 'nearest' });
  }

  function submit() {
    if (closed) return;
    errorEl.textContent = '';
    body.querySelectorAll('[aria-invalid]').forEach((i) => i.removeAttribute('aria-invalid'));
    // fields of a switched-off filter, Transform or graphics block are not used
    for (const input of body.querySelectorAll('input')) {
      const problem = input.closest('.hidden') ? '' : problemOf(input);
      if (problem) { fail(problem, null, null, input); return; }
    }
    if (!isTemplate && !layers.find((l) => l.id === c.layerId)) { fail('Pick a layer.', 'instance', 'layer'); return; }
    if (c.kind === 'browser' && !/^\w+:\/\//.test(c.browser.url || '')) { fail('Enter a full URL (https://…).', 'browser', 'url'); return; }
    if (c.kind === 'text' && !(c.text.text || '').trim()) { fail('Enter the text to show.', 'text', 'text'); return; }
    if (c.kind === 'countdown' && !Number.isFinite(parseCountdown(c.countdown.from))) { fail('Count down from must look like HH:MM:SS, MM:SS or SS.', 'countdown', 'from'); return; }
    if (c.kind === 'mpv' && !(c.mpv.url || '').trim()) { fail('Enter a URL or file path to play.', 'mpv', 'url'); return; }
    if (c.kind === 'mpv' && isPlaylistMode() && !c.mpv.items.length) { fail('The playlist has no songs left. Fetch it again or turn playlist mode off.', 'mpv', 'fetch'); return; }
    if (c.kind === 'video' && !c.video.folder) { fail('Choose the folder to play videos from.', 'video', 'folder'); return; }
    if (c.kind === 'video' && c.video.commercials !== 'none' && !c.video.adsFolder) { fail('Choose the commercials folder (or set Commercials to None).', 'video', 'adsFolder'); return; }
    if (c.media?.mode === 'sequence') {
      const r = c.repeat;
      if (r.type === 'none' || (r.count != null && r.count < 2)) { fail('Sequencing needs at least two occurrences — set a repeat rule.', 'repeat', r.type === 'none' ? 'rtype' : 'count'); return; }
    }
    if (c.kind === 'mpv' && !c.name) c.name = c.mpv.title || c.mpv.url;
    if (c.kind === 'video') {
      c.video = normalizeVideo(c.video);
      if (!c.name) c.name = lastPart(c.video.folder);
    }
    c.duration = end - c.start;
    c.repeat = normalizeRepeat(c.repeat);
    if (c.settings) c.settings.filters = (c.settings.filters || []).filter((f) => f.enabled);
    // playlist mode: hand over one card per song instead of the playlist card
    const cards = c.kind === 'mpv' && isPlaylistMode() ? expandMpvPlaylist({ ...c, mpv: { ...c.mpv, items: c.mpv.items.map(({ lookedUp, error, ...it }) => it) } }, newId) : null;
    closeModal();
    opts.onSubmit?.(c, cards ? { cards } : undefined);
  }

  render();
  clean = stateOf();
  document.body.append(modal);
  current = close;
  document.addEventListener('keydown', onKey, true);
  modal.querySelector('input, select')?.focus();
  return modal;
}
