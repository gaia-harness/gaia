#!/usr/bin/env bats
#
# Suite for .gaia/scripts/file-tech-debt.sh: the security-first screen, the
# backend probe, the visibility re-read, dedup, filing, verify-after-file and
# the retry file. Every fixture lives under $BATS_TEST_TMPDIR; gh is a stub on
# PATH that logs each call and answers from files in $STUB.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/file-tech-debt.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

# fixture_secret <kind>: a secret-shaped string assembled at run time, so no
# literal secret sits in this file.
fixture_secret() {
  case "$1" in
    token) printf '%s_%s' ghp "$(printf '%036d' 0)" ;;
    pat) printf '%s_%s_%s' github pat "$(printf '%030d' 0)" ;;
    access) printf '%s%s' AKIA "$(printf '%016d' 0)" ;;
    pem) printf -- '-----BEGIN %s %s-----' RSA 'PRIVATE KEY' ;;
  esac
}

setup() {
  REAL_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SCRIPT="$REAL_ROOT/.gaia/scripts/file-tech-debt.sh"
  WORK_REPO="$BATS_TEST_TMPDIR/repo"
  STUB="$BATS_TEST_TMPDIR/stub"
  OUTCOMES="$BATS_TEST_TMPDIR/run/outcomes.jsonl"
  FINDING="$BATS_TEST_TMPDIR/finding.json"
  SHAPED_TOKEN="$(fixture_secret token)"
  SHAPED_PAT="$(fixture_secret pat)"
  SHAPED_ACCESS="$(fixture_secret access)"
  SHAPED_PEM="$(fixture_secret pem)"
  mkdir -p "$WORK_REPO" "$STUB" "$BATS_TEST_TMPDIR/bin"
  git -C "$WORK_REPO" init -q
  write_gh_stub
  PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  cd "$WORK_REPO" || return 1
  printf 'PRIVATE\n' >"$STUB/visibility"
  make_finding '.'
}

# write_gh_stub: a gh that logs "$*" and answers per subcommand from $STUB.
write_gh_stub() {
  cat >"$BATS_TEST_TMPDIR/bin/gh" <<'STUB'
#!/usr/bin/env bash
stub="$STUB_DIR"
printf '%s\n' "$*" >>"$stub/log"
# pop <name>: first line of a sequence file; the last line repeats.
pop() {
  [ -f "$stub/$1" ] || return 1
  head -n1 "$stub/$1"
  if [ "$(wc -l <"$stub/$1")" -gt 1 ]; then
    tail -n +2 "$stub/$1" >"$stub/$1.next"
    mv "$stub/$1.next" "$stub/$1"
  fi
}
# rest_issues <file>: the fixture list (gh issue list shape) in REST shape.
rest_issues() {
  { cat "$1" 2>/dev/null || echo '[]'; } | jq -c 'map(. + {state_reason: ((.stateReason // null) | if . == null then null else ascii_downcase end)})'
}
args="$*"
case "$args" in
  *"--json nameWithOwner"*)
    cat "$stub/name" 2>/dev/null || echo owner/name
    ;;
  *"--json visibility"*)
    value="$(pop visibility)" || exit 1
    case "$value" in
      FAIL) exit 1 ;;
      EMPTY) exit 0 ;;
    esac
    echo "$value"
    ;;
  *"--json hasIssuesEnabled"*)
    if [ -f "$stub/probe-fail" ]; then
      cat "$stub/probe-fail" >&2
      exit 1
    fi
    cat "$stub/probe-view" 2>/dev/null || echo '{"hasIssuesEnabled":true,"viewerPermission":"ADMIN"}'
    ;;
  "issue list"*"--limit 1 "*)
    if [ -f "$stub/list-probe-fail" ]; then
      cat "$stub/list-probe-fail" >&2
      exit 1
    fi
    echo '[]'
    ;;
  "issue list"*"--label severity:investigate"*)
    [ -f "$stub/investigate-fail" ] && exit 1
    cat "$stub/investigate.json" 2>/dev/null || echo '[]'
    ;;
  "api --paginate"*"state=open"*)
    [ -f "$stub/list-fail" ] && exit 1
    rest_issues "$stub/open.json"
    ;;
  "api --paginate"*"state=closed"*)
    rest_issues "$stub/closed.json"
    # A second page is printed as a second array, the way gh --paginate does.
    [ -f "$stub/closed-page2.json" ] && rest_issues "$stub/closed-page2.json"
    ;;
  "issue create"*)
    [ -f "$stub/create-fail" ] && { cat "$stub/create-fail" >&2; exit 1; }
    # With label-create-fail set, reject a label the repository does not have.
    if [ -f "$stub/label-create-fail" ]; then
      while IFS= read -r label; do
        [ -z "$label" ] || grep -qixF "$label" "$stub/labels" || exit 1
      done <<<"$(printf '%s\n' "$@" | sed -n '/^--label$/{n;p;}')"
    fi
    body_file="$(printf '%s\n' "$@" | sed -n '/^--body-file$/{n;p;}')"
    count=0
    [ -f "$stub/open.json" ] && count="$(jq 'length' "$stub/open.json")"
    [ -f "$stub/created.json" ] || echo '[]' >"$stub/created.json"
    jq -c --rawfile body "$body_file" --argjson number "$((101 + count))" '. + [{number: $number, body: $body}]' \
      "$stub/created.json" >"$stub/created.next"
    mv "$stub/created.next" "$stub/created.json"
    # create-invisible models the label-filtered list lagging behind the write.
    if [ ! -f "$stub/create-invisible" ]; then
      [ -f "$stub/open.json" ] || echo '[]' >"$stub/open.json"
      jq -c --rawfile body "$body_file" --argjson number "$((101 + count))" '. + [{number: $number, body: $body}]' \
        "$stub/open.json" >"$stub/open.next"
      mv "$stub/open.next" "$stub/open.json"
    fi
    if [ -f "$stub/create-output" ]; then
      cat "$stub/create-output"
    else
      echo "https://github.com/owner/name/issues/$((101 + count))"
    fi
    ;;
  "issue view"*)
    [ -f "$stub/view-fail" ] && exit 1
    number="$(printf '%s\n' "$@" | sed -n '3p')"
    if [ -f "$stub/view-body" ]; then
      jq -n -c --rawfile body "$stub/view-body" '{body: $body}'
    else
      jq -c --argjson number "$number" '.[] | select(.number == $number) | {body}' "$stub/created.json" 2>/dev/null
    fi
    ;;
  "label create"*)
    [ -f "$stub/labels" ] || printf 'tech-debt\nseverity:major\nseverity:minor\nseverity:critical\naudience:adopter\n' >"$stub/labels"
    if [ ! -f "$stub/label-create-fail" ]; then
      printf '%s\n' "$3" >>"$stub/labels"
      exit 0
    fi
    # A concurrent run made the label first: the create fails, the label exists.
    [ -f "$stub/label-create-raced" ] && printf '%s\n' "$3" >>"$stub/labels"
    [ -f "$stub/label-create-raced-uppercase" ] && printf '%s\n' "$3" | tr '[:lower:]' '[:upper:]' >>"$stub/labels"
    exit 1
    ;;
  "label list"*)
    [ -f "$stub/label-reread-fail" ] && [ "$(grep -c '^label list' "$stub/log")" -gt 1 ] && exit 1
    cat "$stub/labels" 2>/dev/null || printf 'tech-debt\nseverity:major\nseverity:minor\nseverity:critical\naudience:adopter\n'
    ;;
  *) ;;
esac
exit 0
STUB
  chmod +x "$BATS_TEST_TMPDIR/bin/gh"
  export STUB_DIR="$STUB"
}

# make_finding <jq-filter>: the default non-security finding, then the filter.
make_finding() {
  jq -n -c "{member: \"code-audit-frontend\", finding_class: \"holistic/swallowed-error\", path: \"app/a.ts\", line: 10,
    severity: \"major\", security: false, title: \"TITLE-SENTINEL\", failure_mode: \"FAILURE-SENTINEL\",
    suggested_fix: \"FIX-SENTINEL\", audience: \"adopter\"} | $1" >"$FINDING"
}

