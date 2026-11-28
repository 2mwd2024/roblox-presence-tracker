# Roblox presence tracker

Logs the presence of a Roblox account every 10 minutes and turns that log into a multi-graph PDF report.
Currently tracking [user 4216754362](https://www.roblox.com/users/4216754362/profile) — see
[Switching accounts](#switching-accounts) to change that.

| Colour | State |
| --- | --- |
| gray | offline |
| blue | online, but only in the app / website |
| green | in a game |
| orange | in Studio (a place opened in Roblox Studio, not playing) |
| pale gray | no data (the workflow did not run) |

In the friends list: **green** = added, **red** = unfriended, **grey** = unchanged.

All dates are written the Belgian way — **dd/mm/yyyy** with a **24 hour clock** — and all day boundaries use
`Europe/Brussels` (Roeselare time), DST included.

## What runs

`.github/workflows/presence.yml`

- **One long job keeps the log going.** A loop job samples the account every ~10 minutes for 5h45m (inside
  GitHub's 6 hour job limit), pushes the samples to the **`data`** branch so `main` stays readable, and then
  dispatches the next job before it ends. The 6-hourly cron (`7 */6 * * *`) is only a watchdog for when that
  chain has broken; nothing depends on a cron tick.
- **Right after midnight, Roeselare time**, it captures the **bio, the friend list and what each friend is playing**
  once, then writes
  `reports/(@Imongmama2010) 28-11-2026 report_s33n.pdf` for the day that just ended. That capture happens before
  the export, so the day's PDF carries the profile as it stood at the day boundary. It only builds once per day
  (it checks for the file) and skips days with under 5% coverage, so a delayed or repeated run just fills the gap.
- **The easy button** — double-click `report-24h.cmd`, or Actions → *Run workflow* (mode `report24h`) —
  freshens the bio and friend list on the spot and builds a rolling 24 hour report,
  `reports/(@Imongmama2010) 28-11-2026 14-05 report_s33n.pdf`.
- **A manual run never waits for the loop.** The loop and the single-shot modes run in two separate concurrency
  lanes (`roblox-presence-loop` / `roblox-presence-manual`), so pressing *Run workflow* starts working at once,
  even in the middle of a 5h45m loop. Only loops queue behind loops, and manual runs behind each other.

Every PDF is committed to `reports/` on `main` (a direct, single-file download — no zip needed) and the same run's
PDF plus both CSVs are uploaded as one artifact named exactly like the PDF: `(@Imongmama2010) 28-11-2026 report_s33n`.

## Report naming and ids

- **File / artifact name:** `(@username) dd-mm-yyyy report_s33n` for a daily report, with an extra `HH-MM` for a
  rolling one. The zip and the PDF inside it share the name.
- **Report id:** every report gets a fresh 12 digit id (for example `365597065664`) that is random, not sequential
  and identical on every page footer and on the cover, so a report can be found by searching for it. It is also the
  first line of both CSVs and appears in the Actions run summary.

## Switching accounts

`config/account.json` is the only place the answer lives, so any of these does the whole job — a bare user id and
a profile link both work:

- **From GitHub:** Actions → *Run workflow* → mode **`switch`** → put `4216754362` or
  `https://www.roblox.com/users/4216754362/profile` in the **account** field. The same field works in every other
  mode, so `report24h` plus an account both switches and exports in one press.
- **From this computer:** double-click `switch-account.cmd` (it asks for the id or link).
- **By hand:** change the number in `config/account.json` and commit it.

The switch is committed straight away, and a loop that is already logging picks it up at the start of its next
cycle (~10 minutes) instead of waiting for the job to end. Each account keeps its own history file
(`data/presence-<id>.jsonl` on the `data` branch), so switching back later still has the old data.

Command line equivalent:

```bash
node src/index.js set-account 4216754362
node src/index.js set-account https://www.roblox.com/users/4216754362/profile
```

## One-time setup

1. **Roblox cookie (optional).** The presence API also answers without a session, so the tracker runs as-is.
   For fewer rate limits, add your `.ROBLOSECURITY` cookie as a repo secret named **`ROBLOSECURITY_COOKIE`**
   (Settings → Secrets and variables → Actions). If samples start logging `state=unknown` with a 403/429,
   that secret is the fix.
2. **Actions enabled** on the repo (Actions tab → *I understand my workflows, go ahead and enable them*).
   Scheduled workflows only run on the default branch.
3. Optional: put a personal access token with `actions:write` in `GITHUB_TOKEN` and the `.cmd` buttons start
   the workflow directly instead of opening the Actions page.

## Report contents

`reports/*.pdf`

1. **Summary** — bio and when it was captured, share of time per state, tracked time, coverage, sessions,
   longest session/game, hours per day stacked by state, daily averages.
2. **Friends** — friend count, how many were added and unfriended since the previous day's snapshot, the unfriended
   ones in red, and the full list with name, @username, user id, a clickable profile link, and an *At the snapshot*
   column showing whether that friend was in a game (and which one), online, in Studio or offline.
3. **Presence timeline** — one 24 hour strip per local day (dd/mm/yyyy), minute resolution, plus a histogram of
   how long sessions typically last.
4. **When the account is active** — day × hour grid (colour = dominant state, intensity = consistency),
   time-of-day profile and weekday profile.
5. **Games** — one chapter, two halves. *Your account*: time per place, with a table when there are more than ten.
   *Your friends*: the same presence bar as page 1, then the places your friends were in at the snapshot, ranked by
   how many friends were in each.
6. **Session log** — every session with start, end, state, place and duration.
7. **Day by day** — per-day totals (offline, online, in game, Studio), coverage and top place.

## Data

- `data/presence-<userId>.jsonl` — one JSON object per sample:
  `{"t":"2026-11-28T15:49:26.469Z","u":4216754362,"state":"ingame","raw":2,"location":"Doors"}`.
  Timestamps are stored in UTC so the history survives DST; everything you see is converted to Roeselare time.
  `state` is `offline`, `online`, `ingame`, `studio` or `unknown`. **This lives on the `data` branch.**
- `data/profile-<userId>.jsonl` — one bio + friend-list snapshot per day (plus one per manual report), where each
  friend also carries its presence at capture time (`s`) and the place it was in (`g`, `pid`):
  `{"t":"...","day":"2026-11-29","closes":"2026-11-28","bio":"...","friendCount":187,"friends":[{"i":1,"n":"name","d":"Display","u":"https://www.roblox.com/users/1/profile"}]}`.
  `closes` marks a snapshot taken just after midnight as the end state of the day before. **On the `data` branch.**
- `data/latest-summary.json` — machine readable summary of the last generated report (also on `data`).
- `config/account.json` — the currently tracked account (on `main`).
- `reports/` — PDF + CSV per report (on `main`).
- Samples older than 400 days are pruned, and only the 30 newest rolling reports are kept.

`unknown` means *no data* (workflow gap, blocked request, Roblox hiccup). It is drawn as pale gray and never
counted as offline, so the timeline does not invent time that was never observed.

The `data` branch is synced by `tools/sync-data.sh pull|push`, which the workflow calls around every run.

## Local use

```bash
npm install
node src/index.js sample                          # one sample into data/presence-<id>.jsonl
node src/index.js report --hours 24               # rolling 24h PDF + CSV
node src/index.js report --day 27/11/2026         # a single local day
node src/index.js daily                           # yesterday's daily report (skips if it exists)
node src/index.js set-account <id|profile link>   # switch account
node src/index.js demo                            # synthetic data, just to look at the PDF layout
```

Timezone, retention, colours and the default account live in `src/config.js`; the tracked account itself lives
in `config/account.json`.
