#!/usr/bin/env bats
#
# Suite for .gaia/scripts/audit-loop-state-lib.sh: branch keying, state paths,
# schema-1 validation, the lock, atomic writes, the audited-root resolver and
# the grant/accept line grammar.
#
# AUDIT_LOOP_SCRIPTS_DIRECTORY points the suite at a scratch copy of the scripts,
# which is how a mutant is run against it without touching the working file.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/audit-loop-state-lib.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup_file() {
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/../../tests/helpers/audit-loop-fixture.sh"
  alf_build_template
}

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SCRIPTS="${AUDIT_LOOP_SCRIPTS_DIRECTORY:-$REPO_ROOT/.gaia/scripts}"
  # shellcheck source=/dev/null
  . "$SCRIPTS/context-checkpoint-lib.sh"
  # shellcheck source=/dev/null
  . "$SCRIPTS/audit-loop-state-lib.sh"
  # The checkpoint's disputed-entry reader, which the bound hook loads through audit-loop-eval.sh.
  # shellcheck source=/dev/null
  . "$SCRIPTS/audit-loop-signals-lib.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/audit-loop-fixture.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/path.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/files.sh"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/non-exclusive-mkdir.sh"
  alf_init
}

# stub_git <branch-output>: a `git` on PATH whose `branch --show-current`
# prints <branch-output>.
stub_git() {
  local stub_directory="$BATS_TEST_TMPDIR/stub-git"
  mkdir -p "$stub_directory"
  printf '#!/bin/sh\nprintf "%%s\\n" "%s"\n' "$1" >"$stub_directory/git"
  chmod +x "$stub_directory/git"
  printf '%s\n' "$stub_directory"
}

valid_state() {
  jq -n -c --arg tree "$(alf_git rev-parse 'HEAD^{tree}')" --arg commit "$(alf_git rev-parse HEAD)" \
    '{schema: 1, key: "branch:feat/x", branch: "feat/x", pr: null,
      history: {knobs: {checkpoint_round: 5, grant_rounds: 3},
                rounds: [{round: 1, tree: $tree, commit: $commit, members: ["code-audit-frontend"], closing: false, snapshot: null}],
                checkpoints: []},
      allowance: {answers: []}}'
}

@test "key: a branch and its worktree spelling normalize to one key" {
  alf_branch debt/42-fix
  run gaia_loop_key "$ALF_ROOT"
  [ "$status" -eq 0 ]
  [ "$output" = "debt/42-fix" ]
  alf_git checkout -q -b worktree-debt+42-fix
  run gaia_loop_key "$ALF_ROOT"
  [ "$status" -eq 0 ]
  [ "$output" = "debt/42-fix" ]
}

@test "key: an undeterminable branch is refused by exit status" {
  printf 'case: %s\n' 'detached HEAD rc 4' >&2
  alf_git checkout -q --detach
  run gaia_loop_key "$ALF_ROOT"
  [ "$status" -eq 4 ]
  [ -z "$output" ]
  printf 'case: %s\n' 'unkeyable name rc 5' >&2
  local stub_directory bad
  stub_directory="$(stub_git x)"
  for bad in 'feat/a..b' 'feat//x' '/lead' 'trail/' 'sp ace' "$(printf 'x%.0s' $(seq 1 129))"; do
    stub_directory="$(stub_git "$bad")"
    PATH="$stub_directory:$PATH" run gaia_loop_key "$ALF_ROOT"
    [ "$status" -eq 5 ] || { echo "accepted: $bad"; return 1; }
  done
  printf 'case: %s\n' 'no vcs on PATH rc 6' >&2
  # A fresh shell: this one has git hashed, and bash 3.2 keeps the hash
  # across a command-scoped PATH.
  PATH="$(path_shim_without git)" run bash -c '. "$1"; gaia_loop_key "$2"' _ "$SCRIPTS/audit-loop-state-lib.sh" "$ALF_ROOT"
  [ "$status" -eq 6 ]
}

@test "state path: colliding slugs a/b-c and a-b/c get distinct state files" {
  local first_path second_path
  first_path="$(gaia_loop_state_file /m a/b-c)"
  second_path="$(gaia_loop_state_file /m a-b/c)"
  [ "$first_path" = "/m/.gaia/local/protected/audit-loop/a/b-c.json" ]
  [ "$second_path" = "/m/.gaia/local/protected/audit-loop/a-b/c.json" ]
  [ "$first_path" != "$second_path" ]
}

@test "read: a valid file reads back; an absent file is rc 1" {
  local state_file="$BATS_TEST_TMPDIR/s/x.json"
  run gaia_loop_read_state "$state_file"
  [ "$status" -eq 1 ]
  gaia_loop_write_state "$state_file" "$(valid_state)"
  run gaia_loop_read_state "$state_file"
  [ "$status" -eq 0 ]
  [ "$(printf '%s' "$output" | jq -r '.history.rounds | length')" = 1 ]
}

