#!/usr/bin/env bash
# Runs the tracker continuously inside one long job.
#
# GitHub's scheduled workflows are best effort: a */10 cron can be skipped for
# hours without warning, which left the data branch empty. Instead one job loops
# for most of the 6 hour job limit, samples every 10 minutes, pushes the samples
# to the data branch and commits any new report, then the workflow dispatches the
# next job. Only one job has to start for tracking to keep itself alive.
#
#   bash tools/loop.sh 20700          # 5h45m, the production length
#   LOOP_DRY=1 bash tools/loop.sh 20  # local smoke test, nothing is pushed
set -uo pipefail

SECONDS_TO_RUN="${1:-20700}"
INTERVAL="${LOOP_INTERVAL:-570}"
DRY="${LOOP_DRY:-0}"
END=$(( $(date +%s) + SECONDS_TO_RUN ))
CYCLE=0

# Picks up anything committed to main while this loop runs - above all an
# account switch made from the Actions page, which must not wait for the loop to
# end. The next cycle starts a fresh node process, so it reads the new
# config/account.json and logs the new account.
sync_main() {
  [ "$DRY" = "1" ] && return 0
  local ref="${GITHUB_REF_NAME:-main}" before after out
  before=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
  if ! out=$(git pull -q --rebase --autostash origin "$ref" 2>&1); then
    echo "loop: pull failed: $(printf '%s' "$out" | tail -1)"
    # A pull that cannot rebase used to leave the job running yesterday's code
    # for hours without saying so, which is how a fix pushed to main never
    # reached a running loop. Falling back to the fetched tip is enough here:
    # only this loop's own commits could be lost, and those are its reports.
    git rebase --abort >/dev/null 2>&1 || true
    if git fetch -q origin "$ref" >/dev/null 2>&1; then
      git reset -q --hard FETCH_HEAD >/dev/null 2>&1 || true
    else
      echo "loop: could not fetch ${ref}, carrying on with the old code"
      return 0
    fi
  fi
  after=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
  [ "$before" = "$after" ] || echo "loop: code now at ${after}"
  return 0
}

commit_reports() {
  [ "$DRY" = "1" ] && return 0
  git add -A reports config 2>/dev/null || true
  git diff --cached --quiet 2>/dev/null && return 0
  git commit -q -m "reports: $(date -u +%d/%m/%Y\ %H:%M) UTC" || return 0
  local i
  for i in 1 2 3; do
    if git pull -q --rebase --autostash origin main >/dev/null 2>&1 &&
       git push -q origin HEAD:main >/dev/null 2>&1; then
      echo "loop: report pushed"
      return 0
    fi
    sleep 4
  done
  echo "loop: report push failed, will retry next cycle"
  return 0
}

while :; do
  CYCLE=$(( CYCLE + 1 ))
  echo "--- cycle ${CYCLE} $(date -u +%FT%TZ) ---"
  sync_main
  echo "loop: tracking $(grep -m1 'userId' config/account.json 2>/dev/null | grep -o '[0-9]\+' || echo unknown)"
  MODE=auto node src/index.js run || echo "loop: cycle failed, continuing"
  if [ "$DRY" = "1" ]; then
    echo "loop: dry run, skipping data push"
  else
    bash tools/sync-data.sh push || echo "loop: data push failed, continuing"
  fi
  commit_reports
  [ "$(date +%s)" -ge "$END" ] && break
  sleep "$INTERVAL"
done

echo "loop: finished ${CYCLE} cycle(s)"
