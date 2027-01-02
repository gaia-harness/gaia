#!/usr/bin/env bats

# Tests for .gaia/statusline/gaia-statusline.sh state anchoring and the
# worktree gate across trees.
#
# Every right-side segment reads SHARED state: the update-check cache, the debt
# count, and the setup marker are all scope "shared" in
# .gaia/state-registry.json, which means one physical copy under the MAIN
# checkout's .gaia/local. Every segment, and the two background refreshers that
# keep the cache warm, are a task queue for the main checkout, so a linked
# worktree is gated out of all of it. Failure direction on the gate itself is
# render: an unresolvable or indeterminate worktree answer degrades to "not a
# worktree". A flow that must run on the main checkout refuses out loud when it
# is invoked, which is where the harder guarantee belongs.
#
# What each test varies is the SESSION's directory (the status payload's
# .workspace.current_dir), never the script's install path. Every test runs
# MAIN's copy of the script, mirroring the maintainer-wrapper case: the wrapper
# execs the shipped script from the main checkout even while the session runs in
# a worktree, so an install-path signal answers for the wrong checkout.
#
# HOME points at an empty dir so the left-side delegation is inert and the
# assertions see only the right side.

setup() {
  STATUSLINE_SOURCE=$(cd "$BATS_TEST_DIRNAME/../../statusline" && pwd)
  SCRIPTS_SOURCE=$(cd "$BATS_TEST_DIRNAME/../../scripts" && pwd)

  MAIN=$(mktemp -d -t gaia-sl-main-XXXXXX)
  git -C "$MAIN" init --quiet --initial-branch=main
  git -C "$MAIN" config user.email "test@example.com"
  git -C "$MAIN" config user.name "Test"
  git -C "$MAIN" config commit.gpgsign false

  mkdir -p "$MAIN/.gaia/statusline" "$MAIN/.gaia/scripts"
  cp "$STATUSLINE_SOURCE/gaia-statusline.sh" "$MAIN/.gaia/statusline/gaia-statusline.sh"
  cp "$STATUSLINE_SOURCE/gaia-statusline-right.sh" "$MAIN/.gaia/statusline/gaia-statusline-right.sh"
  cp "$STATUSLINE_SOURCE/nudges.sh" "$MAIN/.gaia/statusline/nudges.sh"
  cp "$STATUSLINE_SOURCE/nudges-setup.sh" "$MAIN/.gaia/statusline/nudges-setup.sh"
  cp "$SCRIPTS_SOURCE/main-root-lib.sh" "$MAIN/.gaia/scripts/main-root-lib.sh"
  echo "x" > "$MAIN/README.md"
  git -C "$MAIN" add -A
  git -C "$MAIN" commit --quiet -m "init"

  # Main's shared state: three outdated deps, five open debt issues, setup
  # complete.
  mkdir -p "$MAIN/.gaia/local/cache/shared" "$MAIN/.gaia/local/debt"
  printf '{"outdatedCount":3}' > "$MAIN/.gaia/local/cache/shared/update-check.json"
  printf '{"openCount":5}' > "$MAIN/.gaia/local/debt/count.json"
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' > "$MAIN/.gaia/local/setup-state.json"

  # A linked worktree off main (sibling path), deliberately UNPROVISIONED: no
  # symlinks back to main's .gaia/local. An unprovisioned tree is the honest
  # case to test, because a symlinked one would pass by coincidence -- the read
  # would land on main's file whatever root the script had derived.
  WORKTREE="${MAIN}-wt"
  git -C "$MAIN" worktree add --quiet "$WORKTREE" -b feature

  TEMPORARY_HOME=$(mktemp -d -t gaia-sl-home-XXXXXX)
}

teardown() {
  [ -n "${MAIN:-}" ] && rm -rf "$MAIN" "${MAIN}-wt" || true
  [ -n "${TEMPORARY_HOME:-}" ] && rm -rf "$TEMPORARY_HOME" || true
  return 0
}

# Run MAIN's copy of the script with a payload whose current_dir is $1.
# COLUMNS=400 keeps every nudge at its Large size: several tests here arm
# every main-side segment at once, and at the width-tiered renderer's default
# (COLUMNS unset -> 120) the lowest-priority segment shrinks to an icon,
# which reads as suppressed to a plain `grep -qF` on its command name even
# though the gate these tests exercise never touched it.
run_statusline() {
  local current_directory="$1" json
  json=$(jq -n --arg current_directory "$current_directory" '{workspace: {current_dir: $current_directory}, cwd: $current_directory, model: {display_name: "Test"}, context_window: {used_percentage: 10}}')
  run env HOME="$TEMPORARY_HOME" COLUMNS=400 bash -c "printf '%s' '$json' | bash '$MAIN/.gaia/statusline/gaia-statusline.sh'"
}