@test "read and write: every corrupt shape is rc 5, prints nothing, and never replaces a file" {
  local state_file="$BATS_TEST_TMPDIR/s/x.json" bad="$BATS_TEST_TMPDIR/bad.json" state_copy name json row_count=0
  gaia_loop_write_state "$state_file" "$(valid_state)"
  state_copy="$(snapshot_file "$state_file")"
  while IFS='|' read -r name json; do
    row_count=$((row_count + 1))
    printf '%s' "$json" >"$bad"
    run gaia_loop_read_state "$bad"
    [ "$status" -eq 5 ] || { echo "read accepted: $name"; return 1; }
    [ -z "$output" ] || { echo "read printed for: $name"; return 1; }
    run gaia_loop_write_state "$state_file" "$json"
    [ "$status" -ne 0 ] || { echo "write accepted: $name"; return 1; }
    assert_files_identical "$state_copy" "$state_file" || { echo "file changed by: $name"; return 1; }
  done <<EOF
invalid json|{"schema":1,
schema 2|$(valid_state | jq -c '.schema = 2')
missing history.rounds|$(valid_state | jq -c 'del(.history.rounds)')
non-hex tree|$(valid_state | jq -c '.history.rounds[0].tree = "HEAD"')
missing knobs with rounds|$(valid_state | jq -c 'del(.history.knobs)')
pr not an integer|$(valid_state | jq -c '.pr = "12"')
two documents|$(valid_state) $(valid_state)
EOF
  [ "$row_count" -eq 7 ]
}

@test "lock: two concurrent writers both land, with and without a non-exclusive mkdir first on PATH" {
  printf 'case: %s\n' 'default PATH' >&2
  local state_file="$BATS_TEST_TMPDIR/s/x.json" first_tree second_tree
  gaia_loop_write_state "$state_file" "$(valid_state)"
  first_tree="$(printf '1%.0s' $(seq 1 40))"
  second_tree="$(printf '2%.0s' $(seq 1 40))"
  writer() {
    gaia_loop_lock "$state_file" $(($(date +%s) + 20)) || return 1
    local state_json
    state_json="$(gaia_loop_read_state "$state_file")"
    sleep 0.3
    gaia_loop_write_state "$state_file" "$(printf '%s' "$state_json" | jq -c --arg tree "$1" '.history.rounds += [.history.rounds[0] + {tree: $tree}]')"
    gaia_loop_unlock "$state_file"
  }
  writer "$first_tree" &
  writer "$second_tree" &
  wait
  run jq -r '[.history.rounds[].tree] | join(",")' "$state_file"
  [ "$(jq '.history.rounds | length' "$state_file")" -eq 3 ]
  case "$output" in *"$first_tree"*) ;; *) return 1 ;; esac
  case "$output" in *"$second_tree"*) ;; *) return 1 ;; esac
  [ ! -d "$state_file.lock" ]
  printf 'case: %s\n' 'non-exclusive mkdir first on PATH' >&2
  local state_file="$BATS_TEST_TMPDIR/s/x.json" first_tree second_tree
  gaia_loop_write_state "$state_file" "$(valid_state)"
  first_tree="$(printf '1%.0s' $(seq 1 40))"
  second_tree="$(printf '2%.0s' $(seq 1 40))"
  PATH="$(non_exclusive_mkdir_path)"
  writer() {
    gaia_loop_lock "$state_file" $(($(date +%s) + 20)) || return 1
    local state_json
    state_json="$(gaia_loop_read_state "$state_file")"
    sleep 0.3
    gaia_loop_write_state "$state_file" "$(printf '%s' "$state_json" | jq -c --arg tree "$1" '.history.rounds += [.history.rounds[0] + {tree: $tree}]')"
    gaia_loop_unlock "$state_file"
  }
  writer "$first_tree" &
  writer "$second_tree" &
  wait
  [ "$(jq '.history.rounds | length' "$state_file")" -eq 3 ]
  [ ! -d "$state_file.lock" ]
}

@test "lock: a stale lock is broken; a fresh held lock past the deadline is rc 1" {
  local state_file="$BATS_TEST_TMPDIR/s/x.json"
  mkdir -p "$state_file.lock"
  touch -t "$(alf_time 0)" "$state_file.lock"
  run gaia_loop_lock "$state_file" $(($(date +%s) + 5))
  [ "$status" -eq 0 ]
  [ -d "$state_file.lock" ]
  run gaia_loop_lock "$state_file" $(($(date +%s) + 1))
  [ "$status" -eq 1 ]
  gaia_loop_unlock "$state_file"
  [ ! -d "$state_file.lock" ]
}

@test "audited root: the prompt's Working root wins over cwd; cwd is the fallback" {
  local worktree payload
  alf_branch feat/x
  alf_git worktree add -q -b feat/wt "$BATS_TEST_TMPDIR/wt" main
  worktree="$(cd "$BATS_TEST_TMPDIR/wt" && pwd -P)"
  payload="$(jq -n -c --arg cwd "$ALF_ROOT" --arg prompt "Audit this. Working root: $worktree, the absolute path of the checkout." \
    '{cwd: $cwd, tool_input: {prompt: $prompt}}')"
  run gaia_loop_resolve_audited_root "$payload"
  [ "$status" -eq 0 ]
  [ "$output" = "$worktree" ]
  payload="$(jq -n -c --arg cwd "$ALF_ROOT" '{cwd: $cwd, tool_input: {prompt: "no root named here"}}')"
  run gaia_loop_resolve_audited_root "$payload"
  [ "$status" -eq 0 ]
  [ "$output" = "$ALF_ROOT" ]
}

@test "audited root: a prose-punctuated or quoted Working root resolves to the named checkout" {
  local worktree payload prompt_text
  alf_branch feat/x
  alf_git worktree add -q -b feat/wt "$BATS_TEST_TMPDIR/wt" main
  worktree="$(cd "$BATS_TEST_TMPDIR/wt" && pwd -P)"
  for prompt_text in "Working root: $worktree. Audit the PR." "Working root: $worktree; base main" "Working root: \`$worktree\`." \
    "Working root: \"$worktree\"" "(Working root: $worktree)"; do
    payload="$(jq -n -c --arg cwd "$ALF_ROOT" --arg prompt "$prompt_text" '{cwd: $cwd, tool_input: {prompt: $prompt}}')"
    run gaia_loop_resolve_audited_root "$payload"
    [ "$status" -eq 0 ] || { printf 'prompt %s: status %s\n' "$prompt_text" "$status" >&2; return 1; }
    [ "$output" = "$worktree" ] || { printf 'prompt %s: output %s\n' "$prompt_text" "$output" >&2; return 1; }
  done
}

@test "audited root: an unresolvable root is refused" {
  printf 'case: %s\n' 'named root does not resolve, rc 2' >&2
  local payload
  mkdir -p "$BATS_TEST_TMPDIR/nogit"
  payload="$(jq -n -c --arg cwd "$ALF_ROOT" --arg prompt "Working root: $BATS_TEST_TMPDIR/nogit, the path" \
    '{cwd: $cwd, tool_input: {prompt: $prompt}}')"
  run gaia_loop_resolve_audited_root "$payload"
  [ "$status" -eq 2 ]
  [ "$output" = "$BATS_TEST_TMPDIR/nogit" ]
  payload="$(jq -n -c --arg cwd "$ALF_ROOT" '{cwd: $cwd, tool_input: {prompt: "Working root: rel/path, x"}}')"
  run gaia_loop_resolve_audited_root "$payload"
  [ "$status" -eq 2 ]
  [ "$output" = "rel/path" ]
  printf 'case: %s\n' 'no root and relative cwd, rc 1' >&2
  local payload
  payload="$(jq -n -c '{cwd: "rel/dir", tool_input: {prompt: "no root named here"}}')"
  run gaia_loop_resolve_audited_root "$payload"
  [ "$status" -eq 1 ]
  [ -z "$output" ]
}

@test "parse line: the grammar table, with PATH empty" {
  local text want got raw row_count=0
  while IFS='|' read -r text want; do
    row_count=$((row_count + 1))
    raw="$(printf '%bX' "$text")"
    raw="${raw%X}"
    got="$(PATH='' gaia_loop_parse_line "$raw")"
    [ "$got" = "$want" ] || { echo "'$text' gave '$got', want '$want'"; return 1; }
  done <<'EOF'
audit-grant 2|grant 2
audit-grant 10|grant 10
  audit-accept\n|accept
\t audit-grant 7\r\n|grant 7
audit-grant 0|malformed
audit-grant 11|malformed
audit-grant abc|malformed
audit-grant 02|malformed
audit-grant  2|malformed
audit-grant 2 please|malformed
what does audit-grant 3 do?|malformed
audit-accept now|malformed
audit-grant\t2|malformed
audit-accept-finding 1|accept-finding 1
audit-accept-finding 12|accept-finding 12
audit-accept-finding 0|malformed
audit-accept-finding 100|malformed
audit-accept-finding|malformed
hello|none
|none
EOF
  [ "$row_count" -eq 20 ]
}