# reset_state: a clean stub log and record directory between loop iterations.
reset_state() {
  rm -f "$STUB/log" "$OUTCOMES" "$STUB/open.json" "$STUB/closed.json" "$STUB/closed-page2.json" "$STUB/created.json"
  rm -rf "$WORK_REPO/.gaia/local" "${BATS_TEST_TMPDIR:?}/run"
}

run_file() {
  run bash "$SCRIPT" file --finding "$FINDING" --outcome-file "$OUTCOMES" --repo owner/name "$@"
}

# run_file_split: run_file with stderr in $stderr, for a transient's diagnostic.
run_file_split() {
  run --separate-stderr bash "$SCRIPT" file --finding "$FINDING" --outcome-file "$OUTCOMES" --repo owner/name
}

# has_write_call: true when the stub log shows any gh write verb.
has_write_call() {
  [ -f "$STUB/log" ] || return 1
  grep -Eq '^(issue create|issue edit|label create)|^api .*(-X|--method)[ =]?(POST|PATCH|PUT)' "$STUB/log"
}

record_count() {
  find "$WORK_REPO/.gaia/local/audit/security" -type f 2>/dev/null | wc -l | tr -d ' '
}

retry_count() {
  find "$BATS_TEST_TMPDIR/run/filing-retry" -type f 2>/dev/null | wc -l | tr -d ' '
}

# security_cases: one jq filter per trigger, paired with the trigger it names.
security_cases() {
  cat <<CASES
.security = true|flag-true
del(.security)|flag-absent
.security = "yes"|flag-non-boolean
.severity = "critical"|severity-critical
.issue_severity = "Critical"|issue-severity-critical
.failure_mode = "token $SHAPED_TOKEN"|secret-shaped
.failure_mode = "token $SHAPED_PAT"|secret-shaped
.failure_mode = "key $SHAPED_ACCESS here"|secret-shaped
.failure_mode = "$SHAPED_PEM"|secret-shaped
del(.finding_class)|class-absent
.finding_class = "not a class!"|class-malformed
CASES
}

# --- screen --------------------------------------------------------------------

@test "screen names the trigger for each security case and exits 1" {
  local seen=0 filter trigger
  while IFS='|' read -r filter trigger; do
    make_finding "$filter"
    run bash "$SCRIPT" screen --finding "$FINDING"
    [ "$status" -eq 1 ] || { echo "no divert for: $filter ($output)"; return 1; }
    [ "$output" = "security $trigger" ] || { echo "wrong trigger for: $filter ($output)"; return 1; }
    seen=$((seen + 1))
  done < <(security_cases)
  [ "$seen" -eq 11 ]
}

@test "screen is clear for a documented non-security finding and for holistic/unclassified" {
  run bash "$SCRIPT" screen --finding "$FINDING"
  [ "$status" -eq 0 ]
  [ "$output" = clear ]
  make_finding '.finding_class = "holistic/unclassified"'
  run bash "$SCRIPT" screen --finding "$FINDING"
  [ "$status" -eq 0 ]
  [ "$output" = clear ]
}

@test "screen is clear for a well-shaped closed-bucket class that is not seeded" {
  make_finding '.finding_class = "holistic/race-on-reload"'
  run bash "$SCRIPT" screen --finding "$FINDING"
  [ "$status" -eq 0 ]
  [ "$output" = clear ]
}

@test "screen is clear for an audit-driver class, which the built-in vocabulary owns" {
  make_finding '.finding_class = "audit/defect"'
  run bash "$SCRIPT" screen --finding "$FINDING"
  [ "$status" -eq 0 ]
  [ "$output" = clear ]
}

@test "screen is clear for a class or oracle prefix the project vocabulary registers, and only then" {
  local value
  for value in billing/double-charge semgrep/python.lang.eval; do
    make_finding ".finding_class = \"$value\""
    run bash "$SCRIPT" screen --finding "$FINDING"
    [ "$output" = "security class-malformed" ] || { echo "accepted unregistered $value ($output)"; return 1; }
  done
  mkdir -p "$WORK_REPO/.gaia"
  printf '{"classes":["billing/double-charge"],"oracle_prefixes":["semgrep"]}\n' >"$WORK_REPO/.gaia/finding-classes.json"
  for value in billing/double-charge semgrep/python.lang.eval; do
    make_finding ".finding_class = \"$value\""
    run bash "$SCRIPT" screen --finding "$FINDING"
    [ "$status" -eq 0 ] || { echo "diverted registered $value ($output)"; return 1; }
    [ "$output" = clear ]
  done
  for value in billing/refund-race "semgrep/has space"; do
    make_finding ".finding_class = \"$value\""
    run bash "$SCRIPT" screen --finding "$FINDING"
    [ "$output" = "security class-malformed" ] || { echo "accepted $value ($output)"; return 1; }
  done
  printf '{' >"$WORK_REPO/.gaia/finding-classes.json"
  make_finding '.finding_class = "billing/double-charge"'
  run bash "$SCRIPT" screen --finding "$FINDING"
  [ "$output" = "security class-malformed" ]
}

# assert_class_diverts <label>: the finding on a public repository diverts, and
# none of its text reaches a gh call.
assert_class_diverts() {
  reset_state
  printf 'PUBLIC\n' >"$STUB/visibility"
  run_file
  [ "$status" -eq 0 ] || { echo "$1: status $status ($output)"; return 1; }
  [ "$(jq -r '.outcome' "$OUTCOMES")" = diverted ] || { echo "$1: not diverted ($output)"; return 1; }
  [ "$(record_count)" -eq 1 ] || { echo "$1: record count $(record_count)"; return 1; }
  grep -rq 'FAILURE-SENTINEL' "$WORK_REPO/.gaia/local/audit/security" || { echo "$1: the record lacks the finding's detail"; return 1; }
  has_write_call && { echo "$1: a gh write ran"; return 1; }
  grep -qs 'SENTINEL' "$STUB/log" && { echo "$1: finding text in a gh call"; return 1; }
  true
}

# bats test_tags=protected
@test "an absent or unfileable class diverts, and every class diverts when the class CLI cannot run or the vocabulary is malformed" {
  local filter value vocabulary
  local fileable=(
    holistic/swallowed-error holistic/race-on-reload rule/switch-statement
    rule/not-seeded-2 workflow/unpinned-action workflow/not-seeded
    audit/defect knip/exports billing/double-charge semgrep/python.lang.eval
  )
  mkdir -p "$WORK_REPO/.gaia"

  for filter in 'del(.finding_class)' '.finding_class = null' '.finding_class = ""' \
    '.finding_class = 7' '.finding_class = "holistic"' '.finding_class = "holistic/"' \
    '.finding_class = "not a class!"' '.finding_class = "holistic/Race-On-Reload"' \
    '.finding_class = "rule/not_seeded"' '.finding_class = "workflow/has space"' \
    '.finding_class = "holistic/nested/slug"' '.finding_class = "unknown/race-on-reload"' \
    '.finding_class = "billing/double-charge"' '.finding_class = "semgrep/python.lang.eval"' \
    '.finding_class = "knip/has space"'; do
    make_finding "$filter"
    assert_class_diverts "$filter" || return 1
  done

  printf '{"classes":["billing/double-charge"],"oracle_prefixes":["semgrep"]}\n' >"$WORK_REPO/.gaia/finding-classes.json"
  for value in "${fileable[@]}"; do
    make_finding ".finding_class = \"$value\""
    run bash "$SCRIPT" screen --finding "$FINDING"
    [ "$status" -eq 0 ] || { echo "diverted fileable $value ($output)"; return 1; }
    [ "$output" = clear ] || { echo "not clear: $value ($output)"; return 1; }
  done

  for filter in '.finding_class = "billing/refund-race"' '.finding_class = "semgrep/has space"'; do
    make_finding "$filter"
    assert_class_diverts "$filter beside a registered vocabulary" || return 1
  done

  for vocabulary in '{' '{"classes":"billing/double-charge","oracle_prefixes":[]}'; do
    printf '%s\n' "$vocabulary" >"$WORK_REPO/.gaia/finding-classes.json"
    for value in "${fileable[@]}" holistic/unclassified; do
      make_finding ".finding_class = \"$value\""
      assert_class_diverts "vocabulary $vocabulary, $value" || return 1
    done
  done

  rm -f "$WORK_REPO/.gaia/finding-classes.json"

  # A checkout whose root git cannot resolve. A linked worktree marked bare in
  # its own config is one the filer still places its record from.
  local broken_tree="$BATS_TEST_TMPDIR/broken-tree"
  git -C "$WORK_REPO" -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false \
    commit -q --no-verify --allow-empty -m base
  git -C "$WORK_REPO" worktree add -q "$broken_tree"
  git -C "$WORK_REPO" config extensions.worktreeConfig true
  git -C "$broken_tree" config --worktree core.bare true
  git -C "$broken_tree" rev-parse --show-toplevel >/dev/null 2>&1 && { echo "git still resolves the root"; return 1; }
  cd "$broken_tree" || return 1
  for value in "${fileable[@]}" holistic/unclassified; do
    make_finding ".finding_class = \"$value\""
    assert_class_diverts "unresolvable repository root, $value" || return 1
  done
  cd "$WORK_REPO" || return 1

  # The CLI is a node program, so a node that fails is a CLI that cannot run.
  printf '#!/bin/sh\nexit 127\n' >"$BATS_TEST_TMPDIR/bin/node"
  chmod +x "$BATS_TEST_TMPDIR/bin/node"
  for value in "${fileable[@]}" holistic/unclassified; do
    make_finding ".finding_class = \"$value\""
    assert_class_diverts "CLI cannot run, $value" || return 1
  done
}

