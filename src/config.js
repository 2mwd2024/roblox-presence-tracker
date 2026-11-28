import { readAccount, DEFAULT_USER_ID } from './account.js';

const account = readAccount();
const userId = account.userId || DEFAULT_USER_ID;

// Central configuration. Everything the tracker needs to know lives here.
export const CONFIG = {
  brand: 's33n',

  // The Roblox account being watched (config/account.json, change it with
  // `node src/index.js set-account <id or profile link>` or the Actions button).
  userId,
  profileUrl: account.profileUrl,
  accountSetAt: account.setAt,

  // Reports and day boundaries are expressed in this timezone. The city is
  // deliberately never named, so a shared report does not place anyone.
  timezone: 'Europe/Brussels',

  // Sampling interval of the scheduled workflow, in minutes.
  sampleIntervalMinutes: 10,

  // Raw sample history is kept this many days (committed to the `data` branch).
  retainDays: 400,

  // A sample is considered to describe the state of the account only for this
  // long after it was taken. A longer silence means "no data", not "offline".
  maxCarryMinutes: 25,

  // How many rolling 24h reports to keep in reports/.
  keepRollingReports: 30,

  // A profile snapshot taken within this many hours after midnight is treated
  // as the closing snapshot of the day before (the daily report's end state).
  boundaryHours: 3,

  paths: {
    // One file per account, so switching accounts never mixes their history.
    samples: `data/presence-${userId}.jsonl`,
    profile: `data/profile-${userId}.jsonl`,
    reports: 'reports',
    // Everything produced by the current run, uploaded as one artifact.
    current: 'reports/current',
    summary: 'data/latest-summary.json',
  },
};

// Brand used on every page of every report.
export const BRAND = {
  name: 's33n',
  tagline: 'presence intelligence',
  // Bright red, the colour of the s33n wordmark.
  accent: '#E01B24',
  accentSoft: '#FDE8E8',
};

export const STATES = {
  offline: { key: 'offline', label: 'Offline', short: 'Offline', color: '#9AA3AE' },
  online: { key: 'online', label: 'Online (app / website)', short: 'Online', color: '#2F80ED' },
  ingame: { key: 'ingame', label: 'In a game', short: 'In game', color: '#27AE60' },
  studio: { key: 'studio', label: 'In Studio', short: 'Studio', color: '#E8710A' },
  unknown: { key: 'unknown', label: 'No data', short: 'No data', color: '#E8ECF1' },
};

export const STATE_ORDER = ['offline', 'online', 'ingame', 'studio'];

// Roblox presence.userPresenceType -> local state key
export const PRESENCE_TYPES = {
  0: 'offline', // Offline
  1: 'online', // Online on the website / app
  2: 'ingame', // In game
  3: 'studio', // In Studio
  4: 'offline', // Invisible -> the account shows up as offline to everyone
};

/** Total milliseconds across every tracked state. */
export function stateTotal(totals) {
  let sum = 0;
  for (const k of STATE_ORDER) sum += totals?.[k] || 0;
  return sum;
}