# Poll for up to 2 seconds for file $1 to exist. Both refreshers are
# backgrounded through `nohup`, so a bare check races the fork.
wait_for_file() {
  local file_path="$1" waited=0
  while [ ! -f "$file_path" ] && [ "$waited" -lt 20 ]; do
    sleep 0.1
    waited=$((waited + 1))
  done
}

@test "the worktree gate: main-only nudges render from main and none from a linked worktree" {
  echo "case: right-side indicators render when the session is on main"
  run_statusline "$MAIN"
  [ "$status" -eq 0 ]
  grep -qF -- "update-deps" <<<"$output"
  echo "case: right-side indicators are suppressed when the session is in a linked worktree"
  run_statusline "$WORKTREE"
  [ "$status" -eq 0 ]
  grep -qF -- "update-deps" <<<"$output" && return 1
  grep -qF -- "gaia-debt" <<<"$output" && return 1
  echo "case: the suppressed nudges render from main, none from a worktree"
  cat > "$MAIN/.gaia/local/cache/shared/update-check.json" <<'JSON'
{
  "gaiaHasUpdate": true,
  "gaiaLatest": "9.9.9",
  "outdatedCount": 3,
  "codifyCandidateCount": 2,
  "codifyUnclassifiedCount": 1,
  "cleanseNudge": true,
  "cleanseNudgeReason": "stale"
}
JSON

  # Positive first: the fully populated cache renders every suppressed nudge
  # from main, so their absence from the worktree below is attributable to
  # the gate rather than to an empty cache.
  run_statusline "$MAIN"
  [ "$status" -eq 0 ]
  grep -qF -- "update-gaia" <<<"$output"
  grep -qF -- "update-deps" <<<"$output"
  grep -qF -- "gaia-codify" <<<"$output"
  grep -qF -- "gaia-cleanse" <<<"$output"
  grep -qF -- "gaia-debt" <<<"$output"

  run_statusline "$WORKTREE"
  [ "$status" -eq 0 ]
  grep -qF -- "update-gaia" <<<"$output" && return 1
  grep -qF -- "update-deps" <<<"$output" && return 1
  grep -qF -- "gaia-codify" <<<"$output" && return 1
  grep -qF -- "gaia-cleanse" <<<"$output" && return 1
  grep -qF -- "gaia-debt" <<<"$output" && return 1
  echo "case: the fitness nudge renders from main, not from a worktree"
  printf '{"fitnessGrade":"B+"}' > "$MAIN/.gaia/local/cache/shared/update-check.json"

  run_statusline "$MAIN"
  [ "$status" -eq 0 ]
  grep -qF -- "gaia-fitness" <<<"$output"

  run_statusline "$WORKTREE"
  [ "$status" -eq 0 ]
  grep -qF -- "gaia-fitness" <<<"$output" && return 1
  return 0
}

@test "the right side is empty until setup completes, and while it runs" {
  echo "case: setup complete, the nudges render"
  run_statusline "$MAIN"
  [ "$status" -eq 0 ]
  grep -qF -- "update-deps" <<<"$output"

  echo "case: a fresh setup-running marker empties it"
  touch "$MAIN/.gaia/local/setup-running"
  run_statusline "$MAIN"
  [ "$status" -eq 0 ]
  grep -qE -- "update-deps|gaia-debt|setup-gaia" <<<"$output" && return 1

  echo "case: a marker older than 120 minutes lets the nudges back"
  touch -t 202001010000 "$MAIN/.gaia/local/setup-running"
  run_statusline "$MAIN"
  [ "$status" -eq 0 ]
  grep -qF -- "update-deps" <<<"$output"
  rm -f "$MAIN/.gaia/local/setup-running"

  local state
  for state in '{"completed_at":null,"completed_steps":["install-tools"]}' '{"completed_at":' missing; do
    echo "case: setup state $state"
    printf '%s' "$state" > "$MAIN/.gaia/local/setup-state.json"
    [ "$state" != missing ] || rm -f "$MAIN/.gaia/local/setup-state.json"
    run_statusline "$MAIN"
    [ "$status" -eq 0 ]
    grep -qE -- "update-deps|gaia-debt|setup-gaia" <<<"$output" && return 1
  done

  echo "case: a damaged state file that holds a completion date"
  printf '%s' '{"version":1,"completed_at":"2027-01-01T00:00:00Z","completed_steps":[' > "$MAIN/.gaia/local/setup-state.json"
  run_statusline "$MAIN"
  [ "$status" -eq 0 ]
  grep -qF -- "update-deps" <<<"$output"
}

