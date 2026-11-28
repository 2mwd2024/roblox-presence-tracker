#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG, STATES } from './config.js';
import { fetchPresence, fetchProfile } from './presence.js';
import { appendSample, readSamples, pruneSamples, ensureDir } from './store.js';
import { analyse } from './analyse.js';
import { renderReport, writeCsv, writeFriendsCsv } from './report.js';
import { newReportId } from './ids.js';
import {
  captureProfile,
  profileFor,
  hasClosingSnapshot,
  pruneSnapshots,
  presenceCounts,
  gameCounts,
} from './profile.js';
import {
  localDayKey,
  dayRange,
  shiftDayKey,
  fmtDuration,
  formatLocal,
  formatLocalTime,
  formatDayKey,
  fileDayKey,
  parseDayInput,
} from './time.js';
import { writeAccount, parseAccount, readAccount, ACCOUNT_FILE } from './account.js';

const REPORTS = CONFIG.paths.reports;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) args[key] = true;
      else {
        args[key] = next;
        i++;
      }
    } else args._.push(a);
  }
  return args;
}

function log(...a) {
  console.log(new Date().toISOString(), ...a);
}

// --------------------------------------------------------------- sampling ---

async function sampleOnce() {
  const p = await fetchPresence();
  const now = new Date();
  const record = { t: now.toISOString(), u: CONFIG.userId, state: p.state, raw: p.raw ?? null };
  if (p.location) record.location = p.location;
  if (p.placeId) record.placeId = p.placeId;
  if (p.error) record.error = p.error;
  appendSample(record);
  log(
    `sample ${CONFIG.userId}: state=${p.state}${p.location ? ` place="${p.location}"` : ''}${
      p.error ? ` error=${p.error}` : ''
    }`
  );
  return record;
}

// ----------------------------------------------------------- account swap ---

function switchAccount(input) {
  const userId = parseAccount(input);
  if (!userId) {
    throw new Error(`Could not read a Roblox user id from "${input}"`);
  }
  writeAccount(userId);
  const previous = CONFIG.userId;
  CONFIG.userId = userId;
  CONFIG.profileUrl = `https://www.roblox.com/users/${userId}/profile`;
  CONFIG.paths.samples = `data/presence-${userId}.jsonl`;
  CONFIG.paths.profile = `data/profile-${userId}.jsonl`;
  log(`account: now tracking ${userId} (was ${previous}) -> ${CONFIG.profileUrl}`);
  return userId;
}

// ---------------------------------------------------------------- reports ---

/** File name of a report: "(@username) 29-11-2026 report_s33n". */
function reportTarget(kind, dayKey, username, whenMs) {
  const stamp =
    kind === 'daily'
      ? fileDayKey(dayKey)
      : `${fileDayKey(dayKey)} ${formatLocalTime(whenMs).replace(':', '-')}`;
  const name = `(@${username}) ${stamp} report_s33n`;
  return {
    name,
    pdf: path.join(REPORTS, `${name}.pdf`),
    csv: path.join(REPORTS, `${name}.csv`),
    friendsCsv: path.join(REPORTS, `${name} friends.csv`),
  };
}

const ROLLING_RE = /^\(@.+\) \d{2}-\d{2}-\d{4} \d{2}-\d{2} report_s33n\.pdf$/;

function hasRolling() {
  return fs.existsSync(REPORTS) && fs.readdirSync(REPORTS).some((f) => ROLLING_RE.test(f));
}

/** Daily report already on disk for that day, whatever the account was called then. */
function existingDaily(dayKey) {
  if (!fs.existsSync(REPORTS)) return null;
  const needle = ` ${fileDayKey(dayKey)} report_s33n.pdf`;
  const hit = fs.readdirSync(REPORTS).find((f) => f.startsWith('(@') && f.endsWith(needle));
  return hit ? path.join(REPORTS, hit) : null;
}

