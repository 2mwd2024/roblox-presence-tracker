import { CONFIG, PRESENCE_TYPES } from './config.js';

const PRESENCE_URL = 'https://presence.roblox.com/v1/presence/users';
const CSRF_URL = 'https://auth.roblox.com/v2/logout';
const USERS_URL = 'https://users.roblox.com/v1/users';
const FRIENDS_URL = 'https://friends.roblox.com/v1/users';
const GAMES_URL = 'https://games.roblox.com/v1/games';
const PLACE_URL = 'https://apis.roblox.com/universes/v1/places';

/** What a place is called when Roblox will not say which place it is. */
export const UNKNOWN_PLACE = 'Unknown place';

// Roblox accepts a batch, but keeps it modest so a big friend list cannot
// trip a 400 on the way through.
const BATCH = 50;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function baseHeaders(cookie) {
  const h = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': UA,
    Origin: 'https://www.roblox.com',
    Referer: 'https://www.roblox.com/',
  };
  if (cookie) {
    h.Cookie = cookie.startsWith('.ROBLOSECURITY=')
      ? cookie
      : `.ROBLOSECURITY=${cookie}`;
  }
  return h;
}

async function readCsrfToken(cookie) {
  try {
    const res = await fetch(CSRF_URL, {
      method: 'POST',
      headers: baseHeaders(cookie),
      body: '{}',
    });
    const token = res.headers.get('x-csrf-token');
    if (token) return token;
  } catch {
    /* fall through */
  }
  return null;
}

/** One presence POST for a list of user ids, with the CSRF retry. */
async function presenceRequest(userIds, cookie = '') {
  let csrf = null;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const headers = baseHeaders(cookie.trim());
      if (csrf) headers['x-csrf-token'] = csrf;

      const res = await fetch(PRESENCE_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ userIds }),
      });

      if (res.status === 403) {
        // Roblox asks for a CSRF token on cookie-authenticated POSTs.
        const token = res.headers.get('x-csrf-token') || (await readCsrfToken(cookie.trim()));
        if (token && !csrf) {
          csrf = token;
          continue;
        }
        return { ok: false, error: 'HTTP 403 (roblox rejected the request / cookie)' };
      }

      if (res.status === 429) {
        await sleep(2000 * attempt);
        continue;
      }

      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };

      const json = await res.json();
      return { ok: true, presences: json.userPresences || [] };
    } catch (err) {
      if (attempt === 3) return { ok: false, error: String(err.message || err) };
      await sleep(1500 * attempt);
    }
  }

  return { ok: false, error: 'unreachable' };
}

/** Roblox presence object -> the shape this tracker uses. */
function mapPresence(p) {
  const state = PRESENCE_TYPES[p.userPresenceType] ?? 'unknown';
  return {
    state,
    raw: p.userPresenceType ?? null,
    location: state === 'ingame' ? p.lastLocation || UNKNOWN_PLACE : null,
    placeId: p.placeId ?? null,
    universeId: p.universeId ?? null,
    gameId: p.gameId ?? null,
    lastOnline: p.lastOnline ?? null,
  };
}

/**
 * Reads the live presence of the tracked account.
 * Returns { state, raw, location, placeId, universeId, gameId, lastOnline, error }
 */
export async function fetchPresence({
  cookie = process.env.ROBLOSECURITY_COOKIE || '',
  userId = CONFIG.userId,
} = {}) {
  const res = await presenceRequest([userId], cookie);
  if (!res.ok) return { state: 'unknown', error: res.error };
  const p = res.presences[0];
  if (!p) return { state: 'unknown', error: 'empty userPresences' };

  const mapped = mapPresence(p);
  if (mapped.state === 'ingame' && mapped.location === UNKNOWN_PLACE) {
    const name = await resolvePlaceName(mapped, cookie).catch(() => null);
    if (name) mapped.location = name;
  }
  return mapped;
}

/**
 * Presence (and therefore the current game) for many users at once, used for
 * the friends list. Roblox decides what each user shares: a friend with game
 * activity visible shows the place, somebody who hides it shows nothing, and
 * user ids that are not friends still answer when that person allows it.
 *
 * Returns Map<string userId, presence>. A failing batch is skipped, never fatal.
 */
export async function fetchPresenceBatch(
  userIds = [],
  { cookie = process.env.ROBLOSECURITY_COOKIE || '' } = {}
) {
  const ids = [...new Set(userIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0))];
  const out = new Map();

  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const res = await presenceRequest(chunk, cookie);
    if (res.ok) {
      for (const p of res.presences) out.set(String(p.userId), mapPresence(p));
    }
    if (i + BATCH < ids.length) await sleep(400);
  }

  return out;
}

