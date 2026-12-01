// Countdown instances: parse the "count from" time and format what is left.
// Shared by the browser (modal, timeline labels) and the server (playout).

// "1:05:00" → hh:mm:ss, "05:00" → mm:ss, "45" → ss.
export function formatOf(str) {
  const colons = (String(str || '').match(/:/g) || []).length;
  return colons >= 2 ? 'hms' : colons === 1 ? 'ms' : 's';
}

// Milliseconds in "HH:MM:SS", "MM:SS" or "SS" (fields may exceed 59, e.g.
// "90:00" or "300"). NaN when it does not parse or is not above zero.
export function parseCountdown(str) {
  const s = String(str ?? '').trim();
  if (!/^\d+(:\d+){0,2}$/.test(s)) return NaN;
  let total = 0;
  for (const p of s.split(':')) total = total * 60 + Number(p);
  return total > 0 ? total * 1000 : NaN;
}

const pad2 = (n) => String(n).padStart(2, '0');

// Text for `ms` remaining. Rounds up, so a 05:00 countdown shows 05:00 for
// its first second and reaches 00:00 exactly when the time is up.
export function formatCountdown(ms, format = 'ms') {
  const total = Math.max(0, Math.ceil(ms / 1000));
  if (format === 's') return String(total);
  if (format === 'hms') return `${pad2(Math.floor(total / 3600))}:${pad2(Math.floor((total % 3600) / 60))}:${pad2(total % 60)}`;
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

// The format a countdown is shown in: its own setting, or the shape of the
// time it was given ("auto").
export function displayFormat(cd = {}) {
  return cd.format && cd.format !== 'auto' ? cd.format : formatOf(cd.from);
}

// Text of a countdown instance at time `now`, for an occurrence that started
// at `occStart`. `offset` is the instance's seek (e.g. the right half of a
// razor split), which counts as time already elapsed.
export function countdownText(cd = {}, occStart, now, offset = 0) {
  const from = parseCountdown(cd.from);
  const left = (Number.isFinite(from) ? from : 0) - (now - occStart) - (offset || 0);
  return formatCountdown(left, displayFormat(cd));
}