@test "parse line: the library's own lines parse back" {
  [ "$(gaia_loop_parse_line "$(gaia_loop_grant_line 3)")" = "grant 3" ]
  [ "$(gaia_loop_parse_line "$(gaia_loop_accept_line)")" = "accept" ]
  run gaia_loop_grant_line 11
  [ "$status" -ne 0 ]
}

@test "validators: oid and uint" {
  gaia_loop_is_oid "$(printf 'a%.0s' $(seq 1 40))"
  gaia_loop_is_oid "$(printf 'b%.0s' $(seq 1 64))"
  gaia_loop_is_oid "$(printf 'A%.0s' $(seq 1 40))" && return 1
  gaia_loop_is_oid "HEAD" && return 1
  gaia_loop_is_uint 0
  gaia_loop_is_uint 123456789
  gaia_loop_is_uint 01 && return 1
  gaia_loop_is_uint -1 && return 1
  gaia_loop_is_uint 1234567890 && return 1
  true
}

# ---- SPEC-093: optional schema fields, pinned question, nonce, interactive check

full_state() {
  valid_state | jq -c '
    .history.context_config = {ask_tokens: 300000, ask_window_pct: 50}
    | .history.units = [{unit: 1, start_round: 1, k: 3, through_round: 3, admitted_on: "context", after_checkpoint: 0, recorded_at: "2026-10-02T00:00:00Z", session_id: "s"}]
    | .history.checkpoints = [{index: 1, at_round: 3, nonce: "0123456789abcdef", trigger: "context", accept_eligible: false,
        question: {questions: [{question: "q"}]}, disputes: [{member: "m", finding_class: "c", path: "a.ts", line: 1}]}]
    | .allowance.accepted_keys = [{checkpoint: 1, key: ["m", "c", "a.ts", 1], source: "typed", at: "t", session_id: "s"}]
    | .allowance.answers = [{checkpoint: 1, kind: "grant", n: 3, source: "ask", option: "Continue audit in this session", nonce: "0123456789abcdef", at: "t", session_id: "s"}]'
}

# assert_refused <label> <json>: read returns 5 and a write refuses, file unchanged.
assert_refused() {
  local state_file="$BATS_TEST_TMPDIR/refuse.json" exit_status
  valid_state >"$state_file"
  cp "$state_file" "$state_file.orig"
  printf '%s\n' "$2" >"$BATS_TEST_TMPDIR/bad.json"
  gaia_loop_read_state "$BATS_TEST_TMPDIR/bad.json" >/dev/null && exit_status=0 || exit_status=$?
  [ "$exit_status" -eq 5 ] || { echo "$1: read rc $exit_status, want 5"; return 1; }
  gaia_loop_write_state "$state_file" "$2" && exit_status=0 || exit_status=$?
  [ "$exit_status" -eq 5 ] || { echo "$1: write rc $exit_status, want 5"; return 1; }
  cmp -s "$state_file" "$state_file.orig" || { echo "$1: file changed"; return 1; }
}

@test "disposed set: every non-fix disposition of an earlier round counts, divert included, and neither fix nor the current round does" {
  local disposed
  alf_branch feat/disposed
  alf_dispositions 1 '[
    {"member":"m","finding_class":"c","path":"a","line":1,"disposition":"accept-residual","reason":"r"},
    {"member":"m","finding_class":"c","path":"a","line":2,"disposition":"waive-out-of-scope","basis":"triage-threshold","reason":"r"},
    {"member":"m","finding_class":"c","path":"a","line":3,"disposition":"file","reason":"r"},
    {"member":"m","finding_class":"c","path":"a","line":4,"disposition":"divert","reason":"r"},
    {"member":"m","finding_class":"c","path":"a","line":5,"disposition":"fix","reason":""}]'
  alf_dispositions 2 '[{"member":"m","finding_class":"c","path":"a","line":6,"disposition":"divert","reason":"r"}]'
  disposed="$(_gaia_loop_disposed "$ALF_ROOT" "$ALF_NORMALIZED_BRANCH" 2)"
  [ "$(jq -c '[.[] | .[3]] | sort' <<<"$disposed")" = '[1,2,3,4]' ] || { echo "$disposed"; return 1; }
}

@test "schema: a state with every new optional field reads and writes" {
  local state_file="$BATS_TEST_TMPDIR/s.json"
  full_state >"$state_file"
  run gaia_loop_read_state "$state_file"
  [ "$status" -eq 0 ]
  run gaia_loop_write_state "$BATS_TEST_TMPDIR/o.json" "$(full_state)"
  [ "$status" -eq 0 ]
  [ -f "$BATS_TEST_TMPDIR/o.json" ]
}

@test "schema: a frozen ask_tokens of 0 (checkpoint off) is a valid state" {
  local state_file="$BATS_TEST_TMPDIR/off.json"
  full_state | jq '.history.context_config.ask_tokens = 0' >"$state_file"
  run gaia_loop_read_state "$state_file"
  [ "$status" -eq 0 ]
}

@test "schema: a legacy state round-trips byte-identically" {
  local state_file="$BATS_TEST_TMPDIR/legacy.json" rewritten_file="$BATS_TEST_TMPDIR/out.json"
  valid_state | jq . >"$state_file"
  gaia_loop_write_state "$rewritten_file" "$(gaia_loop_read_state "$state_file")"
  [ "$(jq -S -c . <"$state_file")" = "$(jq -S -c . <"$rewritten_file")" ]
  gaia_loop_write_state "$BATS_TEST_TMPDIR/o2.json" "$(gaia_loop_read_state "$rewritten_file")"
  cmp -s "$rewritten_file" "$BATS_TEST_TMPDIR/o2.json"
}

