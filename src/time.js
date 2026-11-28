import { CONFIG } from './config.js';

const fmtCache = new Map();

function formatter(timeZone = CONFIG.timezone) {
  if (!fmtCache.has(timeZone)) {
    fmtCache.set(
      timeZone,
      new Intl.DateTimeFormat('en-CA', {
        timeZone,
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    );
  }
  return fmtCache.get(timeZone);
}

const pad = (n) => String(n).padStart(2, '0');

/** Local (Europe/Brussels) calendar parts of an instant. */
export function localParts(ms, timeZone = CONFIG.timezone) {
  const parts = formatter(timeZone).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((p) => p.type === t)?.value);
  let hour = get('hour');
  // Intl can report hour 24 for midnight in some ICU builds.
  if (hour === 24) hour = 0;
  return { year: get('year'), month: get('month'), day: get('day'), hour, minute: get('minute') };
}

/** "YYYY-MM-DD" of the local calendar day of an instant (internal key, sortable). */
export function localDayKey(ms, timeZone = CONFIG.timezone) {
  const p = localParts(ms, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** 0 = Monday ... 6 = Sunday, for a local day key. */
export function weekdayIndex(dayKey) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const js = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday
  return (js + 6) % 7;
}

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Belgian display format: 28/11/2026 16:51 (24 hour clock, dd/mm/yyyy). */
export function formatLocal(ms, timeZone = CONFIG.timezone) {
  const p = localParts(ms, timeZone);
  return `${pad(p.day)}/${pad(p.month)}/${p.year} ${pad(p.hour)}:${pad(p.minute)}`;
}

export function formatLocalTime(ms, timeZone = CONFIG.timezone) {
  const p = localParts(ms, timeZone);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** "28/11/2026" from an internal YYYY-MM-DD day key. */
export function formatDayKey(dayKey) {
  const [y, m, d] = dayKey.split('-');
  return `${d}/${m}/${y}`;
}

/** "28-11-2026", used in file names. */
export function fileDayKey(dayKey) {
  const [y, m, d] = dayKey.split('-');
  return `${d}-${m}-${y}`;
}

/** Accepts 28/11/2026, 28-11-2026 or 2026-11-28 and returns the internal day key. */
export function parseDayInput(input) {
  const s = String(input).trim();
  let y, m, d;
  let mix = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (mix) {
    d = Number(mix[1]);
    m = Number(mix[2]);
    y = Number(mix[3]);
  } else {
    mix = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!mix) return null;
    y = Number(mix[1]);
    m = Number(mix[2]);
    d = Number(mix[3]);
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** "28/11/2026 16:51" parsed back into a UTC instant, when needed. */
export function shiftDayKey(dayKey, deltaDays) {
  const [y, m, d] = dayKey.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d) + deltaDays * 86400000;
  const dt = new Date(t);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** UTC instant of the start of a local calendar day. */
export function startOfLocalDay(dayKey, timeZone = CONFIG.timezone) {
  const [y, m, d] = dayKey.split('-').map(Number);
  let guess = Date.UTC(y, m - 1, d, 0, 0, 0);
  for (let i = 0; i < 3; i++) {
    const p = localParts(guess, timeZone);
    const diff = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Date.UTC(y, m - 1, d, 0, 0);
    if (diff === 0) break;
    guess -= diff;
  }
  return guess;
}

export function dayRange(dayKey, timeZone = CONFIG.timezone) {
  const from = startOfLocalDay(dayKey, timeZone);
  const to = startOfLocalDay(shiftDayKey(dayKey, 1), timeZone);
  return { from, to };
}

export function fmtDuration(ms) {
  const mins = Math.round(ms / 60000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${pad(m)}m`;
}

export function fmtHours(ms, digits = 2) {
  return (ms / 3600000).toFixed(digits);
}
