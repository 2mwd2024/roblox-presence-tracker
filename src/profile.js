import fs from 'node:fs';
import { CONFIG } from './config.js';
import {
  fetchProfile,
  fetchFriends,
  fetchPresenceBatch,
  fetchUsersByIds,
  fetchUniverseNames,
  placeIdToUniverseId,
  UNKNOWN_PLACE,
} from './presence.js';
import { appendJsonl, readJsonl, pruneJsonl } from './store.js';
import { localDayKey, localParts, shiftDayKey, formatLocal } from './time.js';

/**
 * Bio + friends are captured once a day (the first run after local midnight) and
 * again right before any manual report, so a midday export still carries the
 * newest profile. Each snapshot is one JSONL line on the data branch:
 *
 *   { t, day, closes, username, displayName, bio, friendCount,
 *     friends: [{ i, n, d, u, s, g, pid, uid }], others: [...] }
 *
 * `s` is the presence state and `g` the place the friend was in at capture
 * time, so the report can show who is playing what. `others` holds ids we know
 * but no longer count as friends, because Roblox still answers for them when
 * that person lets anyone see their game.
 *
 * `closes` marks a snapshot taken just after midnight as the closing state of
 * the day before, which is exactly the end of that day's daily report.
 */

export function readSnapshots(file = CONFIG.paths.profile) {
  return readJsonl(file).filter((s) => s && s.t);
}

function tag(snap, ms) {
  const day = localDayKey(ms);
  const { hour } = localParts(ms);
  snap.day = day;
  snap.closes = hour < CONFIG.boundaryHours ? shiftDayKey(day, -1) : null;
  return snap;
}

function sameProfile(a, b) {
  if (!a || !b) return false;
  const ids = (s) => (s.friends || []).map((f) => String(f.i)).sort().join(',');
  return (a.bio || '') === (b.bio || '') && ids(a) === ids(b);
}

/**
 * Fetches bio, friends and the friends' current games, then stores a snapshot.
 * `force: false` skips the write when nothing changed since the last snapshot.
 */
export async function captureProfile({
  userId = CONFIG.userId,
  file = CONFIG.paths.profile,
  force = true,
} = {}) {
  const profile = await fetchProfile(userId).catch(() => null);
  const friends = await fetchFriends(userId).catch(() => ({
    count: null,
    list: null,
    hidden: true,
    error: 'unreachable',
  }));

  const previous = readSnapshots(file).pop() || null;
  const list = friends?.list || null;
  const currentIds = new Set((list || []).map((f) => String(f.i)));
  const former = (previous?.friends || [])
    .filter((f) => !currentIds.has(String(f.i)))
    .slice(0, 100);

  const allIds = [...(list || []).map((f) => f.i), ...former.map((f) => f.i)];

  // One batched presence call covers friends and former friends; Roblox itself
  // decides whose game is visible. Names come from the bulk users endpoint,
  // because the friends payload often carries ids only.
  const [presence, users] = await Promise.all([
    fetchPresenceBatch(allIds).catch(() => new Map()),
    fetchUsersByIds(allIds).catch(() => new Map()),
  ]);

  // Some presence payloads name the place, others only the id: resolve those.
  const unnamed = [...presence.values()].filter(
    (p) => p.state === 'ingame' && p.location === UNKNOWN_PLACE
  );
  if (unnamed.length) {
    const universeIds = unnamed.map((p) => p.universeId).filter(Boolean);
    for (const p of unnamed) {
      if (!p.universeId && p.placeId) {
        const uid = await placeIdToUniverseId(p.placeId).catch(() => null);
        if (uid) {
          p.universeId = uid;
          universeIds.push(uid);
        }
      }
    }
    const names = await fetchUniverseNames(universeIds).catch(() => new Map());
    for (const p of unnamed) {
      const name = p.universeId ? names.get(String(p.universeId)) : null;
      if (name) p.location = name;
    }
  }

  const decorate = (f) => {
    const p = presence.get(String(f.i));
    const u = users.get(String(f.i));
    const name = u?.name || f.n;
    const out = {
      i: f.i,
      n: name,
      d: u?.displayName || u?.name || f.d || name,
      u: f.u || `https://www.roblox.com/users/${f.i}/profile`,
    };
    if (p) {
      out.s = p.state;
      if (p.location && p.location !== UNKNOWN_PLACE) out.g = p.location;
      if (p.placeId) out.pid = p.placeId;
      if (p.universeId) out.uid = p.universeId;
    }
    return out;
  };

  const nowMs = Date.now();
  const snapshot = {
    t: new Date(nowMs).toISOString(),
    u: userId,
    username: profile?.username || null,
    displayName: profile?.displayName || null,
    bio: profile?.description || '',
    friendCount: friends?.count ?? (list ? list.length : null),
    friends: list ? list.map(decorate) : null,
    others: former.length ? former.map(decorate) : undefined,
    friendsHidden: Boolean(friends?.hidden) || (!list && !friends?.error),
    friendsError: friends?.error || null,
  };
  tag(snapshot, nowMs);

  if (!force) {
    if (previous && previous.day === snapshot.day && sameProfile(previous, snapshot)) {
      return { snapshot: previous, skipped: true };
    }
  }

  appendJsonl(file, snapshot);
  return { snapshot, skipped: false };
}