@test "schema: red states for the new fields are corrupt and refused" {
  assert_refused pct150 "$(full_state | jq -c '.history.context_config.ask_window_pct = 150')"
  assert_refused tokens-negative "$(full_state | jq -c '.history.context_config.ask_tokens = -1')"
  assert_refused magic "$(full_state | jq -c '.history.units[0].admitted_on = "magic"')"
  assert_refused inline "$(full_state | jq -c '.history.units[0].admitted_on = "inline"')"
  assert_refused noafter "$(full_state | jq -c 'del(.history.units[0].after_checkpoint)')"
  assert_refused badnonce "$(full_state | jq -c '.history.checkpoints[0].nonce = "XYZ"')"
  assert_refused twoq "$(full_state | jq -c '.history.checkpoints[0].question.questions += [{}]')"
  assert_refused badelig "$(full_state | jq -c '.history.checkpoints[0].accept_eligible = "yes"')"
  assert_refused forged "$(full_state | jq -c '.allowance.answers[0].source = "forged"')"
  assert_refused n11 "$(full_state | jq -c '.allowance.answers[0].n = 11')"
  assert_refused ansnonce "$(full_state | jq -c '.allowance.answers[0].nonce = "nope"')"
  assert_refused disputes "$(full_state | jq -c '.history.checkpoints[0].disputes = ["a.ts:1"]')"
  assert_refused shortkey "$(full_state | jq -c '.allowance.accepted_keys[0].key = ["m", "c", "a.ts"]')"
  assert_refused stringline "$(full_state | jq -c '.allowance.accepted_keys[0].key[3] = "1"')"
}

# option_count <json>: number of options in the first question.
option_count() { printf '%s' "$1" | jq '.questions[0].options | length'; }
# at_least_two_options <json>: the invariant every pinned question must hold.
at_least_two_options() { [ "$(option_count "$1")" -ge 2 ]; }
labels() { printf '%s' "$1" | jq -r '[.questions[0].options[].label] | join("|")'; }

@test "pinned question: labels, order, header, single question" {
  local nonce=0123456789abcdef question
  question="$(gaia_loop_pinned_question feat/x $nonce 6 3 true false context)"
  [ "$(printf '%s' "$question" | jq '.questions | length')" -eq 1 ]
  [ "$(printf '%s' "$question" | jq -r '.questions[0].header')" = "Audit loop" ]
  [ "$(printf '%s' "$question" | jq '.questions[0].multiSelect')" = false ]
  [ "$(labels "$question")" = "Continue audit in a new session (Recommended)|Continue audit in this session|Accept the remainder|Stop and file the remainder" ]
  case "$(printf '%s' "$question" | jq -r '.questions[0].question')" in
    *"$nonce"*"feat/x"*"6 rounds used (context)"*) ;;
    *) return 1 ;;
  esac
  question="$(gaia_loop_pinned_question feat/x $nonce 6 2 true false context)"
  [ "$(labels "$question")" = "Continue audit in a new session (Recommended)|Continue audit in this session|Accept the remainder|Stop and file the remainder" ]
}

@test "pinned question: eligibility and cap shape the options, never fewer than two" {
  local nonce=0123456789abcdef question
  question="$(gaia_loop_pinned_question feat/x $nonce 6 3 false false context)"
  [ "$(labels "$question")" = "Continue audit in a new session (Recommended)|Continue audit in this session|Stop and file the remainder" ]
  question="$(gaia_loop_pinned_question feat/x $nonce 10 3 true true cap)"
  [ "$(labels "$question")" = "Continue audit in a new session (Recommended)|Continue audit in this session|Accept the remainder|Stop and file the remainder" ]
  question="$(gaia_loop_pinned_question feat/x $nonce 10 3 false true cap)"
  [ "$(labels "$question")" = "Continue audit in a new session (Recommended)|Continue audit in this session|Type audit-accept instead|Stop and file the remainder" ]
  local eligible cap
  for eligible in true false; do
    for cap in true false; do
      question="$(gaia_loop_pinned_question feat/x $nonce 6 3 $eligible $cap rubric:J2)"
      at_least_two_options "$question"
      [[ "$(labels "$question")" == *"Stop and file the remainder"* ]]
      [[ "$question" == *"$nonce"* ]]
    done
  done
  # The cap-ineligible description names the typed line as a deliberate override.
  question="$(gaia_loop_pinned_question feat/x $nonce 10 3 false true cap)"
  [[ "$question" == *"audit-accept"*"deliberate override"* ]]
}

@test "pinned question: bad inputs exit 2, or 6 with the context library unsourced, with empty stdout" {
  printf 'case: %s\n' 'bad builder arguments rc 2' >&2
  run gaia_loop_pinned_question feat/x ZZZZ 6 3 true false context
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run gaia_loop_pinned_question a..b 0123456789abcdef 6 3 true false context
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run gaia_loop_pinned_question feat/x 0123456789abcdef 6 abc true false context
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 yes false context
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  printf 'case: %s\n' 'bad recommendation or line rc 2' >&2
  run gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context "" bogus 400000
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context "" grant abc
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  printf 'case: %s\n' 'context lib not sourced rc 6' >&2
  run bash -c '. "$1/audit-loop-state-lib.sh"; gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context' _ "$SCRIPTS"
  [ "$status" -eq 6 ]
  [ -z "$output" ]
  printf 'case: %s\n' 'malformed context reading rc 2' >&2
  local reading
  for reading in "fresh 12" "fresh a b" "fresh 1 2 3" "bogus" "fresh -1 5"; do
    run gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context "$reading"
    [ "$status" -eq 2 ]
    [ -z "$output" ]
  done
}

# expected_figures <used> <denominator> [<suffix>]: the "P% (Uk of Dk)" figures derived from the case's own numbers.
expected_figures() { printf '%s%% (%sk of %sk%s)' "$(($1 * 100 / $2))" "$(($1 / 1000))" "$(($2 / 1000))" "${3:-}"; }

question_text() { printf '%s' "$1" | jq -r '.questions[0].question'; }

# ask_labels <json>: every option label, one per line.
ask_labels() { printf '%s' "$1" | jq -r '.questions[0].options[].label'; }
# first_label <json>: the leading option's label.
first_label() { printf '%s' "$1" | jq -r '.questions[0].options[0].label'; }
# option_description <json> <label-prefix>: the description of the option whose label starts with the prefix.
option_description() { printf '%s' "$1" | jq -r --arg label_prefix "$2" '.questions[0].options[] | select(.label | startswith($label_prefix)) | .description'; }
# recommended_count <json>: how many labels carry the (Recommended) suffix.
recommended_count() { printf '%s' "$1" | jq '[.questions[0].options[] | select(.label | endswith(" (Recommended)"))] | length'; }