@test "screen-text exits 1 on each secret fixture and 0 on clean text" {
  local fixture
  for fixture in "$SHAPED_TOKEN" "$SHAPED_PAT" "$SHAPED_ACCESS" "$SHAPED_PEM"; do
    printf 'text %s more\n' "$fixture" >"$BATS_TEST_TMPDIR/text.txt"
    run bash "$SCRIPT" screen-text --text-file "$BATS_TEST_TMPDIR/text.txt"
    [ "$status" -eq 1 ] || { echo "missed: $fixture"; return 1; }
  done
  printf 'a plain sentence about ghp prefixes and AKIA keys\n' >"$BATS_TEST_TMPDIR/text.txt"
  run bash "$SCRIPT" screen-text --text-file "$BATS_TEST_TMPDIR/text.txt"
  [ "$status" -eq 0 ]
  [ "$output" = clear ]
}

# --- divert --------------------------------------------------------------------

@test "every security trigger diverts on every non-private visibility answer with no gh write" {
  local filter trigger visibility record combinations=0
  while IFS='|' read -r filter trigger; do
    for visibility in PUBLIC INTERNAL FAIL EMPTY; do
      reset_state
      printf '%s\n' "$visibility" >"$STUB/visibility"
      make_finding "$filter"
      run_file
      [ "$status" -eq 0 ] || { echo "$trigger/$visibility: status $status ($output)"; return 1; }
      has_write_call && { echo "$trigger/$visibility: a gh write ran"; return 1; }
      [ "$(record_count)" -eq 1 ] || { echo "$trigger/$visibility: record count $(record_count)"; return 1; }
      record="$(find "$WORK_REPO/.gaia/local/audit/security" -type f | head -n1)"
      # The script prints the physically resolved root, so compare by suffix.
      case "$output" in
        "diverted 1 "*"/.gaia/local/audit/security/$(basename "$record")") ;;
        *) echo "$trigger/$visibility: stdout $output"; return 1 ;;
      esac
      [ "$(jq -r '.outcome' "$OUTCOMES")" = diverted ] || return 1
      [ "$(wc -l <"$OUTCOMES" | tr -d ' ')" -eq 1 ] || return 1
      grep -q 'SENTINEL' "$OUTCOMES" && { echo "$trigger/$visibility: finding text in the outcome line"; return 1; }
      grep -q -e "$trigger" "$OUTCOMES" && { echo "$trigger/$visibility: trigger in the outcome line"; return 1; }
      grep -q 'SENTINEL' <<<"$output" && return 1
      grep -q 'FAILURE-SENTINEL' "$record" || grep -q 'Trigger: ' "$record" || { echo "$trigger/$visibility: record lacks content"; return 1; }
      combinations=$((combinations + 1))
    done
  done < <(security_cases)
  [ "$combinations" -eq 44 ]
}

@test "a security finding diverts under each probe outcome even on a private repository" {
  local scenario
  for scenario in absent transient; do
    reset_state
    rm -f "$STUB/probe-fail"
    case "$scenario" in
      absent) printf '{"hasIssuesEnabled":false,"viewerPermission":"ADMIN"}\n' >"$STUB/probe-view" ;;
      transient) printf 'HTTP 502: bad gateway\n' >"$STUB/probe-fail" ;;
    esac
    make_finding '.security = true'
    run_file
    [ "$status" -eq 0 ]
    [ "$(jq -r '.outcome' "$OUTCOMES")" = diverted ] || return 1
    [ "$(record_count)" -eq 1 ] || return 1
    has_write_call && return 1
    [ "$(retry_count)" -eq 0 ] || return 1
  done
  true
}

@test "a visibility flip between the two reads diverts, and the re-read is the last gh call" {
  printf 'PRIVATE\nPUBLIC\n' >"$STUB/visibility"
  make_finding '.security = true'
  run_file
  [ "$status" -eq 0 ]
  [ "$(jq -r '.outcome' "$OUTCOMES")" = diverted ]
  has_write_call && return 1
  [ "$(tail -n1 "$STUB/log")" = "repo view owner/name --json visibility --jq .visibility" ]
  [ "$(grep -c -e '--json visibility' "$STUB/log")" -eq 2 ]
}

@test "a security finding files normally when both visibility reads answer PRIVATE" {
  make_finding '.security = true'
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  [ "$(grep -c '^issue create' "$STUB/log")" -eq 1 ]
  grep -q '^issue create --repo owner/name ' "$STUB/log"
  grep -q -e ' --body-file ' "$STUB/log"
  grep -q -e ' --body ' "$STUB/log" && return 1
  local create_line
  create_line="$(grep -n '^issue create' "$STUB/log" | cut -d: -f1)"
  [ "$(sed -n "$((create_line - 1))p" "$STUB/log")" = "repo view owner/name --json visibility --jq .visibility" ]
  [ "$(record_count)" -eq 0 ]
}

@test "a caller-requested divert diverts a clear finding without any gh call" {
  run_file --disposition divert
  [ "$status" -eq 0 ]
  [ "$(jq -r '.outcome' "$OUTCOMES")" = diverted ]
  [ "$(jq -r '.disposition' "$OUTCOMES")" = divert ]
  [ "$(record_count)" -eq 1 ]
  [ ! -f "$STUB/log" ]
}

@test "a holistic/unclassified warning on a public repository proceeds to filing" {
  printf 'PUBLIC\n' >"$STUB/visibility"
  make_finding '.finding_class = "holistic/unclassified"'
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  [ "$(record_count)" -eq 0 ]
  grep -q -e '--json visibility' "$STUB/log" && return 1
  true
}

# --- probe ---------------------------------------------------------------------

