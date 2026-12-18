// Media + Templates sidebar. Media is a folder tree (folders first, A→Z);
// templates are listed A→Z. Cards drag onto the timeline; double-click or
// the fx button opens the instance modal.
import { api } from './api.js';
import { confirmDialog } from './dialog.js';
import { typeIconSvg } from './type-icons.js';
import { naturalCompare } from '/shared/media-order.js';

const $ = (sel) => document.querySelector(sel);
// Default length of a card for anything that has no length of its own
// (images, browser, text, show/hide). Video and audio use their real length.
export const DEFAULT_INSTANCE_MS = 5 * 60_000;
const durationCache = new Map();

export function fmtClock(ms) {
  if (ms == null) return '…';
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

// Length of a video/audio file in ms, or null when nobody can read it.
// Order: length the server already read → ask the server to read it now →
// the browser's own decoder (works for formats Chrome can play).
export function probeDuration(file) {
  if (file.type === 'image') return Promise.resolve(DEFAULT_INSTANCE_MS);
  if (file.duration != null) return Promise.resolve(file.duration);
  if (durationCache.has(file.path)) return durationCache.get(file.path);
  const p = api.mediaDuration(file.path)
    .then((r) => (r.duration != null ? r.duration : browserProbe(file)))
    .catch(() => browserProbe(file));
  durationCache.set(file.path, p);
  return p;
}

function browserProbe(file) {
  return new Promise((resolve) => {
    const el = document.createElement(file.type === 'audio' ? 'audio' : 'video');
    el.preload = 'metadata';
    let done = false;
    const finish = (ms) => { if (done) return; done = true; el.removeAttribute('src'); el.load(); resolve(ms); };
    el.onloadedmetadata = () => finish(Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration * 1000) : null);
    el.onerror = () => finish(null);
    setTimeout(() => finish(null), 8000);
    el.src = api.mediaUrl(file.path);
  });
}

const basename = (p) => String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop();
// Join with the separator the root already uses ("\" on Windows, "/" on macOS / Linux).
const joinPath = (root, parts) => {
  const sep = /^[a-z]:|\\/i.test(root) ? '\\' : '/';
  return root.replace(/[\\/]+$/, '') + (parts.length ? sep + parts.join(sep) : '');
};

function buildTree(roots, files) {
  const tree = roots.map((root) => ({ name: basename(root), path: root, folders: new Map(), files: [], root: true }));
  const byRoot = new Map(tree.map((n) => [n.path, n]));
  for (const f of files) {
    const rootNode = byRoot.get(f.root);
    if (!rootNode) continue;
    const parts = f.relative.split(/[\\/]/);
    let node = rootNode;
    const walked = [];
    for (const part of parts.slice(0, -1)) {
      walked.push(part);
      if (!node.folders.has(part)) node.folders.set(part, { name: part, path: joinPath(f.root, walked), folders: new Map(), files: [] });
      node = node.folders.get(part);
    }
    node.files.push(f);
  }
  return tree;
}
function countFiles(node) { let n = node.files.length; for (const c of node.folders.values()) n += countFiles(c); return n; }

