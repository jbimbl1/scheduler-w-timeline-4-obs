// REST + WebSocket client.
export const clientId = Math.random().toString(36).slice(2);

async function request(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data;
  try { data = await res.json(); } catch { data = {}; }
  if (!res.ok || data.ok === false) throw new Error(data.error || `${method} ${url} failed (${res.status})`);
  return data;
}

export const api = {
  getConfig: () => request('GET', '/api/config'),
  saveConfig: (config) => request('POST', '/api/config', config),
  checkFolder: (p) => request('POST', '/api/fs/check', { path: p }),
  captionsPreview: (title, patterns) => request('POST', '/api/captions/preview', { title, patterns }),
  mpvProbe: (url) => request('POST', '/api/mpv/probe', { url }),
  testObs: (creds) => fetch('/api/obs/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(creds) }).then((r) => r.json()),
  obsStatus: () => request('GET', '/api/obs/status'),
  obsScenes: () => request('GET', '/api/obs/scenes'),
  stream: (action) => request('POST', '/api/obs/stream', { action }),
  media: (refresh = false) => request('GET', `/api/media${refresh ? '?refresh=1' : ''}`),
  mediaUrl: (p) => `/api/media/file?path=${encodeURIComponent(p)}`,
  mediaDuration: (p) => request('GET', `/api/media/duration?path=${encodeURIComponent(p)}`),
  getSchedule: () => request('GET', '/api/schedule'),
  putSchedule: (schedule) => request('PUT', '/api/schedule', { ...schedule, origin: clientId }),
  sync: () => request('POST', '/api/schedule/sync'),
  getTemplates: () => request('GET', '/api/templates'),
  putTemplates: (templates) => request('PUT', '/api/templates', { templates }),
};

// Live updates from the server. Reconnects automatically.
export function connectSocket(onMessage) {
  let ws;
  let timer;
  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      onMessage(msg);
    };
    ws.onclose = () => {
      onMessage({ type: 'socket', connected: false });
      timer = setTimeout(open, 2000);
    };
    ws.onopen = () => onMessage({ type: 'socket', connected: true });
  };
  open();
  return () => { clearTimeout(timer); ws?.close(); };
}
