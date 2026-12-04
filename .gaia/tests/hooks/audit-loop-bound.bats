#!/usr/bin/env bats
#
# Tests for .claude/hooks/audit-loop-bound.sh by direct invocation with
# fixture payloads. setup_file builds the fixture repository once with
# .gaia/tests/helpers/audit-loop-fixture.sh, and every case, and every row of a
# case table, starts from its own copy (fresh_fixture), then builds its
# findings sidecars and state file under $BATS_TEST_TMPDIR; no case calls the
# evaluator CLI to decide its outcome.
#
# GAIA_LOOP_BOUND_HOOK points the suite at a scratch copy of the hook, which
# is how a mutant is run against it without touching the working file.
# GAIA_TEST_HOOK_BASH names the bash that runs the hook (default: bash on PATH).
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/audit-loop-bound.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

# Building the fixture (two git inits, a commit, a push and a fetch) costs
# several times what copying it does, and every case and table row needs one.
setup_file() {
  local BATS_TEST_TMPDIR="$BATS_FILE_TMPDIR/template"
  mkdir -p "$BATS_TEST_TMPDIR"
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/../helpers/audit-loop-fixture.sh"
  alf_init
}

# fresh_fixture: discard the current fixture and start again from a copy of
# the setup_file repository and origin, on feat/loop, with an empty gh stub
# state, the suite's hook ($BOUND_HOOK) and no knob or deadline override.
fresh_fixture() {
  local fixture_directory="$BATS_TEST_TMPDIR/fixture"
  rm -rf "$fixture_directory"
  mkdir -p "$fixture_directory/gh"
  cp -R "$BATS_FILE_TMPDIR/template/repo" "$BATS_FILE_TMPDIR/template/origin.git" "$fixture_directory/"
  ALF_ORIGIN="$fixture_directory/origin.git"
  ALF_ROOT="$(cd "$fixture_directory/repo" && pwd -P)"
  alf_git remote set-url origin "$ALF_ORIGIN"
  alf_branch feat/loop
  GH_STUB_STATE_DIRECTORY="$fixture_directory/gh"
  HOOK="$BOUND_HOOK"
  unset GAIA_AUDIT_CHECKPOINT_ROUND GAIA_AUDIT_GRANT_ROUNDS GAIA_AUDIT_LOOP_DEADLINE_SECONDS
  CTR=0
}

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  BOUND_HOOK="${GAIA_LOOP_BOUND_HOOK:-$REPO_ROOT/.claude/hooks/audit-loop-bound.sh}"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/scripts/audit-loop-eval.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/audit-loop-fixture.sh"
  fresh_fixture
  # The ask_tokens and line with no override on a 1M window, and the highest
  # line an override may set there, as the lib resolves them at that window's auto point.
  read -r DEFAULT_ASK_TOKENS _ <<<"$(gaia_context_override "$BATS_TEST_TMPDIR/no-override")"
  DEFAULT_LINE=$(gaia_context_line 1000000 "$DEFAULT_ASK_TOKENS" "$GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT")
  ASK_TOKENS_MAXIMUM=$(gaia_context_ask_tokens_maximum "$(gaia_context_compaction_from_setting auto 1000000)")
  FRONTEND_MEMBER=code-audit-frontend
  SID=sess-a
  STUB_BIN="$BATS_TEST_TMPDIR/stubbin"
  mkdir -p "$STUB_BIN"
  # The fork query (`--json isCrossRepository`) answers from cross-repository
  # when a case writes one (`true`, `false`, or `fail` for a gh that cannot
  # answer), and otherwise `false` whenever the branch has a pull request,
  # mirroring gh's own "no pull requests found" when it has none.
  cat >"$STUB_BIN/gh" <<'EOF'
#!/bin/bash
stub_state_directory="${GH_STUB_DIRECTORY:?}"
printf '%s\n' "$*" >>"$stub_state_directory/calls.log"
case "$*" in
  *isCrossRepository*)
    if [ -f "$stub_state_directory/cross-repository" ]; then
      answer=$(cat "$stub_state_directory/cross-repository")
      [ "$answer" != fail ] || { echo "HTTP 502: Bad Gateway (https://api.github.com/graphql)" >&2; exit 1; }
      printf '%s\n' "$answer"
      exit 0
    fi
    [ -f "$stub_state_directory/branch.json" ] || { echo "no pull requests found for branch \"x\"" >&2; exit 1; }
    printf 'false\n'
    exit 0
    ;;
esac
if [ "${3-}" = "--json" ]; then
  [ -f "$stub_state_directory/branch.json" ] || { echo "no pull requests found" >&2; exit 1; }
  cat "$stub_state_directory/branch.json"
else
  [ -f "$stub_state_directory/pr-${3-}.json" ] || exit 1
  cat "$stub_state_directory/pr-${3-}.json"
fi
EOF
  chmod +x "$STUB_BIN/gh"
}

# --- payloads and invocation --------------------------------------------------

# payload <member> <session> <prompt-root> <cwd> [extra-json]
payload() {
  local extra="${5-}"
  [ -n "$extra" ] || extra='{}'
  jq -n -c --arg member "$1" --arg session_id "$2" --arg root "$3" --arg cwd "$4" --argjson extra "$extra" \
    '{session_id: $session_id, hook_event_name: "PreToolUse", tool_name: "Agent", cwd: $cwd,
      tool_input: {subagent_type: $member, prompt: ("Audit the change. Working root: " + $root + ", base main")}} + $extra'
}

# run_payload <payload-json> [extra-path-dir]: run the hook in a fresh bash.
run_payload() {
  run env PATH="${2:+$2:}$STUB_BIN:$PATH" GH_STUB_DIRECTORY="$GH_STUB_STATE_DIRECTORY" \
    bash -c 'printf %s "$1" | "${GAIA_TEST_HOOK_BASH:-bash}" "$2"' _ "$1" "$HOOK"
}

# dispatch [member] [session] [root] [cwd]: a member dispatch at the fixture root.
dispatch() {
  run_payload "$(payload "${1:-$FRONTEND_MEMBER}" "${2:-$SID}" "${3:-$ALF_ROOT}" "${4:-$ALF_ROOT}")"
}

assert_allowed() {
  [ "$status" -eq 0 ] || { printf 'status %s: %s\n' "$status" "$output" >&2; return 1; }
  [ -z "$output" ] || { printf 'unexpected output: %s\n' "$output" >&2; return 1; }
}

assert_denied() {
  [ "$status" -eq 0 ]
  grep -qF -- '"permissionDecision": "deny"' <<<"$output"
}

# reason: the decoded deny reason of the last run.
reason() {
  jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output" ||
    { printf 'raw output: %s\n' "$output" >&2; return 1; }
}

# new_tree: commit one more change so HEAD presents a new tree.
new_tree() {
  CTR=$((CTR + 1))
  alf_set_line other.txt "$CTR" "tree $CTR"
  alf_commit "tree $CTR"
}

# state_field <jq-filter>: one read of the state file.
state_field() {
  jq -r "$1" "$ALF_STATE"
}

nrounds() {
  state_field '.history.rounds | length'
}

# build_path <dir> <omit>: a PATH directory holding the tools the hook needs, without <omit>.
build_path() {
  local path_directory="$1" omit="$2" tool tool_path
  mkdir -p "$path_directory"
  for tool in bash cat jq git gh date mktemp rm mv mkdir dirname sleep env tr find ls touch grep sed awk wc head tail sort uniq cut kill cmp pwd; do
    [ "$tool" != "$omit" ] || continue
    if [ "$tool" = gh ]; then tool_path="$STUB_BIN/gh"; else tool_path="$(command -v "$tool")" || continue; fi
    case "$tool_path" in /*) ln -sf "$tool_path" "$path_directory/$tool" ;; esac
  done
}

# scratch_hook <default-deadline>: a copy of the hook with its own default deadline.
scratch_hook() {
  local scratch_directory="$BATS_TEST_TMPDIR/scratch"
  mkdir -p "$scratch_directory/.claude/hooks"
  ln -sfn "$REPO_ROOT/.gaia" "$scratch_directory/.gaia"
  ln -sfn "$REPO_ROOT/.claude/hooks/lib" "$scratch_directory/.claude/hooks/lib"
  sed "s/^GAIA_AUDIT_LOOP_DEADLINE_DEFAULT=.*/GAIA_AUDIT_LOOP_DEADLINE_DEFAULT=$1/" "$HOOK" >"$scratch_directory/.claude/hooks/audit-loop-bound.sh"
  HOOK="$scratch_directory/.claude/hooks/audit-loop-bound.sh"
}

# linked_worktree <name> <branch>: a linked worktree on a new branch from main.
linked_worktree() {
  alf_git worktree add -q -b "$2" "$BATS_TEST_TMPDIR/$1" main || return 1
  WORKTREE_PATH="$(cd "$BATS_TEST_TMPDIR/$1" && pwd -P)"
}

# commit_in_worktree <line>: commit one change in the linked worktree $WORKTREE_PATH.
commit_in_worktree() {
  printf 'wt %s\n' "$1" >"$WORKTREE_PATH/wt.txt"
  git -C "$WORKTREE_PATH" add -A
  git -C "$WORKTREE_PATH" -c user.email=gaia-test@example.com -c user.name="GAIA Test" -c commit.gpgsign=false commit -q -m "wt $1"
}

# --- same-wave identity -------------------------------------------------------

@test "a dispatch from another session on a fifth tree is allowed and recorded" {
  alf_sequence 6 5 4 3
  [ "$(nrounds)" -eq 4 ]
  new_tree
  dispatch "$FRONTEND_MEMBER" session-b
  assert_allowed
  [ "$(nrounds)" -eq 5 ]
  [ "$(state_field '.history.rounds[4].tree')" = "$ALF_TREE" ]
  [ "$(state_field '.history.rounds | map(.tree) | unique | length')" -eq 5 ]
}

@test "the first dispatch on an absent state is round 1 with frozen defaults and a stamp" {
  dispatch
  assert_allowed
  [ "$(nrounds)" -eq 1 ]
  [ "$(state_field '.history.knobs.checkpoint_round')" -eq 6 ]
  [ "$(state_field '.history.knobs.grant_rounds')" -eq 3 ]
  [ "$(state_field '.history.rounds[0].members[0]')" = "$FRONTEND_MEMBER" ]
  [ "$(state_field '.history.rounds[0].raw_branch_slug')" = "$ALF_SLUG" ]
  [ -f "$ALF_ROOT/.gaia/local/protected/audit-loop/feat/loop.d/round-1.stamp" ]
}

@test "the recorded round lands under protected/audit-loop and nothing is written to the old state directory" {
  local OLD_STATE_DIRECTORY="$ALF_ROOT/.gaia/local/audit-loop"
  dispatch
  assert_allowed
  [ -f "$ALF_ROOT/.gaia/local/protected/audit-loop/feat/loop.json" ]
  [ -f "$ALF_ROOT/.gaia/local/protected/audit-loop/feat/loop.d/round-1.stamp" ]
  [ -e "$OLD_STATE_DIRECTORY" ] && return 1
  true
}

@test "a parallel member and a repeated member on the same tree join one round" {
  dispatch "$FRONTEND_MEMBER"
  assert_allowed
  dispatch code-audit-maintainer-shell session-b
  assert_allowed
  dispatch "$FRONTEND_MEMBER" session-c
  assert_allowed
  [ "$(nrounds)" -eq 1 ]
  [ "$(state_field '.history.rounds[0].members | sort | join(",")')" = "code-audit-frontend,code-audit-maintainer-shell" ]
}

# --- the allowance checkpoint -------------------------------------------------

# bats test_tags=protected
@test "a sixth tree is denied with the checkpoint, the rounds run and both typed lines" {
  alf_sequence 6 5 4 3 2
  new_tree
  dispatch "$FRONTEND_MEMBER" session-b
  assert_denied
  denial_reason="$(reason)"
  printf '%s\n' "$denial_reason" | grep -qF -- "BLOCKED: audit checkpoint on branch feat/loop after 5 rounds (fallback)."
  printf '%s\n' "$denial_reason" | grep -qF -- "round 1: A=6 verdict=continue"
  printf '%s\n' "$denial_reason" | grep -qF -- "round 5: A=2 verdict=continue"
  printf '%s\n' "$denial_reason" | grep -qxF -- "Grant (type exactly as the whole prompt): $(gaia_loop_grant_line 3)"
  printf '%s\n' "$denial_reason" | grep -qxF -- "Accept (type exactly as the whole prompt): $(gaia_loop_accept_line)"
  printf '%s\n' "$denial_reason" | grep -qF -- "Interactive run: on the main thread of this session, ask this question with AskUserQuestion exactly as printed"
  printf '%s\n' "$denial_reason" | grep -qF -- "Unattended run (no human can answer: the autonomy switch is live, or the run is headless (claude -p, or a scheduled task that starts its own session); a /loop in an interactive session with the switch off is an interactive run): never ask; park with \`bash "
  printf '%s\n' "$denial_reason" | grep -qF -- "/autonomy-park.sh --reason audit-checkpoint --pr <n> --root $ALF_ROOT\`; when the park exits non-zero, print the Grant line above before stopping so the grant still reaches the human; print no continuation prompt."
  printf '%s\n' "$denial_reason" | grep -qF -- "or CI" && return 1
  printf '%s\n' "$denial_reason" | grep -qF -- "never types or simulates"
  printf '%s\n' "$denial_reason" | grep -qF -- "already-audited tree is still allowed"
  printf '%s\n' "$denial_reason" | grep -qF -- "State file: $ALF_STATE"
  [ "$(nrounds)" -eq 5 ]
}

@test "an already-audited tree stays allowed at the checkpoint, from another session and with an agent_id" {
  alf_sequence 6 5 4 3 2
  run_payload "$(payload "$FRONTEND_MEMBER" session-z "$ALF_ROOT" "$ALF_ROOT" '{"agent_id":"agent-9","agent_type":"code-audit-frontend"}')"
  assert_allowed
  dispatch code-audit-maintainer-node session-q
  assert_allowed
  [ "$(nrounds)" -eq 5 ]
  [ "$(state_field '.history.rounds[4].members | length')" -eq 2 ]
}

@test "a new session cannot reset a checkpoint: the deny repeats with a fresh pinned checkpoint and no round" {
  alf_sequence 6 5 4 3 2
  new_tree
  dispatch "$FRONTEND_MEMBER" session-b
  assert_denied
  dispatch "$FRONTEND_MEMBER" session-c
  assert_denied
  [ "$(state_field '[.history.checkpoints[] | select(.at_round == 5)] | length')" -eq 2 ]
  [ "$(state_field '.history.checkpoints[0].session_id')" = session-b ]
  [ "$(state_field '.history.checkpoints[1].session_id')" = session-c ]
  [ "$(state_field '.history.checkpoints[0].nonce')" != "$(state_field '.history.checkpoints[1].nonce')" ]
  [ "$(nrounds)" -eq 5 ]
}

# --- the evidence verdicts, through the hook ----------------------------------

# stalled_denied: the last-built sequence is stalled at round 3.
stalled_denied() {
  new_tree
  dispatch
  assert_denied
  reason | grep -qF -- "(rubric:stalled)"
  [ "$(state_field '.history.checkpoints[0].reason')" = rubric:stalled ]
  [ "$(state_field '.history.checkpoints[0].at_round')" -eq 3 ]
  [ "$(nrounds)" -eq 3 ]
}

next_allowed() {
  new_tree
  dispatch
  assert_allowed
  [ "$(state_field '.history.checkpoints | length')" -eq 0 ]
}

@test "evidence decides the next tree" {
  local row round_number unresolved_count
  for row in stalled-5-5-5 falling-5-4-4 partial-repair-6-5-4-3-2; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      stalled-5-5-5)
        alf_sequence 5 5 5
        stalled_denied
        ;;
      falling-5-4-4)
        alf_sequence 5 4 4
        next_allowed
        ;;
      partial-repair-6-5-4-3-2)
        # One key persists every round, and the run is never stopped.
        alf_fill f.txt 12 feature
        round_number=0
        for unresolved_count in 6 5 4 3 2; do
          round_number=$((round_number + 1))
          alf_set_line other.txt "$round_number" "round $round_number"
          alf_commit "round $round_number"
          dispatch
          assert_allowed
          alf_stamp "$round_number" $((10 * round_number))
          alf_sidecar "$FRONTEND_MEMBER" "$(alf_entries f.txt 1 "$unresolved_count")" $((10 * round_number + 1))
        done
        [ "$(nrounds)" -eq 5 ]
        [ "$(state_field '.history.checkpoints | length')" -eq 0 ]
        [ "$(state_field '[.history.rounds[0:4][].snapshot.verdict] | unique | join(",")')" = continue ]
        [ "$(state_field '.history.rounds[3].snapshot.A')" -eq 3 ]
        ;;
    esac
  done
}

@test "an answer to a checkpoint buys rounds" {
  local row
  for row in accept-after-stalled grant-2-at-round-5; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      accept-after-stalled)
        # One closing round, then the fallback denies.
        alf_sequence 5 5 5
        new_tree
        dispatch
        assert_denied
        alf_add_answer 1 accept
        dispatch
        assert_allowed
        [ "$(nrounds)" -eq 4 ]
        [ "$(state_field '.history.rounds[3].closing')" = true ]
        new_tree
        dispatch
        assert_denied
        reason | grep -qF -- "(fallback)"
        [ "$(nrounds)" -eq 4 ]
        ;;
      grant-2-at-round-5)
        # Exactly two more trees.
        alf_sequence 6 5 4 3 2
        alf_add_checkpoint 5 allowance
        alf_add_answer 1 grant 2
        new_tree
        dispatch
        assert_allowed
        new_tree
        dispatch
        assert_allowed
        [ "$(nrounds)" -eq 7 ]
        new_tree
        dispatch
        assert_denied
        [ "$(nrounds)" -eq 7 ]
        [ "$(state_field '.history.checkpoints | length')" -eq 2 ]
        [ "$(state_field '.history.checkpoints[1].at_round')" -eq 7 ]
        ;;
    esac
  done
}

# --- the knobs ------------------------------------------------------------------

# dispatch_trees <count>: that many new trees, each dispatched and allowed.
dispatch_trees() {
  local i
  for i in $(seq 1 "$1"); do
    new_tree
    dispatch
    assert_allowed
  done
}

@test "the knobs freeze the checkpoint line" {
  local row knob_value
  local rows=(set-at-round-1-to-2-and-1 both-unset raised-to-9-after-6 live-lowered-to-4-at-round-3 malformed)
  for row in "${rows[@]}"; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      set-at-round-1-to-2-and-1)
        # The checkpoint freezes at 2 and prints audit-grant 1; a grant buys one more.
        export GAIA_AUDIT_CHECKPOINT_ROUND=2 GAIA_AUDIT_GRANT_ROUNDS=1
        dispatch
        assert_allowed
        dispatch_trees 1
        new_tree
        dispatch
        assert_denied
        reason | grep -qxF -- "Grant (type exactly as the whole prompt): audit-grant 1"
        [ "$(nrounds)" -eq 2 ]
        alf_add_answer 1 grant 1
        dispatch
        assert_allowed
        [ "$(nrounds)" -eq 3 ]
        new_tree
        dispatch
        assert_denied
        [ "$(nrounds)" -eq 3 ]
        ;;
      both-unset)
        # The checkpoint is at 6 and the grant line is audit-grant 3.
        dispatch_trees 6
        new_tree
        dispatch
        assert_denied
        reason | grep -qxF -- "Grant (type exactly as the whole prompt): audit-grant 3"
        [ "$(state_field '.history.knobs.checkpoint_round')" -eq 6 ]
        ;;
      raised-to-9-after-6)
        # A raised knob never allows past the frozen checkpoint.
        dispatch_trees 6
        new_tree
        export GAIA_AUDIT_CHECKPOINT_ROUND=9
        dispatch
        assert_denied
        [ "$(nrounds)" -eq 6 ]
        ;;
      live-lowered-to-4-at-round-3)
        # One more tree, then denied.
        dispatch_trees 3
        export GAIA_AUDIT_CHECKPOINT_ROUND=4
        dispatch_trees 1
        new_tree
        dispatch
        assert_denied
        [ "$(nrounds)" -eq 4 ]
        ;;
      malformed)
        # A malformed value never allows past the default.
        dispatch_trees 6
        new_tree
        for knob_value in 0 -1 abc ""; do
          export GAIA_AUDIT_CHECKPOINT_ROUND="$knob_value"
          dispatch
          assert_denied
        done
        [ "$(nrounds)" -eq 6 ]
        ;;
    esac
  done
}