export function initSidebar(h = {}) {
  const sidebar = $('#sidebar');
  const mediaList = $('#media-list');
  const templateList = $('#template-list');
  const search = $('#media-search');
  const templateSearch = $('#template-search');
  let media = [];
  let folders = [];
  let templates = [];
  const expanded = new Set();

  for (const tab of document.querySelectorAll('.tab')) {
    tab.onclick = () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
      $('#tab-media').classList.toggle('hidden', tab.dataset.tab !== 'media');
      $('#tab-templates').classList.toggle('hidden', tab.dataset.tab !== 'templates');
    };
  }

  function setDrag(card, payload) {
    card.draggable = true;
    card.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/x-timeline', JSON.stringify(payload));
      e.dataTransfer.effectAllowed = 'copy';
    });
  }
  const fxButton = (title, name, onClick) => iconButton('fx', title, `Add ${name} with settings`, 'fx', onClick);
  const iconButton = (text, title, label, cls, onClick) => {
    const b = document.createElement('button');
    b.className = cls; b.textContent = text; b.title = title;
    b.setAttribute('aria-label', label);
    b.onclick = (e) => { e.stopPropagation(); onClick(); };
    return b;
  };

  // text only: the search words come from the user, names from the disk
  const emptyNote = (text) => {
    const d = document.createElement('div');
    d.className = 'empty'; d.textContent = text;
    return d;
  };

  // ---------- media tree ----------
  function renderMedia() {
    const q = search.value.trim().toLowerCase();
    mediaList.innerHTML = '';
    if (!media.length) { mediaList.append(emptyNote('No media found. Add a folder in Settings, or rescan.')); return; }
    if (q) {
      const items = media.filter((m) => m.name.toLowerCase().includes(q) || m.relative.toLowerCase().includes(q)).sort((a, b) => naturalCompare(a.name, b.name));
      if (!items.length) { mediaList.append(emptyNote(`Nothing matches “${search.value.trim()}”.`)); return; }
      for (const f of items) mediaList.append(fileRow(f, 0, true));
      return;
    }
    const tree = buildTree(folders, media);
    for (const node of tree) { if (!expanded.has(node.path) && !expanded.has('__init_' + node.path)) { expanded.add(node.path); expanded.add('__init_' + node.path); } renderNode(node, 0); }
  }

  function renderNode(node, depth) {
    const open = expanded.has(node.path);
    const row = document.createElement('div');
    row.className = 'card folder' + (open ? ' open' : '');
    row.style.paddingLeft = `${10 + depth * 14}px`;
    row.title = node.path;
    row.innerHTML = `<span class="caret">${open ? '▾' : '▸'}</span><span class="badge folder">dir</span><span class="name"></span><span class="meta"></span>`;
    row.querySelector('.name').textContent = node.name;
    row.querySelector('.meta').textContent = `${countFiles(node)}`;
    row.append(fxButton('Add this folder as a sequence / random instance', node.name, () => h.onOpenFolder?.({ path: node.path, name: node.name })));
    row.onclick = () => { if (open) expanded.delete(node.path); else expanded.add(node.path); renderMedia(); };
    row.ondblclick = (e) => { e.preventDefault(); h.onOpenFolder?.({ path: node.path, name: node.name }); };
    setDrag(row, { kind: 'folder', folder: { path: node.path, name: node.name } });
    mediaList.append(row);
    if (!open) return;
    const subs = [...node.folders.values()].sort((a, b) => naturalCompare(a.name, b.name));
    for (const sub of subs) renderNode(sub, depth + 1);
    for (const f of [...node.files].sort((a, b) => naturalCompare(a.name, b.name))) mediaList.append(fileRow(f, depth + 1));
  }

  function fileRow(file, depth, showPath = false) {
    const card = document.createElement('div');
    card.className = 'card';
    card.style.paddingLeft = `${10 + depth * 14}px`;
    card.title = file.path;
    card.innerHTML = `<span class="badge ${file.type}">${file.type}</span><span class="name"></span><span class="meta"></span>`;
    card.querySelector('.name').textContent = showPath ? file.relative : file.name;
    const meta = card.querySelector('.meta');
    meta.textContent = file.type === 'image' ? fmtClock(DEFAULT_INSTANCE_MS) : (file.duration != null ? fmtClock(file.duration) : '…');
    if (file.type !== 'image' && file.duration == null) probeDuration(file).then((ms) => { meta.textContent = ms == null ? '?' : fmtClock(ms); meta.title = ms == null ? 'Length could not be read' : ''; });
    card.append(fxButton('Add with settings…', file.name, () => h.onOpenFile?.(file)));
    card.ondblclick = () => h.onOpenFile?.(file);
    setDrag(card, { kind: 'media', file });
    return card;
  }

  // ---------- templates ----------
  function renderTemplates() {
    templateList.innerHTML = '';
    if (!templates.length) {
      templateList.innerHTML = '<div class="empty">No templates yet.<br>Select clips and press “From selection”, or press “Create template”.</div>';
      return;
    }
    // Filter by name (case-insensitive, every word must match somewhere in the name).
    const words = templateSearch.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const shown = templates.filter((t) => {
      const name = String(t.name || '').toLowerCase();
      return words.every((w) => name.includes(w));
    });
    if (!shown.length) {
      templateList.append(emptyNote(`Nothing matches “${templateSearch.value.trim()}”.`));
      return;
    }
    for (const t of [...shown].sort((a, b) => naturalCompare(a.name, b.name))) {
      const card = document.createElement('div');
      card.className = 'card';
      card.innerHTML = `<span class="badge template">tpl</span><span class="name"></span><span class="meta"></span>`;
      card.querySelector('.name').textContent = t.name;
      card.querySelector('.meta').textContent = `${t.clips.length} · ${fmtClock(t.span)}`;
      card.append(
        fxButton('Add with schedule…', t.name, () => h.onOpenTemplate?.(t)),
        iconButton('✎', 'Edit template', `Edit template ${t.name}`, 'edit', () => h.onEditTemplate?.(t)),
        iconButton('×', 'Delete template', `Delete template ${t.name}`, 'del', () => deleteTemplate(t)),
      );
      card.ondblclick = () => h.onOpenTemplate?.(t);
      setDrag(card, { kind: 'template', template: t });
      templateList.append(card);
    }
  }

  async function deleteTemplate(t) {
    if (!await confirmDialog({ title: `Delete template “${t.name}”?`, body: 'Cards already on the timeline stay.', confirm: 'Delete template', cancel: 'Keep' })) return;
    templates = templates.filter((x) => x.id !== t.id);
    renderTemplates();
    try { await api.putTemplates(templates); } catch (e) {
      // still on the server: show it again
      if (!templates.some((x) => x.id === t.id)) templates = [...templates, t];
      renderTemplates();
      h.onToast?.(`Could not delete template “${t.name}”: ${e.message}`, true);
    }
  }

  // ---------- open / closed ----------
  // Beside the timeline on a wide window; over it, and closed to begin with,
  // on a narrow one (same width as the media query in app.css).
  const toggleBtn = $('#btn-sidebar');
  const narrow = matchMedia('(max-width: 899px)');
  let dockedClosed = false;
  function setCollapsed(closed) {
    sidebar.classList.toggle('collapsed', closed);
    sidebar.inert = closed;   // off screen, so not reachable by Tab either
    toggleBtn.setAttribute('aria-expanded', String(!closed));
    if (!narrow.matches) dockedClosed = closed;
  }
  narrow.addEventListener('change', () => setCollapsed(narrow.matches || dockedClosed));
  setCollapsed(narrow.matches);

  search.oninput = renderMedia;
  templateSearch.oninput = renderTemplates;
  $('#btn-media-refresh').onclick = () => load(true).catch((e) => h.onToast?.(`Rescan failed: ${e.message}`, true));
  toggleBtn.onclick = () => setCollapsed(!sidebar.classList.contains('collapsed'));
  $('#btn-template-new').onclick = () => h.onCreateTemplate?.();
  $('#btn-template-from-selection').onclick = () => h.onTemplateFromSelection?.();

  for (const s of document.querySelectorAll('.swatch[data-icon]')) s.innerHTML = typeIconSvg(s.dataset.icon);
  const videoBtn = $('#btn-video-instance');
  setDrag(videoBtn, { kind: 'video' });
  videoBtn.onclick = () => h.onOpenVideo?.();
  const browserBtn = $('#btn-browser-instance');
  setDrag(browserBtn, { kind: 'browser' });
  browserBtn.onclick = () => h.onOpenBrowser?.();
  const textBtn = $('#btn-text-instance');
  setDrag(textBtn, { kind: 'text' });
  textBtn.onclick = () => h.onOpenText?.();
  const countdownBtn = $('#btn-countdown-instance');
  setDrag(countdownBtn, { kind: 'countdown' });
  countdownBtn.onclick = () => h.onOpenCountdown?.();
  const showBtn = $('#btn-show-source');
  setDrag(showBtn, { kind: 'show' });
  showBtn.onclick = () => h.onOpenShow?.();
  const mpvBtn = $('#btn-mpv-instance');
  setDrag(mpvBtn, { kind: 'mpv' });
  mpvBtn.onclick = () => h.onOpenMpv?.();

  async function load(refresh = false) {
    const [m, t] = await Promise.all([api.media(refresh), api.getTemplates()]);
    media = m.media;
    folders = m.folders || [];
    templates = t.templates;
    renderMedia();
    renderTemplates();
  }

  return {
    load,
    media: () => media,
    templates: () => templates,
    setTemplates(list) { templates = list; renderTemplates(); },
    // Rejects when the server did not take it; the list is then unchanged.
    async upsertTemplate(t) {
      const next = templates.some((x) => x.id === t.id) ? templates.map((x) => (x.id === t.id ? t : x)) : [...templates, t];
      await api.putTemplates(next);
      templates = next;
      renderTemplates();
      document.querySelector('.tab[data-tab="templates"]').click();
      setCollapsed(false);
    },
    refreshMedia: () => load(true),
  };
}
