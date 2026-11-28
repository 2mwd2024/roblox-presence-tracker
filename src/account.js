import fs from 'node:fs';

export const ACCOUNT_FILE = 'config/account.json';
export const DEFAULT_USER_ID = 10217466533;

/** Extracts the user id from "123456789" or any Roblox profile URL. */
export function parseAccount(input) {
  const s = String(input ?? '').trim();
  if (!s) return null;
  if (/^\d{3,20}$/.test(s)) return Number(s);
  const profile = s.match(/(?:^|\/)(?:users|profiles)\/(\d{3,20})/i);
  if (profile) return Number(profile[1]);
  const loose = s.match(/\b(\d{6,20})\b/);
  if (loose) return Number(loose[1]);
  return null;
}

export function readAccount() {
  try {
    const raw = JSON.parse(fs.readFileSync(ACCOUNT_FILE, 'utf8'));
    const userId = Number(raw.userId);
    if (Number.isFinite(userId) && userId > 0) {
      // Derived from the id on purpose: changing the number in
      // config/account.json is then a complete switch, with no stale link left
      // behind.
      return {
        userId,
        profileUrl: `https://www.roblox.com/users/${userId}/profile`,
        setAt: raw.setAt || null,
      };
    }
  } catch {
    /* fall through to the default account */
  }
  return {
    userId: DEFAULT_USER_ID,
    profileUrl: `https://www.roblox.com/users/${DEFAULT_USER_ID}/profile`,
    setAt: null,
  };
}

export function writeAccount(input) {
  const userId = parseAccount(input);
  if (!userId) return null;
  const account = {
    userId,
    profileUrl: `https://www.roblox.com/users/${userId}/profile`,
    setAt: new Date().toISOString(),
  };
  fs.mkdirSync('config', { recursive: true });
  fs.writeFileSync(ACCOUNT_FILE, JSON.stringify(account, null, 2) + '\n', 'utf8');
  return account;
}