@test "pinned question: the context reading picks the lead and the text" {
  printf 'case: %s\n' 'below the line leads with continue here' >&2
  local question
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false rubric:J2 "fresh 260000 1000000" grant 400000)"
  [ "$(first_label "$question")" = "Continue audit in this session (Recommended)" ]
  [ "$(recommended_count "$question")" -eq 1 ]
  [ "$(ask_labels "$question" | sed -n 2p)" = "Continue audit in a new session" ]
  [ "$(option_description "$question" "Continue audit in this session")" = "Context $(expected_figures 260000 1000000 " window") is below the checkpoint line, so this session has room: records up to 3 more rounds and keeps working here." ]
  [[ "$(option_description "$question" "Continue audit in a new session")" == "Context $(expected_figures 260000 1000000 " window") is below the checkpoint line: records the same 3-round grant, then prints a continuation prompt for a fresh session."* ]]
  printf 'case: %s\n' 'at or above the line leads with new session' >&2
  local question reading
  for reading in "fresh 500000 1000000" "fresh 400000 1000000"; do
    question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false rubric:J2 "$reading" grant 400000)"
    [ "$(first_label "$question")" = "Continue audit in a new session (Recommended)" ]
    [ "$(recommended_count "$question")" -eq 1 ]
    [[ "$(option_description "$question" "Continue audit in a new session")" == *"is at or above the checkpoint line: records the same 3-round grant, then prints a continuation prompt for a fresh session."* ]]
  done
  printf 'case: %s\n' 'no usable reading or no line' >&2
  local question
  for reading in "" missing stale future unparseable "fresh 5 0"; do
    question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context "$reading" grant 400000)"
    [ "$(first_label "$question")" = "Continue audit in a new session (Recommended)" ]
    [[ "$(option_description "$question" "Continue audit in a new session")" == "Context unavailable, so a new session is the safe choice: records the same 3-round grant"* ]]
  done
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context "fresh 100000 1000000" grant)"
  [ "$(first_label "$question")" = "Continue audit in a new session (Recommended)" ]
  printf 'case: %s\n' 'fresh reading figures in text' >&2
  local question
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context "fresh 123456 400000")"
  [ "$(question_text "$question")" = "Audit checkpoint 0123456789abcdef on feat/x: 6 rounds used (context), context $(expected_figures 123456 400000 " window"). How should the audit loop continue?" ]
  printf 'case: %s\n' 'a stored setting is the denominator of the summary text' >&2
  local question
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false rubric:J2 "fresh 204300 1000000" grant 400000 "" 367000 400000)"
  [ "$(question_text "$question")" = "Audit checkpoint 0123456789abcdef on feat/x: 6 rounds used (rubric:J2), context $(expected_figures 204300 400000). How should the audit loop continue?" ]
  [ "$(first_label "$question")" = "Continue audit in this session (Recommended)" ]
  [ "$(option_description "$question" "Continue audit in this session")" = "Context $(expected_figures 204300 400000) is below the checkpoint line, so this session has room: records up to 3 more rounds and keeps working here." ]
  printf 'case: %s\n' 'a setting that is not a positive whole number is rc 2' >&2
  run gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false rubric:J2 "fresh 204300 1000000" grant 400000 "" 367000 abc
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  printf 'case: %s\n' 'no reading reads context unavailable' >&2
  local reading question
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context)"
  [ "$(question_text "$question")" = "Audit checkpoint 0123456789abcdef on feat/x: 6 rounds used (context), context unavailable. How should the audit loop continue?" ]
  for reading in missing stale future unparseable "fresh 5 0"; do
    question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context "$reading")"
    [[ "$(question_text "$question")" == *"(context), context unavailable. How"* ]]
  done
}

@test "pinned question: an accept recommendation leads with Accept when offered, otherwise the band picks the grant" {
  local question
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false rubric:J2 "fresh 260000 1000000" accept 400000)"
  [ "$(first_label "$question")" = "Accept the remainder (Recommended)" ]
  [ "$(recommended_count "$question")" -eq 1 ]
  [ "$(ask_labels "$question" | sed -n 2,3p | paste -sd'|' -)" = "Continue audit in this session|Continue audit in a new session" ]
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 false false rubric:J2 "fresh 260000 1000000" accept 400000)"
  [ "$(first_label "$question")" = "Continue audit in this session (Recommended)" ]
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false rubric:J2 "fresh 260000 1000000" stop 400000)"
  [ "$(first_label "$question")" = "Stop and file the remainder (Recommended)" ]
  [ "$(recommended_count "$question")" -eq 1 ]
}

@test "pinned question: a context trigger always leads with new session, whatever the evaluator recommends or the band says" {
  local question recommendation
  for recommendation in grant accept stop ""; do
    question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context "fresh 500000 1000000" "$recommendation" 400000)"
    [ "$(first_label "$question")" = "Continue audit in a new session (Recommended)" ]
    [ "$(recommended_count "$question")" -eq 1 ]
    [ "$(ask_labels "$question" | sed -n 2p)" = "Continue audit in this session" ]
  done
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context "fresh 260000 1000000" accept 400000)"
  [ "$(first_label "$question")" = "Continue audit in a new session (Recommended)" ]
}

@test "recommended: a context checkpoint with no denying signal is a grant, otherwise the verdict decides" {
  [ "$(gaia_loop_recommended context '{"verdict":"stalled"}')" = stop ]
  [ "$(gaia_loop_recommended context '{"verdict":"quiet","signals":{"quiet":true}}')" = grant ]
  [ "$(gaia_loop_recommended context '{"verdict":"stalled","signals":{"stalled":true}}')" = stop ]
  [ "$(gaia_loop_recommended cap '{"verdict":"enriching","accept_eligible":true}')" = accept ]
  [ "$(gaia_loop_recommended fallback '{"verdict":"continue"}')" = grant ]
  [ "$(gaia_loop_recommended cap null)" = grant ]
  true
}

@test "recommended: a stalled small tail the evaluator calls accept-eligible is an accept, not a stop" {
  [ "$(gaia_loop_recommended rubric:stalled '{"verdict":"stalled","signals":{"stalled":true,"small-tail":true},"accept_eligible":true}')" = accept ]
  [ "$(gaia_loop_recommended context '{"verdict":"stalled","signals":{"stalled":true,"small-tail":true},"accept_eligible":true}')" = accept ]
  [ "$(gaia_loop_recommended rubric:stalled '{"verdict":"stalled","signals":{"stalled":true,"small-tail":true},"accept_eligible":false}')" = stop ]
  [ "$(gaia_loop_recommended rubric:stalled '{"verdict":"stalled","signals":{"stalled":true,"small-tail":false},"accept_eligible":true}')" = stop ]
  true
}

