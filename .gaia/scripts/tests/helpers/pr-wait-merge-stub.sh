#!/usr/bin/env bash
# The gh stubs the pr-wait-merge*.bats suites share, and what they logged.
# Source it from `setup()`, with TEMPORARY_DIRECTORY set.
# shellcheck disable=SC2034 # the suites read the fixture values

# stub_gh <view-tsv> [checks-answer]
#
# Answers `gh pr view` with <view-tsv>, the tab-separated line the script's own
# --jq filter produces: state, mergeable, base branch and review decision. Later
# fields can be left out. With [checks-answer] given,
# `gh pr checks` prints it; omitted, `gh pr checks` prints nothing and exits
# non-zero, which is what gh really does before any check has registered.
#
# Every call is logged to argv.log, so a test can assert HOW MANY reads the
# script made. That is the only way to tell "it broke out of the loop" from
# "it ran every attempt and timed out", since both can print the same token.
stub_gh() {
  mkdir -p "$TEMPORARY_DIRECTORY/bin"
  printf '%s' "$1" >"$TEMPORARY_DIRECTORY/view.tsv"
  if [ "$#" -ge 2 ]; then
    printf '%s\n' "$2" >"$TEMPORARY_DIRECTORY/checks.txt"
  else
    rm -f "$TEMPORARY_DIRECTORY/checks.txt"
  fi
  cat >"$TEMPORARY_DIRECTORY/bin/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_DIRECTORY/argv.log"
case "$2" in
  view) cat "$STUB_DIRECTORY/view.tsv"; printf '\n' ;;
  checks)
    [ -f "$STUB_DIRECTORY/checks.txt" ] || exit 1
    cat "$STUB_DIRECTORY/checks.txt"
    ;;
  *) exit 1 ;;
esac
EOF
  chmod +x "$TEMPORARY_DIRECTORY/bin/gh"
  STUB_DIRECTORY="$TEMPORARY_DIRECTORY"
  export STUB_DIRECTORY
  PATH="$TEMPORARY_DIRECTORY/bin:$PATH"
  export PATH
}

# The number of `gh pr view` calls the stub logged.
#
# `|| true`, not `|| printf '0\n'`: on a file that exists with no match, grep
# prints `0` AND exits 1, so a printf fallback fires on top of grep's own
# output and this emits two lines. The `[ "$(view_calls)" -eq N ]` sites would
# then hand `[` a two-line operand and error with "integer expression
# expected" instead of failing on the count. The `2>/dev/null || true` pair
# still covers the file being absent, which is the case the fallback was for.
view_calls() {
  [ -f "$TEMPORARY_DIRECTORY/argv.log" ] || { printf '0\n'; return 0; }
  grep -c 'pr view' "$TEMPORARY_DIRECTORY/argv.log" 2>/dev/null || true
}

# The number of `gh pr checks` calls the stub logged. Same `|| true` reasoning
# as view_calls above.
checks_calls() {
  [ -f "$TEMPORARY_DIRECTORY/argv.log" ] || { printf '0\n'; return 0; }
  grep -c 'pr checks' "$TEMPORARY_DIRECTORY/argv.log" 2>/dev/null || true
}

# stub_required <view-tsv> <protection> <rulesets> <checks-json>
#
# The --until-green stub. <view-tsv> answers `gh pr view`. <protection> and
# <rulesets> answer the two `gh api` reads of the base branch's declared
# required checks, each as the post-filter text gh prints (one JSON-encoded
# context name per line); `-` makes that read fail. <checks-json> is the
# `--json name,bucket` list `gh pr checks` returns. Unlike with stub_gh,
# both checks reads, the failure read and the green read, run the script's own
# `--jq` filter through real jq over it, so the filters themselves are under
# test, not canned answers.
stub_required() {
  stub_gh "$1" 0
  printf '%s' "$2" >"$TEMPORARY_DIRECTORY/protection.txt"
  printf '%s' "$3" >"$TEMPORARY_DIRECTORY/rulesets.txt"
  printf '%s' "$4" >"$TEMPORARY_DIRECTORY/checks.json"
  cat >"$TEMPORARY_DIRECTORY/bin/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_DIRECTORY/argv.log"
answer_api() {
  [ "$(cat "$1")" = "-" ] && exit 1
  [ -s "$1" ] && { cat "$1"; printf '\n'; }
  exit 0
}
case "$1" in
  api)
    printf 'repo=%s\n' "${GH_REPO:-}" >>"$STUB_DIRECTORY/api-repo.log"
    case "$*" in
      */rules/branches/*) answer_api "$STUB_DIRECTORY/rulesets.txt" ;;
      */branches/*) answer_api "$STUB_DIRECTORY/protection.txt" ;;
      *) exit 1 ;;
    esac
    ;;
esac
case "$2" in
  view) cat "$STUB_DIRECTORY/view.tsv"; printf '\n' ;;
  checks)
    filter=""
    while [ "$#" -gt 0 ]; do
      [ "$1" = "--jq" ] && filter="$2"
      shift
    done
    [ "$(jq 'length' "$STUB_DIRECTORY/checks.json")" = 0 ] && {
      printf "no required checks reported on the 'feature' branch\n" >&2
      exit 1
    }
    jq -r "$filter" "$STUB_DIRECTORY/checks.json"
    ;;
  *) exit 1 ;;
esac
EOF
}

# A pull request on base `main`, open and mergeable.
open_on_main() {
  printf 'OPEN\tMERGEABLE\tmain'
}

# The two declared contexts the suites' fixtures use, as gh's --jq prints them.
TWO_DECLARED='"Shellcheck and bats"
"Audit CI Tests"'
BOTH_PASSED='[{"name":"Shellcheck and bats","bucket":"pass"},{"name":"Audit CI Tests","bucket":"pass"}]'
# The same two plus the audit status, declared through a ruleset.
WITH_AUDIT_DECLARED='"GAIA-Audit"
"Shellcheck and bats"
"Audit CI Tests"'
