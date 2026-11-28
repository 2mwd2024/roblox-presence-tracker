#!/usr/bin/env bash
# Keeps the sample history on the `data` branch so `main` stays readable
# (a 10 minute schedule would otherwise add ~144 commits a day to main).
#
#   bash tools/sync-data.sh pull   # data branch -> working tree (data/)
#   bash tools/sync-data.sh push   # working tree -> data branch
set -euo pipefail

DIR=".databranch"
BRANCH="data"
REMOTE_REF="refs/remotes/origin/${BRANCH}"

copy_out() {
  mkdir -p data
  for f in "$DIR"/data/*.jsonl "$DIR"/data/*.json; do
    [ -e "$f" ] || continue
    # presence.jsonl is the pre-multi-account name, one file per account now.
    case "$(basename "$f")" in presence.jsonl) continue ;; esac
    cp -f "$f" "data/$(basename "$f")"
  done
  return 0
}

copy_in() {
  mkdir -p "$DIR/data"
  for f in data/*.jsonl data/*.json; do
    [ -e "$f" ] && cp -f "$f" "$DIR/data/"
  done
  return 0
}

pull_branch() {
  # Clear any stale registration first, otherwise `worktree add` refuses the path.
  git worktree remove --force "$DIR" >/dev/null 2>&1 || true
  rm -rf "$DIR"
  git worktree prune --expire now >/dev/null 2>&1 || true
  if git ls-remote --exit-code --heads origin "$BRANCH" >/dev/null 2>&1; then
    git fetch -q origin "+refs/heads/${BRANCH}:${REMOTE_REF}"
    git worktree add --detach "$DIR" "$REMOTE_REF" >/dev/null 2>&1
  else
    echo "data: branch does not exist yet, creating it on first push"
    git worktree add --detach "$DIR" HEAD >/dev/null 2>&1
    ( cd "$DIR" && git checkout -q --orphan "$BRANCH" && git rm -rq --ignore-unmatch . >/dev/null 2>&1 || true )
  fi
  copy_out
  local n
  n=$(ls data/*.jsonl 2>/dev/null | wc -l | tr -d ' ')
  echo "data: pulled ${n} sample file(s)"
}

# Rebuilds the data branch files from its fetched tip plus our working copy,
# merging line by line: the history is append-only JSONL, so the union keeps
# every sample from both writers and readSamples() sorts by timestamp anyway.
# Used whenever the branch moved under us, so two runs never overwrite each
# other's samples.
merge_work_into_branch() {
  mkdir -p data
  local f b
  for f in ../data/*.jsonl ../data/*.json; do
    [ -e "$f" ] || continue
    b=$(basename "$f")
    case "$b" in presence.jsonl) continue ;; esac
    case "$b" in
      *.jsonl)
        if [ -f "data/$b" ]; then
          cat "data/$b" "$f" | awk 'NF' | sort -u > "data/$b.merged"
          mv -f "data/$b.merged" "data/$b"
        else
          cp -f "$f" "data/$b"
        fi
        ;;
      *)
        # latest-summary.json: the freshest report wins.
        cp -f "$f" "data/$b"
        ;;
    esac
  done
  return 0
}

# Builds one commit on top of whatever the data branch holds right now.
commit_samples() {
  git fetch -q origin "+refs/heads/${BRANCH}:${REMOTE_REF}" || return 1
  git reset -q --hard "$REMOTE_REF"
  merge_work_into_branch
  git rm -rq --cached --ignore-unmatch . >/dev/null 2>&1 || true
  git add -A data
  git diff --cached --quiet && return 2
  git commit -q -m "samples: $(date -u +%Y-%m-%dT%H:%MZ)"
  return 0
}

push_branch() {
  # Committing needs an identity; CI and fresh clones may not have one yet.
  if ! git config user.email >/dev/null 2>&1; then
    git config user.name "roblox-presence-tracker"
    git config user.email "tracker@users.noreply.github.com"
  fi
  if [ ! -d "$DIR" ]; then
    echo "data: no worktree, run pull first" >&2
    exit 1
  fi
  copy_in
  cd "$DIR"
  # The data branch holds nothing but the sample files, even when it was just
  # created from the main checkout.
  local rc=0
  commit_samples || rc=$?
  if [ "$rc" = "2" ]; then
    echo "data: no changes"
    exit 0
  fi
  if [ "$rc" != "0" ]; then
    echo "data: could not read the data branch" >&2
    exit 1
  fi

  local attempt out
  for attempt in 1 2 3 4; do
    if out=$(git push origin "HEAD:${BRANCH}" 2>&1); then
      echo "data: pushed"
      exit 0
    fi
    # Never hide why it failed: the previous version swallowed git's message and
    # a broken push looked exactly like a rejected one for hours.
    echo "data: push attempt ${attempt} failed: $(printf '%s' "$out" | tail -2 | tr '\n' ' ')"
    sleep 3
    commit_samples || rc=$?
    if [ "$rc" = "2" ]; then
      echo "data: nothing new to push"
      exit 0
    fi
  done
  echo "data: push failed" >&2
  exit 1
}

case "${1:-}" in
  pull) pull_branch ;;
  push) push_branch ;;
  *) echo "usage: bash tools/sync-data.sh pull|push" >&2; exit 2 ;;
esac
