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