@test "probe classifies each backend answer" {
  local entry expected_status expected_word view_json message
  for entry in \
    'absent|10|{"hasIssuesEnabled":false,"viewerPermission":"ADMIN"}' \
    'absent|10|{"hasIssuesEnabled":true,"viewerPermission":"READ"}' \
    'present|0|{"hasIssuesEnabled":true,"viewerPermission":"WRITE"}'; do
    rm -f "$STUB/probe-fail"
    IFS='|' read -r expected_word expected_status view_json <<<"$entry"
    printf '%s\n' "$view_json" >"$STUB/probe-view"
    run bash "$SCRIPT" probe --repo owner/name
    [ "$status" -eq "$expected_status" ] || { echo "$entry: status $status"; return 1; }
    [ "$output" = "$expected_word" ] || { echo "$entry: $output"; return 1; }
  done
  rm -f "$STUB/probe-view"
  for entry in 'To get started with GitHub CLI, please run:  gh auth login|absent|10' \
    'Could not resolve to a Repository with the name x|absent|10' \
    'HTTP 502: bad gateway|transient|11' \
    'API rate limit exceeded|transient|11' \
    'context deadline exceeded (timeout)|transient|11' \
    'something nobody classified|transient|11'; do
    IFS='|' read -r message expected_word expected_status <<<"$entry"
    printf '%s\n' "$message" >"$STUB/probe-fail"
    run --separate-stderr bash "$SCRIPT" probe --repo owner/name
    [ "$status" -eq "$expected_status" ] || { echo "$message: status $status"; return 1; }
    [ "$output" = "$expected_word" ] || { echo "$message: $output"; return 1; }
  done
  rm -f "$STUB/probe-fail"
  printf 'GraphQL: the repository has disabled issues\n' >"$STUB/list-probe-fail"
  run bash "$SCRIPT" probe --repo owner/name
  [ "$status" -eq 10 ]
  printf 'HTTP 503\n' >"$STUB/list-probe-fail"
  run bash "$SCRIPT" probe --repo owner/name
  [ "$status" -eq 11 ]
}

# bats test_tags=protected
@test "probe reads a null permission as an Actions token only under Actions, a role still refuses there, and a missing permission stays transient and files nothing" {
  # GraphQL answers null; `gh repo view --json` prints that null as "".
  local permission
  for permission in null '""'; do
    printf '{"hasIssuesEnabled":true,"viewerPermission":%s}\n' "$permission" >"$STUB/probe-view"
    run env GITHUB_ACTIONS=true bash "$SCRIPT" probe --repo owner/name
    [ "$status" -eq 0 ] || { echo "$permission: probe status $status"; return 1; }
    [ "$output" = present ] || { echo "$permission: probe $output"; return 1; }
  done
  # The issue-list read decides it: a failing one answers absent, not present.
  printf 'GraphQL: the repository has disabled issues\n' >"$STUB/list-probe-fail"
  run env GITHUB_ACTIONS=true bash "$SCRIPT" probe --repo owner/name
  [ "$status" -eq 10 ]
  rm -f "$STUB/list-probe-fail"
  run --separate-stderr env -u GITHUB_ACTIONS bash "$SCRIPT" probe --repo owner/name
  [ "$status" -eq 11 ]
  [ "$output" = transient ]
  printf '{"hasIssuesEnabled":true,"viewerPermission":"READ"}\n' >"$STUB/probe-view"
  run env GITHUB_ACTIONS=true bash "$SCRIPT" probe --repo owner/name
  [ "$status" -eq 10 ]
  [ "$output" = absent ]
  # A missing field is not a null one: it stays unclassified under Actions too,
  # and the filer writes nothing.
  printf '{"hasIssuesEnabled":true}\n' >"$STUB/probe-view"
  run --separate-stderr env GITHUB_ACTIONS=true bash "$SCRIPT" probe --repo owner/name
  [ "$status" -eq 11 ]
  [ "$output" = transient ]
  local actions
  for actions in true unset; do
    if [ "$actions" = true ]; then export GITHUB_ACTIONS=true; else unset GITHUB_ACTIONS; fi
    run --separate-stderr bash "$SCRIPT" probe --repo owner/name
    [ "$status" -eq 11 ] || { echo "$actions: probe status $status"; return 1; }
    [ "$output" = transient ] || { echo "$actions: probe $output"; return 1; }
    reset_state
    run_file_split
    [ "$status" -eq 0 ] || { echo "$actions: file status $status ($output)"; return 1; }
    [ "$output" = transient ] || { echo "$actions: file $output"; return 1; }
    [ "$(jq -r '.outcome' "$OUTCOMES")" = transient ] || { echo "$actions: outcome line"; return 1; }
    has_write_call && { echo "$actions: a gh write ran"; return 1; }
  done
  true
}

@test "a transient answer names the gh call and the error behind it on stderr" {
  printf 'something nobody classified\n' >"$STUB/probe-fail"
  run_file_split
  [ "$output" = transient ]
  grep -qF -- 'gh repo view: something nobody classified' <<<"$stderr" || { echo "$stderr"; return 1; }
  rm -f "$STUB/probe-fail"
  printf '{"hasIssuesEnabled":true,"viewerPermission":7}\n' >"$STUB/probe-view"
  run --separate-stderr bash "$SCRIPT" probe --repo owner/name
  [ "$output" = transient ]
  grep -qF -- 'gh repo view: unclassified viewerPermission' <<<"$stderr" || { echo "$stderr"; return 1; }
  rm -f "$STUB/probe-view"
  : >"$STUB/list-fail"
  reset_state
  run_file_split
  [ "$output" = transient ]
  grep -qF -- 'gh api (tech-debt issues, open): ' <<<"$stderr" || { echo "$stderr"; return 1; }
}

@test "probe without --repo is a usage error" {
  run bash "$SCRIPT" probe
  [ "$status" -eq 2 ]
}

@test "the screen runs before the probe: a divert on a public repository never probes" {
  printf 'PUBLIC\n' >"$STUB/visibility"
  make_finding '.security = true'
  run_file
  grep -q -e 'hasIssuesEnabled' "$STUB/log" && return 1
  grep -q -e '^api --paginate' "$STUB/log" && return 1
  make_finding '.'
  reset_state
  run_file
  [ "$(head -n1 "$STUB/log")" = "repo view owner/name --json hasIssuesEnabled,viewerPermission" ]
}

# --- per-outcome filing --------------------------------------------------------

@test "a non-security finding under an absent backend files nothing and writes outcome absent" {
  printf '{"hasIssuesEnabled":false,"viewerPermission":"ADMIN"}\n' >"$STUB/probe-view"
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = absent ]
  [ "$(jq -r '.outcome' "$OUTCOMES")" = absent ]
  has_write_call && return 1
  true
}

@test "a transient backend writes outcome transient, exits 0 and retains the finding" {
  printf 'HTTP 502\n' >"$STUB/probe-fail"
  run_file_split
  [ "$status" -eq 0 ]
  [ "$output" = transient ]
  [ "$(jq -r '.outcome' "$OUTCOMES")" = transient ]
  has_write_call && return 1
  local key_hash
  key_hash="$(printf '%s' '<!-- gaia-debt-key: v1 class=holistic/swallowed-error path=app/a.ts line=10 -->' | shasum -a 256 | cut -d' ' -f1)"
  [ "$(retry_count)" -eq 1 ]
  [ "$(jq -S 'del(.source_branch)' "$BATS_TEST_TMPDIR/run/filing-retry/$key_hash.json")" = "$(jq -S . "$FINDING")" ]
}

@test "the retry file is removed by a later filed, absent or failed run and kept by another transient" {
  printf 'HTTP 502\n' >"$STUB/probe-fail"
  run_file
  [ "$(retry_count)" -eq 1 ]
  run_file
  [ "$(retry_count)" -eq 1 ]
  rm -f "$STUB/probe-fail"
  run_file
  [ "$output" = "filed 101" ]
  [ "$(retry_count)" -eq 0 ]
  rm -f "$STUB/open.json"
  printf 'HTTP 502\n' >"$STUB/probe-fail"
  run_file
  [ "$(retry_count)" -eq 1 ]
  rm -f "$STUB/probe-fail"
  printf '{"hasIssuesEnabled":false,"viewerPermission":"ADMIN"}\n' >"$STUB/probe-view"
  run_file
  [ "$output" = absent ]
  [ "$(retry_count)" -eq 0 ]
  rm -f "$STUB/probe-view"
  printf 'HTTP 502\n' >"$STUB/probe-fail"
  run_file
  [ "$(retry_count)" -eq 1 ]
  rm -f "$STUB/probe-fail"
  touch "$STUB/create-fail"
  run_file
  [ "$status" -eq 1 ]
  [ "$(retry_count)" -eq 0 ]
}

