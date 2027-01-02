#!/usr/bin/env bats
# update-gaia-drift.sh: the undecided setup features a release lists, split into
# the tokens the update flow acts on. Runs against a fixture project with a
# stub `.gaia/cli/gaia`.
#
# Assertion style per .claude/rules/bats-assertions.md.
#
# Maintainer-only. `.gaia/tests` is wholesale release-excluded.

setup() {
  REPO_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../../.." && pwd)"
  SCRIPT="$REPO_ROOT/.gaia/scripts/update-gaia-drift.sh"
}

# A fixture project with a stub CLI. $DRIFT_JSON is what `setup drift` prints;
# $ADMIN_ANSWER is check-admin's `admin` value; $DRIFT_FAILS makes drift fail.
make_drift_fixture() {
  PROJECT="$BATS_TEST_TMPDIR/drift"
  rm -rf "$PROJECT"
  mkdir -p "$PROJECT/.gaia/cli"
  cat > "$PROJECT/.gaia/cli/gaia" <<'STUB'
#!/usr/bin/env bash
case "$1 $2" in
  'setup drift')
    [ -z "$DRIFT_FAILS" ] || { echo 'features list unreadable' >&2; exit 1; }
    printf '%s\n' "$DRIFT_JSON"
    ;;
  'setup detect-remote')
    [ -z "$PROBE_LOG" ] || echo detect-remote >> "$PROBE_LOG"
    printf '%s\n' '{"found":true,"host":"github.com","owner":"acme","repo":"app"}'
    ;;
  'setup check-admin')
    [ -z "$PROBE_LOG" ] || echo check-admin >> "$PROBE_LOG"
    printf '{"admin":%s,"auth_status":"ok"}\n' "$ADMIN_ANSWER"
    ;;
  *) exit 2 ;;
esac
STUB
  chmod +x "$PROJECT/.gaia/cli/gaia"
}

# Runs the script from the fixture project. Arguments are NAME=value pairs
# exported into its environment.
run_drift() {
  # shellcheck disable=SC2016  # the inner script expands its own positional arguments
  run env "$@" bash -c 'cd "$1" || exit 99; exec bash "$2" --features bundle/.gaia/setup-features.json' _ "$PROJECT" "$SCRIPT"
}

DRIFT_FIXTURE='{"features":"x","recorded":{"project":1,"machine":1},"decided":{},"undecided":[
{"id":"A","scope":"project","required":true,"admin":false,"standalone":true,"reference":"ref/a.md","action":"apply"},
{"id":"B","scope":"machine","required":false,"admin":false,"standalone":true,"reference":"ref/b.md","action":"ask"},
{"id":"C","scope":"project","required":true,"admin":true,"standalone":true,"reference":"ref/c.md","action":"apply"},
{"id":"D","scope":"machine","required":true,"admin":false,"standalone":true,"reference":"ref/d.md","action":"apply"},
{"id":"W","scope":"project","required":true,"admin":true,"standalone":false,"reference":"ref/w.md","action":"setup"}]}'

@test "drift splits undecided features into APPLY, ASK, OWED_ADMIN and SETUP by admin answer" {
  make_drift_fixture
  echo "case: not an admin, C is owed by admin"
  run_drift DRIFT_JSON="$DRIFT_FIXTURE" ADMIN_ANSWER=false
  [ "$status" -eq 0 ]
  expected="$(printf '%s\n' 'APPLY A ref/a.md' 'ASK B ref/b.md' 'OWED_ADMIN C' 'APPLY D ref/d.md' 'SETUP W')"
  [ "$output" = "$expected" ]
  echo "case: an admin applies the admin-gated feature"
  run_drift DRIFT_JSON="$DRIFT_FIXTURE" ADMIN_ANSWER=true
  [ "$status" -eq 0 ]
  printf '%s\n' "$output" | grep -qxF 'APPLY C ref/c.md'
  printf '%s\n' "$output" | grep -qF OWED_ADMIN && return 1
  true
}

@test "merge-approval is only ever sent to setup, for an admin too" {
  local admin undecided
  make_drift_fixture
  undecided="$(jq -c '{decided: {}, undecided: [.features[] | select(.id == "merge-approval") | . + {action: "ask"}]}' "$REPO_ROOT/.gaia/setup-features.json")"
  for admin in true false; do
    echo "case: admin $admin"
    run_drift DRIFT_JSON="$undecided" ADMIN_ANSWER="$admin"
    [ "$status" -eq 0 ]
    [ "$output" = 'SETUP merge-approval' ]
  done
}

