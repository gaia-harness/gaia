#!/usr/bin/env bats

# Tests for .claude/hooks/pr-merge-audit-check.sh (the PreToolUse Bash hook
# that blocks `gh pr merge` until the audit driver's record clears the pull
# request's current head, or the pull request is out of audit scope).
#
# The hook lives under .claude/hooks/, but this fixture sits in
# .github/audit/tests/ so it runs in the same audit-ci-tests.yml suite as the
# other GAIA-Audit readers.
#
# The hook reads a tool-call JSON on stdin and denies by printing a
# permissionDecision: deny JSON; it allows by exiting 0 with NO output. Each
# test runs the hook with cwd inside an isolated git sandbox on a FEATURE
# branch off main whose diff carries an in-scope path (app/), so the
# out-of-scope bypass does not fire unless a test restacks the branch.
#
# `gh` is mocked on a prepended PATH: the fork query answers false, the
# unnumbered PR-record read answers an empty title (so chore(deps) never
# fires) with the base ref a test declared and a body whose PR review section
# names the sandbox HEAD, and a numbered `gh pr view <n>`
# answers the sandbox HEAD as the pull request's head. The base lookup answers
# from a bare origin (the catch-up fixture).
#
# The @test names below are this suite's index of what it pins.

setup() {
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-path-classes.sh"
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/catchup-fixture.sh"
  THIS_DIRECTORY="$( cd "$( dirname "$BATS_TEST_FILENAME" )" && pwd )"
  SCRIPT="$THIS_DIRECTORY/../../../.claude/hooks/pr-merge-audit-check.sh"
  [ -x "$SCRIPT" ]
  command -v jq >/dev/null 2>&1 || skip "jq not available"

  SANDBOX="$BATS_TEST_TMPDIR/sandbox"
  mkdir -p "$SANDBOX/.gaia" "$SANDBOX/app"
  printf '1.2.3\n' > "$SANDBOX/.gaia/VERSION"

  git -C "$SANDBOX" init --quiet --initial-branch=main
  git -C "$SANDBOX" config user.email "test@example.com"
  git -C "$SANDBOX" config user.name "Test"
  git -C "$SANDBOX" config commit.gpgsign false

  # Base commit on main; the PR branch diverges from here.
  echo "# readme" > "$SANDBOX/README.md"
  seed_audit_path_classes "$SANDBOX"
  git -C "$SANDBOX" add .gaia/audit/path-classes.json .gaia/VERSION README.md
  git -C "$SANDBOX" commit --quiet -m "init"

  # Feature branch with an in-scope (app/) change, so the out-of-scope bypass
  # fails closed and the merge requires an audit signal.
  # The label resolver is a stub printing no label, untracked so it never
  # enters a diff: an absent resolver turns those bypasses off and leaves the
  # record check to decide, so the stub keeps the out-of-scope cases reachable,
  # and these cases pin the diff scoping, not the labels.
  mkdir -p "$SANDBOX/.gaia/scripts"
  printf '#!/usr/bin/env bash\nexit 0\n' > "$SANDBOX/.gaia/scripts/resolve-audit-members.sh"
  chmod +x "$SANDBOX/.gaia/scripts/resolve-audit-members.sh"
  catchup_add_origin "$SANDBOX" main --feature feature || return 1
  echo "export const x = 1;" > "$SANDBOX/app/x.ts"
  git -C "$SANDBOX" add app/x.ts
  git -C "$SANDBOX" commit --quiet -m "feat: add x"
}

# The hook reads tool-call JSON on stdin and resolves HEAD via the cwd's git,
# so run it with cwd inside the sandbox and a `gh pr merge` command payload.
# stdout alone: the decision travels there, and an out-of-scope allow also
# writes the bypass status attempt to stderr, which this mock cannot complete
# and this suite does not assert on.
run_hook() {
  local input
  input=$(jq -nc '{tool_name:"Bash",tool_input:{command:"gh pr merge --squash"}}')
  ( cd "$SANDBOX" && printf '%s' "$input" | "$SCRIPT" 2>/dev/null )
}

