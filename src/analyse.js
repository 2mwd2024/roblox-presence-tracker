import { CONFIG, STATE_ORDER } from './config.js';
import { localDayKey, WEEKDAYS, weekdayIndex } from './time.js';

const STEP_MS = 5 * 60 * 1000; // bucketing granularity for per-day / per-hour totals

/**
 * Turns raw samples into time intervals. A sample describes the account from
 * its own timestamp until the next sample (capped at maxCarryMinutes), so a
 * missing run of the workflow becomes a gap instead of fake "offline" time.
 */
export function buildIntervals(samples, from, to, { maxCarryMinutes = CONFIG.maxCarryMinutes } = {}) {
  const maxCarry = maxCarryMinutes * 60000;
  const points = samples
    .filter((s) => s && s.t && s.state && s.state !== 'unknown')
    .map((s) => ({ t: Date.parse(s.t), state: s.state, location: s.location || null }))
    .filter((p) => !Number.isNaN(p.t))
    .sort((a, b) => a.t - b.t);

  const out = [];
  for (let i = 0; i < points.length; i++) {
    const cur = points[i];
    const next = points[i + 1];
    const nominal = CONFIG.sampleIntervalMinutes * 60000;
    const end = Math.min(
      next ? Math.min(next.t, cur.t + maxCarry) : cur.t + nominal,
      cur.t + maxCarry
    );
    const start = Math.max(cur.t, from);
    const stop = Math.min(end, to);
    if (stop > start) out.push({ start, end: stop, state: cur.state, location: cur.location });
  }
  return out;
}

/** Merges intervals of the same state (and same place) into sessions. */
export function buildSessions(intervals, { mergeGapMs = 90000 } = {}) {
  const sessions = [];
  for (const iv of intervals) {
    const last = sessions[sessions.length - 1];
    const sameKind =
      last && last.state === iv.state && (iv.state !== 'ingame' || last.location === iv.location);
    if (last && sameKind && iv.start - last.end <= mergeGapMs) {
      last.end = iv.end;
      last.duration += iv.end - iv.start;
    } else {
      sessions.push({
        state: iv.state,
        location: iv.location,
        start: iv.start,
        end: iv.end,
        duration: iv.end - iv.start,
      });
    }
  }
  return sessions;
}

/** Walks intervals in fixed steps, splitting at step boundaries. */
function forEachStep(intervals, cb, step = STEP_MS) {
  for (const iv of intervals) {
    let t = Math.floor(iv.start / step) * step;
    while (t < iv.end) {
      const stepEnd = Math.min(t + step, iv.end);
      const overlap = Math.min(stepEnd, iv.end) - Math.max(t, iv.start);
      if (overlap > 0) cb(Math.max(t, iv.start), overlap, iv);
      t += step;
    }
  }
}

function emptyStateMap() {
  const m = {};
  for (const s of STATE_ORDER) m[s] = 0;
  return m;
}

/**
 * Aggregated view used by the report renderer.
 */
export function analyse(samples, from, to, { maxCarryMinutes } = {}) {
  const intervals = buildIntervals(samples, from, to, maxCarryMinutes ? { maxCarryMinutes } : {});
  const sessions = buildSessions(intervals);

  const totals = emptyStateMap();
  const perDay = new Map(); // dayKey -> { totals, sessions, games: {name: ms} }
  const perHour = Array.from({ length: 7 }, () => emptyStateMap()); // weekday -> state hours
  const perHourDay = new Map(); // dayKey|hour -> stateMap
  const games = new Map(); // place name -> { ms, sessions }
  const hourOfDayState = Array.from({ length: 24 }, () => emptyStateMap());

  let tracked = 0;
  forEachStep(intervals, (start, dur, iv) => {
    tracked += dur;
    totals[iv.state] += dur;
    const dayKey = localDayKey(start + dur / 2);
    const wd = weekdayIndex(dayKey);
    const day = perDay.get(dayKey) || { totals: emptyStateMap(), sessions: 0, games: new Map() };
    day.totals[iv.state] += dur;
    perDay.set(dayKey, day);

    perHour[wd][iv.state] += dur;

    const lp = localHour(start + dur / 2);
    hourOfDayState[lp.hour][iv.state] += dur;
    const key = `${dayKey}|${lp.hour}`;
    const cell = perHourDay.get(key) || emptyStateMap();
    cell[iv.state] += dur;
    perHourDay.set(key, cell);

    if (iv.state === 'ingame' && iv.location) {
      const g = games.get(iv.location) || { ms: 0, sessions: 0 };
      g.ms += dur;
      games.set(iv.location, g);
      const dg = day.games.get(iv.location) || 0;
      day.games.set(iv.location, dg + dur);
    }
  });

  for (const s of sessions) {
    const dayKey = localDayKey(s.start);
    const day = perDay.get(dayKey);
    if (day) day.sessions += 1;
    if (s.state === 'ingame' && s.location && games.has(s.location)) games.get(s.location).sessions += 1;
  }

  const dayKeys = [...perDay.keys()].sort();
  const dayList = dayKeys.map((k) => ({
    dayKey: k,
    weekday: WEEKDAYS[weekdayIndex(k)],
    totals: perDay.get(k).totals,
    sessions: perDay.get(k).sessions,
    games: [...perDay.get(k).games.entries()]
      .map(([name, ms]) => ({ name, ms }))
      .sort((a, b) => b.ms - a.ms),
  }));

  const ingameSessions = sessions
    .filter((s) => s.state === 'ingame')
    .sort((a, b) => b.duration - a.duration);

  const longest = sessions.slice().sort((a, b) => b.duration - a.duration)[0] || null;
  const longestIngame = ingameSessions[0] || null;

  const active = sessions.filter((s) => s.state !== 'offline');
  const activeMs = active.reduce((acc, s) => acc + s.duration, 0);

  const windowMs = to - from;
  const coverage = windowMs > 0 ? tracked / windowMs : 0;

  const firstSampleTs = intervals.length ? intervals[0].start : null;
  const lastSampleTs = intervals.length ? intervals[intervals.length - 1].end : null;

  return {
    from,
    to,
    windowMs,
    trackedMs: tracked,
    coverage,
    totals,
    sessions,
    sessionCount: sessions.length,
    ingameSessionCount: ingameSessions.length,
    activeMs,
    longestSession: longest,
    longestIngameSession: longestIngame,
    days: dayList,
    weekdayHours: perHour,
    hourOfDay: hourOfDayState,
    perHourDay,
    games: [...games.entries()]
      .map(([name, v]) => ({ name, ms: v.ms, sessions: v.sessions }))
      .sort((a, b) => b.ms - a.ms),
    intervals,
    firstSampleTs,
    lastSampleTs,
  };
}

const hourFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: CONFIG.timezone,
  hour12: false,
  hour: '2-digit',
});

function localHour(ms) {
  let h = Number(hourFmt.format(new Date(ms)));
  if (h === 24) h = 0;
  return { hour: h };
}