# A stub comparison script: prints $MISSING_CHECKS, or fails when $CHECKS_FAIL
# is set. $CHECKS_NOTE goes to stderr either way.
write_checks_stub() {
  mkdir -p "$PROJECT/.gaia/scripts" "$PROJECT/bundle/.gaia"
  cp "$REPO_ROOT/.gaia/setup-features.json" "$PROJECT/bundle/.gaia/"
  cat > "$PROJECT/.gaia/scripts/required-ci-checks.sh" <<'STUB'
#!/usr/bin/env bash
[ "$*" = 'missing --owner acme --repo app --local-jobs' ] || { echo "unexpected call: $*" >&2; exit 2; }
echo called >> "$CHECKS_LOG"
[ -z "${CHECKS_NOTE:-}" ] || printf '%s\n' "$CHECKS_NOTE" >&2
[ -z "${CHECKS_FAIL:-}" ] || { echo 'GitHub unreadable' >&2; exit 1; }
[ -z "${MISSING_CHECKS:-}" ] || printf '%s\n' "$MISSING_CHECKS"
STUB
}

@test "required-ci-checks is only ever sent to setup: undecided, or applied with a listed check missing" {
  make_drift_fixture
  write_checks_stub
  local checks_log="$BATS_TEST_TMPDIR/checks.log" applied value
  applied='{"decided":{"required-ci-checks":"applied"},"undecided":[]}'
  local probe_log="$BATS_TEST_TMPDIR/probe.log" undecided admin
  undecided="$(jq -c '{decided: {}, undecided: [.features[] | select(.id == "required-ci-checks") | . + {action: "apply"}]}' "$REPO_ROOT/.gaia/setup-features.json")"
  [ "$(jq '.undecided | length' <<<"$undecided")" -eq 1 ]
  : >"$checks_log"
  : >"$probe_log"
  for admin in true false; do
    echo "case: undecided, admin $admin, is never applied, asked or probed"
    run_drift DRIFT_JSON="$undecided" ADMIN_ANSWER="$admin" PROBE_LOG="$probe_log" CHECKS_LOG="$checks_log"
    [ "$status" -eq 0 ]
    [ "$output" = 'SETUP required-ci-checks' ]
  done
  [ ! -s "$probe_log" ]
  [ ! -s "$checks_log" ]
  echo "case: a missing check, even for an admin, is never asked or applied here"
  run_drift DRIFT_JSON="$applied" ADMIN_ANSWER=true PROBE_LOG="$probe_log" CHECKS_LOG="$checks_log" MISSING_CHECKS='Value sets'
  [ "$status" -eq 0 ]
  [ "$output" = 'SETUP required-ci-checks' ]
  grep -qxF check-admin "$probe_log" && return 1
  echo "case: nothing missing"
  run_drift DRIFT_JSON="$applied" ADMIN_ANSWER=true CHECKS_LOG="$checks_log"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  echo "case: nothing missing, and another tool writes to stderr"
  run_drift DRIFT_JSON="$applied" ADMIN_ANSWER=true CHECKS_LOG="$checks_log" CHECKS_NOTE='a new release of gh is available'
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  echo "case: the workflow does not run for the default branch"
  local trigger_note='.github/workflows/tests.yml does not run for pull requests into master, so none of its jobs can be a required check there'
  grep -qF 'does not run for pull requests into $workflow_branch' "$REPO_ROOT/.gaia/scripts/required-ci-checks.sh"
  run_drift DRIFT_JSON="$applied" ADMIN_ANSWER=true CHECKS_LOG="$checks_log" CHECKS_NOTE="a new release of gh is available
$trigger_note"
  [ "$status" -eq 0 ]
  [ "$output" = "DRIFT_FAILED $trigger_note" ]
  echo "case: a failed comparison keeps the other tokens"
  run_drift DRIFT_JSON="$(jq -c '.decided = {"required-ci-checks":"applied"}' <<<"$DRIFT_FIXTURE")" ADMIN_ANSWER=false CHECKS_LOG="$checks_log" CHECKS_FAIL=1
  [ "$status" -eq 0 ]
  printf '%s\n' "$output" | grep -qxF 'APPLY A ref/a.md'
  [ "$(tail -n 1 <<<"$output")" = 'DRIFT_FAILED GitHub unreadable' ]
  : >"$checks_log"
  echo "case: --scope machine never compares"
  run_drift_with_args DRIFT_JSON="$applied" ADMIN_ANSWER=true CHECKS_LOG="$checks_log" MISSING_CHECKS='Value sets' -- --scope machine
  [ -z "$output" ]
  for value in declined not-applicable; do
    echo "case: a $value record is never compared"
    run_drift DRIFT_JSON="{\"decided\":{\"required-ci-checks\":\"$value\"},\"undecided\":[]}" ADMIN_ANSWER=true CHECKS_LOG="$checks_log" MISSING_CHECKS='Value sets'
    [ "$status" -eq 0 ]
    [ -z "$output" ]
  done
  [ ! -s "$checks_log" ]
}