# Install the fake `gh` described in the header. Also sets GITHUB_REPOSITORY
# so the hook skips `gh repo view`.
install_gh_array_mock() {
  local payload="$1"
  GH_BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$GH_BIN"
  printf '%s' "$payload" > "$BATS_TEST_TMPDIR/gh-statuses.json"
  printf 'main\n' > "$BATS_TEST_TMPDIR/gh-pr-base-ref"
  cat > "$GH_BIN/gh" <<EOF
#!/usr/bin/env bash
statuses_file="$BATS_TEST_TMPDIR/gh-statuses.json"
base_reference_file="$BATS_TEST_TMPDIR/gh-pr-base-ref"
origin_directory="$CATCHUP_ORIGIN"
EOF
  cat >> "$GH_BIN/gh" <<'EOF'
args="$*"
case "$args" in
  *isCrossRepository*)
    printf 'false\n'
    ;;
  # The two reads of the wait script, in a repository where GitHub offers rules.
  *"--json state,mergeable,baseRefName"*)
    printf 'OPEN\tMERGEABLE\t%s\n' "$(cat "$base_reference_file")"
    ;;
  *"/rules/branches/"*) ;;
  "pr view "[0-9]*)
    git rev-parse HEAD
    ;;
  *baseRefName*)
    jq -n --arg base_reference "$(cat "$base_reference_file")" --arg head "$(git rev-parse HEAD)" \
      '{title:"", baseRefName:$base_reference, number:12, headRefOid:$head, headRefName:"feature",
        body:("<!-- gaia:pr-review:start -->\n## PR review\n\nReviewed head `" + $head[0:9] + "`.\n\nNo findings.\n<!-- gaia:pr-review:end -->")}'
    ;;
  "repo view"*)
    printf 'gaia-react/gaia\n'
    ;;
  *"/branches/"*)
    for argument in "$@"; do
      case "$argument" in
        repos/*/branches/*) branch_name="${argument##*/branches/}" ;;
      esac
    done
    git -C "$origin_directory" rev-parse "refs/heads/$branch_name"
    ;;
  *statuses*)
    jq_expression=""
    previous_argument=""
    for argument in "$@"; do
      if [ "$previous_argument" = "--jq" ]; then jq_expression="$argument"; break; fi
      previous_argument="$argument"
    done
    [ -n "$jq_expression" ] || { printf 'null\n'; exit 0; }
    jq -r "$jq_expression" < "$statuses_file"
    ;;
  *"pr view"*|*"pr"*"view"*)
    # Any other PR-record shape: no answer at all.
    printf '\n'
    ;;
  *)
    exit 0
    ;;
esac
EOF
  chmod +x "$GH_BIN/gh"
  export PATH="$GH_BIN:$PATH"
  export GITHUB_REPOSITORY="gaia-react/gaia"
}

# Declare the base branch the mocked `gh pr view` reports for this PR.
set_pr_base_reference() {
  printf '%s\n' "$1" > "$BATS_TEST_TMPDIR/gh-pr-base-ref"
}

# Restack the sandbox: publish the current in-scope commit as `origin/release`
# and put an out-of-scope-only commit on top, the shape of a PR opened against
# `release` rather than against the repository default. The two bypass checks
# then agree with the gate only if they scope the diff to the PR's own base:
# against the default they still see the app/ change that `release` already
# carries.
restack_on_release() {
  git -C "$SANDBOX" update-ref refs/remotes/origin/release "$(git -C "$SANDBOX" rev-parse HEAD)"
  mkdir -p "$SANDBOX/wiki"
  echo "# note" > "$SANDBOX/wiki/note.md"
  git -C "$SANDBOX" add wiki/note.md
  git -C "$SANDBOX" commit --quiet -m "docs: note"
}

# decision_of: the hook's permission decision, "allow" for an allow (silence).
decision_of() {
  if [ -z "$output" ]; then
    printf 'allow\n'
  else
    printf '%s' "$output" | jq -r '.hookSpecificOutput.permissionDecision'
  fi
}

# bats test_tags=protected
@test "out-of-scope bypass scopes the diff to the PR's own base: own base allows, unresolvable base and bare local branch deny" {
  install_gh_array_mock '[]'
  restack_on_release
  # A bypassed pull request still owes its PR review: plant a complete one, so
  # each case turns on the diff scoping alone.
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/plant-review-record.sh"
  plant_review_record feature 12 "$(git -C "$SANDBOX" rev-parse HEAD)" "$SANDBOX"

  echo "case: merge hook: the out-of-scope bypass scopes the diff to the PR's own base branch"
  set_pr_base_reference release
  run run_hook
  [ "$status" -eq 0 ] || return 1
  # Allowing is silence: the hook prints a deny JSON and nothing else.
  [ -z "$output" ] || return 1

  echo "case: merge hook: an unresolvable PR base falls back to the default branch and still denies"
  # No base ref beyond the default: the diff widens back to the default branch,
  # which carries the in-scope app/ change, so the audit record stays mandatory.
  set_pr_base_reference main
  run run_hook
  [ "$status" -eq 0 ] || return 1
  [ "$(decision_of)" = "deny" ] || return 1

  # Last, because it replaces the remote-tracking release ref.
  echo "case: merge hook: a bare local branch matching the PR's base ref does not scope the diff"
  # The record names `release`, but only a LOCAL branch of that name exists,
  # and it sits on the in-scope commit. Honouring it would put the merge base
  # above the app/ change, so the diff would never walk it and this PR would
  # read as touching nothing at all. A local branch is not evidence about the
  # base branch, so the derivation has to widen back to the default instead.
  git -C "$SANDBOX" update-ref -d refs/remotes/origin/release
  git -C "$SANDBOX" branch release "$(git -C "$SANDBOX" rev-parse HEAD^)"
  set_pr_base_reference release
  run run_hook
  [ "$status" -eq 0 ] || return 1
  [ "$(decision_of)" = "deny" ]
}

