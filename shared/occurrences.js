// Repeat rules → concrete occurrences. Shared by the server (playout) and the
// browser (timeline rendering). Pure functions, local time.
//
// clip.repeat = { type: 'none'|'daily'|'weekly'|'monthly'|'yearly',
//                 days: [0..6] (weekly only, 0 = Sunday), until: ms|null, count: n|null }

export const DAY = 24 * 60 * 60 * 1000;
const MAX_OCCURRENCES = 5000;

function addDays(t, n) { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); }
function addMonths(t, n) {
  const d = new Date(t);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return d.getTime();
}
function addYears(t, n) { return addMonths(t, 12 * n); }
function dayDiff(a, b) {
  const da = new Date(a), db = new Date(b);
  const ua = Date.UTC(da.getFullYear(), da.getMonth(), da.getDate());
  const ub = Date.UTC(db.getFullYear(), db.getMonth(), db.getDate());
  return Math.round((ub - ua) / DAY);
}

export function normalizeRepeat(r) {
  if (!r || !r.type || r.type === 'none') return { type: 'none' };
  const out = { type: r.type, until: r.until || null, count: r.count || null };
  if (r.type === 'weekly') out.days = Array.isArray(r.days) && r.days.length ? [...new Set(r.days)].sort() : null;
  return out;
}

export function isRepeating(clip) {
  return !!clip.repeat && clip.repeat.type && clip.repeat.type !== 'none';
}

// Generator of [startMs, index] for a clip, from the first occurrence onward,
// skipping quickly to occurrences that can still overlap `from`. A `from`
// before the first occurrence (-Infinity included) starts at the first one.
function* starts(clip, from) {
  const r = normalizeRepeat(clip.repeat);
  const base = clip.start;
  if (r.type === 'none') { yield [base, 0]; return; }
  const limit = r.count ?? Infinity;
  const until = r.until ?? Infinity;
  const earliest = from - clip.duration;
  const skipDays = () => (earliest <= base ? 0 : Math.max(0, dayDiff(base, earliest)));

  if (r.type === 'daily') {
    let n = skipDays();
    for (; n < limit; n++) {
      const s = addDays(base, n);
      if (s > until) return;
      yield [s, n];
    }
    return;
  }
  if (r.type === 'weekly') {
    const days = r.days || [new Date(base).getDay()];
    // walk day by day from the base; the index counts matching weekdays
    let d = skipDays();
    // index of first matching day at offset d
    const weeks = Math.floor(d / 7);
    let n = weeks * days.length;
    for (let k = weeks * 7; k < d; k++) if (days.includes(new Date(addDays(base, k)).getDay())) n++;
    for (let guard = 0; guard < MAX_OCCURRENCES * 7; guard++, d++) {
      const s = addDays(base, d);
      if (s > until) return;
      if (!days.includes(new Date(s).getDay())) continue;
      if (n >= limit) return;
      yield [s, n];
      n++;
    }
    return;
  }
  const step = r.type === 'monthly' ? addMonths : addYears;
  for (let n = 0; n < limit && n < MAX_OCCURRENCES; n++) {
    const s = step(base, n);
    if (s > until) return;
    if (s + clip.duration <= earliest) continue;
    yield [s, n];
  }
}

// All occurrences of `clip` that overlap [from, to).
export function occurrencesBetween(clip, from, to) {
  const out = [];
  for (const [s, index] of starts(clip, from)) {
    if (s >= to) break;
    if (s + clip.duration > from) out.push({ clip, start: s, end: s + clip.duration, index });
    if (out.length >= MAX_OCCURRENCES) break;
  }
  return out;
}

// The occurrence of `clip` active at `now`, or null.
export function occurrenceAt(clip, now) {
  const list = occurrencesBetween(clip, now, now + 1);
  return list.length ? list[list.length - 1] : null;
}

// True when the series is entirely in the past relative to `cutoff`.
export function seriesEndedBefore(clip, cutoff) {
  const r = normalizeRepeat(clip.repeat);
  if (r.type === 'none') return clip.start + clip.duration < cutoff;
  if (r.until != null) return r.until + clip.duration < cutoff;
  if (r.count != null) {
    if (clip.start + clip.duration >= cutoff) return false;
    // ended unless some occurrence still reaches the cutoff (the walk starts
    // near it, so a long series costs no more than a short one)
    for (const [s] of starts(clip, cutoff)) if (s + clip.duration >= cutoff) return false;
    return true;
  }
  return false;
}

// Count of occurrences in the series (Infinity when open-ended).
export function occurrenceCount(clip) {
  const r = normalizeRepeat(clip.repeat);
  if (r.type === 'none') return 1;
  if (r.count != null) return r.count;
  if (r.until == null) return Infinity;
  // the index of the last occurrence tells the count: for daily / weekly only
  // the last days before `until` need walking (a week always holds one)
  const from = r.type === 'daily' || r.type === 'weekly' ? r.until - 8 * DAY : -Infinity;
  let n = 0;
  for (const [, index] of starts(clip, from)) n = index + 1;
  return n;
}