@test "a failing or unreadable drift prints DRIFT_FAILED and exits 0" {
  make_drift_fixture
  echo "case: drift fails"
  run_drift DRIFT_JSON='' ADMIN_ANSWER=false DRIFT_FAILS=1
  [ "$status" -eq 0 ]
  printf '%s\n' "$output" | grep -qxF 'DRIFT_FAILED features list unreadable'
  echo "case: drift output is not JSON"
  run_drift DRIFT_JSON='not json' ADMIN_ANSWER=false
  [ "$status" -eq 0 ]
  [ "$output" = 'DRIFT_FAILED drift output unreadable' ]
}

# Runs the script with extra arguments after --features; NAME=value pairs come
# first, then a literal --, then the extra arguments.
run_drift_with_args() {
  local -a environment_pairs=()
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do
    environment_pairs+=("$1")
    shift
  done
  shift
  # shellcheck disable=SC2016  # the inner script expands its own positional arguments
  run env "${environment_pairs[@]}" bash -c 'cd "$1" || exit 99; script="$2"; shift 2; exec bash "$script" --features bundle/.gaia/setup-features.json "$@"' _ "$PROJECT" "$SCRIPT" "$@"
}

MIXED_SCOPE_FIXTURE='{"features":"x","recorded":{"project":1,"machine":1},"decided":{},"undecided":[
{"id":"M","scope":"machine","required":true,"admin":false,"standalone":true,"reference":"ref/m.md","action":"apply"},
{"id":"P","scope":"project","required":true,"admin":false,"standalone":true,"reference":"ref/p.md","action":"apply"},
{"id":"Q","scope":"project","required":false,"admin":true,"standalone":true,"reference":"ref/q.md","action":"ask"}]}'

@test "--scope machine emits machine tokens without the admin probe, no scope reports all, other values exit 2" {
  make_drift_fixture
  local probe_log="$BATS_TEST_TMPDIR/probe.log"
  echo "case: --scope machine emits only the machine-scope token and never calls the admin probe"
  : >"$probe_log"
  run_drift_with_args DRIFT_JSON="$MIXED_SCOPE_FIXTURE" ADMIN_ANSWER=true PROBE_LOG="$probe_log" -- --scope machine
  [ "$status" -eq 0 ]
  [ "$output" = 'APPLY M ref/m.md' ]
  [ ! -s "$probe_log" ]
  echo "case: without --scope the project admin feature still probes and all scopes report"
  : >"$probe_log"
  run_drift_with_args DRIFT_JSON="$MIXED_SCOPE_FIXTURE" ADMIN_ANSWER=true PROBE_LOG="$probe_log" --
  [ "$status" -eq 0 ]
  expected="$(printf '%s\n' 'APPLY M ref/m.md' 'APPLY P ref/p.md' 'ASK Q ref/q.md')"
  [ "$output" = "$expected" ]
  [ -s "$probe_log" ]
  local bad_scope
  for bad_scope in project all ''; do
    echo "case: --scope '$bad_scope' exits 2"
    run_drift_with_args DRIFT_JSON="$MIXED_SCOPE_FIXTURE" ADMIN_ANSWER=true -- --scope "$bad_scope"
    [ "$status" -eq 2 ]
  done
  echo "case: --scope with no value exits 2"
  run_drift_with_args DRIFT_JSON="$MIXED_SCOPE_FIXTURE" ADMIN_ANSWER=true -- --scope
  [ "$status" -eq 2 ]
}