/** This run's files in reports/current, which is what the artifact uploads. */
function writeCurrent(target) {
  const dir = CONFIG.paths.current;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const p of [target.pdf, target.csv, target.friendsCsv]) {
    try {
      fs.copyFileSync(p, path.join(dir, path.basename(p)));
    } catch {
      /* a missing sidecar must not fail the run */
    }
  }
  const envFile = process.env.GITHUB_ENV;
  if (envFile) {
    fs.appendFileSync(
      envFile,
      `REPORT_ARTIFACT_NAME=${target.name}\nREPORT_PDF_PATH=${target.pdf.replace(/\\/g, '/')}\n`,
      'utf8'
    );
  }
}

/** Direct link to the committed file, so the PDF needs no zip. */
function commitUrl(relPath) {
  const repo = process.env.GITHUB_REPOSITORY;
  const ref = process.env.GITHUB_REF_NAME;
  if (!repo || !ref) return null;
  return `https://github.com/${repo}/blob/${ref}/${encodeURI(relPath.replace(/\\/g, '/'))}`;
}

async function buildReport({ from, to, kind, label, profile, friendInfo = null, reportId = null }) {
  const samples = readSamples();
  const analysis = analyse(samples, from, to);

  // Naming: (@username) dd-mm-yyyy [HH-MM] report_s33n - same base as the
  // artifact zip, so both downloads carry the same name.
  const id = reportId || newReportId();
  const dayKey = localDayKey(to - 1);
  const username = profile?.username || String(CONFIG.userId);
  const target = reportTarget(kind, dayKey, username, Date.now());
  const friends = friendInfo || profileFor(dayKey);
  const pdfPath = target.pdf;
  const csvPath = target.csv;
  const friendsCsvPath = target.friendsCsv;

  ensureDir(pdfPath);
  await renderReport(analysis, {
    title:
      kind === 'daily'
        ? `Daily report - ${formatDayKey(dayKey)} (00:00-24:00 ${CONFIG.timezone})`
        : `Rolling 24 hour report - ${label}`,
    subtitle: `Coverage ${(analysis.coverage * 100).toFixed(1)}%`,
    outputPath: pdfPath,
    samples,
    profile,
    friends,
    reportId: id,
    kindLabel: kind,
    documentName: target.name,
  });

  writeCsv(csvPath, analysis.intervals, { reportId: id, kind, label });
  writeFriendsCsv(friendsCsvPath, friends, { reportId: id, kind, label });
  writeCurrent(target);

  const summary = {
    reportId: id,
    generatedAt: new Date().toISOString(),
    kind,
    label,
    userId: CONFIG.userId,
    profileUrl: CONFIG.profileUrl,
    timezone: CONFIG.timezone,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    fromLocal: formatLocal(from),
    toLocal: formatLocal(to),
    coverage: +(analysis.coverage * 100).toFixed(1),
    trackedMinutes: Math.round(analysis.trackedMs / 60000),
    offlineMinutes: Math.round(analysis.totals.offline / 60000),
    onlineMinutes: Math.round(analysis.totals.online / 60000),
    ingameMinutes: Math.round(analysis.totals.ingame / 60000),
    sessions: analysis.sessionCount,
    gameSessions: analysis.ingameSessionCount,
    studioMinutes: Math.round(analysis.totals.studio / 60000),
    games: analysis.games.slice(0, 10).map((g) => ({ name: g.name, minutes: Math.round(g.ms / 60000) })),
    friends: {
      asOf: friends.asOfLocal || null,
      comparedWith: friends.baselineLocal || null,
      count: friends.friendCount ?? null,
      added: friends.added.length,
      removed: friends.removed.length,
      hidden: friends.hidden,
      inGame: friends.counts?.ingame ?? 0,
      online: friends.counts?.online ?? 0,
      games: (friends.games || []).slice(0, 8),
    },
    artifact: target.name,
    pdf: pdfPath.replace(/\\/g, '/'),
    csv: csvPath.replace(/\\/g, '/'),
    friendsCsv: friendsCsvPath.replace(/\\/g, '/'),
  };
  ensureDir(CONFIG.paths.summary);
  fs.writeFileSync(CONFIG.paths.summary, JSON.stringify(summary, null, 2) + '\n', 'utf8');

  if (kind !== 'daily') pruneRolling();

  log(
    `report ${id}: ${pdfPath} (${summary.coverage}% coverage, ${fmtDuration(analysis.trackedMs)} tracked, ${
      friends.friendCount ?? '?'
    } friends)`
  );
  return { pdfPath, csvPath, friendsCsvPath, summary, analysis, target };
}