@test "two runs into one outcome file append two schema-valid lines" {
  printf '{"hasIssuesEnabled":false,"viewerPermission":"ADMIN"}\n' >"$STUB/probe-view"
  run_file
  rm -f "$STUB/probe-view"
  printf 'HTTP 502\n' >"$STUB/probe-fail"
  make_finding '.line = 11'
  run_file
  [ "$(wc -l <"$OUTCOMES" | tr -d ' ')" -eq 2 ]
  [ "$(jq -r '.outcome' "$OUTCOMES" | paste -sd, -)" = "absent,transient" ]
  jq -e -s 'all(.[]; (keys - ["authorship"] | sort) == ["disposition","issue","key","outcome","record"]
    and (.key | keys | sort) == ["finding_class","line","member","path"])' "$OUTCOMES" >/dev/null
}

# --- filing, dedup and verify --------------------------------------------------

@test "filing creates one issue with --body-file and verifies it" {
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  [ "$(jq -r '.issue' "$OUTCOMES")" = 101 ]
  [ "$(grep -c '^issue create' "$STUB/log")" -eq 1 ]
  grep -q -e ' --body-file ' "$STUB/log"
  grep -q -e '--label tech-debt --label severity:major' "$STUB/log"
  grep -q -e ' --body ' "$STUB/log" && return 1
  jq -e '.[0].body | contains("<!-- gaia-debt-key: v1 class=holistic/swallowed-error path=app/a.ts line=10 -->")' "$STUB/open.json" >/dev/null
}

@test "filing renders multi-line Markdown fields under Problem and Fix headings, intact" {
  make_finding '.failure_mode = "Two gaps.\n\n| Scenario | Time |\n|---|---|\n| slow | 218 s |" | .suggested_fix = "1. Run on main.\n2. Select by path.\n\n### Verify\n\nBats cases."'
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  jq -j '.[0].body' "$STUB/open.json" >"$BATS_TEST_TMPDIR/body"
  [ "$(sed -n 1p "$BATS_TEST_TMPDIR/body")" = "<!-- gaia-debt-key: v1 class=holistic/swallowed-error path=app/a.ts line=10 -->" ]
  # shellcheck disable=SC2016
  grep -qxF -e '**Location:** `app/a.ts:10`' "$BATS_TEST_TMPDIR/body"
  printf '## Problem\n\nTwo gaps.\n\n| Scenario | Time |\n|---|---|\n| slow | 218 s |\n\n## Fix\n\n1. Run on main.\n2. Select by path.\n\n### Verify\n\nBats cases.\n' >"$BATS_TEST_TMPDIR/expected"
  sed -n '/^## Problem$/,$p' "$BATS_TEST_TMPDIR/body" | diff "$BATS_TEST_TMPDIR/expected" -
  grep -qE '^\*\*(Failure mode|Suggested fix):\*\*' "$BATS_TEST_TMPDIR/body" && return 1
  true
}

@test "filing the same key twice records the second call as matched, never as a new filing" {
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "matched 101" ]
  [ "$(grep -c '^issue create' "$STUB/log")" -eq 1 ]
  [ "$(jq -r '.outcome' "$OUTCOMES" | paste -sd, -)" = "filed,matched" ]
  [ "$(jq -r '.issue' "$OUTCOMES" | paste -sd, -)" = "101,101" ]
}

@test "an open issue carrying the key is recorded as matched with its number and nothing is created" {
  printf '[{"number":7,"body":"<!-- gaia-debt-key: v1 class=holistic/other path=app/a.ts line=10 -->"}]\n' >"$STUB/open.json"
  run_file
  [ "$output" = "matched 7" ]
  [ "$(jq -r .outcome "$OUTCOMES")" = matched ]
  grep -q '^issue create' "$STUB/log" && return 1
  true
}

@test "a declined-closed match is not filed again and records the matched number" {
  printf '[{"number":9,"body":"<!-- gaia-debt-key: v1 class=holistic/swallowed-error path=app/a.ts line=10 -->","labels":[{"name":"wontfix"}],"stateReason":"NOT_PLANNED"}]\n' >"$STUB/closed.json"
  run_file
  [ "$output" = "matched 9" ]
  grep -q '^issue create' "$STUB/log" && return 1
  true
}

@test "a declined-closed issue on the second page of the closed list is still matched" {
  printf '[{"number":8,"body":"unrelated","labels":[],"stateReason":"COMPLETED"}]\n' >"$STUB/closed.json"
  printf '[{"number":9,"body":"<!-- gaia-debt-key: v1 class=holistic/swallowed-error path=app/a.ts line=10 -->","labels":[{"name":"wontfix"}],"stateReason":"NOT_PLANNED"}]\n' >"$STUB/closed-page2.json"
  run_file
  [ "$output" = "matched 9" ]
  grep -q '^issue create' "$STUB/log" && return 1
  true
}

@test "the same closed lists without the declined issue file a new issue" {
  printf '[{"number":8,"body":"unrelated","labels":[],"stateReason":"COMPLETED"}]\n' >"$STUB/closed.json"
  printf '[{"number":7,"body":"also unrelated","labels":[],"stateReason":"COMPLETED"}]\n' >"$STUB/closed-page2.json"
  run_file
  grep -q '^issue create' "$STUB/log"
}

@test "a create the label-filtered list does not show yet still verifies by its number" {
  touch "$STUB/create-invisible"
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  [ "$(jq -r '.issue' "$OUTCOMES")" = 101 ]
  grep -q -e '^issue view 101 --repo owner/name' "$STUB/log"
}

@test "a create whose issue cannot be read back is failed as verify-after-file-fetch" {
  touch "$STUB/view-fail"
  run_file
  [ "$status" -eq 1 ]
  [ "$output" = "failed verify-after-file-fetch" ]
  [ "$(jq -r '.outcome' "$OUTCOMES")" = failed ]
}

@test "a created issue whose body lacks the key is failed as verify-after-file-missing" {
  printf 'no key here\n' >"$STUB/view-body"
  run_file
  [ "$status" -eq 1 ]
  [ "$output" = "failed verify-after-file-missing" ]
  [ "$(jq -r '.outcome' "$OUTCOMES")" = failed ]
}

@test "a create that prints no issue url is failed as verify-after-file-number" {
  printf 'created\n' >"$STUB/create-output"
  run_file
  [ "$status" -eq 1 ]
  [ "$output" = "failed verify-after-file-number" ]
  grep -q '^issue view' "$STUB/log" && return 1
  true
}

@test "a create that itself fails writes failed and puts only gh's error on stderr" {
  local filter
  # The second is security-class, which reaches the create on a private repository.
  for filter in '.' '.security = true'; do
    reset_state
    printf 'HTTP 403: Resource not accessible\n' >"$STUB/create-fail"
    make_finding "$filter"
    run_file_split
    [ "$status" -eq 1 ] || { echo "$filter: status $status"; return 1; }
    [ "$output" = "failed create" ] || { echo "$filter: $output"; return 1; }
    [ "$stderr" = "file-tech-debt: create: HTTP 403: Resource not accessible" ] || { echo "$filter: stderr $stderr"; return 1; }
    [ "$(jq -r '.outcome' "$OUTCOMES")" = failed ] || { echo "$filter: outcome"; return 1; }
  done
}

@test "every field problem is named in one run, before any gh call, and the first is the answer" {
  local filter answer reasons reason checked=0
  while IFS='|' read -r filter answer reasons; do
    reset_state
    make_finding "$filter"
    run --separate-stderr bash "$SCRIPT" file --finding "$FINDING" --outcome-file "$OUTCOMES"
    [ "$status" -eq 1 ] || { echo "$filter: status $status"; return 1; }
    [ "$output" = "failed $answer" ] || { echo "$filter: $output"; return 1; }
    [ "$(sed 's/^file-tech-debt: \([a-z-]*\): .*/\1/' <<<"$stderr" | tr '\n' ' ')" = "$reasons " ] || { echo "$filter: stderr $stderr"; return 1; }
    [ ! -s "$STUB/log" ] || { echo "$filter: gh ran: $(cat "$STUB/log")"; return 1; }
    [ "$(jq -r '.outcome' "$OUTCOMES")" = failed ] || { echo "$filter: outcome"; return 1; }
    checked=$((checked + 1))
  done <<'CASES'
del(.title, .severity)|missing-title|missing-title missing-severity
del(.failure_mode, .suggested_fix) + {difficulty: "hard"}|missing-failure-mode|missing-failure-mode missing-suggested-fix difficulty-key-use-grade
.severity = "investigate"|missing-investigate-question|missing-investigate-question missing-investigate-settled-by
del(.suggested_fix) + {investigate_question: "Q"}|missing-suggested-fix|missing-suggested-fix investigate-fields-on-graded-finding
CASES
  [ "$checked" -eq 4 ]
}