@test "recommended: an accept the trend picks is a grant when the snapshot is ineligible or an accept blocker holds" {
  local quiet='{"verdict":"quiet","signals":{"quiet":true},"accept_eligible":true}'
  [ "$(gaia_loop_recommended cap "$(jq -c '. + {accept_blockers: {unsatisfied_vetoes: [], unreviewed_members: []}}' <<<"$quiet")")" = accept ]
  [ "$(gaia_loop_recommended cap "$(jq -c '. + {accept_blockers: {unsatisfied_vetoes: [["m","rule/x","f.txt",3]], unreviewed_members: []}}' <<<"$quiet")")" = grant ]
  [ "$(gaia_loop_recommended cap "$(jq -c '. + {accept_blockers: {unsatisfied_vetoes: [], unreviewed_members: ["m"]}}' <<<"$quiet")")" = grant ]
  [ "$(gaia_loop_recommended rubric:stalled '{"verdict":"stalled","signals":{"stalled":true,"small-tail":true},"accept_eligible":true,"accept_blockers":{"unsatisfied_vetoes":[],"unreviewed_members":["m"]}}')" = grant ]
  [ "$(gaia_loop_recommended cap '{"verdict":"enriching","accept_eligible":false}')" = grant ]
  [ "$(gaia_loop_recommended rubric:stalled '{"verdict":"stalled","signals":{"stalled":true},"accept_blockers":{"unsatisfied_vetoes":[],"unreviewed_members":["m"]}}')" = stop ]
}

@test "pinned question: an enriching trigger says the new finding sits on changed lines, and that accepting keeps them only when Accept is offered" {
  local question
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false rubric:enriching "fresh 123456 400000" accept)"
  [ "$(question_text "$question")" = "Audit checkpoint 0123456789abcdef on feat/x: 6 rounds used (rubric:enriching), context $(expected_figures 123456 400000 " window"). A new finding sits on a line changed since the previous round, usually by its fix; accepting keeps that change as written, so review it before answering. How should the audit loop continue?" ]
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 false false rubric:enriching "fresh 123456 400000" accept)"
  [ "$(question_text "$question")" = "Audit checkpoint 0123456789abcdef on feat/x: 6 rounds used (rubric:enriching), context $(expected_figures 123456 400000 " window"). A new finding sits on a line changed since the previous round, usually by its fix. How should the audit loop continue?" ]
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false rubric:stalled "fresh 123456 400000" stop)"
  [[ "$(question_text "$question")" != *"A new finding sits on a line"* ]]
}

@test "nonce: two calls differ, are 16 hex, and pin different questions" {
  local first_nonce second_nonce first_question second_question
  first_nonce="$(gaia_loop_new_nonce)"
  second_nonce="$(gaia_loop_new_nonce)"
  [[ "$first_nonce" =~ ^[0-9a-f]{16}$ ]]
  [[ "$second_nonce" =~ ^[0-9a-f]{16}$ ]]
  [ "$first_nonce" != "$second_nonce" ]
  first_question="$(gaia_loop_pinned_question feat/x "$first_nonce" 6 3 true false context)"
  second_question="$(gaia_loop_pinned_question feat/x "$second_nonce" 6 3 true false context)"
  [ "$first_question" != "$second_question" ]
}