# --- the pull request link ------------------------------------------------------

@test "a branch state's lifecycle follows its pull request" {
  local row old_state
  local rows=(merged-then-reused-name lookup-returns-linked-merged gh-failure open-linked-onto-none renamed-same-open)
  for row in "${rows[@]}"; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      merged-then-reused-name)
        # A merged pull request's state moves to .closed and a reused branch name starts at round 1.
        alf_sequence 6 5 4 3 2
        jq '.pr = 100' "$ALF_STATE" >"$ALF_STATE.t" && mv "$ALF_STATE.t" "$ALF_STATE"
        printf '{"number":200,"state":"OPEN"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
        printf '{"state":"MERGED"}\n' >"$GH_STUB_STATE_DIRECTORY/pr-100.json"
        new_tree
        dispatch
        assert_allowed
        [ "$(nrounds)" -eq 1 ]
        [ "$(state_field '.pr')" -eq 200 ]
        [ "$(find "$ALF_ROOT/.gaia/local/protected/audit-loop/.closed" -name 'feat+loop.100.*.json' | wc -l | tr -d ' ')" -eq 1 ]
        ;;
      lookup-returns-linked-merged)
        # A branch lookup that returns the linked pull request as MERGED closes the state.
        alf_sequence 6 5 4 3 2
        jq '.pr = 100' "$ALF_STATE" >"$ALF_STATE.t" && mv "$ALF_STATE.t" "$ALF_STATE"
        printf '{"number":100,"state":"MERGED"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
        new_tree
        dispatch
        assert_allowed
        [ "$(nrounds)" -eq 1 ]
        [ "$(state_field '.pr')" = null ]
        [ "$(find "$ALF_ROOT/.gaia/local/protected/audit-loop/.closed" -name '*.json' | wc -l | tr -d ' ')" -eq 1 ]
        ;;
      gh-failure)
        # A gh failure keeps the history and the allowance.
        alf_sequence 6 5 4 3 2
        jq '.pr = 100' "$ALF_STATE" >"$ALF_STATE.t" && mv "$ALF_STATE.t" "$ALF_STATE"
        new_tree
        dispatch
        assert_denied
        [ "$(nrounds)" -eq 5 ]
        [ ! -d "$ALF_ROOT/.gaia/local/protected/audit-loop/.closed" ]
        ;;
      open-linked-onto-none)
        # An open pull request is linked onto a state that has none.
        new_tree
        printf '{"number":321,"state":"OPEN"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
        dispatch
        assert_allowed
        [ "$(state_field '.pr')" -eq 321 ]
        ;;
      renamed-same-open)
        # A renamed branch with the same open pull request carries history and allowance over.
        alf_branch old/name
        alf_sequence 6 5 4
        jq '.pr = 77' "$ALF_STATE" >"$ALF_STATE.t" && mv "$ALF_STATE.t" "$ALF_STATE"
        old_state="$ALF_STATE"
        alf_git branch -m new/name
        ALF_NORMALIZED_BRANCH=new/name
        ALF_STATE="$ALF_ROOT/.gaia/local/protected/audit-loop/new/name.json"
        printf '{"number":77,"state":"OPEN"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
        new_tree
        dispatch
        assert_allowed
        [ "$(nrounds)" -eq 4 ]
        [ "$(state_field '.branch')" = new/name ]
        [ "$(state_field '.key')" = branch:new/name ]
        [ "$(state_field '.history.rounds[0].raw_branch_slug')" != "$(gaia_key_slug new/name)" ]
        [ ! -e "$old_state" ]
        [ -f "$ALF_ROOT/.gaia/local/protected/audit-loop/new/name.d/round-1.stamp" ]
        ;;
    esac
  done
}

# --- corrupt state and missing tools --------------------------------------------

@test "an unusable state or environment denies naming the cause" {
  local row
  for row in detached-head invalid-json-and-schema-2 corrupt-state-same-tree jq-absent git-absent; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      detached-head)
        # It has no branch key.
        alf_git checkout -q --detach
        dispatch
        assert_denied
        reason | grep -qF -- "no branch key"
        [ ! -e "$ALF_ROOT/.gaia/local/protected/audit-loop/feat/loop.json" ]
        ;;
      invalid-json-and-schema-2)
        # Each names the cause and the repair, and the file is never touched.
        alf_sequence 6 5
        new_tree
        cp "$ALF_STATE" "$BATS_TEST_TMPDIR/orig"
        printf '{not json' >"$ALF_STATE"
        cp "$ALF_STATE" "$BATS_TEST_TMPDIR/bad1"
        dispatch
        assert_denied
        reason | grep -qF -- "invalid JSON"
        reason | grep -qF -- "mv '$ALF_STATE' '$ALF_STATE.corrupt-"
        cmp "$ALF_STATE" "$BATS_TEST_TMPDIR/bad1"
        jq '.schema = 2' "$BATS_TEST_TMPDIR/orig" >"$ALF_STATE"
        cp "$ALF_STATE" "$BATS_TEST_TMPDIR/bad2"
        dispatch
        assert_denied
        reason | grep -qF -- "schema 2"
        reason | grep -qF -- "outside Claude Code"
        cmp "$ALF_STATE" "$BATS_TEST_TMPDIR/bad2"
        ;;
      corrupt-state-same-tree)
        # Corrupt state denies even a same-tree dispatch.
        alf_sequence 6 5
        printf '{"schema":1}' >"$ALF_STATE"
        dispatch
        assert_denied
        ;;
      jq-absent)
        # A member dispatch is denied with exit 2 and a general-purpose dispatch is allowed.
        build_path "$BATS_TEST_TMPDIR/nojq" jq
        run env PATH="$BATS_TEST_TMPDIR/nojq" bash -c 'printf %s "$1" | /bin/bash "$2"' _ "$(payload "$FRONTEND_MEMBER" "$SID" "$ALF_ROOT" "$ALF_ROOT")" "$HOOK"
        [ "$status" -eq 2 ]
        grep -qF -- BLOCKED <<<"$output"
        grep -qF -- jq <<<"$output"
        run env PATH="$BATS_TEST_TMPDIR/nojq" bash -c 'printf %s "$1" | /bin/bash "$2"' _ "$(payload general-purpose "$SID" "$ALF_ROOT" "$ALF_ROOT")" "$HOOK"
        assert_allowed
        [ ! -e "$ALF_ROOT/.gaia/local/protected/audit-loop" ]
        ;;
      git-absent)
        # A member dispatch is denied with a message naming git.
        build_path "$BATS_TEST_TMPDIR/nogit" git
        run env PATH="$BATS_TEST_TMPDIR/nogit" bash -c 'printf %s "$1" | /bin/bash "$2"' _ "$(payload "$FRONTEND_MEMBER" "$SID" "$ALF_ROOT" "$ALF_ROOT")" "$HOOK"
        assert_denied
        reason | grep -qF -- "git is not on PATH"
        [ ! -e "$ALF_ROOT/.gaia/local/protected/audit-loop/feat/loop.json" ]
        ;;
    esac
  done
}

