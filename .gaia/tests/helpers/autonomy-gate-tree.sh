#!/usr/bin/env bash
# shellcheck shell=bash
#
# Shared by the autonomy gate and sweep suites: run a copy of the hooks in a
# scratch git tree, committed and pushed to a scratch origin, under a live
# autonomy switch. The hooks find the switch from their own path, so the copy
# must sit in the tree it guards. The sourcing suite sets REPO_ROOT;
# GATE_TREE_SOURCE names another tree to copy the hooks from (a red run
# against the default branch's code).
# shellcheck disable=SC2154,SC2034 # REPO_ROOT is the suite's; TREE, ORIGIN, SWEEP, GATE are read by it

# gate_tree_template: build the committed tree once per suite, in
# BATS_FILE_TMPDIR. Call it from setup_file.
gate_tree_template() {
  local source="${GATE_TREE_SOURCE:-$REPO_ROOT}" template="$BATS_FILE_TMPDIR/template"
  local tree="$template/tree" origin="$template/origin.git"
  rm -rf "$template"
  mkdir -p "$tree/.claude" "$tree/.gaia" "$tree/apps/web"
  git init -q --bare -b main "$origin"
  git init -q -b main "$tree"
  cp -R "$source/.claude/hooks" "$tree/.claude/hooks"
  cp "$source/.claude/settings.json" "$tree/.claude/"
  cp -R "$source/.gaia/scripts" "$tree/.gaia/scripts"
  cp "$source"/.gaia/autonomy-*.json "$source/.gaia/packages.json" "$tree/.gaia/"
  cp "$source/apps/web/gaia.package.json" "$tree/apps/web/"
  mkdir -p "$tree/.claude/rules" "$tree/apps/web/src"
  printf 'rule\n' >"$tree/.claude/rules/r.md"
  printf 'project\n' >"$tree/CLAUDE.md"
  printf 'app\n' >"$tree/apps/web/src/app.ts"
  printf '.gaia/local/\n.claude/settings.local.json\n.claude/worktrees/\n' >"$tree/.gitignore"
  git -C "$tree" add -A
  git -C "$tree" -c user.email=t@t -c user.name=t commit -q -m base
  git -C "$tree" remote add origin "$origin"
  git -C "$tree" push -q origin main 2>/dev/null
  git -C "$tree" fetch -q origin
  git -C "$tree" remote set-head origin main >/dev/null
}

# gate_tree: a fresh copy of the template for one test, with a git identity
# and the switch live. TREE, ORIGIN, SWEEP and GATE name it.
gate_tree() {
  TREE="$BATS_TEST_TMPDIR/tree"
  ORIGIN="$BATS_TEST_TMPDIR/origin.git"
  cp -Rp "$BATS_FILE_TMPDIR/template/tree" "$TREE"
  cp -Rp "$BATS_FILE_TMPDIR/template/origin.git" "$ORIGIN"
  TREE=$(cd -P "$TREE" && pwd -P)
  git -C "$TREE" remote set-url origin "$ORIGIN"
  git -C "$TREE" update-index -q --refresh >/dev/null 2>&1 || true
  git -C "$TREE" config user.email t@t
  git -C "$TREE" config user.name t
  mkdir -p "$TREE/.gaia/local/protected"
  SWEEP="$TREE/.claude/hooks/autonomy-sweep.sh"
  GATE="$TREE/.claude/hooks/autonomy-gate.sh"
  switch_on
}

switch_on() {
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$TREE/.gaia/local/protected/autonomy.json"
}

# switch_expired: the switch left in place after its expiry, its normal way off.
switch_expired() {
  jq -n '{enabled: true, expires_at: (now - 60 | todate), may_merge: false}' >"$TREE/.gaia/local/protected/autonomy.json"
}

# switch_escaped <seconds from now>: a switch whose enabled key is spelled with
# a JSON escape, so no byte check can rule it out and only jq reads it.
switch_escaped() {
  jq -n --argjson offset "$1" '{expires_at: (now + $offset | todate), may_merge: false}' |
    sed 's/^{/{"en\\u0061bled": true,/' >"$TREE/.gaia/local/protected/autonomy.json"
}

# jq_spy: a PATH directory whose jq records each run in $BATS_TEST_TMPDIR/jq-runs
# before running the real one. Prints the directory.
jq_spy() {
  local spy="$BATS_TEST_TMPDIR/jq-spy"
  mkdir -p "$spy"
  printf '#!/bin/sh\necho run >>"%s/jq-runs"\nexec %s "$@"\n' "$BATS_TEST_TMPDIR" "$(command -v jq)" >"$spy/jq"
  chmod +x "$spy/jq"
  printf '%s\n' "$spy"
}

# new_epoch: rewrite the switch with a later expiry, so its expires_at (and
# with it the epoch) changes even within the same second.
GATE_TREE_EPOCH=0
new_epoch() {
  GATE_TREE_EPOCH=$((GATE_TREE_EPOCH + 60))
  jq -n --argjson later "$GATE_TREE_EPOCH" '{enabled: true, expires_at: (now + 3600 + $later | todate), may_merge: false}' >"$TREE/.gaia/local/protected/autonomy.json"
}