# bats test_tags=protected
@test "a security finding with missing fields is still saved wherever a complete one is, and no detail reaches stderr" {
  local scenario
  for scenario in public absent lists-unreadable; do
    reset_state
    rm -f "$STUB/probe-fail" "$STUB/list-fail"
    printf 'PRIVATE\n' >"$STUB/visibility"
    case "$scenario" in
      public) printf 'PUBLIC\n' >"$STUB/visibility" ;;
      absent) printf 'Could not resolve to a Repository\n' >"$STUB/probe-fail" ;;
      lists-unreadable) touch "$STUB/list-fail" ;;
    esac
    make_finding '.security = true | del(.title, .suggested_fix)'
    run_file_split
    [ "$status" -eq 0 ] || { echo "$scenario: status $status $output"; return 1; }
    case "$output" in "diverted 1 "*) ;; *) echo "$scenario: $output"; return 1 ;; esac
    grep -rqF 'FAILURE-SENTINEL' "$WORK_REPO/.gaia/local/audit/security" || { echo "$scenario: not saved"; return 1; }
    grep -qF 'SENTINEL' <<<"$stderr" && { echo "$scenario: detail on stderr: $stderr"; return 1; }
  done
  # A private repository that can take the finding refuses it by name instead.
  reset_state
  rm -f "$STUB/list-fail"
  run_file_split
  [ "$output" = "failed missing-title" ] || { echo "private: $output"; return 1; }
  grep -qF 'missing-suggested-fix' <<<"$stderr" || return 1
  grep -qF 'SENTINEL' <<<"$stderr" && return 1
  true
}

@test "a metadata check failure files nothing and writes failed" {
  jq -c '.grade = "trivial"' "$FINDING" >"$FINDING.next" && mv "$FINDING.next" "$FINDING"
  run_file
  [ "$status" -eq 1 ]
  case "$output" in
    *"failed metadata-check") ;;
    *) echo "$output"; return 1 ;;
  esac
  grep -q '^issue create' "$STUB/log" && return 1
  true
}

@test "a difficulty key in place of grade is refused by name and files nothing" {
  local filter
  for filter in '.difficulty = "hard" | del(.grade)' '.difficulty = "hard" | .grade = ""'; do
    reset_state
    make_finding "$filter"
    run_file_split
    [ "$status" -eq 1 ] || { echo "$filter: status $status"; return 1; }
    [ "$output" = "failed difficulty-key-use-grade" ] || { echo "$filter: $output"; return 1; }
    [ "$(jq -r '.outcome' "$OUTCOMES")" = failed ] || { echo "$filter: outcome"; return 1; }
    grep -q '^issue create' "$STUB/log" && { echo "$filter: created"; return 1; }
  done
  true
}

@test "a difficulty key beside a grade files with the grade's label" {
  make_finding '.difficulty = "easy" | .grade = "hard"'
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  grep -q -e '--label difficulty:hard' "$STUB/log"
}

# all_labels: every label the finding below asks for.
all_labels() {
  printf 'tech-debt\nseverity:major\naudience:adopter\nfootprint:narrow\ndifficulty:easy\n' >"$STUB/labels"
}

# drop_label <name>: remove one label from the repository and refuse creating it.
drop_label() {
  all_labels
  grep -v -x -F "$1" "$STUB/labels" >"$STUB/labels.next"
  mv "$STUB/labels.next" "$STUB/labels"
  : >"$STUB/label-create-fail"
}

labelled_finding='.grade = "easy" | .footprint = "narrow"'

@test "a missing optional label is left off, named on stderr, and the finding files" {
  local label
  for label in footprint:narrow difficulty:easy audience:adopter; do
    reset_state
    make_finding "$labelled_finding"
    drop_label "$label"
    run_file_split
    [ "$status" -eq 0 ] || return 1
    [ "$output" = "filed 101" ] || return 1
    [[ "$stderr" == *"label $label is missing"* ]] || return 1
    grep -q -e '^issue create .*--label tech-debt --label severity:major' "$STUB/log" || return 1
    grep -q -e "^issue create .*--label $label" "$STUB/log" && return 1
  done
  true
}

@test "a missing tech-debt or severity label fails the filing before the issue create" {
  local label
  for label in tech-debt severity:major; do
    reset_state
    make_finding "$labelled_finding"
    drop_label "$label"
    # An optional label is missing too, which must not announce a filing.
    grep -v -x -F footprint:narrow "$STUB/labels" >"$STUB/labels.next"
    mv "$STUB/labels.next" "$STUB/labels"
    run_file_split
    [ "$status" -eq 1 ] || return 1
    [ "$output" = "failed label-missing" ] || return 1
    [[ "$stderr" == *"$label"*"gaia labels sync"* ]] || return 1
    [[ "$stderr" == *"filing without it"* ]] && return 1
    [[ "$stderr" == *SENTINEL* ]] && return 1
    grep -q -e '^issue create' "$STUB/log" && return 1
  done
  true
}

@test "a finding whose labels all exist files with every one and reads them once" {
  make_finding "$labelled_finding"
  all_labels
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  grep -q -e '^issue create .*--label footprint:narrow --label audience:adopter --label difficulty:easy' "$STUB/log"
  [ "$(grep -c '^label list' "$STUB/log")" -eq 1 ]
}

@test "a label a concurrent run created first is still applied" {
  make_finding "$labelled_finding"
  drop_label tech-debt
  : >"$STUB/label-create-raced"
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  grep -q -e '^issue create .*--label tech-debt' "$STUB/log"
}

@test "a label the repository spells in another case is still applied" {
  make_finding "$labelled_finding"
  drop_label difficulty:easy
  printf 'Difficulty:Easy\n' >>"$STUB/labels"
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  grep -q -e '^issue create .*--label difficulty:easy' "$STUB/log"
  grep -q -e '^label create' "$STUB/log" && return 1
  [ "$(grep -c '^label list' "$STUB/log")" -eq 1 ]
}

@test "the second label read ignores case too" {
  make_finding "$labelled_finding"
  drop_label difficulty:easy
  : >"$STUB/label-create-raced-uppercase"
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  grep -q -e '^issue create .*--label difficulty:easy' "$STUB/log"
}

@test "a missing required label keeps a retained copy for the refiling" {
  make_finding "$labelled_finding"
  drop_label difficulty:easy
  : >"$STUB/label-reread-fail"
  run_file_split
  [ "$output" = "transient" ] || return 1
  rm "$STUB/label-reread-fail"
  drop_label tech-debt
  run_file_split
  [ "$output" = "failed label-missing" ] || return 1
  [ "$(retry_count)" -eq 1 ]
}

@test "a failed second label read is transient and files nothing" {
  make_finding "$labelled_finding"
  drop_label difficulty:easy
  : >"$STUB/label-reread-fail"
  run_file_split
  [ "$status" -eq 0 ]
  [ "$output" = "transient" ]
  [ "$(retry_count)" -eq 1 ]
  grep -q -e '^issue create' "$STUB/log" && return 1
  true
}

@test "a failed second label read diverts a security finding and publishes nothing" {
  make_finding "$labelled_finding | .security = true"
  drop_label difficulty:easy
  : >"$STUB/label-reread-fail"
  run_file_split
  [ "$status" -eq 0 ]
  case "$output" in
    "diverted 1 "*) ;;
    *) echo "$output"; return 1 ;;
  esac
  [ "$(record_count)" -eq 1 ]
  grep -q -e '^issue create' "$STUB/log" && return 1
  grep -q 'SENTINEL' "$STUB/log" && return 1
  grep -q 'SENTINEL' <<<"$stderr" && return 1
  true
}