@test "a missing previous-round sidecar records unknown" {
  local row
  for row in allowed-below-the-allowance denied-at-the-allowance; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      allowed-below-the-allowance)
        alf_sequence 6 5 4
        rm -f "$ALF_ROOT"/.gaia/local/audit/*.findings.json
        new_tree
        dispatch
        assert_allowed
        [ "$(state_field '.history.rounds[2].snapshot.verdict')" = unknown ]
        [ "$(state_field '.history.rounds[2].snapshot.A')" = null ]
        [ "$(nrounds)" -eq 4 ]
        ;;
      denied-at-the-allowance)
        alf_sequence 6 5 4 3 2
        rm -f "$ALF_ROOT"/.gaia/local/audit/*.findings.json
        new_tree
        dispatch
        assert_denied
        [ "$(state_field '.history.rounds[4].snapshot.verdict')" = unknown ]
        [ "$(state_field '.history.rounds[4].snapshot.A')" = null ]
        ;;
    esac
  done
}

# failing_evaluator_hook <reason>: a copy of the hook whose sourced evaluator
# fails every round with exit 5 and the stderr line `audit-loop-eval: <reason>`.
# Every evaluator arm reachable from fixture data is caught earlier in the hook
# (the schema check, the dispositions check), so the failure is injected.
failing_evaluator_hook() {
  local scratch_directory="$BATS_TEST_TMPDIR/failing-evaluator"
  mkdir -p "$scratch_directory/.claude/hooks" "$scratch_directory/.gaia"
  ln -sfn "$REPO_ROOT/.claude/hooks/lib" "$scratch_directory/.claude/hooks/lib"
  cp "$HOOK" "$scratch_directory/.claude/hooks/audit-loop-bound.sh"
  cp -R "$REPO_ROOT/.gaia/scripts" "$scratch_directory/.gaia/scripts"
  printf 'gaia_loop_evaluate_round() { printf '"'"'audit-loop-eval: %s\\n'"'"' >&2; return 5; }\n' "$1" \
    >>"$scratch_directory/.gaia/scripts/audit-loop-eval.sh"
  HOOK="$scratch_directory/.claude/hooks/audit-loop-bound.sh"
}

@test "a round that cannot be evaluated denies naming the evaluator's reason, and records no round" {
  alf_sequence 3 3
  failing_evaluator_hook "injected evaluator reason"
  new_tree
  dispatch
  assert_denied
  case "$(reason)" in *"could not evaluate round 2"*"injected evaluator reason"*) ;; *) echo "reason: $(reason)"; return 1 ;; esac
  case "$(reason)" in *"audit-loop-eval:"*) echo "raw prefix leaked: $(reason)"; return 1 ;; esac
  [ "$(nrounds)" -eq 2 ]
}

# --- resolving the audited root --------------------------------------------------

@test "a worktree branch and a main checkout on one key accumulate rounds in one file" {
  alf_branch debt/42-fix
  linked_worktree wt1 worktree-debt+42-fix
  commit_in_worktree 1
  run_payload "$(payload "$FRONTEND_MEMBER" "$SID" "$WORKTREE_PATH" "$ALF_ROOT")"
  assert_allowed
  new_tree
  run_payload "$(payload "$FRONTEND_MEMBER" "$SID" "$ALF_ROOT" "$WORKTREE_PATH")"
  assert_allowed
  [ "$(nrounds)" -eq 2 ]
  [ ! -e "$ALF_ROOT/.gaia/local/protected/audit-loop/worktree-debt+42-fix.json" ]
  [ "$(state_field '.history.rounds[0].raw_branch_slug')" != "$(state_field '.history.rounds[1].raw_branch_slug')" ]
}

@test "the working root, not the cwd, decides the branch key" {
  local row payload_json missing="$BATS_TEST_TMPDIR/no-such-checkout"
  for row in prompt-names-feature-worktree prose-root-ending-in-period named-root-does-not-resolve; do
    echo "case: $row"
    fresh_fixture
    alf_git checkout -q main
    case "$row" in
      prompt-names-feature-worktree)
        # A cwd on main with a prompt naming a feature worktree records under the feature branch.
        linked_worktree wt2 feat/from-wt
        ALF_NORMALIZED_BRANCH=feat/from-wt
        ALF_STATE="$ALF_ROOT/.gaia/local/protected/audit-loop/feat/from-wt.json"
        commit_in_worktree 1
        run_payload "$(payload "$FRONTEND_MEMBER" "$SID" "$WORKTREE_PATH" "$ALF_ROOT")"
        assert_allowed
        [ -f "$ALF_STATE" ]
        [ "$(nrounds)" -eq 1 ]
        [ ! -e "$ALF_ROOT/.gaia/local/protected/audit-loop/main.json" ]
        ;;
      prose-root-ending-in-period)
        # A prose Working root ending in a period records under the named worktree, not the cwd.
        linked_worktree wt3 feat/prose
        ALF_STATE="$ALF_ROOT/.gaia/local/protected/audit-loop/feat/prose.json"
        commit_in_worktree 1
        payload_json="$(jq -n -c --arg member "$FRONTEND_MEMBER" --arg session_id "$SID" --arg root "$WORKTREE_PATH" --arg cwd "$ALF_ROOT" \
          '{session_id: $session_id, hook_event_name: "PreToolUse", tool_name: "Agent", cwd: $cwd,
            tool_input: {subagent_type: $member, prompt: ("Working root: " + $root + ". Audit the PR.")}}')"
        run_payload "$payload_json"
        assert_allowed
        [ -f "$ALF_STATE" ]
        [ "$(nrounds)" -eq 1 ]
        [ ! -e "$ALF_ROOT/.gaia/local/protected/audit-loop/main.json" ]
        ;;
      named-root-does-not-resolve)
        # It is denied naming the root and charges no round to the cwd.
        run_payload "$(payload "$FRONTEND_MEMBER" "$SID" "$missing" "$ALF_ROOT")"
        assert_denied
        reason | grep -qF -- "Working root: $missing"
        [ ! -e "$ALF_ROOT/.gaia/local/protected/audit-loop/main.json" ]
        ;;
    esac
  done
}

@test "colliding branch names a/b-c and a-b/c keep separate files" {
  alf_branch a/b-c
  new_tree
  dispatch
  assert_allowed
  first="$ALF_STATE"
  alf_branch a-b/c
  new_tree
  dispatch
  assert_allowed
  [ -f "$first" ]
  [ -f "$ALF_STATE" ]
  [ "$first" != "$ALF_STATE" ]
  [ "$(jq -r '.history.rounds | length' "$first")" -eq 1 ]
  [ "$(nrounds)" -eq 1 ]
}

@test "a denied dispatch from the main checkout records the session and the worktree it audited" {
  alf_git checkout -q main
  linked_worktree wt3 feat/denied-wt
  ALF_NORMALIZED_BRANCH=feat/denied-wt
  ALF_STATE="$ALF_ROOT/.gaia/local/protected/audit-loop/$ALF_NORMALIZED_BRANCH.json"
  local fake_object_id
  fake_object_id="$(printf 'a%.0s' $(seq 1 39))"
  alf_seed_state "$(jq -n -c --arg fake_object_id "$fake_object_id" '{rounds: [range(1; 6) | {round: ., tree: ($fake_object_id + (. | tostring)), commit: ($fake_object_id + (. | tostring)),
    raw_branch_slug: "x", dispatched_at: "2026-01-01T00:00:00Z", members: ["code-audit-frontend"], closing: false, snapshot: null}]}')"
  commit_in_worktree 1
  run_payload "$(payload "$FRONTEND_MEMBER" session-main "$WORKTREE_PATH" "$ALF_ROOT")"
  assert_denied
  [ "$(state_field '.history.checkpoints[0].session_id')" = session-main ]
  [ "$(state_field '.history.checkpoints[0].audited_root')" = "$WORKTREE_PATH" ]
}

# --- uncommitted work -----------------------------------------------------------

@test "a dirty checkout blocks only a new tree" {
  local row
  for row in new-tree-dirty-or-staged untracked-new-tree-then-dirty-same-tree; do
    echo "case: $row"
    fresh_fixture
    alf_sequence 6 5
    new_tree
    case "$row" in
      new-tree-dirty-or-staged)
        # A new tree on a dirty checkout is denied: commit the round first.
        printf 'edit\n' >>"$ALF_ROOT/base.txt"
        dispatch
        assert_denied
        reason | grep -qF -- "Commit the round first"
        [ "$(nrounds)" -eq 2 ]
        git -C "$ALF_ROOT" checkout -q -- base.txt
        printf 'staged\n' >"$ALF_ROOT/staged.txt"
        git -C "$ALF_ROOT" add staged.txt
        dispatch
        assert_denied
        ;;
      untracked-new-tree-then-dirty-same-tree)
        # Untracked files do not block a new tree, and a dirty tree does not block the same tree.
        printf 'x\n' >"$ALF_ROOT/untracked.txt"
        dispatch
        assert_allowed
        [ "$(nrounds)" -eq 3 ]
        printf 'edit\n' >>"$ALF_ROOT/base.txt"
        dispatch code-audit-maintainer-shell
        assert_allowed
        [ "$(nrounds)" -eq 3 ]
        ;;
    esac
  done
}

# --- the deadline ---------------------------------------------------------------

mk_slow_git() {
  SLOW="$BATS_TEST_TMPDIR/slowgit"
  mkdir -p "$SLOW"
  REAL_GIT="$(command -v git)"
  cat >"$SLOW/git" <<EOF
#!/bin/bash
for git_argument in "\$@"; do
  if [ "\$git_argument" = diff ]; then exec sleep 6.$$; fi
done
exec "$REAL_GIT" "\$@"
EOF
  chmod +x "$SLOW/git"
}

@test "a slow git past the deadline denies naming the deadline within about 2 seconds and leaves no child" {
  mk_slow_git
  new_tree
  export GAIA_AUDIT_LOOP_DEADLINE_SECONDS=1
  local start_seconds end_seconds
  start_seconds="$(date +%s)"
  run_payload "$(payload "$FRONTEND_MEMBER" "$SID" "$ALF_ROOT" "$ALF_ROOT")" "$SLOW"
  end_seconds="$(date +%s)"
  assert_denied
  reason | grep -qF -- "1s internal deadline"
  [ $((end_seconds - start_seconds)) -le 3 ]
  pgrep -f "sleep 6.$$" >/dev/null && return 1
  [ ! -e "$ALF_STATE" ]
  [ ! -e "$ALF_STATE.lock" ]
}

@test "a deadline override larger than the default is ignored and a smaller one is honoured" {
  mk_slow_git
  scratch_hook 2
  new_tree
  export GAIA_AUDIT_LOOP_DEADLINE_SECONDS=999
  run_payload "$(payload "$FRONTEND_MEMBER" "$SID" "$ALF_ROOT" "$ALF_ROOT")" "$SLOW"
  assert_denied
  reason | grep -qF -- "2s internal deadline"
  export GAIA_AUDIT_LOOP_DEADLINE_SECONDS=1
  run_payload "$(payload "$FRONTEND_MEMBER" "$SID" "$ALF_ROOT" "$ALF_ROOT")" "$SLOW"
  assert_denied
  reason | grep -qF -- "1s internal deadline"
  pgrep -f "sleep 6.$$" >/dev/null && return 1
  return 0
}

@test "a held state lock past the deadline denies and the holder's lock is untouched" {
  new_tree
  mkdir -p "$ALF_ROOT/.gaia/local/protected/audit-loop/feat"
  mkdir "$ALF_STATE.lock"
  export GAIA_AUDIT_LOOP_DEADLINE_SECONDS=2
  dispatch
  assert_denied
  reason | grep -qF -- "state lock"
  [ -d "$ALF_STATE.lock" ]
  [ ! -e "$ALF_STATE" ]
}

@test "a deadline reached while building the checkpoint recommendation names that step, the round and the elapsed time, not a git, gh or lock fault" {
  local slow_directory="$BATS_TEST_TMPDIR/slow-veto-git" real_git
  real_git="$(command -v git)"
  mkdir -p "$slow_directory"
  # In this run only the veto checks' batched diff passes --src-prefix=a/: every
  # earlier step runs at full speed and finishes well inside the 10s deadline under
  # parallel load, so the deadline lands in the recommendation.
  cat >"$slow_directory/git" <<EOF
#!/bin/bash
for git_argument in "\$@"; do
  if [ "\$git_argument" = --src-prefix=a/ ]; then exec sleep 14.$$; fi
done
exec "$real_git" "\$@"
EOF
  chmod +x "$slow_directory/git"
  new_tree
  seed_rounds 6 "$(sig_snap stalled true)"
  mkdir -p "$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH"
  jq -n -c '{version: 1, keys: [{member: "code-audit-frontend", finding_class: "rule/x", path: "f.txt", line: 1, effective_from_round: 2}]}' \
    >"$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH/vetoes.json"
  below
  export GAIA_AUDIT_LOOP_DEADLINE_SECONDS=10
  run_payload "$(unit_payload "$SIDU")" "$slow_directory"
  assert_denied
  reason | grep -qF -- "10s internal deadline" || { reason; return 1; }
  reason | grep -qF -- "while building the checkpoint recommendation for round 6" || { reason; return 1; }
  reason | grep -qE -- "\((1[0-9]|[2-9][0-9])s elapsed\)" || { reason; return 1; }
  reason | grep -qF -- "slow git or gh call" && return 1
  pgrep -f "sleep 14.$$" >/dev/null && return 1
  [ ! -e "$ALF_STATE.lock" ]
}

# --- concurrency ----------------------------------------------------------------

@test "parallel dispatches keep one round per tree and lose no tree" {
  local row member i payload_json main_payload worktree_payload
  for row in five-members-one-new-tree two-checkouts-one-key-different-trees; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      five-members-one-new-tree)
        # Five members dispatched at once on one new tree produce one round holding all five.
        new_tree
        i=0
        payload_json="$(payload x "$SID" "$ALF_ROOT" "$ALF_ROOT")"
        for member in code-audit-frontend code-audit-github-workflows code-audit-maintainer-node code-audit-maintainer-shell code-audit-extra; do
          i=$((i + 1))
          (printf '%s' "$payload_json" | jq -c --arg member "$member" '.tool_input.subagent_type = $member' |
            env PATH="$STUB_BIN:$PATH" GH_STUB_DIRECTORY="$GH_STUB_STATE_DIRECTORY" bash "$HOOK" >"$BATS_TEST_TMPDIR/out.$i" 2>&1) &
        done
        wait
        for i in 1 2 3 4 5; do
          [ ! -s "$BATS_TEST_TMPDIR/out.$i" ] || { printf 'out.%s: %s\n' "$i" "$(cat "$BATS_TEST_TMPDIR/out.$i")" >&2; return 1; }
        done
        [ "$(nrounds)" -eq 1 ]
        [ "$(state_field '.history.rounds[0].members | length')" -eq 5 ]
        ;;
      two-checkouts-one-key-different-trees)
        # Two checkouts of one key dispatching at once on different trees never lose a tree.
        alf_branch feat/x
        linked_worktree wtc worktree-feat+x
        new_tree
        commit_in_worktree 1
        main_payload="$(payload "$FRONTEND_MEMBER" s1 "$ALF_ROOT" "$ALF_ROOT")"
        worktree_payload="$(payload "$FRONTEND_MEMBER" s2 "$WORKTREE_PATH" "$WORKTREE_PATH")"
        (printf '%s' "$main_payload" | env PATH="$STUB_BIN:$PATH" GH_STUB_DIRECTORY="$GH_STUB_STATE_DIRECTORY" bash "$HOOK" >"$BATS_TEST_TMPDIR/o1" 2>&1) &
        (printf '%s' "$worktree_payload" | env PATH="$STUB_BIN:$PATH" GH_STUB_DIRECTORY="$GH_STUB_STATE_DIRECTORY" bash "$HOOK" >"$BATS_TEST_TMPDIR/o2" 2>&1) &
        wait
        [ ! -s "$BATS_TEST_TMPDIR/o1" ]
        [ ! -s "$BATS_TEST_TMPDIR/o2" ]
        [ "$(nrounds)" -eq 2 ]
        [ "$(state_field '.history.rounds | map(.tree) | unique | length')" -eq 2 ]
        ;;
    esac
  done
}

# --- scope ----------------------------------------------------------------------

@test "non-member dispatches exit 0 silently and create no state directory" {
  local subagent_type
  for subagent_type in general-purpose Explore code-reviewer; do
    run_payload "$(payload "$subagent_type" "$SID" "$ALF_ROOT" "$ALF_ROOT")"
    assert_allowed
  done
  run_payload "$(jq -n -c --arg cwd "$ALF_ROOT" '{session_id: "s", tool_name: "Agent", cwd: $cwd, tool_input: {prompt: "x"}}')"
  assert_allowed
  run_payload "$(payload "$FRONTEND_MEMBER" "$SID" "$ALF_ROOT" "$ALF_ROOT" | jq -c '.tool_name = "Bash"')"
  assert_allowed
  [ ! -e "$ALF_ROOT/.gaia/local/protected/audit-loop" ]
}

@test "the Task tool name is bound like Agent" {
  run_payload "$(payload "$FRONTEND_MEMBER" "$SID" "$ALF_ROOT" "$ALF_ROOT" | jq -c '.tool_name = "Task"')"
  assert_allowed
  [ "$(nrounds)" -eq 1 ]
}

# --- fork pull requests ---------------------------------------------------------
#
# A dispatch that would record a round asks gh whether the audited checkout's
# pull request is a fork. The stub's answer comes from $GH_STUB_STATE_DIRECTORY/cross-repository
# (see setup).

# bats test_tags=protected
@test "UAT-010: a dispatch for a fork pull request is denied with the refusal and records no round" {
  local message
  printf '{"number":34,"state":"OPEN"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
  printf 'true\n' >"$GH_STUB_STATE_DIRECTORY/cross-repository"
  dispatch
  assert_denied
  message="$(bash -c '. "$1"; printf "%s" "$GAIA_CROSS_REPO_REFUSAL_MESSAGE"' _ "$REPO_ROOT/.claude/hooks/lib/cross-repo-refusal.sh")"
  reason | grep -qF -- "$message"
  grep -qxF -- 'pr view --json isCrossRepository --jq .isCrossRepository' "$GH_STUB_STATE_DIRECTORY/calls.log"
  [ ! -f "$ALF_STATE" ]
}

@test "UAT-010: a same-repo pull request is allowed and records its round, and a gh that cannot say whether it is a fork denies naming the failure" {
  local row
  for row in same-repo gh-cannot-answer; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      same-repo)
        printf '{"number":34,"state":"OPEN"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
        printf 'false\n' >"$GH_STUB_STATE_DIRECTORY/cross-repository"
        dispatch
        assert_allowed
        [ "$(nrounds)" -eq 1 ]
        ;;
      gh-cannot-answer)
        printf 'fail\n' >"$GH_STUB_STATE_DIRECTORY/cross-repository"
        dispatch
        assert_denied
        reason | grep -qF -- 'cannot tell whether the pull request'
        reason | grep -qF -- 'HTTP 502: Bad Gateway'
        reason | grep -qF -- 'push the branch to origin'
        [ ! -f "$ALF_STATE" ]
        ;;
    esac
  done
}

# --- the light reviewer -----------------------------------------------------------
#
# A light review is checked (audited root, dirty checkout, fork) but never
# counted: it opens no round and never touches the state file.

LIGHT_MEMBER=audit-light-reviewer

# light_payload_in_unit: a light dispatch carrying the caller fields a unit's dispatch has.
light_dispatch_in_unit() {
  run_payload "$(payload "$LIGHT_MEMBER" "$SID" "${1:-$ALF_ROOT}" "$ALF_ROOT" '{"agent_id":"agent-7","agent_type":"audit-loop-unit"}')"
}

@test "light: a dispatch on a new tree inside a unit is allowed and leaves the state file byte-identical, and a member right after still records its round" {
  alf_sequence 6 5
  new_tree
  cp "$ALF_STATE" "$BATS_TEST_TMPDIR/state-before.json"
  light_dispatch_in_unit
  assert_allowed
  cmp -s "$BATS_TEST_TMPDIR/state-before.json" "$ALF_STATE"
  [ "$(nrounds)" -eq 2 ]
  dispatch "$FRONTEND_MEMBER"
  assert_allowed
  [ "$(nrounds)" -eq 3 ]
  [ "$(state_field '.history.rounds[2].members | join(",")')" = "$FRONTEND_MEMBER" ]
}

@test "light: a dispatch that is the first on a branch creates no state file" {
  light_dispatch_in_unit
  assert_allowed
  [ ! -e "$ALF_STATE" ]
  [ ! -e "$ALF_ROOT/.gaia/local/protected/audit-loop" ]
}

@test "light: a dispatch past a recorded checkpoint is allowed and records nothing" {
  alf_sequence 6 5 4 3 2
  new_tree
  dispatch "$FRONTEND_MEMBER" session-b
  assert_denied
  new_tree
  cp "$ALF_STATE" "$BATS_TEST_TMPDIR/state-before.json"
  light_dispatch_in_unit
  assert_allowed
  cmp -s "$BATS_TEST_TMPDIR/state-before.json" "$ALF_STATE"
  [ "$(nrounds)" -eq 5 ]
}

@test "light: a dispatch is refused on a dirty checkout or an unresolvable root" {
  local row missing="$BATS_TEST_TMPDIR/no-such-checkout"
  for row in dirty-then-staged named-root-does-not-resolve no-root-and-relative-cwd; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      dirty-then-staged)
        # A dirty audited checkout is denied, staged edits included.
        alf_sequence 6 5
        new_tree
        printf 'edit\n' >>"$ALF_ROOT/base.txt"
        light_dispatch_in_unit
        assert_denied
        reason | grep -qF -- "uncommitted tracked changes"
        reason | grep -qF -- "Commit the round first"
        git -C "$ALF_ROOT" add base.txt
        light_dispatch_in_unit
        assert_denied
        git -C "$ALF_ROOT" reset -q base.txt
        git -C "$ALF_ROOT" checkout -q -- base.txt
        light_dispatch_in_unit
        assert_allowed
        ;;
      named-root-does-not-resolve)
        light_dispatch_in_unit "$missing"
        assert_denied
        reason | grep -qF -- "Working root: $missing"
        ;;
      no-root-and-relative-cwd)
        run_payload "$(jq -n -c --arg member "$LIGHT_MEMBER" '{session_id: "s", hook_event_name: "PreToolUse", tool_name: "Agent", cwd: "relative",
          tool_input: {subagent_type: $member, prompt: "Review the change."}}')"
        assert_denied
        reason | grep -qF -- "cannot resolve the audited checkout"
        ;;
    esac
  done
}

@test "light: untracked files do not block a dispatch" {
  printf 'x\n' >"$ALF_ROOT/untracked.txt"
  light_dispatch_in_unit
  assert_allowed
}

@test "light: a fork pull request is denied with the refusal, a gh that cannot say is denied naming the failure, and a same-repo one is allowed" {
  local row message
  message="$(bash -c '. "$1"; printf "%s" "$GAIA_CROSS_REPO_REFUSAL_MESSAGE"' _ "$REPO_ROOT/.claude/hooks/lib/cross-repo-refusal.sh")"
  for row in fork gh-cannot-answer same-repo; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      fork)
        printf '{"number":34,"state":"OPEN"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
        printf 'true\n' >"$GH_STUB_STATE_DIRECTORY/cross-repository"
        light_dispatch_in_unit
        assert_denied
        reason | grep -qF -- "$message"
        [ ! -f "$ALF_STATE" ]
        ;;
      gh-cannot-answer)
        printf 'fail\n' >"$GH_STUB_STATE_DIRECTORY/cross-repository"
        light_dispatch_in_unit
        assert_denied
        reason | grep -qF -- 'cannot tell whether the pull request'
        reason | grep -qF -- 'HTTP 502: Bad Gateway'
        ;;
      same-repo)
        printf '{"number":34,"state":"OPEN"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
        printf 'false\n' >"$GH_STUB_STATE_DIRECTORY/cross-repository"
        light_dispatch_in_unit
        assert_allowed
        ;;
    esac
  done
}

# --- the unit gate ----------------------------------------------------------------
#
# K, the line defaults and the hard cap come from the libs the suite sources in
# setup (GAIA_CONTEXT_UNIT_ROUNDS, DEFAULT_ASK_TOKENS, DEFAULT_LINE,
# GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT, _GAIA_LOOP_HARD_CAP), never from literals.
# A context reading is keyed by a UUID session id; the plain ids the cases
# above use read as `missing`, which is the round-count fallback.

SIDU=0a1b2c3d-1111-4222-8333-444455556666
SIDV=0a1b2c3d-2222-4222-8333-444455556666
IN_UNIT='{"agent_id":"a0b1c2d3e4f5a6b7c","agent_type":"audit-loop-unit"}'

# write_context_reading <tokens> <window> [age-seconds] [session]: write that session's reading.
write_context_reading() {
  local token_count="$1" window_size="$2" age="${3:-0}" session_id="${4:-$SIDU}"
  gaia_context_write "$ALF_ROOT" "$session_id" "$((token_count * 100 / window_size))" "$token_count" "$window_size" "$(($(date +%s) - age))"
}

# below / above: a fresh 1M-window reading one token either side of the default line.
below() { write_context_reading $((DEFAULT_LINE - 1)) 1000000 0 "${1:-$SIDU}"; }
above() { write_context_reading "$DEFAULT_LINE" 1000000 0 "${1:-$SIDU}"; }

# unit_payload <session> [extra-json]: an audit-loop-unit dispatch whose brief
# carries the fixture root.
unit_payload() {
  local extra="${2-}"
  [ -n "$extra" ] || extra='{}'
  jq -n -c --arg session_id "$1" --arg root "$ALF_ROOT" --argjson extra "$extra" \
    '{session_id: $session_id, hook_event_name: "PreToolUse", tool_name: "Agent", cwd: $root,
      tool_input: {subagent_type: "audit-loop-unit",
        prompt: ("Run one audit unit.\nWorking root: " + $root + "\nUnit: 1\nStart round: 1")}} + $extra'
}

unit_dispatch() {
  run_payload "$(unit_payload "${1:-$SIDU}")"
}

# nested [member] [session]: a member dispatch made from inside a unit.
nested() {
  run_payload "$(payload "${1:-$FRONTEND_MEMBER}" "${2:-$SIDU}" "$ALF_ROOT" "$ALF_ROOT" "$IN_UNIT")"
}

# main_member [member] [session]: a member dispatch from the main thread.
main_member() {
  run_payload "$(payload "${1:-$FRONTEND_MEMBER}" "${2:-$SIDU}" "$ALF_ROOT" "$ALF_ROOT")"
}

minimum_of() {
  if [ "$1" -lt "$2" ]; then printf '%s\n' "$1"; else printf '%s\n' "$2"; fi
}

# seed_rounds <n> <last-snapshot-json>: n recorded rounds on stand-in trees with
# frozen default knobs; every earlier snapshot is a plain continue.
seed_rounds() {
  local object_id_prefix
  object_id_prefix="$(printf 'a%.0s' $(seq 1 37))"
  alf_seed_state "$(jq -n -c --arg object_id_prefix "$object_id_prefix" --argjson round_count "$1" --argjson last "$2" '{knobs: {checkpoint_round: 6, grant_rounds: 3},
    rounds: [range(1; $round_count + 1) | {round: ., tree: ($object_id_prefix + ((100 + .) | tostring)), commit: ($object_id_prefix + ((100 + .) | tostring)),
      raw_branch_slug: "x", dispatched_at: "2026-01-01T00:00:00Z", members: ["code-audit-frontend"], closing: false,
      snapshot: (if . == $round_count then $last else {verdict: "continue", A: 1} end)}]}')"
}

# sig_snap <signal> <eligible>: a stored snapshot holding exactly one signal.
sig_snap() {
  jq -n -c --arg signal "$1" --argjson accept_eligible "$2" \
    '{verdict: (if $signal == "quiet" or $signal == "enriching" or $signal == "stalled" then $signal else "continue" end),
      A: (if $signal == "quiet" then 0 else 1 end), counted_keys: [], raw_count: 1, waived_count: 0,
      signals: {($signal): true}, accept_eligible: $accept_eligible, accept_reasons: [$signal]}'
}

# assert_pinned <trigger>: the last run is a checkpoint deny; the latest
# checkpoint carries a nonce and a pinned question for <trigger>, and the deny
# prints that question verbatim with the asking instruction and the typed line.
assert_pinned() {
  local denial_reason pinned_question
  assert_denied
  denial_reason="$(reason)"
  case "$denial_reason" in "BLOCKED: audit checkpoint"*) ;; *) printf 'not a checkpoint deny: %s\n' "$denial_reason" >&2; return 1 ;; esac
  [ "$(state_field '.history.checkpoints | last | .trigger')" = "$1" ]
  [ "$(state_field '.history.checkpoints | last | .reason')" = "$1" ]
  [[ "$(state_field '.history.checkpoints | last | .nonce')" =~ ^[0-9a-f]{16}$ ]] || return 1
  [ "$(state_field '.history.checkpoints | last | .question.questions[0].options | length')" -ge 2 ]
  [ "$(state_field '[.history.checkpoints | last | .question.questions[0].options[].label | sub(" \\(Recommended\\)$"; "")] | index("Stop and file the remainder") != null')" = true ]
  pinned_question="$(state_field '.history.checkpoints | last | .question | tojson')"
  printf '%s\n' "$denial_reason" | grep -qxF -- "$pinned_question"
  printf '%s\n' "$denial_reason" | grep -qF -- AskUserQuestion
  printf '%s\n' "$denial_reason" | grep -qF -- audit-grant
}

# assert_handoff <trigger>: the last run is a hand-off checkpoint deny; the
# latest checkpoint carries a nonce, a pinned question for <trigger> and
# `handoff: true`, and the deny prints the hand-off lines and both typed lines
# in place of the question, with no park line.
assert_handoff() {
  local denial_reason
  assert_denied
  denial_reason="$(reason)"
  case "$denial_reason" in "BLOCKED: audit checkpoint"*) ;; *) printf 'not a checkpoint deny: %s\n' "$denial_reason" >&2; return 1 ;; esac
  [ "$(state_field '.history.checkpoints | last | [.trigger, .reason, .handoff] | map(tostring) | join(" ")')" = "$1 $1 true" ]
  [[ "$(state_field '.history.checkpoints | last | .nonce')" =~ ^[0-9a-f]{16}$ ]] || return 1
  [ "$(state_field '.history.checkpoints | last | .question.questions[0].options | length')" -ge 2 ]
  [ "$(gaia_loop_handoff_instructions | wc -l | tr -d ' ')" -eq 4 ]
  [ "$(grep -cxFf <(gaia_loop_handoff_instructions) <<<"$denial_reason")" -eq 4 ]
  printf '%s\n' "$denial_reason" | grep -qxF -- "Grant (type exactly as the whole prompt): $(gaia_loop_grant_line "$GAIA_CONTEXT_UNIT_ROUNDS")"
  printf '%s\n' "$denial_reason" | grep -qxF -- "Accept (type exactly as the whole prompt): $(gaia_loop_accept_line)"
  ! printf '%s\n' "$denial_reason" | grep -qF -- 'Unattended run' || return 1
  ! printf '%s\n' "$denial_reason" | grep -qF -- 'AskUserQuestion' || return 1
  ! printf '%s\n' "$denial_reason" | grep -qxF -- "$(state_field '.history.checkpoints | last | .question | tojson')" || return 1
}

# deny_prefix <prefix>: the last run denied with a reason starting <prefix>.
deny_prefix() {
  assert_denied
  case "$(reason)" in "$1"*) ;; *) printf 'want prefix %s, got: %s\n' "$1" "$(reason)" >&2; return 1 ;; esac
}

# scratch_copy: point HOOK at a copy of the hook whose scripts directory is a
# real copy of the files the hook loads, so a case can remove or stub one.
scratch_copy() {
  local scratch_directory="$BATS_TEST_TMPDIR/scratch-copy" script_name
  rm -rf "$scratch_directory"
  mkdir -p "$scratch_directory/.claude/hooks" "$scratch_directory/.gaia/scripts"
  for script_name in audit-loop-state-lib.sh exclusive-lock-lib.sh branch-authorship-lib.sh filing-outcomes-lib.sh branch-name-lib.sh main-root-lib.sh audit-key-lib.sh context-checkpoint-lib.sh \
    audit-loop-eval.sh audit-loop-signals-lib.sh audit-loop-automatic-lib.sh audit-triage-lib.sh audit-veto-lib.sh audit-veto-spans-lib.sh audit-loop-stop-lib.sh audit-loop-allowance-lib.sh audit-loop-round-lib.sh audit-loop-report-lib.sh audit-budget-lib.sh audit-dispositions-check.sh audit-dispositions-grade-lib.sh audit-dispositions-snapshot-lib.sh audit-pr-sections-lib.sh audit-record-residual-lib.sh audit-recorded-decision-lib.sh audit-decided-unattended-lib.sh pr-body-sections-lib.sh autonomy-lib.sh audit-member-digest.sh; do
    cp "$REPO_ROOT/.gaia/scripts/$script_name" "$scratch_directory/.gaia/scripts/$script_name"
  done
  ln -sfn "$REPO_ROOT/.claude/hooks/lib" "$scratch_directory/.claude/hooks/lib"
  cp "$BOUND_HOOK" "$scratch_directory/.claude/hooks/audit-loop-bound.sh"
  HOOK="$scratch_directory/.claude/hooks/audit-loop-bound.sh"
  SCRATCH_SCRIPTS="$scratch_directory/.gaia/scripts"
}

# settings <ask_tokens> <ask_window_pct>: the machine-local line override.
settings() {
  mkdir -p "$ALF_ROOT/.gaia/local/protected"
  jq -n -c --argjson ask_tokens "$1" --argjson ask_window_percent "$2" '{version: 1, context_checkpoint: {ask_tokens: $ask_tokens, ask_window_pct: $ask_window_percent}}' \
    >"$ALF_ROOT/.gaia/local/protected/checkpoint-override.json"
}

@test "fast path: a general-purpose dispatch exits 0 silently without touching the context directory" {
  local context_directory
  context_directory="$(dirname "$(gaia_context_file "$ALF_ROOT" "$SIDU")")"
  mkdir -p "$context_directory"
  chmod 000 "$context_directory"
  run_payload "$(payload general-purpose "$SIDU" "$ALF_ROOT" "$ALF_ROOT")"
  chmod 755 "$context_directory"
  assert_allowed
  [ ! -e "$ALF_ROOT/.gaia/local/protected/audit-loop" ]
}

# bats test_tags=protected
@test "jq absent refuses a unit dispatch with exit 2 and allows a general-purpose one" {
  build_path "$BATS_TEST_TMPDIR/nojq" jq
  run env PATH="$BATS_TEST_TMPDIR/nojq" bash -c 'printf %s "$1" | /bin/bash "$2"' _ "$(unit_payload "$SIDU")" "$HOOK"
  [ "$status" -eq 2 ]
  grep -qF -- BLOCKED <<<"$output"
  run env PATH="$BATS_TEST_TMPDIR/nojq" bash -c 'printf %s "$1" | /bin/bash "$2"' _ "$(payload general-purpose "$SIDU" "$ALF_ROOT" "$ALF_ROOT")" "$HOOK"
  assert_allowed
}

@test "the first unit on a fresh branch creates the state with knobs, line config and one unit, and no round" {
  printf '{"number":51,"state":"OPEN"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
  below
  unit_dispatch
  assert_allowed
  [ "$(nrounds)" -eq 0 ]
  [ "$(state_field '.pr')" -eq 51 ]
  [ "$(state_field '.history.knobs.checkpoint_round')" -eq 6 ]
  [ "$(state_field '.history.context_config.ask_tokens')" -eq "$DEFAULT_ASK_TOKENS" ]
  [ "$(state_field '.history.context_config.ask_window_pct')" -eq "$GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT" ]
  [ "$(state_field '.history.units | length')" -eq 1 ]
  [ "$(state_field '.history.units[0].start_round')" -eq 1 ]
  [ "$(state_field '.history.units[0].through_round')" -eq "$GAIA_CONTEXT_UNIT_ROUNDS" ]
  [ "$(state_field '.history.units[0].admitted_on')" = context ]
  [ "$(state_field '.history.units[0].session_id')" = "$SIDU" ]
}

@test "the first unit on a dirty checkout is denied with the uncommitted-changes text and creates no state" {
  below
  printf 'edit\n' >>"$ALF_ROOT/base.txt"
  unit_dispatch
  assert_denied
  reason | grep -qF -- "Commit the round first"
  [ ! -e "$ALF_STATE" ]
}

@test "a unit after 6 rounds below the line gets a K-round window; its members open exactly those rounds, then the window denies" {
  local unit_rounds="$GAIA_CONTEXT_UNIT_ROUNDS" through round_number
  through="$(minimum_of $((6 + unit_rounds)) "$_GAIA_LOOP_HARD_CAP")"
  alf_sequence 6 5 4 3 2 1
  alf_state_edit '.history.knobs.checkpoint_round = 6'
  below
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.units[-1] | [.start_round, .k, .through_round, .admitted_on] | map(tostring) | join(" ")')" = "7 $unit_rounds $through context" ]
  [ "$(state_field '.history.checkpoints | length')" -eq 0 ]
  round_number=7
  while [ "$round_number" -le "$through" ]; do
    new_tree
    nested
    assert_allowed
    [ "$(nrounds)" -eq "$round_number" ]
    round_number=$((round_number + 1))
  done
  new_tree
  nested
  if [ "$through" -lt "$_GAIA_LOOP_HARD_CAP" ]; then
    deny_prefix "BLOCKED: audit window"
    reason | grep -qF -- "rounds 7 through $through"
    reason | grep -qF -- "window-end"
    [ "$(state_field '.history.checkpoints | length')" -eq 0 ]
  else
    assert_pinned cap
  fi
  [ "$(nrounds)" -eq "$through" ]
}

@test "context readings and signals decide the unit window" {
  local row nonce elig want mode reading_file signal
  for row in reading-at-the-line reading-with-a-setting-in-the-text unusable-reading-falls-back signals-below-the-line; do
    echo "case: $row"
    fresh_fixture
    case "$row" in
      reading-at-the-line)
        # A reading at the line denies the unit with a hand-off context
        # checkpoint: the question is pinned for a typed line, never asked.
        alf_sequence 6 5
        above
        unit_dispatch
        assert_handoff context
        nonce="$(state_field '.history.checkpoints[-1].nonce')"
        elig="$(state_field '.history.rounds[1].snapshot.accept_eligible // false')"
        want="$(gaia_loop_pinned_question feat/loop "$nonce" 2 "$GAIA_CONTEXT_UNIT_ROUNDS" "$elig" false context "fresh $DEFAULT_LINE 1000000" grant "$DEFAULT_LINE")"
        [ "$(state_field '.history.checkpoints[-1].question | tojson')" = "$want" ]
        [[ "$(state_field '.history.checkpoints[-1].question.questions[0].question')" == *"(context), context "[0-9]*"% ("[0-9]*"k of 1000k window). How should"* ]]
        [ "$(state_field '.history.checkpoints[-1].at_round')" -eq 2 ]
        [ "$(state_field '.history.units // [] | length')" -eq 0 ]
        ;;
      reading-with-a-setting-in-the-text)
        # A reading that stores the auto-compact setting puts it in the
        # question text, the figure Claude Code's own meter shows.
        local setting compaction
        setting="$(gaia_context_compaction_setting_on_window auto 1000000)"
        compaction="$(gaia_context_compaction_from_setting "$setting" 1000000)"
        alf_sequence 6 5
        gaia_context_write "$ALF_ROOT" "$SIDU" "$((DEFAULT_LINE * 100 / setting))" "$DEFAULT_LINE" 1000000 "$(date +%s)" "$compaction" "$setting"
        unit_dispatch
        assert_handoff context
        nonce="$(state_field '.history.checkpoints[-1].nonce')"
        elig="$(state_field '.history.rounds[1].snapshot.accept_eligible // false')"
        want="$(gaia_loop_pinned_question feat/loop "$nonce" 2 "$GAIA_CONTEXT_UNIT_ROUNDS" "$elig" false context "fresh $DEFAULT_LINE 1000000" grant "$DEFAULT_LINE" "" "$compaction" "$setting")"
        [ "$(state_field '.history.checkpoints[-1].question | tojson')" = "$want" ]
        [[ "$(state_field '.history.checkpoints[-1].question.questions[0].question')" == *"(context), context "[0-9]*"% ("[0-9]*"k of $((setting / 1000))k). How should"* ]]
        ;;
      unusable-reading-falls-back)
        # Missing, stale, future-dated and garbage readings fall back to the
        # round count: allowed at 5 used, denied at 6.
        reading_file="$(gaia_context_file "$ALF_ROOT" "$SIDU")"
        for mode in missing stale future garbage; do
          rm -f "$reading_file" "$ALF_STATE"
          rm -rf "${ALF_STATE%.json}.d"
          seed_rounds 5 '{"verdict":"continue","A":1}'
          case "$mode" in
            missing) ;;
            stale) write_context_reading 1000 1000000 $((GAIA_CONTEXT_FRESH_SECONDS + 60)) ;;
            future) write_context_reading 1000 1000000 -3600 ;;
            garbage) mkdir -p "${reading_file%/*}" && printf '{garbage' >"$reading_file" ;;
          esac
          unit_dispatch
          assert_allowed
          [ "$(state_field '.history.units[-1] | [.admitted_on, .start_round, .through_round] | map(tostring) | join(" ")')" = "fallback 6 6" ]
          seed_rounds 6 '{"verdict":"continue","A":1}'
          unit_dispatch
          assert_pinned fallback
        done
        reason | grep -qF -- "/autonomy-park.sh --reason audit-checkpoint --pr <n> --root $ALF_ROOT\`; when the park exits non-zero, print the Grant line above before stopping"
        ;;
      signals-below-the-line)
        # Below the line each denying signal denies the unit's decision and
        # quiet alone does not: a signal whose recommendation is the in-session
        # grant continues automatically, the rest pin; the cap pins both
        # grants, accept or type-accept, and stop.
        below
        for signal in stalled reintroduced waiver-drift; do
          seed_rounds 6 "$(sig_snap "$signal" true)"
          unit_dispatch
          assert_pinned "rubric:$signal"
        done
        for signal in enriching nitpicky small-tail; do
          seed_rounds 6 "$(sig_snap "$signal" true)"
          unit_dispatch
          assert_allowed
          [ "$(state_field '.history.units[-1] | [.admitted_on, .automatic, .start_round] | map(tostring) | join(" ")')" = "grant true 7" ]
          [ "$(state_field '.history.checkpoints | length')" -eq 0 ]
        done
        seed_rounds 6 "$(sig_snap quiet true)"
        unit_dispatch
        assert_allowed
        seed_rounds "$_GAIA_LOOP_HARD_CAP" "$(sig_snap cap true)"
        unit_dispatch
        assert_pinned cap
        [ "$(state_field '[.history.checkpoints[-1].question.questions[0].options[].label] | join("|")')" = "Continue audit in this session (Recommended)|Continue audit in a new session|Accept the remainder|Stop and file the remainder" ]
        seed_rounds "$_GAIA_LOOP_HARD_CAP" "$(sig_snap cap false)"
        unit_dispatch
        assert_pinned cap
        [ "$(state_field '[.history.checkpoints[-1].question.questions[0].options[].label] | join("|")')" = "Continue audit in this session (Recommended)|Continue audit in a new session|Type audit-accept instead|Stop and file the remainder" ]
        ;;
    esac
  done
}

# head_marker: a one-member roster and that member's earned marker for its digest at HEAD's tree.
head_marker() {
  local digest
  printf 'auditors:\n  - name: code-audit-frontend\n    globs:\n      - "**"\n    audience: adopter\n    default: true\n' >"$ALF_ROOT/.gaia/audit-ci.yml"
  digest="$(bash "$REPO_ROOT/.gaia/scripts/audit-member-digest.sh" --root "$ALF_ROOT" --member "$FRONTEND_MEMBER" --ref "$(alf_git rev-parse 'HEAD^{tree}')")" || return 1
  jq -n -c --arg digest "$digest" --arg member "$FRONTEND_MEMBER" '{digest: $digest, member: $member, provenance: "earned"}' \
    >"$ALF_ROOT/.gaia/local/audit/$digest.ok"
}

# first_pinned_label: the leading option of the latest checkpoint's pinned question.
first_pinned_label() { state_field '.history.checkpoints | last | .question.questions[0].options[0].label'; }

@test "a checkpoint after the fixer refused the same fix two rounds running names it and leads with State the rule" {
  local run_folder="$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH" fixtures="$REPO_ROOT/.gaia/scripts/tests/fixtures/audit-loop-disputes"
  alf_sequence 6 5 4 3 2
  mkdir -p "$run_folder"
  cp "$fixtures/fixer-5-audit.json" "$run_folder/fixer-4-audit.json"
  cp "$fixtures/fixer-6-audit.json" "$run_folder/fixer-5-audit.json"
  # Round 5's own sidecar findings (f.txt lines 1 and 2) need entries too, or the dispositions check denies first.
  jq '.round = 5 | .entries += [1, 2 | {member: "code-audit-frontend", finding_class: "rule/x", path: "f.txt", line: ., disposition: "fix", reason: "fixed"}]' \
    "$fixtures/dispositions-6.json" >"$run_folder/dispositions-5.json"
  new_tree
  dispatch "$FRONTEND_MEMBER" session-b
  assert_denied
  [ "$(first_pinned_label)" = "State the rule, then continue (Recommended)" ]
  [[ "$(state_field '.history.checkpoints | last | .question.questions[0].question')" == *"until a rule requires them: (1) apps/web/app/utils/http.server.ts:7 (major) \"needs a requirement: honour X-Forwarded-Proto"*"If no rule should require them, pick Stop and file the remainder."* ]]
  [ "$(state_field '.history.checkpoints | last | .disputes[0] | [.member, .finding_class, .path, .line] | tostring')" = '["code-audit-frontend","holistic/unclassified","apps/web/app/utils/http.server.ts",7]' ]
}

@test "a checkpoint still records when a past round's fixer file is unreadable, because the refused-fix list is display only" {
  local run_folder="$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH"
  alf_sequence 6 5 4 3 2
  mkdir -p "$run_folder"
  printf '{broken' >"$run_folder/fixer-5-audit.json"
  new_tree
  dispatch "$FRONTEND_MEMBER" session-b
  assert_denied
  [ "$(state_field '.history.checkpoints | last | .question.questions[0].options | length')" -ge 2 ]
  [[ "$(state_field '.history.checkpoints | last | .question.questions[0].question')" == *"until a rule requires"* ]] && return 1
  true
}

@test "the pinned question leads with the evaluator's recommendation, and the band picks the grant when it is a grant" {
  local unit_rounds="$GAIA_CONTEXT_UNIT_ROUNDS"
  below
  # A unit dispatch would continue automatically where the in-session grant
  # leads below the line, so a main-thread member, which never does, pins it.
  seed_rounds 6 "$(sig_snap nitpicky true)"
  main_member
  assert_pinned rubric:nitpicky
  [ "$(first_pinned_label)" = "Continue audit in this session (Recommended)" ]
  [[ "$(state_field '.history.checkpoints | last | .question.questions[0].options[0].description')" == "Context "*" is below the checkpoint line, so this session has room: "* ]]
  seed_rounds 6 "$(sig_snap enriching true)"
  main_member
  assert_pinned rubric:enriching
  # No member reviewed HEAD, so an Accept closing round could not end clean.
  [ "$(first_pinned_label)" = "Continue audit in this session (Recommended)" ]
  head_marker
  seed_rounds 6 "$(sig_snap enriching true)"
  unit_dispatch
  assert_pinned rubric:enriching
  [ "$(first_pinned_label)" = "Accept the remainder (Recommended)" ]
  [[ "$(state_field '.history.checkpoints | last | .question.questions[0].question')" == *"A new finding sits on a line changed since the previous round, usually by its fix; accepting keeps that change as written, so review it before answering. How should"* ]]
  above
  seed_rounds 6 "$(sig_snap quiet true)"
  unit_dispatch
  assert_handoff context
  [ "$(first_pinned_label)" = "Continue audit in a new session (Recommended)" ]
  [[ "$(state_field '.history.checkpoints | last | .question.questions[0].options[0].description')" == "Context "*" is at or above the checkpoint line: "* ]]
}

@test "an ask grant admits a K-round window over the line, resumed by the next unit until spent; then the next unit hands off again; a new session below the line continues" {
  local unit_rounds="$GAIA_CONTEXT_UNIT_ROUNDS" checkpoint_index nonce through
  alf_sequence 6 5
  above
  unit_dispatch
  assert_handoff context
  checkpoint_index="$(state_field '.history.checkpoints[-1].index')"
  nonce="$(state_field '.history.checkpoints[-1].nonce')"
  alf_state_edit '.allowance.answers += [{checkpoint: $checkpoint_index, kind: "grant", n: $unit_rounds, source: "ask", option: "Continue audit in this session",
    nonce: $nonce, at: "2026-01-01T00:00:00Z", session_id: $session_id}]' --argjson checkpoint_index "$checkpoint_index" --argjson unit_rounds "$unit_rounds" --arg nonce "$nonce" --arg session_id "$SIDU"
  through="$(minimum_of $((2 + unit_rounds)) "$_GAIA_LOOP_HARD_CAP")"
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.units[-1] | [.admitted_on, .start_round, .through_round, .after_checkpoint] | map(tostring) | join(" ")')" = "grant 3 $through $checkpoint_index" ]
  # A unit that stopped before spending the window leaves the rest to the next unit, on the same grant.
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.units[-1] | [.admitted_on, .start_round, .through_round, .after_checkpoint] | map(tostring) | join(" ")')" = "grant 3 $through $checkpoint_index" ]
  # Once the window's rounds are recorded, the next unit hands off again.
  alf_state_edit '.history.rounds += [range(3; $through + 1) as $round | .history.rounds[-1] | .round = $round
    | .tree = ("c" * 39 + ($round | tostring)) | .commit = .tree | .snapshot = {verdict: "continue", A: 1}]' --argjson through "$through"
  unit_dispatch
  assert_handoff context
  [ "$(state_field '.history.checkpoints[-1].nonce')" != "$nonce" ]
  below "$SIDV"
  unit_dispatch "$SIDV"
  assert_allowed
  [ "$(state_field '.history.units[-1].admitted_on')" = context ]
  [ "$(state_field '.history.units[-1].session_id')" = "$SIDV" ]
}

@test "a pending checkpoint is superseded by a newly pinned one" {
  local row first
  for row in pinned-with-no-answer legacy-without-a-nonce; do
    echo "case: $row"
    fresh_fixture
    alf_sequence 6 5
    case "$row" in
      pinned-with-no-answer)
        # The next unit is denied again with a new nonce.
        above
        unit_dispatch
        assert_handoff context
        first="$(state_field '.history.checkpoints[-1].nonce')"
        unit_dispatch
        assert_handoff context
        [ "$(state_field '.history.checkpoints | length')" -eq 2 ]
        [ "$(state_field '.history.checkpoints[-1].nonce')" != "$first" ]
        ;;
      legacy-without-a-nonce)
        # A legacy pending checkpoint without a nonce is superseded by a pinned one.
        alf_add_checkpoint 2 allowance
        above
        unit_dispatch
        assert_handoff context
        [ "$(state_field '.history.checkpoints | length')" -eq 2 ]
        [ "$(state_field '.history.checkpoints[0].nonce // "none"')" = none ]
        ;;
    esac
  done
}

@test "a failing zero-fix dispositions file denies the same-tree re-dispatch and the next unit, recording nothing" {
  alf_sequence 6 5
  alf_dispositions 2 '[{"member":"code-audit-frontend","finding_class":"rule/x","path":"f.txt","line":1,"disposition":"accept-residual","reason":"later"}]'
  cp "$ALF_STATE" "$BATS_TEST_TMPDIR/before"
  below
  dispatch
  deny_prefix "BLOCKED: audit dispositions"
  reason | grep -qF -- "violation: security-not-fix"
  reason | grep -qF -- "Every finding needs a disposition" || return 1
  reason | grep -qF -- "diverted" || return 1
  reason | grep -qF -- "when the branch did not author it" && return 1
  cmp "$ALF_STATE" "$BATS_TEST_TMPDIR/before"
  unit_dispatch
  deny_prefix "BLOCKED: audit dispositions"
  reason | grep -qF -- "violation: security-not-fix"
  cmp "$ALF_STATE" "$BATS_TEST_TMPDIR/before"
}

@test "an undecided open round: with no stopped unit the next unit passes; after a needs-human stop a same-tree join passes and the unit is denied until the decision is recorded" {
  local run_folder="$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH"
  alf_fill f.txt 12 feature
  alf_commit "round 1"
  dispatch
  assert_allowed || return 1
  alf_stamp 1 10
  alf_sidecar "$FRONTEND_MEMBER" '[{"path":"f.txt","line":1,"severity":"minor","security":false}]' 11
  below
  cp "$ALF_STATE" "$BATS_TEST_TMPDIR/before"
  unit_dispatch
  assert_allowed || return 1
  cp "$BATS_TEST_TMPDIR/before" "$ALF_STATE"
  mkdir -p "$run_folder"
  printf '{"version":1,"unit":1,"stop_reason":"needs-human"}\n' >"$run_folder/unit-1.json"
  dispatch
  assert_allowed || return 1
  unit_dispatch
  deny_prefix "BLOCKED: audit dispositions" || return 1
  reason | grep -qF -- 'violation: undecided {"round":1,"member":"code-audit-frontend","finding_class":"rule/x","path":"f.txt","line":1}' || return 1
  reason | grep -qF -- 'record-residual' || return 1
  printf '{"member":"code-audit-frontend","finding_class":"rule/x","path":"f.txt","line":1,"reason":"fix it next"}\n' >"$BATS_TEST_TMPDIR/decided.json"
  bash "$REPO_ROOT/.gaia/scripts/audit-dispositions-check.sh" record-residual --root "$ALF_ROOT" --run-folder "$run_folder" --finding "$BATS_TEST_TMPDIR/decided.json" --decision fix || return 1
  unit_dispatch
  assert_allowed
}

@test "a repeat fix decision after a unit advanced leaves one vetoes.json entry for the key, carrying the second direction from the later start round" {
  local run_folder="$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH" decision_script="$REPO_ROOT/.gaia/scripts/audit-dispositions-check.sh" first_from
  alf_fill f.txt 12 feature
  alf_commit "round 1"
  dispatch
  assert_allowed || return 1
  alf_stamp 1 10
  alf_sidecar "$FRONTEND_MEMBER" '[{"path":"f.txt","line":1,"severity":"minor","security":false}]' 11
  mkdir -p "$run_folder"
  printf '{"member":"code-audit-frontend","finding_class":"rule/x","path":"f.txt","line":1,"reason":"first direction"}\n' >"$BATS_TEST_TMPDIR/first.json"
  bash "$decision_script" record-residual --root "$ALF_ROOT" --run-folder "$run_folder" --finding "$BATS_TEST_TMPDIR/first.json" --decision fix || return 1
  first_from="$(jq '.keys[0].effective_from_round' "$run_folder/vetoes.json")"
  new_tree
  dispatch
  assert_allowed || return 1
  alf_stamp 2 20
  printf '{"member":"code-audit-frontend","finding_class":"rule/x","path":"f.txt","line":1,"reason":"second direction"}\n' >"$BATS_TEST_TMPDIR/second.json"
  bash "$decision_script" record-residual --root "$ALF_ROOT" --run-folder "$run_folder" --finding "$BATS_TEST_TMPDIR/second.json" --decision fix || return 1
  jq -e --argjson first_from "$first_from" '.keys | length == 1 and .[0].direction == "second direction" and .[0].effective_from_round > $first_from' \
    "$run_folder/vetoes.json" >/dev/null || { cat "$run_folder/vetoes.json"; return 1; }
}

@test "a key an earlier round disposed file is not undecided when the open round re-reports it after a needs-human stop" {
  local run_folder="$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH"
  alf_fill f.txt 12 feature
  alf_commit "round 1"
  dispatch
  assert_allowed || return 1
  alf_stamp 1 10
  alf_sidecar "$FRONTEND_MEMBER" '[{"path":"f.txt","line":1,"severity":"minor","security":false}]' 11
  alf_dispositions 1 '[{"member":"code-audit-frontend","finding_class":"rule/x","path":"f.txt","line":1,"disposition":"file","reason":"out of scope"}]'
  printf '{"key":{"member":"code-audit-frontend","finding_class":"rule/x","path":"f.txt","line":1},"outcome":"filed"}\n' >"$run_folder/filing-outcomes-1.jsonl"
  new_tree
  dispatch
  assert_allowed || return 1
  alf_stamp 2 20
  alf_sidecar "$FRONTEND_MEMBER" '[{"path":"f.txt","line":1,"severity":"minor","security":false}]' 21
  printf '{"version":1,"unit":1,"stop_reason":"needs-human"}\n' >"$run_folder/unit-1.json"
  run bash "$REPO_ROOT/.gaia/scripts/audit-dispositions-check.sh" undecided --root "$ALF_ROOT" --run-folder "$run_folder"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  [ -z "$output" ]
}

# veto_rounds: round 1 reports finding X (security false) and waives it on the
# triage threshold, the waiver a later veto overrides; round 2 is recorded by
# a member dispatch, which snapshots round 1's dispositions.
FINDING_X='{"member":"code-audit-frontend","finding_class":"rule/x","path":"f.txt","line":1}'
veto_rounds() {
  alf_fill f.txt 12 feature
  alf_commit "round 1"
  dispatch
  assert_allowed
  alf_stamp 1 10
  alf_sidecar "$FRONTEND_MEMBER" '[{"path":"f.txt","line":1,"security":false}]' 11
  alf_dispositions 1 "[$(jq -c '. + {disposition: "waive-out-of-scope", basis: "triage-threshold", reason: "minor"}' <<<"$FINDING_X")]"
  new_tree
  dispatch
  assert_allowed
  [ "$(nrounds)" -eq 2 ]
  [ -f "${ALF_STATE%.json}.d/dispositions-1.checked.json" ]
  alf_stamp 2 20
}

@test "a veto effective from round 2 lets the next unit through, then binds round 2's disposition of the finding" {
  veto_rounds
  alf_sidecar "$FRONTEND_MEMBER" '[{"path":"f.txt","line":1,"security":false}]' 21
  jq -n -c --argjson finding "$FINDING_X" '{version: 1, keys: [$finding + {vetoed_at: "2026-01-01T00:00:00Z", unit: 1, effective_from_round: 2}]}' \
    >"$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH/vetoes.json"
  below
  unit_dispatch
  assert_allowed
  alf_dispositions 2 "[$(jq -c '. + {disposition: "accept-residual", reason: "minor"}' <<<"$FINDING_X")]"
  unit_dispatch
  deny_prefix "BLOCKED: audit dispositions"
  reason | grep -qF -- "violation: vetoed-not-fix"
  alf_dispositions 2 "[$(jq -c '. + {disposition: "fix"}' <<<"$FINDING_X")]"
  unit_dispatch
  assert_allowed
}

@test "a dispositions snapshot outlives the overwritten sidecar; without it the same dispatch denies unknown-key" {
  veto_rounds
  alf_sidecar "$FRONTEND_MEMBER" '[{"path":"f.txt","line":2,"security":false}]' 21
  below
  unit_dispatch
  assert_allowed
  rm -f "${ALF_STATE%.json}.d"/dispositions-*.checked.json
  unit_dispatch
  deny_prefix "BLOCKED: audit dispositions"
  reason | grep -qF -- "violation: unknown-key"
}

@test "a main-thread member with no unit is judged as a one-round unit: over the line it pins, below it records and adds no unit" {
  alf_sequence 6 5
  new_tree
  above
  main_member
  assert_pinned context
  [ "$(nrounds)" -eq 2 ]
  below
  main_member
  assert_allowed
  [ "$(nrounds)" -eq 3 ]
  [ "$(state_field '.history.units // [] | length')" -eq 0 ]
}

@test "a leftover unit file of any stop reason does not cover a main-thread or non-unit member over the line" {
  alf_sequence 6 5
  alf_state_edit '.history.units = [{unit: 1, start_round: 3, k: 3, through_round: 5, admitted_on: "context",
    after_checkpoint: 0, recorded_at: "2026-01-01T00:00:00Z", session_id: $session_id}]' --arg session_id "$SIDU"
  mkdir -p "$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH"
  printf '{"version":1,"unit":1,"start_round":3,"through_round":5,"k":3,"rounds":[{"round":3,"opened":false,"reason":"nesting-unavailable"}],"stop_reason":"nesting-unavailable"}\n' \
    >"$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH/unit-1.json"
  new_tree
  above
  main_member
  assert_pinned context
  run_payload "$(payload "$FRONTEND_MEMBER" "$SIDU" "$ALF_ROOT" "$ALF_ROOT" '{"agent_id":"a0b1c2d3e4f5a6b7c","agent_type":"general-purpose"}')"
  assert_pinned context
  [ "$(nrounds)" -eq 2 ]
  nested
  assert_allowed
  [ "$(nrounds)" -eq 3 ]
}

@test "the line config: a raise never applies, a lowering applies live, the window percent caps it, a frozen lowering survives removal" {
  below
  unit_dispatch
  assert_allowed
  settings 600000 50
  write_context_reading 350000 1000000
  unit_dispatch
  assert_handoff context
  settings 250000 50
  write_context_reading 260000 1000000
  unit_dispatch
  assert_handoff context
  write_context_reading 240000 1000000
  unit_dispatch
  assert_allowed
  rm -f "$ALF_ROOT/.gaia/local/protected/checkpoint-override.json"
  write_context_reading 120000 200000
  unit_dispatch
  assert_handoff context
  alf_state_edit '.history.context_config = {ask_tokens: 250000, ask_window_pct: 50}'
  write_context_reading 260000 1000000
  unit_dispatch
  assert_handoff context
  write_context_reading 240000 1000000
  unit_dispatch
  assert_allowed
}

@test "an override present before the first unit freezes its clamped line, the window share at the default, and the hook denies at that line" {
  local row ask_tokens ask_window_percent frozen
  # Each row: the override's ask_tokens and ask_window_pct, then the line it freezes.
  for row in "1000000 100 $ASK_TOKENS_MAXIMUM" "150000 20 $GAIA_CONTEXT_ASK_TOKENS_MINIMUM" \
    "-1 -1 $DEFAULT_ASK_TOKENS" "1.5 1.5 $DEFAULT_ASK_TOKENS" "250000 150 250000"; do
    read -r ask_tokens ask_window_percent frozen <<<"$row"
    echo "case: $row"
    rm -f "$ALF_STATE"
    rm -rf "${ALF_STATE%.json}.d"
    settings "$ask_tokens" "$ask_window_percent"
    write_context_reading $((frozen - 1)) 1000000
    unit_dispatch
    assert_allowed
    [ "$(state_field '.history.context_config | "\(.ask_tokens) \(.ask_window_pct)"')" = "$frozen $GAIA_CONTEXT_ASK_WINDOW_PERCENT_DEFAULT" ]
    write_context_reading "$frozen" 1000000
    unit_dispatch
    assert_handoff context
  done
}

@test "the checkpoint off: a frozen or live ask_tokens of 0 skips the context deny and the round-count fallback still pins" {
  echo "case: frozen off admits a unit over any reading until the fallback checkpoint"
  settings 0 50
  write_context_reading 900000 1000000
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.context_config.ask_tokens')" -eq 0 ]
  [ "$(state_field '.history.units | last | .admitted_on')" = fallback ]

  echo "case: live off never lifts a branch frozen at the default, so a reading over it hands off on context"
  fresh_fixture
  seed_rounds 2 '{"verdict":"continue","A":1}'
  alf_state_edit '.history.context_config = {ask_tokens: 300000, ask_window_pct: 50}'
  settings 0 50
  write_context_reading 900000 1000000
  unit_dispatch
  assert_handoff context

  echo "case: a branch frozen off takes a live number, so the bound context-denies again"
  fresh_fixture
  seed_rounds 2 '{"verdict":"continue","A":1}'
  alf_state_edit '.history.context_config = {ask_tokens: 0, ask_window_pct: 50}'
  settings 300000 50
  write_context_reading 900000 1000000
  unit_dispatch
  assert_handoff context
}

@test "the round cap pins a checkpoint, and an answer runs its rounds instead of re-asking" {
  local row unit_rounds="$GAIA_CONTEXT_UNIT_ROUNDS" round
  for row in no-answer grant accept; do
    echo "case: $row"
    fresh_fixture
    # Every row starts at the cap with a unit that ran, and a pinned cap checkpoint.
    seed_rounds "$_GAIA_LOOP_HARD_CAP" '{"verdict":"continue","A":1}'
    alf_state_edit '.history.units = [{unit: 1, start_round: 8, k: 3, through_round: 10, admitted_on: "context",
      after_checkpoint: 0, recorded_at: "2026-01-01T00:00:00Z", session_id: $session_id}]' --arg session_id "$SIDU"
    below
    unit_dispatch
    assert_pinned cap
    case "$row" in
      no-answer)
        # A nested member for the next round is denied with trigger cap.
        new_tree
        nested
        assert_pinned cap
        [ "$(nrounds)" -eq "$_GAIA_LOOP_HARD_CAP" ]
        ;;
      grant)
        # A grant runs a whole unit, then the cap asks again.
        alf_add_answer 1 grant "$unit_rounds"
        unit_dispatch
        assert_allowed
        [ "$(state_field '.history.units[-1] | [.admitted_on, .start_round, .through_round] | map(tostring) | join(" ")')" = "grant $((_GAIA_LOOP_HARD_CAP + 1)) $((_GAIA_LOOP_HARD_CAP + unit_rounds))" ]
        round=1
        while [ "$round" -le "$unit_rounds" ]; do
          new_tree
          nested
          assert_allowed
          round=$((round + 1))
        done
        [ "$(nrounds)" -eq $((_GAIA_LOOP_HARD_CAP + unit_rounds)) ]
        new_tree
        unit_dispatch
        assert_pinned cap
        [ "$(nrounds)" -eq $((_GAIA_LOOP_HARD_CAP + unit_rounds)) ]
        ;;
      accept)
        # An accept runs its one closing round, then the cap denies.
        alf_add_answer 1 accept
        unit_dispatch
        assert_allowed
        [ "$(state_field '.history.checkpoints | length')" -eq 1 ]
        new_tree
        nested
        assert_allowed
        [ "$(nrounds)" -eq $((_GAIA_LOOP_HARD_CAP + 1)) ]
        [ "$(state_field ".history.rounds[$_GAIA_LOOP_HARD_CAP].closing")" = true ]
        new_tree
        unit_dispatch
        assert_pinned cap
        [ "$(nrounds)" -eq $((_GAIA_LOOP_HARD_CAP + 1)) ]
        ;;
    esac
  done
}

@test "deny classes: each gate deny carries its prefix and no fail-loud deny borrows one" {
  local denial_reasons
  alf_sequence 6 5
  above
  unit_dispatch
  deny_prefix "BLOCKED: audit checkpoint"
  new_tree
  nested
  deny_prefix "BLOCKED: audit window"
  alf_dispositions 2 '[{"member":"code-audit-frontend","finding_class":"rule/x","path":"f.txt","line":1,"disposition":"file","reason":""}]'
  unit_dispatch
  deny_prefix "BLOCKED: audit dispositions"
  rm -f "$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH/dispositions-2.json"
  printf 'edit\n' >>"$ALF_ROOT/base.txt"
  dispatch
  denial_reasons="$(reason)"
  git -C "$ALF_ROOT" checkout -q -- base.txt
  cp "$ALF_STATE" "$BATS_TEST_TMPDIR/good"
  printf '{not json' >"$ALF_STATE"
  dispatch
  denial_reasons="$denial_reasons"$'\n'"$(reason)"
  cp "$BATS_TEST_TMPDIR/good" "$ALF_STATE"
  mk_slow_git
  GAIA_AUDIT_LOOP_DEADLINE_SECONDS=1 run_payload "$(payload "$FRONTEND_MEMBER" "$SID" "$ALF_ROOT" "$ALF_ROOT")" "$SLOW"
  denial_reasons="$denial_reasons"$'\n'"$(reason)"
  scratch_copy
  rm -f "$SCRATCH_SCRIPTS/context-checkpoint-lib.sh"
  dispatch
  denial_reasons="$denial_reasons"$'\n'"$(reason)"
  [ "$(printf '%s\n' "$denial_reasons" | grep -c '^BLOCKED: ')" -eq 4 ]
  printf '%s\n' "$denial_reasons" | grep -qE '^BLOCKED: audit (checkpoint|window|dispositions)' && return 1
  printf '%s\n' "$denial_reasons" | grep -qF -- "Commit the round first"
  printf '%s\n' "$denial_reasons" | grep -qF -- "invalid JSON"
  printf '%s\n' "$denial_reasons" | grep -qF -- "internal deadline"
  printf '%s\n' "$denial_reasons" | grep -qF -- "cannot load its libraries"
}

@test "fail closed: a missing context lib, a missing or exit-3 dispositions check, and an unparseable vetoes.json each deny" {
  alf_sequence 6 5
  below
  scratch_copy
  rm -f "$SCRATCH_SCRIPTS/context-checkpoint-lib.sh"
  unit_dispatch
  assert_denied
  reason | grep -qF -- "cannot load its libraries"
  scratch_copy
  rm -f "$SCRATCH_SCRIPTS/audit-dispositions-check.sh"
  unit_dispatch
  assert_denied
  reason | grep -qF -- "cannot load its libraries"
  scratch_copy
  printf '#!/usr/bin/env bash\nexit 3\n' >"$SCRATCH_SCRIPTS/audit-dispositions-check.sh"
  unit_dispatch
  deny_prefix "BLOCKED: audit dispositions"
  reason | grep -qF -- "(exit 3)"
  HOOK="$BOUND_HOOK"
  mkdir -p "$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH"
  printf '{broken' >"$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH/vetoes.json"
  unit_dispatch
  deny_prefix "BLOCKED: audit dispositions"
  reason | grep -qF -- "vetoes.json"
}

# mk_counting_stubs: jq and git wrappers that log one line per invocation, by
# tool name, to INVOCATION_LOG and then run the real tool. Put COUNTING first on
# PATH through run_payload's second argument. The decision's cost is mostly the
# jq and git processes it spawns, and their count does not stretch with machine
# load the way elapsed time does.
mk_counting_stubs() {
  COUNTING="$BATS_TEST_TMPDIR/counting"
  INVOCATION_LOG="$BATS_TEST_TMPDIR/invocations.log"
  mkdir -p "$COUNTING"
  : >"$INVOCATION_LOG"
  local tool
  for tool in jq git; do
    cat >"$COUNTING/$tool" <<EOF
#!/bin/bash
printf '%s\n' "\${0##*/}" >>"$INVOCATION_LOG"
exec "$(command -v "$tool")" "\$@"
EOF
    chmod +x "$COUNTING/$tool"
  done
}