/**
 * The snapshot that closes a local day: the one taken just after its midnight,
 * or (if that never happened) the newest snapshot taken during the day itself.
 */
export function closingSnapshot(dayKey, file = CONFIG.paths.profile) {
  const snaps = readSnapshots(file);
  const exact = snaps.filter((s) => s.closes === dayKey);
  if (exact.length) return exact[exact.length - 1];
  const sameDay = snaps.filter((s) => s.day === dayKey && !s.closes);
  return sameDay.length ? sameDay[sameDay.length - 1] : null;
}

/** True when a snapshot was taken in the first hours after that day's midnight. */
export function hasClosingSnapshot(dayKey, file = CONFIG.paths.profile) {
  return readSnapshots(file).some((s) => s.closes === dayKey);
}

function keyOf(f) {
  return String(f?.i ?? '');
}

/** Friends added and removed between two snapshots. */
export function diffFriends(before, after) {
  const a = new Map((before?.friends || []).map((f) => [keyOf(f), f]));
  const b = new Map((after?.friends || []).map((f) => [keyOf(f), f]));
  const added = [...b.entries()].filter(([k]) => !a.has(k)).map(([, f]) => f);
  const removed = [...a.entries()].filter(([k]) => !b.has(k)).map(([, f]) => f);
  return { added, removed };
}

/** How many of these people were in each state at capture time. */
export function presenceCounts(list = []) {
  const counts = { ingame: 0, online: 0, studio: 0, offline: 0, unknown: 0 };
  for (const f of list) counts[f.s] = (counts[f.s] || 0) + 1;
  return counts;
}

/** Places these people were in, most crowded first. */
export function gameCounts(list = []) {
  const byPlace = new Map();
  for (const f of list) {
    if (f.s !== 'ingame') continue;
    const place = f.g || 'Unknown place';
    const cur = byPlace.get(place) || { place, players: 0, placeId: f.pid || null };
    cur.players += 1;
    byPlace.set(place, cur);
  }
  return [...byPlace.values()].sort((a, b) => b.players - a.players || a.place.localeCompare(b.place));
}

/**
 * Everything the report needs about the profile for a day: the state at the end
 * of that day, the diff against the end of the day before, and who was playing
 * what at that moment.
 */
export function profileFor(dayKey, file = CONFIG.paths.profile) {
  const today = closingSnapshot(dayKey, file);
  const yesterday = closingSnapshot(shiftDayKey(dayKey, -1), file);
  const snapshot = today || yesterday || null;
  const comparable = Boolean(today && yesterday && today.friends && yesterday.friends);
  const { added, removed } = comparable ? diffFriends(yesterday, today) : { added: [], removed: [] };
  const list = snapshot?.friends || [];

  return {
    dayKey,
    asOf: snapshot?.t || null,
    asOfLocal: snapshot?.t ? formatLocal(Date.parse(snapshot.t)) : null,
    baselineAt: yesterday?.t || null,
    baselineLocal: yesterday?.t ? formatLocal(Date.parse(yesterday.t)) : null,
    username: snapshot?.username || null,
    displayName: snapshot?.displayName || null,
    bio: snapshot?.bio || '',
    bioChanged: Boolean(comparable && (today.bio || '') !== (yesterday.bio || '')),
    previousBio: yesterday?.bio || '',
    friendCount: snapshot?.friendCount ?? (snapshot?.friends ? snapshot.friends.length : null),
    friends: list,
    others: snapshot?.others || [],
    hidden: Boolean(snapshot?.friendsHidden) || Boolean(snapshot && !snapshot.friends),
    comparable,
    added,
    removed,
    counts: presenceCounts(list),
    games: gameCounts(list),
    otherGames: gameCounts(snapshot?.others || []),
  };
}

export function pruneSnapshots(file = CONFIG.paths.profile) {
  if (!fs.existsSync(file)) return { before: 0, after: 0 };
  return pruneJsonl(file);
}
