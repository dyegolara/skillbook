#!/bin/bash
# Kepler status place for one chain. A missing id triple exits before CHAIN-IDS.
SPEC="${SPEC:?SPEC is required}"
WORKTREE="${WORKTREE:-$(pwd)}"
API="http://$(cat ~/.kepler-server/data/server.host):$(cat ~/.kepler-server/data/server.port)"
# Place text comes from the /ws attach reader packaged beside this script;
# Kepler has no buffer route (ADR-0028).
PLACE_TEXT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/kepler-ws-place-text.mjs"

# Reuse an existing live status terminal; never create a duplicate. The
# matched entry carries the id triple, so the reuse path needs no second
# source.
entry=$(curl -s "$API/terminal/list" | jq -r --arg wt "$WORKTREE" --arg want "chain #$SPEC: status" \
  '.[] | select(.worktreePath == $wt and .label == $want and (.exited == false)) | "\(.id) \(.repoId) \(.worktreeId) \(.taskId)"' | head -n1)
read -r EXISTING REPO_ID WORKTREE_ID TASK_ID <<<"$entry"

if [ -z "$EXISTING" ]; then
  # Fresh chain: this conversation's row only — never the first on the worktree.
  if [ -z "${KEPLER_SESSION_ID:-}" ]; then
    echo "STOP: chain #$SPEC — no KEPLER_SESSION_ID for this conversation; refusing to guess an id triple on $WORKTREE" >&2
    exit 1
  fi
  ids=$(curl -s "$API/agent/sessions" | jq -r --arg wt "$WORKTREE" --arg sid "$KEPLER_SESSION_ID" \
    '.[] | select(.worktreePath == $wt and .id == $sid) | "\(.repoId) \(.worktreeId) \(.taskId)"')
  read -r REPO_ID WORKTREE_ID TASK_ID <<<"$ids"

  # An empty resolution stops the run instead of guessing: the triple rides
  # the Fresh start's step-4 flags, and empty values must never reach them.
  if [ -z "$REPO_ID" ] || [ -z "$WORKTREE_ID" ] || [ -z "$TASK_ID" ]; then
    echo "STOP: chain #$SPEC — no id triple on Kepler session $KEPLER_SESSION_ID; refusing to launch with empty --repo-id/--worktree-id/--task-id values" >&2
    exit 1
  fi
fi

# One echo closes both paths: the triple, repoId worktreeId taskId, on one
# line. It precedes the start attempt, so a failed start still leaves it
# standing for the Fresh start's step 4.
echo "CHAIN-IDS $REPO_ID $WORKTREE_ID $TASK_ID"

if [ -z "$EXISTING" ]; then
  # Start the labeled terminal, then run the loop in it.
  TERMINAL_ID=$(curl -s -X POST "$API/terminal/start" -H 'content-type: application/json' \
    -d "$(jq -n --arg repoId "$REPO_ID" --arg worktreeId "$WORKTREE_ID" --arg taskId "$TASK_ID" \
      --arg worktreePath "$WORKTREE" --arg terminalLabel "chain #$SPEC: status" \
      '{repoId: $repoId, worktreeId: $worktreeId, taskId: $taskId, worktreePath: $worktreePath, label: $terminalLabel}')" \
    | jq -r .terminalId)

  # The terminal list gets one bounded read per pass. It is empty text when the
  # call fails, takes over 5 s, or answers something else; a chain with no
  # terminals is []. These comments stay outside the typed loop: interactive zsh
  # would run them as commands.
  # The places are read at the same time: each read ends by its own timeout, so
  # any number of silent places holds a pass up for one timeout, not one each.
  LOOP=$(cat <<'LOOP_BODY'
while true; do
  clear
  date
  echo "== chain #$SPEC (software-factory) =="
  echo "-- branch:"
  git -C "$WORKTREE" log --oneline -6
  echo
  echo "-- fix tickets:"
  cd "$WORKTREE"
  gh issue list --state open --limit 100 --json number,state,title,parent \
    | jq -r --argjson spec "$SPEC" '.[] | select(.parent.number == $spec) | "#\(.number) \(.state) \(.title[0:60])"'
  echo
  echo "-- chain terminals:"
  list=$(curl -sf --max-time 5 "$API/terminal/list" | jq -c arrays 2>/dev/null)
  if [ -n "$list" ]; then grep -o '"label":"chain[^"]*"' <<<"$list"; else echo "  (unreadable)"; fi
  echo
  echo "-- failed stages:"
  [ -n "$list" ] && stages=$(
    while IFS=$'\t' read -r tid tlabel; do
      [ -z "$tid" ] && continue
      {
        if text=$(node "$PLACE_TEXT" "$API" "$tid" 2>/dev/null); then
          printf '%s\n' "$text" | grep -Eq "(^|[^'])FAILED: chain #$SPEC " && echo "  $tlabel"
        else
          echo "  $tlabel (unreadable)"
        fi
      } </dev/null &
    done < <(jq -r --arg wt "$WORKTREE" --arg status "chain #$SPEC: status" \
      '.[] | select(.worktreePath == $wt and (.label | startswith("chain #")) and .label != $status) | "\(.id)\t\(.label)"' <<<"$list")
    wait
  )
  if [ -z "$list" ]; then echo "  (unreadable)"; elif [ -n "$stages" ]; then printf '%s\n' "$stages" | sort; else echo "  (none)"; fi
  sleep 30
done
LOOP_BODY
)
  LOOP=$(printf 'WORKTREE=%q\nAPI=%q\nSPEC=%q\nPLACE_TEXT=%q\n%s' "$WORKTREE" "$API" "$SPEC" "$PLACE_TEXT" "$LOOP")

  curl -s -X POST "$API/terminal/input" -H 'content-type: application/json' \
    -d "$(jq -n --arg id "$TERMINAL_ID" --arg input "$LOOP" '{terminalId: $id, input: ($input + "\n")}')"
fi