@test "a checkout with no git still renders, falling back to the install path" {
  # The resolver-failure disposition for this consumer is to degrade silently
  # (SPEC-058), and the honest fallback is this script's own checkout: a tree
  # with no git has no linked worktrees, so the install path IS the only
  # checkout. A scaffolded-but-not-yet-git-init project must not go dark.
  NOGIT=$(mktemp -d -t gaia-sl-nogit-XXXXXX)
  mkdir -p "$NOGIT/.gaia/statusline" "$NOGIT/.gaia/scripts" \
           "$NOGIT/.gaia/local/cache/shared"
  cp "$STATUSLINE_SOURCE/gaia-statusline.sh" "$NOGIT/.gaia/statusline/gaia-statusline.sh"
  cp "$STATUSLINE_SOURCE/gaia-statusline-right.sh" "$NOGIT/.gaia/statusline/gaia-statusline-right.sh"
  cp "$STATUSLINE_SOURCE/nudges.sh" "$NOGIT/.gaia/statusline/nudges.sh"
  cp "$STATUSLINE_SOURCE/nudges-setup.sh" "$NOGIT/.gaia/statusline/nudges-setup.sh"
  cp "$SCRIPTS_SOURCE/main-root-lib.sh" "$NOGIT/.gaia/scripts/main-root-lib.sh"
  printf '{"outdatedCount":3}' > "$NOGIT/.gaia/local/cache/shared/update-check.json"
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' > "$NOGIT/.gaia/local/setup-state.json"

  json=$(jq -n --arg current_directory "$NOGIT" '{workspace: {current_dir: $current_directory}, cwd: $current_directory}')
  run env HOME="$TEMPORARY_HOME" bash -c "printf '%s' '$json' | bash '$NOGIT/.gaia/statusline/gaia-statusline.sh'"
  [ "$status" -eq 0 ]
  grep -qF -- "update-deps" <<<"$output"
  rm -rf "$NOGIT"
}

# --- The worktree gate, exercised against every FC-1 row -------------------

@test "the refreshers fire from main and not from a worktree, including under an incomplete setup" {
  local check_marker="$BATS_TEST_TMPDIR/check-ran"
  local debt_marker="$BATS_TEST_TMPDIR/debt-ran"
  printf '#!/bin/bash\necho ran >> "%s"\n' "$check_marker" > "$MAIN/.gaia/scripts/check-updates.sh"
  chmod +x "$MAIN/.gaia/scripts/check-updates.sh"
  printf '#!/bin/bash\necho ran >> "%s"\n' "$debt_marker" > "$MAIN/.gaia/scripts/debt-count-refresh.sh"
  chmod +x "$MAIN/.gaia/scripts/debt-count-refresh.sh"

  # Positive first: both stubs run from main, proving the harness can see
  # them. A negative-only test greens when the stub itself is broken.
  echo "case: the update-check and debt refreshers fire from main"
  run_statusline "$MAIN"
  [ "$status" -eq 0 ]
  wait_for_file "$check_marker"
  wait_for_file "$debt_marker"
  [ -f "$check_marker" ]
  [ -f "$debt_marker" ]
  rm -f "$check_marker" "$debt_marker"

  echo "case: under an incomplete setup on main the right side is empty and the refreshers still fire"
  printf '{"completed_at":null}' > "$MAIN/.gaia/local/setup-state.json"
  run_statusline "$MAIN"
  [ "$status" -eq 0 ]
  grep -qF -- "update-deps" <<<"$output" && return 1
  grep -qF -- "gaia-debt" <<<"$output" && return 1
  wait_for_file "$check_marker"
  wait_for_file "$debt_marker"
  [ -f "$check_marker" ]
  [ -f "$debt_marker" ]
  rm -f "$check_marker" "$debt_marker"
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' > "$MAIN/.gaia/local/setup-state.json"

  echo "case: the refreshers do not fire from a worktree"
  run_statusline "$WORKTREE"
  [ "$status" -eq 0 ]
  sleep 2
  [ ! -f "$check_marker" ]
  [ ! -f "$debt_marker" ]
}

@test "the worktree gate fails open when main-root-lib.sh is missing" {
  # gaia_is_linked_worktree is unresolvable when the library was never
  # sourced: the command -v guard fails, the predicate stays "false", and the
  # segments render. This is the documented fail-open disposition, mirroring
  # the no-git sibling test above for the STATE_ROOT resolver.
  rm -f "$MAIN/.gaia/scripts/main-root-lib.sh"
  run_statusline "$WORKTREE"
  [ "$status" -eq 0 ]
  grep -qF -- "update-deps" <<<"$output"
}
