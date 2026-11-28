#!/usr/bin/env node
/**
 * Easy button for the report / account switch.
 *
 *   node tools/trigger.mjs                                   -> 24h report
 *   node tools/trigger.mjs daily                             -> rebuild daily report
 *   node tools/trigger.mjs sample                            -> take one sample
 *   node tools/trigger.mjs switch 10217466533                -> track another account
 *   node tools/trigger.mjs switch https://www.roblox.com/users/10217466533/profile
 *
 * If a GitHub token is available (GITHUB_TOKEN / GH_TOKEN) it fires the
 * workflow directly through the API. Otherwise it just opens the Actions page
 * where the same fields live.
 */
import { execFileSync, execSync } from 'node:child_process';

function repoFromGit() {
  let url = '';
  try {
    url = execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }).trim();
  } catch {
    url = '';
  }
  const m = url.match(/github\.com[:/]([^/]+)\/([^/.]+)(?:\.git)?/i);
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') execSync(`start "" "${url}"`, { shell: 'cmd.exe' });
    else if (process.platform === 'darwin') execSync(`open "${url}"`);
    else execSync(`xdg-open "${url}"`);
  } catch {
    console.log('Open this URL:', url);
  }
}

/** Accepts 10217466533 or any Roblox profile link. */
function accountId(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  if (/^\d{3,20}$/.test(s)) return s;
  const m = s.match(/(?:users|profiles)\/(\d{3,20})/i) || s.match(/\b(\d{6,20})\b/);
  return m ? m[1] : '';
}

const info = repoFromGit();
if (!info) {
  console.error('No GitHub remote found. Run this from inside the repo.');
  process.exit(1);
}

const { owner, repo } = info;
const cmd = (process.argv[2] || 'report24h').toLowerCase();
const account = cmd === 'switch' ? accountId(process.argv[3]) : '';

if (cmd === 'switch' && !account) {
  console.error('Give a Roblox user id or profile link, for example:');
  console.error('  node tools/trigger.mjs switch 10217466533');
  console.error('  node tools/trigger.mjs switch https://www.roblox.com/users/10217466533/profile');
  process.exit(1);
}

const mode = ['report24h', 'daily', 'sample', 'switch'].includes(cmd) ? cmd : 'sample';
const page = `https://github.com/${owner}/${repo}/actions/workflows/presence.yml`;
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

if (!token) {
  console.log('No GITHUB_TOKEN set, opening the Actions page -> click "Run workflow".');
  if (account) {
    console.log(`Pick mode "switch" and put this in the account field: ${account}`);
  }
  console.log(page);
  openBrowser(page);
  process.exit(0);
}

const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/actions/workflows/presence.yml/dispatches`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'roblox-presence-tracker',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    ref: process.env.GITHUB_REF_NAME || 'main',
    inputs: { mode, account, day: '' },
  }),
});

if (res.status === 204) {
  if (account) console.log(`Switching the tracker to account ${account} - it takes effect within one loop cycle.`);
  console.log(`Triggered "${mode}". The PDF appears in the repo and in the action artifacts within a minute.`);
  console.log(page);
} else {
  console.error(`Dispatch failed: HTTP ${res.status} ${await res.text()}`);
  console.log(`Falling back to the Actions page: ${page}`);
  process.exit(1);
}