/** Universe (game) names for a list of universe ids, public endpoint. */
export async function fetchUniverseNames(universeIds = [], cookie = '') {
  const ids = [...new Set(universeIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const res = await getJson(`${GAMES_URL}?universeIds=${chunk.join(',')}`, cookie);
    if (res.ok && Array.isArray(res.body?.data)) {
      for (const g of res.body.data) out.set(String(g.id), g.name || null);
    }
    if (i + 100 < ids.length) await sleep(300);
  }
  return out;
}

/** placeId -> universeId, for presence payloads that only carry a place. */
export async function placeIdToUniverseId(placeId, cookie = '') {
  if (!placeId) return null;
  const res = await getJson(`${PLACE_URL}/${placeId}/universe`, cookie);
  return res.ok ? res.body?.universeId ?? null : null;
}

/** Best effort: the name of the game behind a presence payload. */
export async function resolvePlaceName({ universeId, placeId } = {}, cookie = '') {
  let uid = universeId;
  if (!uid && placeId) uid = await placeIdToUniverseId(placeId, cookie).catch(() => null);
  if (!uid) return null;
  const names = await fetchUniverseNames([uid], cookie).catch(() => new Map());
  return names.get(String(uid)) || null;
}

/**
 * Names and display names for a list of user ids in one public POST.
 * Roblox hands out ids without names in some friend payloads, so this is the
 * reliable way to label people.
 */
export async function fetchUsersByIds(userIds = [], cookie = process.env.ROBLOSECURITY_COOKIE || '') {
  const ids = [...new Set(userIds.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0))];
  const out = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    try {
      const post = await fetch(USERS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': UA,
        },
        body: JSON.stringify({ userIds: chunk, excludeBannedUsers: false }),
      });
      if (post.ok) {
        const json = await post.json();
        for (const u of json.data || []) {
          out.set(String(u.id), { name: u.name || null, displayName: u.displayName || null });
        }
      }
    } catch {
      /* a name is cosmetic, never fail the capture over it */
    }
    if (i + 100 < ids.length) await sleep(300);
  }
  return out;
}

async function getJson(url, cookie = '') {
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': UA,
        ...(cookie ? { Cookie: cookie.startsWith('.ROBLOSECURITY=') ? cookie : `.ROBLOSECURITY=${cookie}` } : {}),
      },
    });
    if (!res.ok) return { ok: false, status: res.status, body: null };
    return { ok: true, status: res.status, body: await res.json() };
  } catch (err) {
    return { ok: false, status: 0, body: null, error: String(err.message || err) };
  }
}

/**
 * Public profile info: display name, username, bio and avatar.
 * Never throws; a missing field is simply null.
 */
export async function fetchProfile(userId = CONFIG.userId, cookie = process.env.ROBLOSECURITY_COOKIE || '') {
  const user = (await getJson(`${USERS_URL}/${userId}`, cookie)).body || {};
  const avatar = await getJson(
    `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=150x150&format=Png&isCircular=true`,
    cookie
  );
  let avatarUrl = null;
  try {
    avatarUrl = avatar?.body?.data?.[0]?.imageUrl || null;
  } catch {
    avatarUrl = null;
  }

  return {
    userId,
    username: user.name || `user-${userId}`,
    displayName: user.displayName || user.name || `user-${userId}`,
    description: typeof user.description === 'string' ? user.description : '',
    created: user.created || null,
    avatarUrl,
  };
}

/**
 * Friend count plus the full friend list, with the profile link of each friend.
 * A private or blocked friend list returns { hidden: true } instead of failing.
 */
export async function fetchFriends(userId = CONFIG.userId, cookie = process.env.ROBLOSECURITY_COOKIE || '') {
  let count = null;
  let list = null;
  let hidden = false;
  let error = null;

  const friends = await getJson(`${FRIENDS_URL}/${userId}/friends`, cookie);
  if (friends.ok) {
    const arr = Array.isArray(friends.body?.data) ? friends.body.data : [];
    list = arr.map((f) => ({
      i: f.id,
      n: f.name || `user-${f.id}`,
      d: f.displayName || f.name || `user-${f.id}`,
      u: `https://www.roblox.com/users/${f.id}/profile`,
    }));
  } else if (friends.status === 401 || friends.status === 403) {
    hidden = true;
  } else {
    error = friends.error || `HTTP ${friends.status}`;
  }

  const counted = await getJson(`${FRIENDS_URL}/${userId}/friends/count`, cookie);
  if (counted.ok && typeof counted.body?.count === 'number') count = counted.body.count;
  if (count == null && list) count = list.length;

  return { count, list, hidden: hidden && !list, error };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