# --- severity:investigate ------------------------------------------------------

investigate_filter='.severity = "investigate" | .investigate_question = "QUESTION-SENTINEL" | .investigate_settled_by = "SETTLED-SENTINEL"'

@test "an investigate finding files with severity:investigate and the research block" {
  make_finding "$investigate_filter"
  run_file
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  grep -q -e '--label tech-debt --label severity:investigate' "$STUB/log"
  jq -e '.[0].body | contains("<!-- gaia-investigate: v1 -->\n**Question:** QUESTION-SENTINEL\n**Settled by:** SETTLED-SENTINEL\n")' "$STUB/open.json" >/dev/null
}

@test "issue_severity Investigate grades the filing the same way" {
  make_finding "$investigate_filter | del(.severity) | .issue_severity = \"Investigate\""
  run_file
  [ "$status" -eq 0 ]
  grep -q -e '--label severity:investigate' "$STUB/log"
}

@test "an Investigate issue_severity over a critical severity still screens as security and diverts off a private repository" {
  printf 'PUBLIC\n' >"$STUB/visibility"
  make_finding "$investigate_filter | .severity = \"critical\" | .issue_severity = \"Investigate\""
  run_file
  [ "$status" -eq 0 ]
  case "$output" in
    "diverted 1 "*) ;;
    *) echo "$output"; return 1 ;;
  esac
  has_write_call && return 1
  true
}

@test "a multi-line question or settled-by is folded onto its one block line" {
  make_finding "$investigate_filter | .investigate_question = \"first\n  second\""
  run_file
  [ "$status" -eq 0 ]
  jq -e '.[0].body | contains("**Question:** first second\n")' "$STUB/open.json" >/dev/null
}

@test "an investigate finding without a question or a settled-by is refused by name and files nothing" {
  local filter reason
  while IFS='|' read -r filter reason; do
    reset_state
    make_finding "$investigate_filter | $filter"
    run_file_split
    [ "$status" -eq 1 ] || { echo "$filter: status $status"; return 1; }
    [ "$output" = "failed $reason" ] || { echo "$filter: $output"; return 1; }
    [ "$(jq -r '.outcome' "$OUTCOMES")" = failed ] || { echo "$filter: outcome"; return 1; }
    grep -q '^issue create' "$STUB/log" && { echo "$filter: created"; return 1; }
  done <<CASES
del(.investigate_question)|missing-investigate-question
.investigate_question = "  "|missing-investigate-question
.investigate_question = 7|missing-investigate-question
del(.investigate_settled_by)|missing-investigate-settled-by
.investigate_settled_by = ""|missing-investigate-settled-by
CASES
  true
}

@test "the research fields on a graded finding are refused and file nothing" {
  local filter
  for filter in '.investigate_question = "Q"' '.investigate_settled_by = "S"' '.severity = "minor" | .investigate_question = "Q" | .investigate_settled_by = "S"'; do
    reset_state
    make_finding "$filter"
    run_file_split
    [ "$status" -eq 1 ] || { echo "$filter: status $status"; return 1; }
    [ "$output" = "failed investigate-fields-on-graded-finding" ] || { echo "$filter: $output"; return 1; }
    grep -q '^issue create' "$STUB/log" && { echo "$filter: created"; return 1; }
  done
  true
}

@test "a full investigate queue refuses the filing and passes the cap's reasons through" {
  printf '[{"number":31,"title":"a"},{"number":32,"title":"b"},{"number":33,"title":"c"}]\n' >"$STUB/investigate.json"
  make_finding "$investigate_filter"
  run --separate-stderr bash "$SCRIPT" file --finding "$FINDING" --outcome-file "$OUTCOMES" --repo owner/name
  [ "$status" -eq 1 ]
  [ "$output" = "failed investigate-cap" ]
  grep -q 'investigate-cap-reached' <<<"$stderr"
  grep -q '#31 #32 #33' <<<"$stderr"
  grep -q 'grade this finding yourself' <<<"$stderr"
  grep -q '^issue create' "$STUB/log" && return 1
  true
}

@test "the investigate cap reads the queue of the pinned repository" {
  make_finding "$investigate_filter"
  run_file
  [ "$status" -eq 0 ]
  grep -q -e '^issue list --repo owner/name --label tech-debt --label severity:investigate' "$STUB/log"
}

@test "a cap check that cannot reach the tracker is advisory and the filing proceeds" {
  touch "$STUB/investigate-fail"
  make_finding "$investigate_filter"
  run --separate-stderr bash "$SCRIPT" file --finding "$FINDING" --outcome-file "$OUTCOMES" --repo owner/name
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
  grep -q 'investigate' <<<"$stderr"
}

@test "a graded finding never reads the investigate queue" {
  run_file
  [ "$status" -eq 0 ]
  grep -q 'severity:investigate' "$STUB/log" && return 1
  true
}

# --- repo pinning, tools, usage ------------------------------------------------

@test "every gh call carries the same --repo" {
  run_file
  local unpinned
  unpinned="$(grep -v -e '--repo owner/name' -e '^repo view owner/name ' -e '^api --paginate repos/owner/name/' "$STUB/log" | wc -l | tr -d ' ')"
  [ "$unpinned" -eq 0 ]
  [ "$(wc -l <"$STUB/log" | tr -d ' ')" -gt 5 ]
}

@test "a run without --repo resolves it once and pins it" {
  run bash "$SCRIPT" file --finding "$FINDING" --outcome-file "$OUTCOMES"
  [ "$status" -eq 0 ]
  [ "$(grep -c -e '--json nameWithOwner' "$STUB/log")" -eq 1 ]
  [ "$(grep -v -e '--json nameWithOwner' "$STUB/log" | grep -v -e '--repo owner/name' | grep -v '^api --paginate repos/owner/name/' | grep -vc '^repo view owner/name ')" -eq 0 ]
}

@test "a missing jq exits 3 with a message" {
  local lean="$BATS_TEST_TMPDIR/lean" tool
  mkdir -p "$lean"
  for tool in bash dirname cat mktemp rm; do
    ln -s "$(command -v "$tool")" "$lean/$tool"
  done
  run env PATH="$lean" bash "$SCRIPT" screen --finding "$FINDING"
  [ "$status" -eq 3 ]
  grep -q 'jq' <<<"$output"
}

@test "an unreadable finding exits 3 and an unknown subcommand exits 2" {
  run bash "$SCRIPT" screen --finding "$BATS_TEST_TMPDIR/absent.json"
  [ "$status" -eq 3 ]
  printf 'not json' >"$BATS_TEST_TMPDIR/bad.json"
  run bash "$SCRIPT" file --finding "$BATS_TEST_TMPDIR/bad.json" --outcome-file "$OUTCOMES" --repo owner/name
  [ "$status" -eq 3 ]
  run bash "$SCRIPT" nonsense
  [ "$status" -eq 2 ]
}

@test "a finding with an absent, empty or non-string member exits 3 before any gh call or outcome line" {
  local filter
  for filter in 'del(.member)' '.member = ""' '.member = 7' '.member = null'; do
    reset_state
    make_finding "$filter"
    run_file
    [ "$status" -eq 3 ] || { echo "$filter: status $status"; return 1; }
    grep -q 'member' <<<"$output" || { echo "$filter: no member reason"; return 1; }
    [ ! -e "$OUTCOMES" ] || { echo "$filter: outcome written"; return 1; }
    [ ! -s "$STUB/log" ] || { echo "$filter: gh was called"; return 1; }
  done
}

@test "the full filing path runs under the system bash (3.2 on macOS) with set -u" {
  [ -x /bin/bash ] || skip "no /bin/bash"
  run /bin/bash "$SCRIPT" file --finding "$FINDING" --outcome-file "$OUTCOMES" --repo owner/name
  [ "$status" -eq 0 ]
  [ "$output" = "filed 101" ]
}

# --- authorship refusal --------------------------------------------------------