# hook_event <hook> <event> [tool] [tool_input-json] [cwd] [PATH]: run a hook
# on one payload. Stderr stays in the output. HOOK_AGENT, a JSON object, adds
# the fields a sub-agent's payload carries.
hook_event() {
  local payload
  payload=$(jq -nc --argjson agent "${HOOK_AGENT:-null}" --arg event "$2" --arg tool "${3:-}" --argjson input "${4:-null}" --arg cwd "${5:-$TREE}" \
    '{session_id: "s1", cwd: $cwd, hook_event_name: $event}
     + (if $tool == "" then {} else {tool_name: $tool, tool_input: $input} end) + $agent')
  run env PATH="${6:-$PATH}" bash -c 'printf "%s" "$1" | bash "$2"' _ "$payload" "$1"
}

# pre <tool> <tool_input-json> [cwd]: the sweep on PreToolUse.
pre() { hook_event "$SWEEP" PreToolUse "$1" "$2" "${3:-$TREE}"; }
# post <command> [cwd]: the sweep on PostToolUse after a Bash call.
post() { hook_event "$SWEEP" PostToolUse Bash "$(jq -nc --arg c "$1" '{command: $c}')" "${2:-$TREE}"; }
# shell <command>: run the command in the tree, as a Bash call would.
shell() { (cd "$TREE" && bash -c "$1"); }

decision() { jq -r '.hookSpecificOutput.permissionDecision // .decision // empty' <<<"$output" 2>/dev/null; }
denied() { [ "$status" -eq 0 ] && [ "$(decision)" = deny ]; }
blocked() { [ "$status" -eq 0 ] && [ "$(decision)" = block ]; }
silent() { [ "$status" -eq 0 ] && [ -z "$output" ]; }
reason() { jq -r '.hookSpecificOutput.permissionDecisionReason // .hookSpecificOutput.additionalContext // .reason // empty' <<<"$output"; }
# reports: the refusal tells its caller to report to the agent that started it,
# and names no park command.
reports() { [[ "$(reason)" == *"report to the agent that started you"* && "$(reason)" != *autonomy-park.sh* ]]; }
# held: the tree's pending-park marker stands.
held() { [ -n "$(find "$TREE/.gaia/local/protected/autonomy-pending-park" -type f 2>/dev/null)" ]; }

# cpu_ms <runs> <command...>: the least CPU time (user plus system, the
# command's children included) of one run, in ms. A loaded machine adds to CPU
# time too, only less than to wall time, so the least is taken as in wall_ms.
cpu_ms() {
  local runs=$1 TIMEFORMAT='%3U %3S'
  shift
  for _ in $(seq 1 "$runs"); do
    { time "$@" >/dev/null 2>&1; } 2>&1
  done | awk '{total = ($1 + $2) * 1000} NR == 1 || total < least {least = total} END {printf "%d\n", least}'
}

# wall_ms <runs> <command...>: the fastest wall time of one run, in ms: what a
# call waits, sleeps, locks and I/O included, which cpu_ms leaves out. The
# fastest, since a loaded machine only ever adds time, while a wait the code
# makes shows in every run.
wall_ms() {
  local runs=$1 TIMEFORMAT='%3R'
  shift
  for _ in $(seq 1 "$runs"); do
    { time "$@" >/dev/null 2>&1; } 2>&1
  done | sort -n | awk 'NR == 1 {printf "%d\n", $1 * 1000}'
}

# reference_job: a fixed job of process starts, the bulk of what a hook run
# costs. About 50 ms on an unloaded Apple silicon Mac.
reference_job() {
  for _ in 1 2 3 4 5 6 7 8 9 10; do jq -n 1; done
}

# holds_ms <bound> <least> <total> <reference>: rc 0 when the least run cost at
# most <bound> ms. A busy machine can slow every run, so rc 0 too when they cost
# in total at most <bound>/50 times the reference_job runs timed between them,
# which it slows alike. Prints the figures.
holds_ms() {
  printf 'least %s ms, total %s ms, reference total %s ms\n' "$2" "$3" "$4"
  [ "$2" -le "$1" ] || [ "$(($3 * 50))" -le "$(($4 * $1))" ]
}

# within_ms <bound> <cpu_ms|wall_ms> <command...>: holds_ms over 7 runs.
within_ms() {
  local bound=$1 measure=$2 cost least='' total=0 reference=0
  shift 2
  for _ in 1 2 3 4 5 6 7; do
    cost=$("$measure" 1 "$@")
    total=$((total + cost))
    [ -n "$least" ] && [ "$cost" -ge "$least" ] || least=$cost
    reference=$((reference + $("$measure" 1 reference_job)))
  done
  printf '%s: ' "$measure"
  holds_ms "$bound" "$least" "$total" "$reference"
}

# feed <payload> <hook>: one hook run under /bin/bash, the shell macOS hooks get.
feed() { printf '%s' "$1" | /bin/bash "$2"; }