@test "a unit dispatch over 9 rounds with 9 snapshotted dispositions files decides within its jq and git invocation ceiling" {
  local round_number invocation_count
  alf_sequence 6 5 4 3 2 2 1 1 1
  # With no baselines every round reads the newest sidecar, which reports only
  # f.txt:1, and the dispositions check requires that finding disposed.
  for round_number in 1 2 3 4 5 6 7 8 9; do
    alf_dispositions "$round_number" "$(alf_entries f.txt 1 1 | jq -c 'map(. + {member: "code-audit-frontend", disposition: "fix", reason: ""})')"
  done
  bash "$REPO_ROOT/.gaia/scripts/audit-dispositions-check.sh" check-all --root "$ALF_ROOT" \
    --run-folder "$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH" --snapshot-dir "${ALF_STATE%.json}.d"
  [ "$(find "${ALF_STATE%.json}.d" -name 'dispositions-*.checked.json' | wc -l | tr -d ' ')" -eq 9 ]
  below
  mk_counting_stubs
  run_payload "$(unit_payload "$SIDU")" "$COUNTING"
  # The hook exits 0 on every deny, its internal-deadline deny included, and a
  # run cut short logs fewer calls and would meet the ceiling, so assert the
  # decision itself before the count.
  [ "$status" -eq 0 ]
  deny_prefix "BLOCKED: audit checkpoint"
  reason | grep -qF -- "after 9 rounds (rubric:stalled)"
  invocation_count="$(wc -l <"$INVOCATION_LOG" | tr -d ' ')"
  printf '# invocations: %s\n' "$invocation_count" >&3
  [ "$invocation_count" -gt 0 ] || { echo "no invocation was counted: the stubs are not on PATH"; return 1; }
  # The count is deterministic: measured 192, about 21 per round. 200 leaves room
  # for a fixed one-off read but not for one extra jq call per round (+9), so
  # per-round growth fails this. Raise it when the decision legitimately needs
  # more calls, never to absorb growth that scales with the rounds.
  [ "$invocation_count" -le 200 ]
}