function pruneRolling() {
  const files = fs
    .readdirSync(REPORTS)
    .filter((f) => ROLLING_RE.test(f))
    .map((f) => ({ f, m: fs.statSync(path.join(REPORTS, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  for (const { f } of files.slice(CONFIG.keepRollingReports)) {
    const base = f.replace(/\.pdf$/, '');
    for (const extra of ['.pdf', '.csv', ' friends.csv']) {
      try {
        fs.unlinkSync(path.join(REPORTS, base + extra));
      } catch {
        /* ignore */
      }
    }
  }
}

function writeStepSummary(lines) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  try {
    fs.appendFileSync(file, lines.join('\n') + '\n', 'utf8');
  } catch {
    /* ignore */
  }
}

async function reportNow() {
  const to = Date.now();
  const from = to - 24 * 3600 * 1000;

  // Freshen bio + friends right here, so a midday export carries the newest
  // profile instead of yesterday's snapshot.
  const captured = await captureProfile({ force: true }).catch(() => null);
  const profile = captured?.snapshot
    ? {
        userId: CONFIG.userId,
        username: captured.snapshot.username || `user-${CONFIG.userId}`,
        displayName: captured.snapshot.displayName || captured.snapshot.username || `user-${CONFIG.userId}`,
      }
    : await fetchProfile().catch(() => null);

  const res = await buildReport({ from, to, kind: 'rolling', label: 'last 24 hours', profile });
  const link = commitUrl(res.summary.pdf);
  writeStepSummary([
    `### ${CONFIG.brand} · rolling 24 hour report`,
    `${res.summary.fromLocal} -> ${res.summary.toLocal} (${CONFIG.timezone})`,
    '',
    `- report id: **${res.summary.reportId}**`,
    `- account: ${profile ? `${profile.displayName} (@${profile.username})` : CONFIG.profileUrl}`,
    `- coverage: **${res.summary.coverage}%**`,
    `- offline: ${res.summary.offlineMinutes} min · online (app/site): ${res.summary.onlineMinutes} min · in a game: ${res.summary.ingameMinutes} min · in Studio: ${res.summary.studioMinutes} min`,
    `- friends: ${res.summary.friends.count ?? '?'} (+${res.summary.friends.added} / -${res.summary.friends.removed})`,
    `- sessions: ${res.summary.sessions}`,
    '',
    link ? `[Open the PDF](${link})` : `PDF: \`${res.summary.pdf}\``,
    '',
    `Artifact \`${res.summary.artifact}\` holds the PDF and both CSVs.`,
  ]);
  return res;
}

async function dailyFor(dayKey, { force = false } = {}) {
  const existing = existingDaily(dayKey);
  if (!force && existing) {
    log(`daily ${formatDayKey(dayKey)}: already exists (${path.basename(existing)}), skipping`);
    return null;
  }
  const { from, to } = dayRange(dayKey);
  const analysis = analyse(readSamples(), from, to);
  if (analysis.coverage < 0.05) {
    log(`daily ${formatDayKey(dayKey)}: only ${(analysis.coverage * 100).toFixed(1)}% coverage, skipping`);
    return null;
  }

  // The snapshot taken just after midnight closes that day. Take it here, before
  // the export reads the data, if this run is the first one after midnight.
  const today = localDayKey(Date.now());
  if ((dayKey === today || dayKey === shiftDayKey(today, -1)) && !hasClosingSnapshot(dayKey)) {
    await captureProfile({ force: false }).catch(() => null);
  }

  const profile = await fetchProfile().catch(() => null);
  const res = await buildReport({ from, to, kind: 'daily', label: fileDayKey(dayKey), profile });
  const link = commitUrl(res.summary.pdf);
  writeStepSummary([
    `### ${CONFIG.brand} · daily report ${formatDayKey(dayKey)}`,
    `00:00-24:00 ${CONFIG.timezone}`,
    '',
    `- report id: **${res.summary.reportId}**`,
    `- coverage: **${res.summary.coverage}%**`,
    `- offline: ${res.summary.offlineMinutes} min · online: ${res.summary.onlineMinutes} min · in game: ${res.summary.ingameMinutes} min · in Studio: ${res.summary.studioMinutes} min`,
    `- friends: ${res.summary.friends.count ?? '?'} (+${res.summary.friends.added} / -${res.summary.friends.removed})`,
    `- sessions: ${res.summary.sessions} (${res.summary.gameSessions} in game)`,
    '',
    link ? `[Open the PDF](${link})` : `PDF: \`${res.summary.pdf}\``,
    '',
    `Artifact \`${res.summary.artifact}\` holds the PDF and both CSVs.`,
  ]);
  return res;
}

/** Generates yesterday's daily report if it is missing (self-healing after a failed midnight run). */
async function autoDaily() {
  const yesterday = shiftDayKey(localDayKey(Date.now()), -1);
  return dailyFor(yesterday);
}

// -------------------------------------------------------------------- demo --

function demoData(now = Date.now()) {
  const samples = [];
  const start = now - 3 * 86400000;
  let t = start;
  const games = ['Blox Fruits', 'Adopt Me!', 'Doors', 'Arsenal', 'BedWars'];
  let i = 0;
  while (t < now) {
    const hour = new Date(t).getUTCHours();
    const r = Math.random();
    let state = 'offline';
    if (hour >= 13 && hour <= 22) {
      if (r < 0.45) state = 'ingame';
      else if (r < 0.6) state = 'online';
      else if (r < 0.68) state = 'studio';
    } else if (r < 0.06) state = 'online';
    const rec = {
      t: new Date(t).toISOString(),
      u: CONFIG.userId,
      state,
      raw: state === 'ingame' ? 2 : state === 'online' ? 1 : state === 'studio' ? 3 : 0,
    };
    if (state === 'ingame') rec.location = games[Math.floor(i / 25) % games.length];
    samples.push(rec);
    t += 10 * 60 * 1000;
    i++;
  }
  return samples;
}

function demoFriends() {
  const mk = (i) => {
    const id = 200000 + i * 7919;
    return { i: id, n: `demo_friend_${i}`, d: `Demo Friend ${i}`, u: `https://www.roblox.com/users/${id}/profile` };
  };
  const base = Array.from({ length: 120 }, (_, i) => mk(i));
  const added = [mk(900), mk(901), mk(902)];
  const removed = [mk(800), mk(801)];
  const friends = [...added, ...base].map((f) => ({ ...f, s: 'offline' }));

  // A handful in games, so the games chapter has something to draw.
  let cursor = 0;
  for (const [place, n] of [
    ['Blox Fruits', 4],
    ['Adopt Me!', 3],
    ['Doors', 2],
    ['Arsenal', 1],
  ]) {
    for (let k = 0; k < n; k++) {
      friends[cursor].s = 'ingame';
      friends[cursor].g = place;
      friends[cursor].pid = 900000 + cursor;
      cursor += 1;
    }
  }
  friends[cursor].s = 'online';
  friends[cursor + 1].s = 'online';
  friends[cursor + 2].s = 'studio';

  return {
    dayKey: localDayKey(Date.now()),
    asOf: new Date().toISOString(),
    asOfLocal: formatLocal(Date.now()),
    baselineAt: new Date(Date.now() - 86400000).toISOString(),
    baselineLocal: formatLocal(Date.now() - 86400000),
    username: 'demo',
    displayName: 'Demo account',
    // Deliberately full of the symbols a Roblox bio tends to carry, so the
    // demo exercises the font fallback.
    bio: 'demo bio ♡ ୨୧ ꒰꒱ 𓆩𓆪 ✧ ★ — what the tracked account writes on their profile, captured once a day.',
    bioChanged: true,
    previousBio: 'the older bio ♡ text, replaced during the day',
    friendCount: friends.length,
    friends,
    others: [],
    hidden: false,
    comparable: true,
    added,
    removed,
    counts: presenceCounts(friends),
    games: gameCounts(friends),
    otherGames: [],
  };
}

async function demo() {
  const samples = demoData();
  const file = path.join(REPORTS, '_demo-samples.jsonl');
  ensureDir(file);
  fs.writeFileSync(file, samples.map((s) => JSON.stringify(s)).join('\n') + '\n', 'utf8');

  const original = CONFIG.paths.samples;
  CONFIG.paths.samples = file;
  const to = Date.now();
  const res = await buildReport({
    from: to - 24 * 3600 * 1000,
    to,
    kind: 'rolling',
    label: 'demo',
    profile: { username: 'demo', displayName: 'Demo account' },
    friendInfo: demoFriends(),
  });
  CONFIG.paths.samples = original;
  fs.unlinkSync(file);
  console.log('demo pdf:', res.pdfPath);
  return res;
}

// --------------------------------------------------------------------- run --

async function main() {
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  const cmd = args._[0] || 'run';

  if (cmd === 'set-account' || cmd === 'account') {
    const input = args._[1] || args.account || process.env.ACCOUNT;
    if (!input) {
      const current = readAccount();
      console.log(
        JSON.stringify(
          { ...current, file: ACCOUNT_FILE, usage: 'node src/index.js set-account <userid or profile link>' },
          null,
          2
        )
      );
      return;
    }
    switchAccount(String(input));
    console.log(JSON.stringify(readAccount(), null, 2));
    return;
  }

  if (cmd === 'sample') {
    await sampleOnce();
    pruneSamples();
    return;
  }

  if (cmd === 'report') {
    const now = Date.now();
    const dayKey = args.day ? parseDayInput(String(args.day)) : null;
    if (args.day && !dayKey) {
      console.error(`Give the day as dd/mm/yyyy (got "${args.day}")`);
      process.exit(1);
    }
    const range = dayKey ? dayRange(dayKey) : null;
    const from = range ? range.from : now - Number(args.hours || 24) * 3600 * 1000;
    const to = range ? range.to : now;
    const profile = await fetchProfile().catch(() => null);
    const res = await buildReport({
      from,
      to,
      kind: 'rolling',
      label: dayKey ? formatDayKey(dayKey) : `${Number(args.hours || 24)}h`,
      profile,
    });
    console.log(JSON.stringify(res.summary, null, 2));
    return;
  }

  if (cmd === 'daily') {
    const dayKey = args.day
      ? parseDayInput(String(args.day))
      : shiftDayKey(localDayKey(Date.now()), -1);
    if (!dayKey) {
      console.error(`Give the day as dd/mm/yyyy (got "${args.day}")`);
      process.exit(1);
    }
    const res = await dailyFor(dayKey, { force: Boolean(args.force) });
    if (res) console.log(JSON.stringify(res.summary, null, 2));
    return;
  }

  if (cmd === 'demo') {
    await demo();
    return;
  }

  // "run" = what the GitHub Action calls.
  const mode = process.env.MODE || 'auto';
  const accountInput = process.env.ACCOUNT || '';

  // A switch applies here and now: the new account is written to
  // config/account.json, sampled once, and then the requested mode carries on.
  // So "switch + report24h" both changes the account and exports it in one run.
  if (accountInput) {
    switchAccount(accountInput);
    const record = await sampleOnce();
    pruneSamples();
    writeStepSummary([
      `### Tracking switched to ${CONFIG.profileUrl}`,
      '',
      `- new samples go to \`${CONFIG.paths.samples}\``,
      `- first sample: **${record.state}**`,
      `- set at: ${formatLocal(Date.now())} (${CONFIG.timezone})`,
      `- mode in this run: **${mode}**`,
    ]);
    if (mode === 'switch' || mode === 'sample') return;
  }

  if (mode === 'switch') {
    const current = readAccount();
    log(`account: already tracking ${current.userId} -> ${current.profileUrl}`);
    return;
  }

  if (mode === 'report24h') {
    await reportNow();
  } else if (mode === 'daily') {
    const dayKey = process.env.DAY
      ? parseDayInput(process.env.DAY)
      : shiftDayKey(localDayKey(Date.now()), -1);
    await dailyFor(dayKey || shiftDayKey(localDayKey(Date.now()), -1), { force: true });
  } else if (mode === 'sample') {
    await sampleOnce();
    pruneSamples();
  } else {
    if (!accountInput) {
      await sampleOnce();
      pruneSamples();
    }
    pruneSnapshots();
    await autoDaily();
    if (!hasRolling()) {
      await reportNow();
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

export { STATES };