# plant_record <verdict> [<head>]: the audit driver's record for pull request 12,
# reviewed from the merge base of <head> with origin/main and naming the
# sandbox's own .gaia/cli/gaia as its driver, as the gate requires.
plant_record() {
  local head="${2:-$(git -C "$SANDBOX" rev-parse HEAD)}" base driver
  base="$(git -C "$SANDBOX" merge-base "$head" refs/remotes/origin/main)"
  mkdir -p "$SANDBOX/.gaia/local/protected/audit" "$SANDBOX/.gaia/cli"
  driver="$(cd "$SANDBOX/.gaia/cli" && pwd -P)/gaia"
  jq -n --arg head "$head" --arg verdict "$1" --arg base "$base" --arg driver "$driver" \
    '{audit_folder: "/audit", base: $base, driver: $driver, head: $head, pr: 12, reason: "r", route: "specialist", route_reason: "r", schema: 1, verdict: $verdict, written_at: "2026-12-07T00:00:00.000Z"}' \
    > "$SANDBOX/.gaia/local/protected/audit/record-${head}.json"
}

# bats test_tags=protected
@test "audit record: a clean record for the current head allows; parked, missing and stale-head records deny" {
  install_gh_array_mock '[]'

  echo "case: merge hook: no record denies"
  run run_hook
  [ "$status" -eq 0 ] || return 1
  [ "$(decision_of)" = "deny" ] || return 1

  echo "case: merge hook: a parked record denies"
  plant_record parked
  run run_hook
  [ "$(decision_of)" = "deny" ] || return 1

  echo "case: merge hook: a clean record allows"
  plant_record clean
  run run_hook
  [ "$(decision_of)" = "allow" ] || return 1

  echo "case: merge hook: a push after the audit leaves the record on a stale head and denies"
  echo "export const y = 2;" > "$SANDBOX/app/y.ts"
  git -C "$SANDBOX" add app/y.ts
  git -C "$SANDBOX" commit --quiet -m "feat: add y"
  run run_hook
  [ "$(decision_of)" = "deny" ]
}

# bats test_tags=protected
@test "time budget: once the hook has run 200 seconds it starts no gh call and denies a merge a clean record would allow" {
  install_gh_array_mock '[]'
  # Wrap the mock so every gh invocation leaves a line in a call log.
  mv "$GH_BIN/gh" "$GH_BIN/gh-answers"
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> "%s"\nexec "%s" "$@"\n' \
    "$BATS_TEST_TMPDIR/gh-calls.log" "$GH_BIN/gh-answers" > "$GH_BIN/gh"
  chmod +x "$GH_BIN/gh"
  plant_record clean

  echo "case: merge hook: inside its time budget a clean record allows"
  : > "$BATS_TEST_TMPDIR/gh-calls.log"
  run run_hook
  [ "$status" -eq 0 ] || return 1
  [ "$(decision_of)" = "allow" ] || return 1
  # The mock is reachable: the allowed run did call gh.
  [ -s "$BATS_TEST_TMPDIR/gh-calls.log" ] || return 1

  echo "case: merge hook: a hook that has already run 200 seconds denies without calling gh"
  # bash reads SECONDS from its environment as the time already elapsed, so the
  # hook starts with its whole gh budget spent.
  : > "$BATS_TEST_TMPDIR/gh-calls.log"
  local input
  input=$(jq -nc '{tool_name:"Bash",tool_input:{command:"gh pr merge --squash"}}')
  run bash -c 'cd "$1" && printf "%s" "$2" | env SECONDS=200 "$3" 2>/dev/null' _ "$SANDBOX" "$input" "$SCRIPT"
  [ "$status" -eq 0 ] || return 1
  [ "$(decision_of)" = "deny" ] || return 1
  [ -s "$BATS_TEST_TMPDIR/gh-calls.log" ] && return 1
  # The deny names the spent budget, not gh auth or the network.
  grep -qF 'spent its 200s gh time budget' <<<"$output" || return 1
  grep -qF 'gh auth status' <<<"$output" && return 1
  true
}