@test "pinned question: with the recorder off every grant and accept description names the typed line" {
  local mutant_directory="$BATS_TEST_TMPDIR/mut0" question
  mkdir -p "$mutant_directory"
  cp "$SCRIPTS"/*.sh "$mutant_directory/"
  sed 's/^_GAIA_LOOP_ASK_RECORDER=1$/_GAIA_LOOP_ASK_RECORDER=0/' "$SCRIPTS/audit-loop-state-lib.sh" >"$mutant_directory/audit-loop-state-lib.sh"
  question="$(bash -c '. "$1/context-checkpoint-lib.sh"; . "$1/audit-loop-state-lib.sh"; gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 true false context' _ "$mutant_directory")"
  [ "$(printf '%s' "$question" | jq '[.questions[0].options[] | select(.label | startswith("Continue") or startswith("Accept")) | select(.description | test("type `audit-(grant 3|accept)`"))] | length')" -eq 3 ]
}

@test "interactive check: cli session detection" {
  printf 'case: %s\n' 'cli env and all-cli transcript' >&2
  local transcript_file="$BATS_TEST_TMPDIR/t.jsonl"
  printf '{"entrypoint":"cli"}\n{"type":"x"}\n{"entrypoint":"cli"}\n' >"$transcript_file"
  CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive "$transcript_file"
  if CLAUDE_CODE_ENTRYPOINT=sdk-cli gaia_loop_session_is_interactive "$transcript_file"; then return 1; fi
  printf '{"entrypoint":"cli"}\n{"entrypoint":"sdk-cli"}\n' >"$BATS_TEST_TMPDIR/t2.jsonl"
  if CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive "$BATS_TEST_TMPDIR/t2.jsonl"; then return 1; fi
  if CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive "$BATS_TEST_TMPDIR/missing.jsonl"; then return 1; fi
  if CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive ""; then return 1; fi
  printf 'case: %s\n' 'rc 2 only with no entrypoint record yet' >&2
  local exit_status
  : >"$BATS_TEST_TMPDIR/empty.jsonl"
  printf '{"type":"session-owner"}\n' >"$BATS_TEST_TMPDIR/no-entrypoint.jsonl"
  printf '{"entrypoint":"cli"}\n{"entrypoint":"sdk-cli"}\n' >"$BATS_TEST_TMPDIR/mixed.jsonl"
  # A non-string entrypoint matches nothing, even one that holds an allowed name.
  printf '{"entrypoint":"cli"}\n{"entrypoint":["cli"]}\n' >"$BATS_TEST_TMPDIR/array.jsonl"
  for transcript_name in missing.jsonl empty.jsonl no-entrypoint.jsonl; do
    exit_status=0
    CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive "$BATS_TEST_TMPDIR/$transcript_name" || exit_status=$?
    [ "$exit_status" -eq 2 ]
    exit_status=0
    CLAUDE_CODE_ENTRYPOINT=sdk-cli gaia_loop_session_is_interactive "$BATS_TEST_TMPDIR/$transcript_name" || exit_status=$?
    [ "$exit_status" -eq 1 ]
  done
  for transcript_path in "" "$BATS_TEST_TMPDIR" "$BATS_TEST_TMPDIR/mixed.jsonl" "$BATS_TEST_TMPDIR/array.jsonl"; do
    echo "case: ${transcript_path:-(empty)}"
    exit_status=0
    CLAUDE_CODE_ENTRYPOINT=cli gaia_loop_session_is_interactive "$transcript_path" || exit_status=$?
    [ "$exit_status" -eq 1 ]
  done
}

# disputes_run_folder: a scratch run folder holding the checkpoint fixture, a
# round-6 checkpoint where the fixer refused two fixes in rounds 5 and 6.
disputes_run_folder() {
  local run_folder="$BATS_TEST_TMPDIR/run-folder"
  mkdir -p "$run_folder"
  cp "$BATS_TEST_DIRNAME"/fixtures/audit-loop-disputes/*.json "$run_folder/"
  printf '%s\n' "$run_folder"
}

@test "disputed entries: only rule disputes, severity from the round's dispositions, repeated when the round before disputed the same key" {
  local run_folder entries long_path
  run_folder="$(disputes_run_folder)"
  entries="$(gaia_loop_disputed_entries "$run_folder" 6)"
  [ "$(printf '%s' "$entries" | jq -c '[.[] | [.path, .line, .severity, .repeated]]')" = '[["apps/web/app/utils/http.server.ts",7,"major",true],["apps/web/app/routes/_session.requests._index.tsx",25,"minor",true],["apps/web/app/sessions.server/auth.ts",84,null,false]]' ]
  [[ "$(printf '%s' "$entries" | jq -r '.[0].reason')" == "needs a requirement: honour X-Forwarded-Proto"* ]] || return 1
  [ "$(printf '%s' "$entries" | jq -r '.[0] | .member + " " + .finding_class')" = "code-audit-frontend holistic/unclassified" ]
  [ "$(gaia_loop_disputed_entries "$run_folder" 7)" = '[]' ]
  long_path="apps/$(printf 'd%.0s' $(seq 1 200)).ts"
  jq --arg p "$long_path" '.results[0].path = $p' "$run_folder/fixer-6-audit.json" >"$run_folder/long.json"
  jq --arg p "$long_path" '.entries[0].path = $p' "$run_folder/dispositions-6.json" >"$run_folder/long-d.json"
  mv "$run_folder/long.json" "$run_folder/fixer-6-audit.json"
  mv "$run_folder/long-d.json" "$run_folder/dispositions-6.json"
  [ "$(gaia_loop_disputed_entries "$run_folder" 6 | jq -r '.[0].path | length')" -eq 160 ]
  cp "$BATS_TEST_DIRNAME"/fixtures/audit-loop-disputes/*.json "$run_folder/"
  printf '{broken' >"$run_folder/fixer-5-audit.json"
  run gaia_loop_disputed_entries "$run_folder" 6
  [ "$status" -eq 5 ]
  [ -z "$output" ]
  run gaia_loop_disputed_entries "$run_folder" six
  [ "$status" -eq 2 ]
}

# settle_run_folder: a run folder whose round-2 fixer disputed two fix entries
# citing a requirement a committed brief.md carries, and a passing verifier judged that fixer file, and
# SNAPSHOT_SETTLE holds round 2's counted summaries: ui.tsx a major
# non-security finding, auth.ts a security one.
settle_run_folder() {
  local run_folder="$BATS_TEST_TMPDIR/settle" fixer_sha requirement_repo requirement_tree
  mkdir -p "$run_folder"
  requirement_repo="$BATS_TEST_TMPDIR/requirement-repo"
  git init -q "$requirement_repo"
  printf 'Do not let the browser block a submit, so the messages always show.\n' >"$requirement_repo/brief.md"
  git -C "$requirement_repo" add brief.md
  git -C "$requirement_repo" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m brief >/dev/null
  requirement_tree="$(git -C "$requirement_repo" rev-parse 'HEAD^{tree}')"
  jq -n '{results: [
      {member: "m", finding_class: "c/one", path: "ui.tsx", line: 4, disposition: "disputed",
       reason: "conflicts with requirement: the brief forbids native validation",
       requirement: {path: "brief.md", line: 1, quote: "Do not let the browser block a submit"}},
      {member: "m", finding_class: "c/two", path: "auth.ts", line: 9, disposition: "disputed",
       reason: "conflicts with requirement: the plan keeps the TTL in one place",
       requirement: {path: "brief.md", line: 1, quote: "Do not let the browser block a submit"}}]}' >"$run_folder/fixer-2-audit.json"
  jq -n --arg root "$requirement_repo" --arg tree "$requirement_tree" '{root: $root, tree: $tree, entries: [
      {member: "m", finding_class: "c/one", path: "ui.tsx", line: 4, disposition: "fix", severity: "major"},
      {member: "m", finding_class: "c/two", path: "auth.ts", line: 9, disposition: "fix", severity: "major"}]}' >"$run_folder/dispositions-2.json"
  fixer_sha="$(gaia_file_sha256 "$run_folder/fixer-2-audit.json")"
  jq -n --arg sha "$fixer_sha" '{pass: true, judged: {result_sha: $sha}}' >"$run_folder/verifier-2-1.json"
  printf '%s\n' "$run_folder"
}
SNAPSHOT_SETTLE='{"counted_keys":[{"member":"m","finding_class":"c/one","path":"ui.tsx","line":4,"severity":"major","security":false},{"member":"m","finding_class":"c/two","path":"auth.ts","line":9,"severity":"major","security":true}]}'

@test "checkpoint disputes: a verified non-security requirement dispute is left to the next round and rule 1 continues; a security-class one is still listed" {
  local run_folder disputes question
  # shellcheck source=/dev/null
  . "$SCRIPTS/audit-triage-lib.sh"
  # shellcheck source=/dev/null
  . "$SCRIPTS/audit-loop-automatic-lib.sh"
  run_folder="$(settle_run_folder)"
  printf 'case: %s\n' 'with the snapshot only the security-class dispute stays' >&2
  disputes="$(gaia_loop_checkpoint_disputes "$run_folder" 2 "$SNAPSHOT_SETTLE")"
  [ "$(jq -c '[.[].path]' <<<"$disputes")" = '["auth.ts"]' ] || { echo "disputes: $disputes"; return 1; }
  printf 'case: %s\n' 'without a snapshot (unsettled-disputes) both stay' >&2
  [ "$(gaia_loop_disputed_entries "$run_folder" 2 | jq -c '[.[].path]')" = '["ui.tsx","auth.ts"]' ] || return 1
  printf 'case: %s\n' 'no passing verifier of this fixer file: both stay' >&2
  jq '.pass = false' "$run_folder/verifier-2-1.json" >"$run_folder/v.json" && mv "$run_folder/v.json" "$run_folder/verifier-2-1.json"
  [ "$(gaia_loop_checkpoint_disputes "$run_folder" 2 "$SNAPSHOT_SETTLE" | jq 'length')" -eq 2 ] || return 1
  printf 'case: %s\n' 'a quote the committed tree of the round does not hold (a working-tree-only line): both stay' >&2
  run_folder="$(settle_run_folder)"
  jq '.results |= map(.requirement.quote = "a line only the working tree carries")' "$run_folder/fixer-2-audit.json" >"$run_folder/f.json" && mv "$run_folder/f.json" "$run_folder/fixer-2-audit.json"
  jq -n --arg sha "$(gaia_file_sha256 "$run_folder/fixer-2-audit.json")" '{pass: true, judged: {result_sha: $sha}}' >"$run_folder/verifier-2-1.json"
  [ "$(gaia_loop_checkpoint_disputes "$run_folder" 2 "$SNAPSHOT_SETTLE" | jq 'length')" -eq 2 ] || return 1
  printf 'case: %s\n' 'only the settleable dispute: the list is empty and rule 1 answers automatically' >&2
  run_folder="$(settle_run_folder)"
  SNAPSHOT_SETTLE="$(jq -c '.counted_keys[1].security = false' <<<"$SNAPSHOT_SETTLE")"
  jq '.results |= .[0:1]' "$run_folder/fixer-2-audit.json" >"$run_folder/f.json" && mv "$run_folder/f.json" "$run_folder/fixer-2-audit.json"
  jq -n --arg sha "$(gaia_file_sha256 "$run_folder/fixer-2-audit.json")" '{pass: true, judged: {result_sha: $sha}}' >"$run_folder/verifier-2-1.json"
  disputes="$(gaia_loop_checkpoint_disputes "$run_folder" 2 "$SNAPSHOT_SETTLE")"
  [ "$disputes" = '[]' ] || { echo "disputes: $disputes"; return 1; }
  question='{"questions":[{"options":[{"label":"Continue audit in this session (Recommended)"},{"label":"Stop and file the remainder"}]}]}'
  run gaia_loop_automatic_answer rubric:enriching "$question" 'fresh 50000 1000000' 300000 300000 "$disputes" '' true 2 10
  [ "$status" -eq 0 ] && [ "$output" != ask ] || { echo "answer: $status [$output]"; return 1; }
  run gaia_loop_automatic_answer rubric:enriching "$question" 'fresh 50000 1000000' 300000 300000 "$(gaia_loop_disputed_entries "$run_folder" 2)" '' true 2 10
  [ "$output" = ask ] || { echo "unfiltered answer: [$output]"; return 1; }
}

@test "checkpoint disputes: a requirement dispute an earlier round also had verified-disputed stays listed for the human" {
  local run_folder
  # shellcheck source=/dev/null
  . "$SCRIPTS/audit-triage-lib.sh"
  run_folder="$(settle_run_folder)"
  printf 'case: %s\n' 'no earlier round: the settleable dispute is left to the next round' >&2
  [ "$(gaia_loop_checkpoint_disputes "$run_folder" 2 "$SNAPSHOT_SETTLE" | jq -c '[.[].path]')" = '["auth.ts"]' ] || return 1
  printf 'case: %s\n' 'round 1 disposed the same key fix and it was verified-disputed too: it stays listed' >&2
  cp "$run_folder/fixer-2-audit.json" "$run_folder/fixer-1-audit.json"
  cp "$run_folder/dispositions-2.json" "$run_folder/dispositions-1.json"
  cp "$run_folder/verifier-2-1.json" "$run_folder/verifier-1-1.json"
  [ "$(gaia_loop_checkpoint_disputes "$run_folder" 2 "$SNAPSHOT_SETTLE" | jq -c '[.[].path]')" = '["ui.tsx","auth.ts"]' ] || return 1
}

@test "pinned question: listed disputes are named, relabel the in-session grant, point a not-wanted rule at Stop, and keep four options at most" {
  local entries question question_text eligible cap
  entries="$(gaia_loop_disputed_entries "$(disputes_run_folder)" 6)"
  [ "$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 false false fallback "" grant "" "")" = "$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 false false fallback "" grant "")" ]
  [ "$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 false false fallback "" grant "" "[]")" = "$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 false false fallback "" grant "")" ]
  question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 false false fallback "" grant "" "$entries")"
  question_text="$(printf '%s' "$question" | jq -r '.questions[0].question')"
  [[ "$question_text" == *"The fixer will not make these fixes until a rule requires them: (1) apps/web/app/utils/http.server.ts:7 (major) \"needs a requirement: honour X-Forwarded-Proto"* ]] || return 1
  [[ "$question_text" == *"; (3) apps/web/app/sessions.server/auth.ts:84 \"conflicts with requirement: the plan keeps the session TTL in one place\". To keep one as an accepted residual (never a critical or security finding), dismiss this question and type audit-accept-finding <number> as your whole prompt. If no rule should require them, pick Stop and file the remainder. How should the audit loop continue?" ]] || return 1
  [[ "$question_text" == *'..."; '* ]] || return 1
  [ "$(labels "$question")" = "State the rule, then continue (Recommended)|Continue audit in a new session|Stop and file the remainder" ]
  [[ "$(option_description "$question" "State the rule")" == "First write the rule each listed fix needs in a wiki/decisions page, or the code or docs, or tell Claude the rule to write there, so the fixer can cite it. "*"records up to 3 more rounds"* ]] || return 1
  for eligible in true false; do
    for cap in true false; do
      question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 10 3 "$eligible" "$cap" cap "" grant "" "$entries")"
      [ "$(printf '%s' "$question" | jq '.questions[0].options | length')" -le 4 ]
    done
  done
  run gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 false false fallback "" grant "" '[{"path":"a","line":1,"severity":"major","reason":"r"}]'
  [ "$status" -eq 2 ]
  [ -z "$output" ]
}

@test "pinned question: a repeated dispute leads with State the rule unless the trigger is context or Accept leads" {
  local repeated single trigger eligible recommended disputes expected question
  repeated='[{"path":"a.ts","line":1,"severity":"major","reason":"needs a requirement: r","repeated":true}]'
  single='[{"path":"a.ts","line":1,"severity":"major","reason":"needs a requirement: r","repeated":false}]'
  while IFS='|' read -r trigger eligible recommended disputes expected; do
    [ -n "$trigger" ] || continue
    case "$disputes" in repeated) disputes="$repeated" ;; single) disputes="$single" ;; esac
    question="$(gaia_loop_pinned_question feat/x 0123456789abcdef 6 3 "$eligible" false "$trigger" "fresh 500000 1000000" "$recommended" 400000 "$disputes")"
    [ "$(first_label "$question")" = "$expected (Recommended)" ] || { printf 'row %s %s %s %s: %s\n' "$trigger" "$eligible" "$recommended" "${disputes:0:30}" "$(first_label "$question")" >&2; return 1; }
    [ "$(recommended_count "$question")" -eq 1 ]
  done <<'ROWS'
fallback|false|grant|repeated|State the rule, then continue
rubric:stall|false|stop|repeated|State the rule, then continue
fallback|true|accept|repeated|Accept the remainder
context|false|grant|repeated|Continue audit in a new session
fallback|false|grant|single|Continue audit in a new session
fallback|false|stop|single|Stop and file the remainder
ROWS
}

@test "sourcing the lib with PATH empty still succeeds" {
  run env PATH= /bin/bash -c ". '$SCRIPTS/audit-loop-state-lib.sh'; echo ok"
  [ "$status" -eq 0 ]
  [ "$output" = ok ]
}