# build_fixture: a repository holding a copy of the script and the libraries it
# sources, a default branch `main` and a `feature` branch that edits line 5 of
# app/a.ts. The suite's other cases run against the real checkout, so these
# cases need a tree whose committed diff they control. Leaves main checked out.
build_fixture() {
  FIX="$BATS_TEST_TMPDIR/fixture"
  FIX_SCRIPT="$FIX/.gaia/scripts/file-tech-debt.sh"
  mkdir -p "$FIX/app" "$FIX/.gaia/scripts"
  git -C "$FIX" init -q -b main
  git -C "$FIX" config user.name tester
  git -C "$FIX" config user.email tester@example.com
  git -C "$FIX" config commit.gpgsign false
  seq 1 12 | sed 's/^/line /' >"$FIX/app/a.ts"
  local script_name
  for script_name in file-tech-debt.sh main-root-lib.sh debt-dedup.sh check-debt-issue-metadata.sh \
    branch-name-lib.sh debt-source-lib.sh debt-list-lib.sh branch-authorship-lib.sh; do
    cp "$REAL_ROOT/.gaia/scripts/$script_name" "$FIX/.gaia/scripts/"
  done
  mkdir -p "$FIX/.gaia/cli"
  cp "$REAL_ROOT/.gaia/cli/gaia" "$FIX/.gaia/cli/"
  git -C "$FIX" add -A
  git -C "$FIX" commit -q -m base
  git -C "$FIX" checkout -q -b feature
  seq 1 12 | sed 's/^/line /;s/^line 5$/line 5 edited/' >"$FIX/app/a.ts"
  git -C "$FIX" commit -q -am edit
  git -C "$FIX" checkout -q main
}

run_fixture_file() {
  run --separate-stderr bash "${FIX_SCRIPT_OVERRIDE:-$FIX_SCRIPT}" file --finding "$FINDING" --outcome-file "$OUTCOMES" --repo owner/name "$@"
}

assert_refused_authored() {
  [ "$status" -eq 0 ]
  [ "$output" = refused-authored ]
  [[ "$stderr" == *"never waived"* ]]
  grep -qF criterion <<<"$stderr"
  [[ "$stderr" == *"Findings on lines the branch wrote"* ]]
  [ "$(jq -r '.outcome' "$OUTCOMES")" = refused-authored ]
  [ ! -s "$STUB/log" ]
}

@test "an authored line on a feature branch creates no issue and names the section that disposes of it" {
  build_fixture
  git -C "$FIX" checkout -q feature
  make_finding '.line = 5'
  run_fixture_file
  assert_refused_authored
  [ "$(jq -r '.issue' "$OUTCOMES")" = null ]
}

@test "the subject is the tree holding the script: a linked worktree beside a main checkout on the default branch is refused" {
  build_fixture
  local linked="$BATS_TEST_TMPDIR/linked"
  git -C "$FIX" worktree add -q "$linked" feature
  make_finding '.line = 5'
  cd "$linked" || return 1
  FIX_SCRIPT="$linked/.gaia/scripts/file-tech-debt.sh"
  run_fixture_file
  assert_refused_authored
  # The guard can fail: with the subject swapped for the main checkout's root
  # the same finding files.
  local mutant="$linked/.gaia/scripts/file-tech-debt-mutant.sh"
  sed 's/gaia_authorship_site_state "\$authorship_subject"/gaia_authorship_site_state "$root"/' "$FIX_SCRIPT" >"$mutant"
  cmp -s "$mutant" "$FIX_SCRIPT" && return 1
  rm -f "$OUTCOMES" "$STUB/log"
  FIX_SCRIPT_OVERRIDE="$mutant" run_fixture_file
  [ "$output" = "filed 101" ]
}

@test "an unchanged line in an edited file files with no authorship note, and the line inside the hunk is refused" {
  build_fixture
  git -C "$FIX" checkout -q feature
  make_finding '.line = 10'
  run_fixture_file
  [ "$output" = "filed 101" ]
  [ "$(jq -r 'has("authorship")' "$OUTCOMES")" = false ]
  reset_state
  make_finding '.line = 5'
  run_fixture_file
  assert_refused_authored
}

@test "the outcome of a filing whose authorship was computed has exactly the base key set" {
  build_fixture
  git -C "$FIX" checkout -q feature
  make_finding '.line = 10'
  run_fixture_file
  jq -e -s 'all(.[]; (keys | sort) == ["disposition","issue","key","outcome","record"])' "$OUTCOMES" >/dev/null
}

@test "any line on the default branch files" {
  build_fixture
  make_finding '.line = 5'
  run_fixture_file
  [ "$output" = "filed 101" ]
  [ "$(jq -r 'has("authorship")' "$OUTCOMES")" = false ]
}

@test "an uncommitted edit on an otherwise unchanged line files" {
  build_fixture
  git -C "$FIX" checkout -q feature
  sed 's/^line 10$/line 10 dirty/' "$FIX/app/a.ts" >"$FIX/app/a.ts.next"
  mv "$FIX/app/a.ts.next" "$FIX/app/a.ts"
  make_finding '.line = 10'
  run_fixture_file
  [ "$output" = "filed 101" ]
}

@test "a file-level finding on a changed path is refused" {
  build_fixture
  git -C "$FIX" checkout -q feature
  make_finding '.line = 0'
  run_fixture_file
  assert_refused_authored
}

@test "a finding naming another source branch on an authored site is still refused" {
  build_fixture
  git -C "$FIX" checkout -q feature
  make_finding '.line = 5 | .source_branch = "some/other-branch"'
  run_fixture_file
  assert_refused_authored
}

@test "a security-class finding on an authored line diverts on every non-private read and files on PRIVATE, never testing authorship" {
  build_fixture
  git -C "$FIX" checkout -q feature
  local visibility
  for visibility in PUBLIC INTERNAL EMPTY FAIL; do
    reset_state
    printf '%s\n' "$visibility" >"$STUB/visibility"
    make_finding '.line = 5 | .security = true'
    run_fixture_file
    [ "$status" -eq 0 ] || { echo "$visibility: status $status"; return 1; }
    [[ "$output" == "diverted 1 "* ]] || { echo "$visibility: $output"; return 1; }
    [ "$(jq -r '.outcome' "$OUTCOMES")" = diverted ] || return 1
    has_write_call && { echo "$visibility: gh write"; return 1; }
    [[ "$output$stderr" != *SENTINEL* ]] || return 1
  done
  reset_state
  printf 'PRIVATE\n' >"$STUB/visibility"
  make_finding '.line = 5 | .security = true'
  run_fixture_file
  [ "$output" = "filed 101" ]
}

@test "a site whose authorship cannot be computed files and the outcome says it was unchecked" {
  build_fixture
  git -C "$FIX" checkout -q --detach feature
  git -C "$FIX" branch -q -D main
  make_finding '.line = 5'
  run_fixture_file
  [ "$output" = "filed 101" ]
  [ "$(jq -r '.authorship' "$OUTCOMES")" = unchecked ]
}

@test "a retained retry copy for a site that has since become authored is refused and removed" {
  build_fixture
  git -C "$FIX" checkout -q feature
  make_finding '.line = 5'
  local key_hash
  key_hash="$(printf '%s' '<!-- gaia-debt-key: v1 class=holistic/swallowed-error path=app/a.ts line=5 -->' | shasum -a 256 | cut -d' ' -f1)"
  mkdir -p "$BATS_TEST_TMPDIR/run/filing-retry"
  cp "$FINDING" "$BATS_TEST_TMPDIR/run/filing-retry/$key_hash.json"
  [ "$(retry_count)" -eq 1 ]
  run_fixture_file
  assert_refused_authored
  [ "$(retry_count)" -eq 0 ]
}

@test "no flag and no environment variable bypasses the refusal" {
  build_fixture
  git -C "$FIX" checkout -q feature
  make_finding '.line = 5'
  run_fixture_file --allow-authored
  [ "$status" -eq 2 ]
  [ ! -e "$OUTCOMES" ]
  GAIA_ALLOW_AUTHORED=1 GAIA_AUTHORSHIP=off GAIA_AUTHORSHIP_BYPASS=1 run_fixture_file
  assert_refused_authored
}

