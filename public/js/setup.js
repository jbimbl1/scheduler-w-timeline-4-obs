// Setup (first run) and Settings (later) share this one form.
import { api } from './api.js';

const $ = (sel) => document.querySelector(sel);

// What a failed OBS connection means, in words. The raw error belongs in a
// title next to it, as "Details: …".
export function obsProblem(error, { host, port } = {}) {
  const e = String(error || '');
  if (/authenticat|password/i.test(e)) return 'OBS rejected the password. Check it in Settings.';
  if (/timed? ?out|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN/i.test(e)) return `No reply from ${host}:${port}. Check the address and firewall.`;
  return `OBS is not answering at ${host}:${port}.`;
}

export function initSetup({ beforeSave, onSaved, onCancel }) {
  const view = $('#view-setup');
  const form = $('#setup-form');
  const folderList = $('#folder-list');
  const folderInput = $('#folder-input');
  const sceneSelect = $('#scene-select');
  const testResult = $('#test-result');
  const errorEl = $('#setup-error');
  let folders = [];
  let mode = 'setup';

  // ---------- music captions ----------
  const captionLayersEl = $('#caption-layers');
  const captionTry = $('#caption-try');
  const captionPreview = $('#caption-preview');
  const captionMore = $('#caption-more');
  let captionLayerIds = new Set();

  function captionField(name) { return form.elements[name]; }

  async function renderCaptionLayers() {
    captionLayersEl.innerHTML = '';
    let layers = [];
    try { layers = (await api.getSchedule()).schedule.layers || []; } catch { /* no schedule yet */ }
    if (!layers.length) {
      captionLayersEl.innerHTML = '<span class="empty-note">Music layers: sync the scene first, then pick the layers here.</span>';
      return;
    }
    for (const l of layers) {
      const label = document.createElement('label');
      label.className = 'check';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = captionLayerIds.has(l.id);
      cb.onchange = () => { if (cb.checked) captionLayerIds.add(l.id); else captionLayerIds.delete(l.id); };
      label.append(cb, document.createTextNode(l.sourceName));
      captionLayersEl.appendChild(label);
    }
  }

  function fillCaptions(c = {}) {
    captionField('captionsEnabled').checked = !!c.enabled;
    captionMore.open = !!c.enabled;
    captionLayerIds = new Set(c.layerIds || []);
    captionField('captionTitleSource').value = c.titleSource || '';
    captionField('captionSubtitleSource').value = c.subtitleSource || '';
    captionField('captionImageSource').value = c.imageSource || '';
    captionField('captionBugsFolder').value = c.bugsFolder || '';
    captionField('captionNowImage').value = c.nowImage || '';
    captionField('captionNextImage').value = c.nextImage || '';
    captionField('captionStartDelay').value = c.startDelaySec ?? 5;
    captionField('captionEndOffset').value = c.endOffsetSec ?? 30;
    captionField('captionHold').value = c.holdSec ?? 8;
    captionField('captionGap').value = c.gapSec ?? 3;
    captionField('captionTitleIndent').value = (c.titlePrefix ?? '    ').length;
    captionField('captionPatterns').value = (c.cleanupPatterns || []).join('\n');
    captionPreview.textContent = '';
  }

  function collectCaptions() {
    return {
      enabled: captionField('captionsEnabled').checked,
      layerIds: [...captionLayerIds],
      titleSource: captionField('captionTitleSource').value,
      subtitleSource: captionField('captionSubtitleSource').value,
      imageSource: captionField('captionImageSource').value,
      bugsFolder: captionField('captionBugsFolder').value,
      nowImage: captionField('captionNowImage').value,
      nextImage: captionField('captionNextImage').value,
      startDelaySec: captionField('captionStartDelay').value,
      endOffsetSec: captionField('captionEndOffset').value,
      holdSec: captionField('captionHold').value,
      gapSec: captionField('captionGap').value,
      titleIndent: captionField('captionTitleIndent').value,
      cleanupPatterns: captionField('captionPatterns').value,
    };
  }

  let previewTimer = null;
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      const title = captionTry.value.trim();
      if (!title) { captionPreview.textContent = ''; return; }
      try {
        const r = await api.captionsPreview(title, captionField('captionPatterns').value);
        const indent = ' '.repeat(Number(captionField('captionTitleIndent').value) || 0);
        captionPreview.innerHTML = '';
        captionPreview.append('music_title: ', strong(indent + (r.title || '')), ' · music_subtitle: ', strong(r.artist || '(empty)'));
      } catch (err) {
        captionPreview.textContent = err.message;
      }
    }, 250);
  }
  const strong = (t) => { const s = document.createElement('strong'); s.textContent = t; return s; };
  captionTry.addEventListener('input', schedulePreview);
  captionField('captionPatterns').addEventListener('input', schedulePreview);
  captionField('captionTitleIndent').addEventListener('input', schedulePreview);

  captionField('captionsEnabled').addEventListener('change', (e) => { if (e.target.checked) captionMore.open = true; });
  // the browser cannot point at a field with a bad value inside closed details
  form.addEventListener('invalid', (e) => { const d = e.target.closest('details'); if (d) d.open = true; }, true);

  function creds() {
    const fd = new FormData(form);
    return { host: fd.get('host') || '127.0.0.1', port: Number(fd.get('port') || 4455), password: fd.get('password') || '' };
  }

  async function renderFolders() {
    folderList.innerHTML = '';
    for (const f of folders) {
      const li = document.createElement('li');
      const span = document.createElement('span');
      const bdi = document.createElement('bdi');
      bdi.dir = 'ltr';
      bdi.textContent = f;
      span.append(bdi);
      span.title = f;
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.title = 'Remove folder';
      del.setAttribute('aria-label', `Remove folder ${f}`);
      del.onclick = () => { folders = folders.filter((x) => x !== f); renderFolders(); };
      li.append(span, del);
      folderList.appendChild(li);
      api.checkFolder(f).then((r) => { if (!r.exists) { li.classList.add('missing'); li.title = 'Folder not found'; } }).catch(() => {});
    }
  }

  function addFolder() {
    const v = folderInput.value.trim().replace(/^"|"$/g, '');
    if (!v) return;
    if (!folders.includes(v)) folders.push(v);
    folderInput.value = '';
    renderFolders();
  }

  async function loadScenes(selected) {
    testResult.textContent = 'Connecting…';
    testResult.className = 'hint';
    testResult.title = '';
    const to = creds();
    const r = await api.testObs(to);
    if (r.ok) {
      testResult.textContent = `Connected · ${r.scenes.length} scene${r.scenes.length === 1 ? '' : 's'}`;
      testResult.className = 'hint ok';
      const current = selected ?? sceneSelect.value;
      sceneSelect.innerHTML = '<option value="">Choose a scene…</option>';
      for (const s of r.scenes) {
        const opt = document.createElement('option');
        opt.value = s; opt.textContent = s;
        if (s === current) opt.selected = true;
        sceneSelect.appendChild(opt);
      }
    } else {
      testResult.textContent = obsProblem(r.error, to);
      testResult.title = r.error ? `Details: ${r.error}` : '';
      testResult.className = 'hint bad';
    }
    return r.ok;
  }

  const testFailed = (e) => { testResult.textContent = e.message; testResult.className = 'hint bad'; };
  $('#btn-test').onclick = () => loadScenes().catch(testFailed);
  $('#btn-reload-scenes').onclick = () => loadScenes().catch(testFailed);
  $('#btn-add-folder').onclick = addFolder;
  folderInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addFolder(); } });
  $('#btn-cancel-setup').onclick = () => onCancel?.();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.textContent = '';
    if (!sceneSelect.value) { errorEl.textContent = 'Pick an OBS scene (test the connection first to load the list).'; return; }
    if (!folders.length) { errorEl.textContent = 'Add at least one media folder.'; return; }
    // with OBS out of reach the server only answers once its attempt timed out
    const btn = $('#btn-save-setup');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      await beforeSave?.();
      const r = await api.saveConfig({ obs: creds(), scene: sceneSelect.value, mediaFolders: folders, captions: collectCaptions() });
      await onSaved?.(r.config, r.status);
    } catch (err) {
      errorEl.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });

  return {
    show(config, m = 'setup') {
      mode = m;
      $('#setup-title').textContent = m === 'setup' ? 'Setup' : 'Settings';
      $('#setup-sub').textContent = m === 'setup'
        ? 'Connect to OBS Studio, pick the scene to drive, and choose where your media lives.'
        : 'Change the OBS connection, the scene the timeline drives, or your media folders.';
      $('#btn-save-setup').textContent = m === 'setup' ? 'Save & open timeline' : 'Save changes';
      $('#btn-cancel-setup').classList.toggle('hidden', m === 'setup');
      form.host.value = config?.obs?.host || '127.0.0.1';
      form.port.value = config?.obs?.port || 4455;
      form.password.value = config?.obs?.password || '';
      folders = [...(config?.mediaFolders || [])];
      renderFolders();
      fillCaptions(config?.captions || {});
      renderCaptionLayers().catch(() => {});
      sceneSelect.innerHTML = '';
      const opt = document.createElement('option');
      opt.value = config?.scene || '';
      opt.textContent = config?.scene || 'Test the connection to load scenes…';
      sceneSelect.appendChild(opt);
      testResult.textContent = '';
      errorEl.textContent = '';
      view.classList.remove('hidden');
      if (config?.setupComplete) loadScenes(config.scene).catch(testFailed);
    },
    hide() { view.classList.add('hidden'); },
  };
}