# --- the default stop through the hook ----------------------------------------

# stop_threshold_case <fix-on-a-stop-key:true|false>: three rounds of the same
# two branch Minors plus one Minor outside the branch diff, and at round 3 a
# new Minor on a line that round's commit repaired, so round 3 is enriching.
# Round 3's sidecar has an incremental review base and the member an earned
# marker at round 3's tree, and its snapshot is left for the hook to evaluate
# against the audited root, so default_stop holds over the three branch keys.
# dispositions-3.json disposes every finding: with `fix` on a stop key the
# rest are waived (an accept beside a threshold fix is refused), else the
# branch keys are accepted and `fix` sits only on the uncounted finding.
stop_threshold_case() {
  local round stop_disposition=accept-residual rest_disposition=accept-residual other_disposition=fix entries tree digest sidecar_file
  [ "$1" = true ] && { stop_disposition=fix; rest_disposition=waive-out-of-scope; other_disposition=waive-out-of-scope; }
  entries='[{"path":"f.txt","line":1,"finding_class":"rule/x","severity":"minor","security":false},
    {"path":"f.txt","line":2,"finding_class":"rule/x","severity":"minor","security":false},
    {"path":"base.txt","line":3,"finding_class":"rule/q","severity":"minor","security":false}]'
  printf 'auditors:\n  - name: code-audit-frontend\n    globs:\n      - "**"\n    audience: adopter\n    default: true\n' >"$ALF_ROOT/.gaia/audit-ci.yml"
  alf_fill f.txt 12 feature
  for round in 1 2 3; do
    alf_set_line other.txt "$round" "round $round"
    if [ "$round" -eq 3 ]; then
      alf_set_line f.txt 8 repaired
      entries="$(jq -c '. + [{"path":"f.txt","line":8,"finding_class":"rule/y","severity":"minor","security":false}]' <<<"$entries")"
    fi
    alf_commit "round $round"
    alf_round "$round" "$FRONTEND_MEMBER" "$entries"
  done
  for sidecar_file in "$ALF_ROOT"/.gaia/local/audit/*.findings.json; do
    jq -c '.review_base = {sha: ("c" * 40), reason: "member-clearance"}' "$sidecar_file" >"$sidecar_file.edited"
    touch -r "$sidecar_file" "$sidecar_file.edited" && mv "$sidecar_file.edited" "$sidecar_file"
  done
  tree="$(state_field '.history.rounds[2].tree')"
  digest="$(bash "$REPO_ROOT/.gaia/scripts/audit-member-digest.sh" --root "$ALF_ROOT" --member "$FRONTEND_MEMBER" --ref "$tree")" || return 1
  jq -n -c --arg digest "$digest" --arg member "$FRONTEND_MEMBER" '{digest: $digest, member: $member, provenance: "earned"}' \
    >"$ALF_ROOT/.gaia/local/audit/$digest.ok"
  alf_dispositions 3 "$(jq -n -c --arg member "$FRONTEND_MEMBER" --arg stop "$stop_disposition" --arg rest "$rest_disposition" --arg other "$other_disposition" \
    'def entry($class; $path; $line; $disposition): {member: $member, finding_class: $class, path: $path, line: $line, disposition: $disposition, reason: "minor tail"}
       + (if $disposition == "waive-out-of-scope" then {basis: "triage-threshold"} else {} end);
     [entry("rule/x"; "f.txt"; 1; $stop), entry("rule/x"; "f.txt"; 2; $rest), entry("rule/y"; "f.txt"; 8; $rest), entry("rule/q"; "base.txt"; 3; $other)]')"
}

# bats test_tags=protected
@test "default stop: a fix on a stop key keeps the checkpoint and leaves the stored default_stop true; a fix only off S keeps the override" {
  below
  stop_threshold_case true
  unit_dispatch
  assert_pinned rubric:enriching || return 1
  [ "$(state_field '.history.rounds[2].snapshot | [.default_stop, has("stop_override")] | tojson')" = '[true,false]' ] || return 1
  fresh_fixture
  below
  stop_threshold_case false
  unit_dispatch
  assert_allowed || return 1
  [ "$(state_field '.history.rounds[2].snapshot | [.default_stop, has("stop_override")] | tojson')" = '[true,false]' ]
}

# --- the reopened round -----------------------------------------------------------

# reopen_base: veto_rounds, then round 2 reports finding X again and waives it
# on the triage threshold, so the latest round sits on HEAD's tree and every
# dispositions file passes.
reopen_base() {
  veto_rounds
  alf_sidecar "$FRONTEND_MEMBER" '[{"path":"f.txt","line":1,"security":false}]' 21
  alf_dispositions 2 "[$(jq -c '. + {disposition: "waive-out-of-scope", basis: "triage-threshold", reason: "minor"}' <<<"$FINDING_X")]"
}

# veto_at <round>: veto finding X effective from <round>.
veto_at() {
  mkdir -p "$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH"
  jq -n -c --argjson finding "$FINDING_X" --argjson round "$1" \
    '{version: 1, keys: [$finding + {vetoed_at: "2026-01-01T00:00:00Z", unit: 1, effective_from_round: $round}]}' \
    >"$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH/vetoes.json"
}

# gate_failure <after-round> [tree]: the owed-step failure record, on HEAD's tree by default.
gate_failure() {
  mkdir -p "$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH"
  jq -n -c --argjson after_round "$1" --arg tree "${2:-$ALF_TREE}" \
    '{version: 1, step: "playwright", log: "gate.log", tree: $tree, after_round: $after_round}' \
    >"$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH/gate-failure.json"
}

# disputed_fixer <round>: round <round>'s dispositions file (written before its
# fixer) and fixer artifact, finding X disputed as already absent, so the fix
# committed nothing.
disputed_fixer() {
  jq -n -c --argjson finding "$FINDING_X" \
    '{schema: 1, entries: [$finding + {severity: "minor", title: "x", failure_mode: "x", disposition: "fix", reason: "unsatisfied veto"}]}' \
    >"$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH/dispositions-$1.json"
  jq -n -c --argjson finding "$FINDING_X" \
    '{results: [$finding + {disposition: "disputed", reason: "defect already absent"}]}' \
    >"$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH/fixer-$1-audit.json"
}

# round_shape <index>: round <index>'s reopened flag, members, closing flag,
# snapshot and whether its tree is HEAD's.
round_shape() {
  jq -c --argjson index "$1" --arg tree "$ALF_TREE" \
    '.history.rounds[$index] | [.reopened // false, .members, .closing, .snapshot, .tree == $tree]' "$ALF_STATE"
}

# assert_reopened <round>: the latest round is <round>, reopened on HEAD's tree
# with no members and its stamp, the latest unit starts there, and the
# evaluator's reopened-round prints it.
assert_reopened() {
  [ "$(nrounds)" -eq "$1" ] || { printf 'rounds: %s, want %s\n' "$(nrounds)" "$1" >&2; return 1; }
  [ "$(round_shape $(($1 - 1)))" = '[true,[],false,null,true]' ] || { printf 'round %s: %s\n' "$1" "$(round_shape $(($1 - 1)))" >&2; return 1; }
  [ "$(state_field '.history.rounds | last | .round')" -eq "$1" ] || return 1
  [ -f "${ALF_STATE%.json}.d/round-$1.stamp" ] || return 1
  [ "$(state_field '.history.units | last | .start_round')" -eq "$1" ] || return 1
  [ "$(bash "$REPO_ROOT/.gaia/scripts/audit-loop-eval.sh" reopened-round --root "$ALF_ROOT")" -eq "$1" ]
}

# earn_markers <member>...: give each member's newest sidecar a member-clearance
# review base and the member an earned marker at HEAD's tree.
earn_markers() {
  local sidecar_file member digest
  for sidecar_file in "$ALF_ROOT"/.gaia/local/audit/*.findings.json; do
    jq -c '.review_base = {sha: ("c" * 40), reason: "member-clearance"}' "$sidecar_file" >"$sidecar_file.edited"
    touch -r "$sidecar_file" "$sidecar_file.edited" && mv "$sidecar_file.edited" "$sidecar_file"
  done
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.claude/hooks/lib/audit-clearance.sh"
  for member in "$@"; do
    digest="$(bash "$REPO_ROOT/.gaia/scripts/audit-member-digest.sh" --root "$ALF_ROOT" --member "$member" --ref "$ALF_TREE")" || return 1
    jq -n -c --arg digest "$digest" --arg member "$member" '{digest: $digest, member: $member, provenance: "earned"}' \
      >"$(clearance_earned_path "$ALF_ROOT" "$digest" "$member")"
  done
}

# bats test_tags=protected
@test "reopen: each cause records a reopened round or declines to" {
  local row ending used run_folder
  local rows=(veto-next-round-unmoved-tree gate-failure-after-latest-round gate-failure-on-unrecorded-tree
    no-cause-later-veto-stale-failure-checkpoint-deny accept-admission dead-unit-successor
    fixer-ran-new-veto fixer-ran-refailed-gate dispositions-only-new-veto veto-round-disputed-gate-failure)
  for row in "${rows[@]}"; do
    echo "case: $row"
    fresh_fixture
    reopen_base
    run_folder="$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH"
    case "$row" in
      veto-next-round-unmoved-tree)
        # A veto effective at the next round on the unmoved tree records a
        # reopened round, and the check-all passes the pending veto.
        veto_at 3
        below
        unit_dispatch
        assert_allowed
        assert_reopened 3
        ;;
      gate-failure-after-latest-round)
        # A gate failure after the latest round on HEAD's tree records a reopened round.
        gate_failure 2
        below
        unit_dispatch
        assert_allowed
        assert_reopened 3
        ;;
      gate-failure-on-unrecorded-tree)
        # A gate failure on a tree no round recorded reopens on HEAD's tree
        # after a quick clear, a light clear and a late-pass commit, each past
        # the last reopen.
        below
        for ending in quick-clear light-clear late-pass; do
          used="$(nrounds)"
          alf_set_line other.txt 30 "$ending"
          alf_commit "$ending"
          gate_failure "$used"
          unit_dispatch
          assert_allowed || return 1
          assert_reopened $((used + 1)) || return 1
        done
        [ "$(state_field '[.history.rounds[2,3] | .snapshot | [.verdict, .A]] | tojson')" = '[["quiet",0],["quiet",0]]' ]
        ;;
      no-cause-later-veto-stale-failure-checkpoint-deny)
        # No cause, a later veto, a stale failure tree or round and a
        # checkpoint deny each record no round, and a veto on a moved tree reopens.
        below
        unit_dispatch
        assert_allowed
        [ "$(nrounds)" -eq 2 ] || return 1
        veto_at 4
        unit_dispatch
        assert_allowed
        [ "$(nrounds)" -eq 2 ] || return 1
        rm -f "$run_folder/vetoes.json"
        gate_failure 2 "$(printf 'b%.0s' $(seq 1 40))"
        unit_dispatch
        assert_allowed
        [ "$(nrounds)" -eq 2 ] || return 1
        gate_failure 1
        unit_dispatch
        assert_allowed
        [ "$(nrounds)" -eq 2 ] || return 1
        rm -f "$run_folder/gate-failure.json"
        veto_at 3
        above
        unit_dispatch
        assert_handoff context || return 1
        [ "$(nrounds)" -eq 2 ] || return 1
        below
        new_tree
        unit_dispatch
        assert_allowed
        [ "$(nrounds)" -eq 3 ]
        ;;
      accept-admission)
        # An accept admission runs no fixer, so a pending veto on the unmoved tree records no round.
        veto_at 3
        alf_add_checkpoint 2 stalled
        alf_add_answer 1 accept
        below
        unit_dispatch
        assert_allowed
        [ "$(state_field '.history.units | last | .admitted_on')" = accept ] || return 1
        [ "$(nrounds)" -eq 2 ]
        ;;
      dead-unit-successor)
        # A dead unit's successor does not reopen twice on the same tree, for a
        # re-failed gate or a newer veto.
        gate_failure 2
        below
        unit_dispatch
        assert_reopened 3 || return 1
        gate_failure 3
        unit_dispatch
        assert_allowed
        [ "$(nrounds)" -eq 3 ] || return 1
        [ "$(state_field '.history.units | length')" -eq 2 ] || return 1
        veto_at 4
        unit_dispatch
        assert_allowed
        [ "$(nrounds)" -eq 3 ]
        ;;
      fixer-ran-new-veto)
        # A reopened round whose fixer disputed its entry, committing nothing,
        # is served: the member wave on the unmoved tree opens round 4, and a
        # new veto at the next round reopens round 5.
        veto_at 3
        below
        unit_dispatch
        assert_reopened 3 || return 1
        disputed_fixer 3
        nested
        assert_allowed
        [ "$(round_shape 3 | jq -c '.[0:2]')" = '[false,["code-audit-frontend"]]' ] || return 1
        veto_at 5
        unit_dispatch
        assert_allowed
        assert_reopened 5
        ;;
      fixer-ran-refailed-gate)
        # A reopened round whose fixer ran never reopens for a gate that fails
        # again on its tree.
        gate_failure 2
        below
        unit_dispatch
        assert_reopened 3 || return 1
        disputed_fixer 3
        gate_failure 3
        unit_dispatch
        assert_allowed
        [ "$(nrounds)" -eq 3 ]
        ;;
      dispositions-only-new-veto)
        # A reopened round that wrote dispositions and no fixer artifact
        # (zero fix entries, or a fixer that stopped) is served: a veto at the
        # next round reopens.
        veto_at 3
        below
        unit_dispatch
        assert_reopened 3 || return 1
        printf '{"entries":[]}\n' >"$run_folder/dispositions-3.json"
        veto_at 4
        unit_dispatch
        assert_allowed
        assert_reopened 4
        ;;
      veto-round-disputed-gate-failure)
        # A veto opened round 3 and its fixer disputed the entry, committing
        # nothing; a gate failure after round 3 on the same tree still gets
        # its repair round.
        veto_at 3
        below
        unit_dispatch
        assert_reopened 3 || return 1
        disputed_fixer 3
        gate_failure 3
        unit_dispatch
        assert_allowed
        assert_reopened 4
        ;;
    esac
  done
}

@test "reopen: after a default stop the reopened round is quiet with A = 0, and the next wave's round holds the stop over a twin of an accepted triple" {
  below
  stop_threshold_case false
  gate_failure 3
  unit_dispatch
  assert_allowed
  assert_reopened 4 || return 1
  [ "$(state_field '.history.rounds[2].snapshot.default_stop')" = true ] || return 1
  alf_set_line other.txt 4 "gate repair"
  alf_commit "gate repair"
  nested
  assert_allowed
  [ "$(nrounds)" -eq 5 ] || return 1
  [ "$(state_field '.history.rounds[3].snapshot | [.verdict, .A, .counted_keys] | tojson')" = '["quiet",0,[]]' ] || return 1
  [ "$(round_shape 4 | jq -c '[.[0], .[1], .[4]]')" = '[false,["code-audit-frontend"],true]' ] || return 1
  alf_stamp 5 50
  alf_sidecar "$FRONTEND_MEMBER" '[{"path":"f.txt","line":1,"finding_class":"rule/x","severity":"minor","security":false},
    {"path":"f.txt","line":2,"finding_class":"rule/x","severity":"minor","security":false},
    {"path":"f.txt","line":6,"finding_class":"rule/x","severity":"minor","security":false}]' 51
  earn_markers "$FRONTEND_MEMBER"
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.rounds[4].snapshot | [.default_stop, .default_stop_keys, .A, .signals.reintroduced] | tojson')" = \
    '[true,[["code-audit-frontend","rule/x","f.txt",6]],1,false]' ]
}

@test "reopen: past the fallback allowance the default stop admits the reopening unit, and without it the fallback denies" {
  local snapshot
  new_tree
  snapshot="$(sig_snap quiet false | jq -c '. + {default_stop: true, default_stop_keys: [["code-audit-frontend", "rule/x", "f.txt", 1]]}')"
  seed_rounds 6 "$(jq -c '.default_stop = false | .default_stop_keys = []' <<<"$snapshot")"
  gate_failure 6
  run_payload "$(unit_payload "$SID")"
  assert_pinned fallback || return 1
  [ "$(nrounds)" -eq 6 ] || return 1
  seed_rounds 6 "$snapshot"
  run_payload "$(unit_payload "$SID")"
  assert_allowed
  [ "$(state_field '.history.units | last | .admitted_on')" = fallback ] || return 1
  assert_reopened 7
}

@test "reopen: a unit dispatch that re-evaluates a three-member round under the default stop decides well inside the deadline" {
  local round member members='["code-audit-frontend","code-audit-shell","code-audit-github-workflows"]' start_milliseconds end_milliseconds
  printf 'auditors:\n  - name: code-audit-frontend\n    globs:\n      - "**"\n    audience: adopter\n    default: true\n  - name: code-audit-shell\n    globs:\n      - "**/*.sh"\n    audience: adopter\n  - name: code-audit-github-workflows\n    globs:\n      - ".github/workflows/**"\n    audience: adopter\n' \
    >"$ALF_ROOT/.gaia/audit-ci.yml"
  alf_fill f.txt 12 feature
  alf_fill run.sh 4 shell
  alf_fill .github/workflows/ci.yml 4 workflow
  for round in 1 2 3; do
    alf_set_line other.txt "$round" "round $round"
    alf_commit "round $round"
    if [ "$round" -gt 1 ]; then alf_store_snapshot $((round - 1)) || return 1; fi
    alf_add_round "$members"
    alf_stamp "$round" $((10 * round))
    alf_sidecar code-audit-frontend '[{"path":"f.txt","line":1,"finding_class":"rule/x","severity":"minor","security":false}]' $((10 * round + 1))
    alf_sidecar code-audit-shell '[{"path":"run.sh","line":1,"finding_class":"rule/x","severity":"minor","security":false}]' $((10 * round + 1))
    alf_sidecar code-audit-github-workflows '[{"path":".github/workflows/ci.yml","line":1,"finding_class":"rule/x","severity":"minor","security":false}]' $((10 * round + 1))
  done
  earn_markers code-audit-frontend code-audit-shell code-audit-github-workflows
  gate_failure 3
  below
  start_milliseconds="$(perl -MTime::HiRes=time -e 'printf "%d", time * 1000')"
  unit_dispatch
  end_milliseconds="$(perl -MTime::HiRes=time -e 'printf "%d", time * 1000')"
  printf '# run: %s ms\n' $((end_milliseconds - start_milliseconds)) >&3
  assert_allowed
  assert_reopened 4 || return 1
  [ "$(state_field '.history.rounds[2].snapshot.default_stop')" = true ] || return 1
  [ $((end_milliseconds - start_milliseconds)) -lt 10000 ]
}

# --- the autonomy budget --------------------------------------------------------

# write_switch [budget-fields-json] [enabled]: a live autonomy switch for the
# fixture's main checkout, with the given budget fields merged in.
write_switch() {
  mkdir -p "$ALF_ROOT/.gaia/local/protected"
  jq -n -c --argjson budget "${1:-{\}}" --argjson enabled "${2:-true}" \
    '{enabled: $enabled, expires_at: (now + 3600 | floor | todate), may_merge: false} + $budget' \
    >"$ALF_ROOT/.gaia/local/protected/autonomy.json"
}

# budget_records: the spend records, one path per line.
budget_records() {
  find "$ALF_ROOT/.gaia/local/protected/audit-budget" -maxdepth 1 -type f -name '*.json' 2>/dev/null
}

# budget_field <jq-filter>: one read of the only spend record.
budget_field() {
  [ "$(budget_records | wc -l | tr -d ' ')" -eq 1 ] || { printf 'want one spend record, have: %s\n' "$(budget_records)" >&2; return 1; }
  jq -r "$1" "$(budget_records)"
}

# decision_log_lines: the decision log's line count, 0 when absent.
decision_log_lines() {
  local log="$ALF_ROOT/.gaia/local/protected/autonomy-log.jsonl"
  if [ -f "$log" ]; then wc -l <"$log" | tr -d ' '; else printf '0\n'; fi
}

# bats test_tags=protected
@test "budget: a live switch answers a checkpoint with one logged unit as a grant window; the PR limit, then the empty pool, pin" {
  local through
  through="$(minimum_of $((6 + GAIA_CONTEXT_UNIT_ROUNDS)) "$_GAIA_LOOP_HARD_CAP")"
  write_switch '{"audit_extra_units_per_pr":1,"audit_units_pool":2}'
  echo "case: a stalled checkpoint is admitted as a grant window and spends one unit"
  seed_rounds 6 "$(sig_snap stalled true)"
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.units[-1] | [.admitted_on, .start_round, .through_round, .budget] | map(tostring) | join(" ")')" = "grant 7 $through true" ]
  [ "$(state_field '.history.checkpoints | length')" -eq 0 ]
  [ "$(state_field '.allowance.answers | length')" -eq 0 ]
  [ "$(budget_field '.pool_spent')" -eq 1 ]
  [ "$(budget_field '.spent["branch:feat/loop"]')" -eq 1 ]
  [ "$(decision_log_lines)" -eq 1 ]
  [ "$(jq -r '.header' "$ALF_ROOT/.gaia/local/protected/autonomy-log.jsonl")" = 'Audit budget' ]
  jq -r '.option' "$ALF_ROOT/.gaia/local/protected/autonomy-log.jsonl" | grep -qF -- 'for branch:feat/loop: 1 spent there, 1 left in the pool'
  echo "case: the window lifts the stalled signal for the unit's own members"
  new_tree
  nested
  assert_allowed
  [ "$(nrounds)" -eq 7 ]
  echo "case: the branch at its per-PR limit pins although the pool has a unit"
  seed_rounds 6 "$(sig_snap stalled true)"
  unit_dispatch
  assert_pinned rubric:stalled
  reason | grep -qF -- 'Autonomy budget: no unit spent, because branch:feat/loop has spent its audit_extra_units_per_pr units.'
  [ "$(budget_field '.pool_spent')" -eq 1 ]
  echo "case: another branch spends the pool's last unit"
  alf_branch feat/two
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.units[-1] | [.admitted_on, .budget] | map(tostring) | join(" ")')" = "grant true" ]
  [ "$(budget_field '.pool_spent')" -eq 2 ]
  [ "$(decision_log_lines)" -eq 2 ]
  tail -n 1 "$ALF_ROOT/.gaia/local/protected/autonomy-log.jsonl" | jq -r '.option' | grep -qF -- '0 left in the pool'
  [ "$(_gaia_loop_cli record-values --root "$ALF_ROOT" | jq -c '[.grants, .budget_grants]')" = '[0,1]' ]
  echo "case: the empty pool pins a third branch"
  alf_branch feat/three
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_pinned fallback
  reason | grep -qF -- 'Autonomy budget: no unit spent, because the audit_units_pool is spent.'
  [ "$(budget_field '.pool_spent')" -eq 2 ]
  [ "$(decision_log_lines)" -eq 2 ]
  [ "$(_gaia_loop_cli record-values --root "$ALF_ROOT" | jq -c '[.grants, (.budget_grants // 0)]')" = '[0,0]' ]
}

# bats test_tags=protected
@test "budget: the context, reintroduced, waiver-drift and cap triggers, an accepted loop and a main-thread member never spend" {
  local row
  for row in context reintroduced waiver-drift cap accept main-member; do
    echo "case: $row"
    fresh_fixture
    write_switch '{"audit_extra_units_per_pr":3,"audit_units_pool":3}'
    case "$row" in
      context)
        alf_sequence 6 5
        above
        unit_dispatch
        assert_handoff context
        ;;
      reintroduced | waiver-drift)
        below
        seed_rounds 6 "$(sig_snap "$row" true)"
        unit_dispatch
        assert_pinned "rubric:$row"
        ;;
      cap)
        below
        seed_rounds "$_GAIA_LOOP_HARD_CAP" "$(sig_snap stalled true)"
        unit_dispatch
        assert_pinned cap
        ;;
      accept)
        seed_rounds 6 '{"verdict":"continue","A":1}'
        alf_add_checkpoint 5 fallback
        alf_add_answer 1 accept
        unit_dispatch
        assert_pinned fallback
        reason | grep -qF -- 'the budget never reopens the loop after an accept'
        ;;
      main-member)
        seed_rounds 6 '{"verdict":"continue","A":1}'
        new_tree
        main_member
        assert_pinned fallback
        ;;
    esac
    [ -z "$(budget_records)" ]
    [ "$(decision_log_lines)" -eq 0 ]
  done
}

# bats test_tags=protected
@test "budget: a missing, malformed or wrong-type budget field reads as 0 and admits nothing; a switch that is off spends nothing and says nothing" {
  local row
  for row in '{}' '{"audit_extra_units_per_pr":1}' '{"audit_units_pool":3}' \
    '{"audit_extra_units_per_pr":"1","audit_units_pool":3}' '{"audit_extra_units_per_pr":1,"audit_units_pool":-3}' \
    '{"audit_extra_units_per_pr":1.5,"audit_units_pool":3}' '{"audit_extra_units_per_pr":1,"audit_units_pool":null}'; do
    echo "case: $row"
    fresh_fixture
    write_switch "$row"
    seed_rounds 6 '{"verdict":"continue","A":1}'
    unit_dispatch
    assert_pinned fallback
    reason | grep -qF -- 'Autonomy budget: no unit spent, because the autonomy switch sets no audit budget.'
    [ "$(state_field '.history.units // [] | length')" -eq 0 ]
    [ -z "$(budget_records)" ]
    [ "$(decision_log_lines)" -eq 0 ]
  done
  echo "case: enabled false"
  fresh_fixture
  write_switch '{"audit_extra_units_per_pr":1,"audit_units_pool":3}' false
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_pinned fallback
  reason | grep -qF -- 'Autonomy budget' && return 1
  [ -z "$(budget_records)" ]
}

@test "budget: units spent before the pull request linked count toward its per-PR limit, and a merged pull request's number is no spend key" {
  write_switch '{"audit_extra_units_per_pr":2,"audit_units_pool":9}'
  echo "case: one unit is spent while the branch has no pull request"
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_allowed
  [ "$(budget_field '.spent["branch:feat/loop"]')" -eq 1 ]
  echo "case: the pull request links, and the unit spent before it counts"
  printf '{"number":100,"state":"OPEN"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_allowed
  [ "$(state_field '.pr')" -eq 100 ]
  [ "$(budget_field '.spent["pr:100"]')" -eq 1 ]
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_pinned fallback
  reason | grep -qF -- 'Autonomy budget: no unit spent, because pr:100 has spent its audit_extra_units_per_pr units.'
  [ "$(budget_field '.pool_spent')" -eq 2 ]
  echo "case: a merged pull request the state does not link is no spend key"
  fresh_fixture
  write_switch '{"audit_extra_units_per_pr":1,"audit_units_pool":3}'
  printf '{"number":40,"state":"MERGED"}\n' >"$GH_STUB_STATE_DIRECTORY/branch.json"
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_allowed
  [ "$(budget_field '.spent | keys | join(",")')" = 'branch:feat/loop' ]
  [ "$(_gaia_loop_cli record-values --root "$ALF_ROOT" | jq -c '.budget_grants')" = 1 ]
}

@test "budget: a human rewrite of the switch starts a fresh budget, and the maintainer tree spends it the same way" {
  write_switch '{"audit_extra_units_per_pr":1,"audit_units_pool":1}'
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_allowed
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_pinned fallback
  echo "case: the rewritten switch, in a tree carrying the maintainer marker"
  mkdir -p "$ALF_ROOT/.claude/rules/maintainers"
  : >"$ALF_ROOT/.claude/rules/maintainers/harness-triage-threshold.md"
  sleep 1
  write_switch '{"audit_extra_units_per_pr":1,"audit_units_pool":1}'
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.units[-1].budget')" = true ]
  [ "$(budget_records | wc -l | tr -d ' ')" -eq 2 ]
  [ "$(decision_log_lines)" -eq 2 ]
}

# --- the human-set round cap ----------------------------------------------------

# cap_override <audit-loop-json> [ask-tokens]: the machine-local override with
# an audit_loop object, optionally beside an ask_tokens line.
cap_override() {
  mkdir -p "$ALF_ROOT/.gaia/local/protected"
  jq -n -c --argjson audit_loop "$1" --argjson ask_tokens "${2:-null}" \
    '{version: 1, audit_loop: $audit_loop} + (if $ask_tokens == null then {} else {context_checkpoint: {ask_tokens: $ask_tokens}} end)' \
    >"$ALF_ROOT/.gaia/local/protected/checkpoint-override.json"
}

# unit_row: the latest unit's admission, `<admitted_on> <start> <through>`.
unit_row() {
  state_field '.history.units[-1] | [.admitted_on, .start_round, .through_round] | map(tostring) | join(" ")'
}

# session_start_message: the systemMessage the session-start hook shows, empty when silent.
session_start_message() {
  local result
  result="$(printf '%s' "$(jq -n -c --arg cwd "$ALF_ROOT" '{cwd: $cwd}')" |
    bash "$REPO_ROOT/.claude/hooks/context-override-session-start.sh")" || return 1
  [ -z "$result" ] || jq -r '.systemMessage' <<<"$result"
}

# bats test_tags=protected
@test "round cap: a human-set cap bounds every admission no human answered, the budget excepted, with its freeze, range and notices" {
  local hard="$_GAIA_LOOP_HARD_CAP" row override_file value expected
  override_file="$ALF_ROOT/.gaia/local/protected/checkpoint-override.json"

  echo "case: at the cap with enriching the unit dispatch pins cap, whatever the reading"
  cap_override '{"round_cap":4}'
  seed_rounds 4 "$(sig_snap enriching true)"
  write_context_reading 50000 1000000
  unit_dispatch
  assert_pinned cap

  echo "case: below the cap with no checkpoint a unit is admitted on the context line and ends at the cap"
  fresh_fixture
  cap_override '{"round_cap":4}'
  seed_rounds 2 '{"verdict":"continue","A":1}'
  write_context_reading 50000 1000000
  unit_dispatch
  assert_allowed
  [ "$(unit_row)" = "context 3 4" ]

  echo "case: a context checkpoint pending at the cap is not a way past it for another session"
  fresh_fixture
  cap_override '{"round_cap":4}'
  seed_rounds 4 '{"verdict":"continue","A":1}'
  alf_add_checkpoint 4 context
  write_context_reading 40000 1000000 0 "$SIDV"
  unit_dispatch "$SIDV"
  assert_pinned cap

  echo "case: a grant answering the cap checkpoint buys a whole unit past it, and the next unit asks again"
  fresh_fixture
  cap_override '{"round_cap":4}'
  seed_rounds 4 '{"verdict":"continue","A":1}'
  alf_add_checkpoint 4 cap
  alf_add_answer 1 grant 3
  write_context_reading 50000 1000000
  unit_dispatch
  assert_allowed
  [ "$(unit_row)" = "grant 5 7" ]
  seed_rounds 7 '{"verdict":"continue","A":1}'
  alf_add_checkpoint 4 cap
  alf_add_answer 1 grant 3
  alf_state_edit '.history.units = [{unit: 1, start_round: 5, k: 3, through_round: 7, after_checkpoint: 1, admitted_on: "grant"}]'
  unit_dispatch
  assert_pinned cap

  echo "case: a grant answered below the cap ends at it, and a member opening the next round inside that unit is denied"
  fresh_fixture
  cap_override '{"round_cap":4}'
  seed_rounds 3 '{"verdict":"continue","A":1}'
  alf_add_checkpoint 3 fallback
  alf_add_answer 1 grant 3
  write_context_reading 50000 1000000
  unit_dispatch
  assert_allowed
  [ "$(unit_row)" = "grant 4 4" ]
  seed_rounds 4 '{"verdict":"continue","A":1}'
  alf_state_edit '.history.units = [{unit: 1, start_round: 4, k: 3, through_round: 4, after_checkpoint: 1, admitted_on: "grant"}]'
  new_tree
  nested
  assert_pinned cap

  echo "case: a cap frozen at 6 is lowered live and never raised"
  fresh_fixture
  cap_override '{"round_cap":8}'
  seed_rounds 5 '{"verdict":"continue","A":1}'
  alf_state_edit '.history.context_config = {ask_tokens: 300000, ask_window_pct: 50, round_cap: 6}'
  write_context_reading 50000 1000000
  unit_dispatch
  assert_allowed
  [ "$(unit_row)" = "context 6 6" ]
  seed_rounds 6 '{"verdict":"continue","A":1}'
  alf_state_edit '.history.context_config = {ask_tokens: 300000, ask_window_pct: 50, round_cap: 6}'
  unit_dispatch
  assert_pinned cap
  fresh_fixture
  cap_override '{"round_cap":4}'
  seed_rounds 4 '{"verdict":"continue","A":1}'
  alf_state_edit '.history.context_config = {ask_tokens: 300000, ask_window_pct: 50, round_cap: 6}'
  write_context_reading 50000 1000000
  unit_dispatch
  assert_pinned cap

  echo "case: a branch frozen before the cap existed takes the live cap"
  fresh_fixture
  cap_override '{"round_cap":5}'
  seed_rounds 5 "$(sig_snap enriching true)"
  alf_state_edit '.history.context_config = {ask_tokens: 300000, ask_window_pct: 50}'
  write_context_reading 50000 1000000
  unit_dispatch
  assert_pinned cap

  echo "case: with no cap set the cap in use is the hard cap and is frozen"
  fresh_fixture
  seed_rounds 2 '{"verdict":"continue","A":1}'
  write_context_reading 50000 1000000
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.context_config.round_cap')" -eq "$hard" ]

  echo "case: an invalid cap is not frozen and the decisions use the hard cap"
  fresh_fixture
  cap_override '{"round_cap":"4"}'
  seed_rounds 4 '{"verdict":"continue","A":1}'
  write_context_reading 50000 1000000
  unit_dispatch
  assert_allowed
  [ "$(unit_row)" = "context 5 7" ]
  [ "$(state_field '.history.context_config | has("round_cap")')" = false ]

  echo "case: the autonomy budget is bounded by the hard cap, not the cap"
  fresh_fixture
  cap_override '{"round_cap":4}'
  write_switch '{"audit_extra_units_per_pr":3,"audit_units_pool":3}'
  seed_rounds 4 "$(sig_snap enriching true)"
  write_context_reading 320000 1000000
  unit_dispatch
  assert_allowed
  [ "$(unit_row)" = "grant 5 $(minimum_of $((4 + GAIA_CONTEXT_UNIT_ROUNDS)) "$hard")" ]
  [ "$(state_field '.history.units[-1].budget')" = true ]
  [ "$(budget_field '.pool_spent')" -eq 1 ]

  echo "case: the budget answers a cap checkpoint the hard cap would allow, still bounded by the hard cap"
  fresh_fixture
  cap_override '{"round_cap":4}'
  write_switch '{"audit_extra_units_per_pr":3,"audit_units_pool":3}'
  seed_rounds 4 '{"verdict":"continue","A":1}'
  write_context_reading 50000 1000000
  unit_dispatch
  assert_allowed
  [ "$(unit_row)" = "grant 5 $(minimum_of $((4 + GAIA_CONTEXT_UNIT_ROUNDS)) "$hard")" ]
  [ "$(state_field '.history.units[-1].budget')" = true ]
  [ "$(budget_field '.pool_spent')" -eq 1 ]

  echo "case: a cap lowered while a unit admitted below it runs stops that unit at the new cap"
  fresh_fixture
  cap_override '{"round_cap":5}'
  seed_rounds 5 '{"verdict":"continue","A":1}'
  alf_state_edit '.history.units = [{unit: 1, start_round: 5, k: 3, through_round: 7, after_checkpoint: 0, admitted_on: "context"}]'
  new_tree
  nested
  assert_pinned cap

  echo "case: the code-review decider reads the cap as the loop's end"
  fresh_fixture
  cap_override '{"round_cap":4}'
  seed_rounds 4 '{"verdict":"continue","A":1}'
  run bash -c 'SCRIPT_DIRECTORY="$1/.gaia/scripts"; . "$SCRIPT_DIRECTORY/audit-code-review-decide.sh"; loop_hard_cap "$2"' _ "$REPO_ROOT" "$ALF_ROOT"
  [ "$output" = 4 ]
  rm -f "$override_file"
  run bash -c 'SCRIPT_DIRECTORY="$1/.gaia/scripts"; . "$SCRIPT_DIRECTORY/audit-code-review-decide.sh"; loop_hard_cap "$2"' _ "$REPO_ROOT" "$ALF_ROOT"
  [ "$output" = "$hard" ]

  echo "case: the cap is parsed beside ask_tokens, never changing what it reads"
  fresh_fixture
  mkdir -p "$ALF_ROOT/.gaia/local/protected"
  printf '%s\n' '{"version":1,"context_checkpoint":{"ask_tokens":250000}}' >"$override_file"
  [ "$(gaia_loop_round_cap_state "$ALF_ROOT")" = "absent $hard -" ]
  [ "$(gaia_context_override_state "$ALF_ROOT")" = 'ok 250000 250000' ]
  [ -z "$(session_start_message)" ]
  cap_override '{"round_cap":"4"}' 250000
  [ "$(gaia_context_override_state "$ALF_ROOT")" = 'ok 250000 250000' ]
  [ "$(gaia_loop_round_cap_state "$ALF_ROOT")" = "invalid $hard \"4\"" ]

  echo "case: a cap above the hard cap reads as the hard cap with a notice"
  fresh_fixture
  cap_override '{"round_cap":15}'
  [ "$(gaia_loop_round_cap_state "$ALF_ROOT")" = "capped $hard 15" ]
  [ "$(session_start_message)" = "WARNING: GAIA audit loop round cap capped: $override_file sets audit_loop.round_cap to 15, above the $hard limit, so $hard is used." ]
  [ "$(gaia_loop_round_cap_effective "$ALF_ROOT" '{"history":{}}')" = "$hard true" ]

  echo "case: a cap that is not a whole number from 1 to the hard cap is invalid, with a notice"
  for value in 0 -1 4.5 '"4"'; do
    fresh_fixture
    cap_override "{\"round_cap\":$value}"
    [ "$(gaia_loop_round_cap_state "$ALF_ROOT")" = "invalid $hard $value" ]
    [ "$(gaia_loop_round_cap_effective "$ALF_ROOT" '{"history":{}}')" = "$hard false" ]
    expected="WARNING: GAIA audit loop round cap is invalid: $override_file sets audit_loop.round_cap to $value, not a whole number from 1 to $hard, so automatic continue and the hand-off are off and every checkpoint asks. Fix or delete the key."
    [ "$(session_start_message)" = "$expected" ]
  done

  echo "case: an ask_tokens warning and a cap notice share one message; a whole-file-invalid override prints only the file warning"
  fresh_fixture
  mkdir -p "$ALF_ROOT/.gaia/local/protected"
  printf '%s\n' '{"version":1,"context_checkpoint":{"ask_tokens":"x"},"audit_loop":{"round_cap":15}}' >"$override_file"
  row="$(session_start_message)"
  case "$row" in "WARNING: GAIA context checkpoint override is invalid: "*". Fix or delete the file. WARNING: GAIA audit loop round cap capped: "*) ;; *) printf 'got: %s\n' "$row" >&2; return 1 ;; esac
  printf '%s\n' '{"version":2,"audit_loop":{"round_cap":15}}' >"$override_file"
  row="$(session_start_message)"
  case "$row" in "WARNING: GAIA context checkpoint override is invalid: "*) ;; *) printf 'got: %s\n' "$row" >&2; return 1 ;; esac
  grep -qF -- 'round cap' <<<"$row" && return 1
  true
}

# --- automatic continue and hand-off -------------------------------------------

# assert_asks <trigger>: an ordinary pinned checkpoint, no hand-off, no unit.
assert_asks() {
  assert_pinned "$1"
  [ "$(state_field '.history.checkpoints | last | has("handoff")')" = false ]
  [ "$(state_field '.history.units // [] | length')" -eq 0 ]
}

# automatic_row: the latest unit as `<admitted_on> <automatic> <start> <through> <after_checkpoint>`.
automatic_row() {
  state_field '.history.units[-1] | [.admitted_on, .automatic, .start_round, .through_round, .after_checkpoint] | map(tostring) | join(" ")'
}

# compact <jq-filter>: one compact read of the state file.
compact() {
  jq -c "$1" "$ALF_STATE"
}

# type_line <prompt> <session>: the human types <prompt> as the whole prompt
# in an interactive session; the grant hook records it.
type_line() {
  local transcript="$BATS_TEST_TMPDIR/transcript-$2.jsonl" payload_json
  printf '%s\n' "{\"type\":\"mode\",\"sessionId\":\"$2\"}" "{\"type\":\"user\",\"entrypoint\":\"cli\",\"sessionId\":\"$2\"}" >"$transcript"
  payload_json="$("$BATS_TEST_DIRNAME/helpers/mock-hook-input.sh" user-prompt-submit "$2" "$1" |
    jq -c --arg cwd "$ALF_ROOT" --arg transcript_path "$transcript" '.cwd = $cwd | .transcript_path = $transcript_path')"
  run env CLAUDE_CODE_ENTRYPOINT=cli bash -c 'printf %s "$1" | bash "$2"' _ "$payload_json" "$REPO_ROOT/.claude/hooks/audit-loop-grant.sh"
}

@test "automatic continue: an eligible checkpoint below a live line admits one automatic unit with no question" {
  local checkpoints_before allowance_before row
  echo "case: enriching at 4 rounds with 2 checkpoints recorded continues through round 7 and writes no answer"
  seed_rounds 4 "$(sig_snap enriching false)"
  alf_add_checkpoint 2 fallback
  alf_add_checkpoint 3 fallback
  write_context_reading 150000 1000000
  checkpoints_before="$(compact '.history.checkpoints')"
  allowance_before="$(compact '.allowance')"
  unit_dispatch
  assert_allowed
  [ "$(automatic_row)" = "grant true 5 7 2" ]
  [ "$(state_field '.history.units[-1] | has("budget")')" = false ]
  [ "$(compact '.history.checkpoints')" = "$checkpoints_before" ]
  [ "$(compact '.allowance')" = "$allowance_before" ]

  echo "case: inside that unit the automatic window lifts enriching as a human grant's does"
  new_tree
  nested
  assert_allowed
  alf_state_edit '.history.rounds[4].snapshot = $snapshot' --argjson snapshot "$(sig_snap enriching false)"
  new_tree
  nested
  assert_allowed
  [ "$(nrounds)" -eq 6 ]

  echo "case: stalled with small-tail holding and its accept blocked continues through round 6"
  fresh_fixture
  # Accept-eligible, but no member reviewed HEAD, so the accept becomes the in-session grant.
  seed_rounds 3 '{"verdict":"stalled","A":1,"signals":{"stalled":true,"small-tail":true},"accept_eligible":true}'
  write_context_reading 90000 1000000
  unit_dispatch
  assert_allowed
  [ "$(automatic_row)" = "grant true 4 6 0" ]

  echo "case: an automatic unit that cannot be written records the ordinary checkpoint and admits nothing"
  fresh_fixture
  scratch_copy
  printf '%s\n' 'eval "_unwritten_$(declare -f gaia_loop_write_state)"' \
    'gaia_loop_write_state() { case "${2-}" in *"\"automatic\":true"*) return 1 ;; esac; _unwritten_gaia_loop_write_state "$@"; }' \
    >>"$SCRATCH_SCRIPTS/audit-loop-state-lib.sh"
  seed_rounds 4 "$(sig_snap enriching false)"
  write_context_reading 150000 1000000
  unit_dispatch
  assert_asks rubric:enriching

  echo "case: a unit whose automatic flag is not true, or sits beside budget, fails the schema"
  for row in '{automatic: "yes"}' '{automatic: true, budget: true}'; do
    fresh_fixture
    seed_rounds 4 "$(sig_snap enriching false)"
    alf_state_edit ".history.units = [{unit: 1, start_round: 1, k: 3, through_round: 3, admitted_on: \"grant\", after_checkpoint: 0} + $row]"
    cp "$ALF_STATE" "$BATS_TEST_TMPDIR/corrupt.json"
    write_context_reading 150000 1000000
    unit_dispatch
    deny_prefix "BLOCKED: the audit loop state file for branch"
    reason | grep -qF -- 'fails the schema 1 shape check'
    cmp -s "$BATS_TEST_TMPDIR/corrupt.json" "$ALF_STATE"
  done
}

# requirement_dispute_round <security>: round 4's fixer disputed one fix entry
# citing a requirement, a passing verifier judged that fixer file, and round 4's
# snapshot (enriching, below the line) counts the finding with <security>.
requirement_dispute_round() {
  local run_folder="$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH" key fixer_sha requirement_repo requirement_tree
  key='{"member":"code-audit-frontend","finding_class":"holistic/x","path":"ui.tsx","line":4}'
  requirement_repo="$BATS_TEST_TMPDIR/requirement-repo"
  git init -q "$requirement_repo"
  printf 'Do not let the browser block a submit, so the messages always show.\n' >"$requirement_repo/brief.md"
  git -C "$requirement_repo" add brief.md
  git -C "$requirement_repo" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m brief >/dev/null
  requirement_tree="$(git -C "$requirement_repo" rev-parse 'HEAD^{tree}')"
  seed_rounds 4 "$(sig_snap enriching false | jq -c --argjson key "$key" --argjson security "$1" '.counted_keys = [$key + {severity: "major", security: $security}]')"
  mkdir -p "$run_folder"
  jq -n --argjson key "$key" '{results: [$key + {disposition: "disputed", changed_paths: [],
    reason: "conflicts with requirement: the brief forbids native validation",
    requirement: {path: "brief.md", line: 1, quote: "Do not let the browser block a submit"}}]}' >"$run_folder/fixer-4-audit.json"
  jq -n --argjson key "$key" --arg root "$requirement_repo" --arg tree "$requirement_tree" \
    '{round: 4, root: $root, tree: $tree, entries: [$key + {disposition: "fix", severity: "major", reason: "fix it"}]}' >"$run_folder/dispositions-4.json"
  fixer_sha="$(shasum -a 256 <"$run_folder/fixer-4-audit.json")"
  jq -n --arg sha "${fixer_sha%% *}" '{pass: true, judged: {result_sha: $sha}}' >"$run_folder/verifier-4-1.json"
  write_context_reading 150000 1000000
}

# bats test_tags=protected
@test "automatic continue: a verified requirement dispute the next round settles asks no human; a security-class one still pins" {
  echo "case: a non-security verified dispute is off the refused-fix list and the unit continues automatically"
  requirement_dispute_round false
  unit_dispatch
  assert_allowed
  [ "$(automatic_row)" = "grant true 5 7 0" ]

  echo "case: the same dispute on a security-class finding pins State the rule"
  fresh_fixture
  requirement_dispute_round true
  unit_dispatch
  assert_asks rubric:enriching
  [ "$(state_field '.history.checkpoints | last | [.disputes[].path] | tostring')" = '["ui.tsx"]' ]
  [ "$(first_pinned_label)" = "State the rule, then continue (Recommended)" ]
}

# bats test_tags=protected
@test "automatic continue: a checkpoint where a human decision is at stake still pins and asks whatever the reading" {
  local run_folder fixtures
  echo "case: an accept-eligible enriching round leads with Accept"
  head_marker
  seed_rounds 4 "$(sig_snap enriching true)"
  write_context_reading 50000 1000000
  unit_dispatch
  assert_asks rubric:enriching
  [ "$(first_pinned_label)" = "Accept the remainder (Recommended)" ]

  echo "case: stalled without small-tail leads with Stop"
  fresh_fixture
  seed_rounds 4 "$(sig_snap stalled false)"
  write_context_reading 50000 1000000
  unit_dispatch
  assert_asks rubric:stalled
  [ "$(first_pinned_label)" = "Stop and file the remainder (Recommended)" ]

  echo "case: a disputed fix offers State the rule"
  fresh_fixture
  run_folder="$ALF_ROOT/.gaia/local/runs/$ALF_NORMALIZED_BRANCH"
  fixtures="$REPO_ROOT/.gaia/scripts/tests/fixtures/audit-loop-disputes"
  alf_sequence 6 5 4 3 2
  mkdir -p "$run_folder"
  cp "$fixtures/fixer-6-audit.json" "$run_folder/fixer-5-audit.json"
  jq '.round = 5 | .entries += [1, 2 | {member: "code-audit-frontend", finding_class: "rule/x", path: "f.txt", line: ., disposition: "fix", reason: "fixed"}]' \
    "$fixtures/dispositions-6.json" >"$run_folder/dispositions-5.json"
  alf_state_edit '.history.rounds[4].snapshot = $snapshot' --argjson snapshot "$(sig_snap enriching false)"
  write_context_reading 50000 1000000
  unit_dispatch
  assert_asks rubric:enriching
  [ "$(state_field '[.history.checkpoints | last | .question.questions[0].options[].label | sub(" \\(Recommended\\)$"; "")] | index("State the rule, then continue") != null')" = true ]

  echo "case: reintroduced and waiver-drift pin"
  for row in reintroduced waiver-drift; do
    fresh_fixture
    seed_rounds 4 "$(sig_snap "$row" false)"
    write_context_reading 50000 1000000
    unit_dispatch
    assert_asks "rubric:$row"
  done

  echo "case: the fallback with no reading leads with a new session"
  fresh_fixture
  seed_rounds 6 '{"verdict":"continue","A":1}'
  unit_dispatch
  assert_asks fallback
  [ "$(first_pinned_label)" = "Continue audit in a new session (Recommended)" ]

  echo "case: a stale reading pins"
  fresh_fixture
  seed_rounds 4 "$(sig_snap enriching false)"
  write_context_reading 50000 1000000 $((GAIA_CONTEXT_FRESH_SECONDS + 60))
  unit_dispatch
  assert_asks rubric:enriching

  echo "case: a line frozen off pins"
  fresh_fixture
  settings 0 50
  seed_rounds 4 "$(sig_snap enriching false)"
  write_context_reading 50000 1000000
  unit_dispatch
  assert_asks rubric:enriching
  [ "$(state_field '.history.context_config.ask_tokens')" -eq 0 ]

  echo "case: a live 0 never lifts a frozen line, so the same round continues automatically"
  fresh_fixture
  seed_rounds 4 "$(sig_snap enriching false)"
  alf_state_edit '.history.context_config = {ask_tokens: 300000, ask_window_pct: 50}'
  settings 0 50
  write_context_reading 50000 1000000
  unit_dispatch
  assert_allowed
  [ "$(automatic_row)" = "grant true 5 7 0" ]

  echo "case: a spent accept pins the fallback"
  fresh_fixture
  seed_rounds 6 '{"verdict":"continue","A":1}'
  alf_add_checkpoint 5 fallback
  alf_add_answer 1 accept
  write_context_reading 50000 1000000
  unit_dispatch
  assert_pinned fallback
  [ "$(state_field '.history.checkpoints | last | has("handoff")')" = false ]
  [ "$(state_field '.history.units // [] | length')" -eq 0 ]

  echo "case: an invalid cap pins"
  fresh_fixture
  cap_override '{"round_cap":"4"}'
  seed_rounds 4 "$(sig_snap enriching false)"
  write_context_reading 50000 1000000
  unit_dispatch
  assert_asks rubric:enriching
}

@test "hand-off checkpoint: at or above the line the hook records a hand-off and denies with the hand-off message" {
  echo "case: a context checkpoint at 2 rounds hands off with this session's id"
  seed_rounds 2 '{"verdict":"continue","A":1}'
  write_context_reading 320000 1000000
  unit_dispatch
  assert_handoff context
  [ "$(state_field '.history.checkpoints | length')" -eq 1 ]
  [ "$(state_field '.history.checkpoints[-1].session_id')" = "$SIDU" ]
  [ "$(state_field '.history.units // [] | length')" -eq 0 ]
  reason | grep -qxF -- 'Otherwise: print the continuation prompt and its instruction line, then stop.'
  reason | grep -qF -- 'a grant is already recorded' && return 1

  echo "case: the typed grant still answers it, and the next unit is admitted on the grant"
  type_line 'audit-grant 3' "$SIDU"
  [ "$status" -eq 0 ]
  [ "$(state_field '.allowance.answers[-1] | [.checkpoint, .kind] | map(tostring) | join(" ")')" = "1 grant" ]
  unit_dispatch
  assert_allowed
  [ "$(unit_row)" = "grant 3 5" ]
  [ "$(state_field '.history.units[-1] | has("automatic")')" = false ]

  echo "case: an enriching checkpoint at 4 rounds over the line hands off"
  fresh_fixture
  seed_rounds 4 "$(sig_snap enriching false)"
  write_context_reading 320000 1000000
  unit_dispatch
  assert_handoff rubric:enriching

  echo "case: with Accept on the table the typed accept answers a context hand-off for one closing round"
  fresh_fixture
  head_marker
  seed_rounds 2 "$(sig_snap quiet true)"
  write_context_reading 320000 1000000
  unit_dispatch
  assert_handoff context
  type_line 'audit-accept' "$SIDU"
  [ "$status" -eq 0 ]
  [ "$(state_field '.allowance.answers[-1] | [.checkpoint, .kind] | map(tostring) | join(" ")')" = "1 accept" ]
  unit_dispatch
  assert_allowed
  [ "$(unit_row)" = "accept 3 3" ]
}

@test "hand-off checkpoint: a fresh session's unit dispatch continues past it with no answer recorded" {
  echo "case: a fresh session below the line is admitted on the context line past a context hand-off"
  seed_rounds 2 '{"verdict":"continue","A":1}'
  write_context_reading 320000 1000000
  unit_dispatch
  assert_handoff context
  write_context_reading 40000 1000000 0 "$SIDV"
  unit_dispatch "$SIDV"
  assert_allowed
  [ "$(unit_row)" = "context 3 5" ]
  [ "$(state_field '.allowance.answers | length')" -eq 0 ]

  echo "case: a fresh session continues automatically past an enriching hand-off"
  fresh_fixture
  seed_rounds 4 "$(sig_snap enriching false)"
  write_context_reading 320000 1000000
  unit_dispatch
  assert_handoff rubric:enriching
  write_context_reading 40000 1000000 0 "$SIDV"
  unit_dispatch "$SIDV"
  assert_allowed
  [ "$(automatic_row)" = "grant true 5 7 1" ]
  [ "$(state_field '.allowance.answers | length')" -eq 0 ]

  echo "case: a headless session with no reading resumes on the fallback and pins the next enriching round"
  fresh_fixture
  seed_rounds 2 '{"verdict":"continue","A":1}'
  write_context_reading 320000 1000000
  unit_dispatch
  assert_handoff context
  unit_dispatch "$SIDV"
  assert_allowed
  [ "$(unit_row)" = "fallback 3 5" ]
  alf_state_edit '.history.rounds += [range(3; 6) as $round | .history.rounds[-1] | .round = $round
    | .tree = ("c" * 39 + ($round | tostring)) | .commit = .tree | .snapshot = {verdict: "continue", A: 1}]
    | .history.rounds[4].snapshot = $snapshot' --argjson snapshot "$(sig_snap enriching false)"
  unit_dispatch "$SIDV"
  assert_pinned rubric:enriching
  [ "$(state_field '.history.checkpoints | last | has("handoff")')" = false ]
  [ "$(state_field '.history.units | length')" -eq 1 ]
  [ "$(state_field '[.history.units[] | select(.automatic == true)] | length')" -eq 0 ]
}

# bats test_tags=protected
@test "autonomy budget: the automatic continue is tried first and the budget spends nothing where it admits" {
  echo "case: below the line the automatic continue admits and the pool is untouched"
  write_switch '{"audit_extra_units_per_pr":3,"audit_units_pool":3}'
  seed_rounds 4 "$(sig_snap enriching false)"
  write_context_reading 50000 1000000
  unit_dispatch
  assert_allowed
  [ "$(automatic_row)" = "grant true 5 7 0" ]
  [ -z "$(budget_records)" ]
  [ "$(decision_log_lines)" -eq 0 ]

  echo "case: over the line the budget spends one unit and admits as before"
  fresh_fixture
  write_switch '{"audit_extra_units_per_pr":3,"audit_units_pool":3}'
  seed_rounds 4 "$(sig_snap enriching false)"
  write_context_reading 320000 1000000
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.units[-1] | [.admitted_on, .budget, has("automatic")] | map(tostring) | join(" ")')" = "grant true false" ]
  [ "$(budget_field '.pool_spent')" -eq 1 ]
  [ "$(decision_log_lines)" -eq 1 ]
  [ "$(jq -r '.header' "$ALF_ROOT/.gaia/local/protected/autonomy-log.jsonl")" = 'Audit budget' ]
}

# bats test_tags=protected
@test "automatic continue and hand-off write no answer, and a Claude-sent typed line through a guarded route records none" {
  local allowance_before grants_before tool_name sent_line
  echo "case: after an automatic continue the allowance is byte-identical and the human grant count is unchanged"
  seed_rounds 4 "$(sig_snap enriching false)"
  alf_add_checkpoint 2 fallback
  alf_add_checkpoint 3 fallback
  write_context_reading 150000 1000000
  allowance_before="$(compact '.allowance')"
  grants_before="$(_gaia_loop_cli record-values --root "$ALF_ROOT" | jq -r '.grants')"
  unit_dispatch
  assert_allowed
  [ "$(state_field '.history.units[-1].automatic')" = true ]
  [ "$(compact '.allowance')" = "$allowance_before" ]
  [ "$(_gaia_loop_cli record-values --root "$ALF_ROOT" | jq -r '.grants')" = "$grants_before" ]

  echo "case: after a hand-off the allowance is byte-identical and the human grant count is unchanged"
  fresh_fixture
  seed_rounds 2 '{"verdict":"continue","A":1}'
  write_context_reading 320000 1000000
  allowance_before="$(compact '.allowance')"
  grants_before="$(_gaia_loop_cli record-values --root "$ALF_ROOT" | jq -r '.grants')"
  unit_dispatch
  assert_handoff context
  [ "$(compact '.allowance')" = "$allowance_before" ]
  [ "$(state_field '.allowance.answers | length')" -eq 0 ]
  [ "$(_gaia_loop_cli record-values --root "$ALF_ROOT" | jq -r '.grants')" = "$grants_before" ]

  echo "case: a Claude-authored audit-grant 3 sent through a guarded tool is denied and records no answer"
  for tool_name in ScheduleWakeup SendMessage; do
    case "$tool_name" in
      ScheduleWakeup) sent_line='{"delaySeconds":60,"reason":"r","prompt":"audit-grant 3"}' ;;
      SendMessage) sent_line='{"to":"peer","message":"audit-grant 3"}' ;;
    esac
    run bash -c 'jq -cn --arg tool_name "$1" --argjson tool_input "$2" --arg cwd "$3" \
      "{session_id: \"s1\", cwd: \$cwd, hook_event_name: \"PreToolUse\", tool_name: \$tool_name, tool_input: \$tool_input}" |
      bash "$4"' _ "$tool_name" "$sent_line" "$ALF_ROOT" "$REPO_ROOT/.claude/hooks/block-scheduled-audit-line.sh"
    assert_denied
    reason | grep -qF -- 'only a human types an audit checkpoint answer'
    [ "$(state_field '.allowance.answers | length')" -eq 0 ]
  done
  [ "$(compact '.allowance')" = "$allowance_before" ]
}
