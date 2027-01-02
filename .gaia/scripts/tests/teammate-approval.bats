#!/usr/bin/env bats
# teammate-approval.sh: what GitHub requires before a merge, and the one section
# of the protection rule it changes. Runs with a stub `gh` that logs each write.
#
# Assertion style per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SCRIPT="$REPO_ROOT/.gaia/scripts/teammate-approval.sh"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  export WRITES="$BATS_TEST_TMPDIR/writes"
  : >"$WRITES"
  # Applies the caller's own --jq filter to a canned answer, as gh does.
  cat >"$BATS_TEST_TMPDIR/bin/gh" <<'STUB'
#!/usr/bin/env bash
if [ "$1 $2" = 'pr list' ]; then
  case " $* " in *' --base trunk '*) ;; *) exit 2 ;; esac
  [ "$QUEUE" != FAIL ] || exit 1
  printf '%s\n' "$QUEUE"
  exit 0
fi
[ "$1" = api ] || exit 2
if [ "$2 $3" = '-X PATCH' ]; then
  [ "$4" = repos/acme/app/branches/trunk/protection/required_pull_request_reviews ] || exit 2
  body="$(cat)"
  jq -c . <<<"$body" >>"$WRITES"
  [ -z "${PATCH_FAILS:-}" ] || { echo 'gh: Validation Failed (HTTP 422)' >&2; exit 1; }
  jq -r "$8" <<<"${PATCH_ANSWER:-$body}"
  exit 0
fi
case "$2" in
  repos/acme/app) answer='{"default_branch":"trunk"}' ;;
  'repos/{owner}/{repo}/rules/branches/trunk?per_page=100' | 'repos/acme/app/rules/branches/trunk?per_page=100') answer="$RULES" ;;
  repos/acme/app/branches/trunk/protection)
    case "$RULE" in
      none) printf '%s' '{"message":"Branch not protected","status":"404"}'; echo 'gh: Branch not protected (HTTP 404)' >&2; exit 1 ;;
      denied) printf '%s' '{"message":"Not Found","status":"404"}'; echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
    esac
    printf '%s\n' "$RULE"
    exit 0
    ;;
  *) exit 2 ;;
esac
[ "$answer" != FAIL ] || exit 1
[ "$answer" != PLAN ] || { printf '%s' '{"message":"Upgrade to GitHub Pro or make this repository public to enable this feature.","status":"403"}'; exit 1; }
jq -r "$4" <<<"$answer"
STUB
  chmod +x "$BATS_TEST_TMPDIR/bin/gh"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  export RULES='[]' RULE='{}' QUEUE='[]'
}

# rule_with <count>, ruleset_with <count>
rule_with() { printf '{"required_pull_request_reviews":{"required_approving_review_count":%s}}' "$1"; }
ruleset_with() { printf '[{"type":"deletion"},{"type":"pull_request","parameters":{"required_approving_review_count":%s}}]' "$1"; }

run_script() {
  run --separate-stderr bash "$SCRIPT" "$1" --owner acme --repo app
}

@test "each mode answers for the rule and the rulesets it finds, and writes only what it has to (case table)" {
  local rule ruleset mode expected written
  while IFS='|' read -r rule ruleset mode expected written; do
    echo "case: $mode with rule $rule, ruleset $ruleset"
    : >"$WRITES"
    case "$rule" in none) RULE=none ;; bare) RULE='{"enforce_admins":{"enabled":false}}' ;; *) RULE="$(rule_with "$rule")" ;; esac
    case "$ruleset" in none) RULES='[]' ;; PLAN) RULES=PLAN ;; *) RULES="$(ruleset_with "$ruleset")" ;; esac
    run_script "$mode"
    [ "$status" -eq 0 ] || { echo "$output $stderr"; return 1; }
    [ "$(tr '\n' ' ' <<<"$output" | sed 's/ *$//')" = "$expected" ] || { echo "got: $output"; return 1; }
    [ "$(cat "$WRITES")" = "$written" ] || { echo "wrote: $(cat "$WRITES")"; return 1; }
  done <<'CASES'
0|none|status|rule 0|
bare|none|status|rule 0|
2|1|status|rule 2 ruleset 1|
none|none|status|no-rule|
none|1|status|no-rule ruleset 1|
0|PLAN|status|unavailable|
0|none|require|required|{"required_approving_review_count":1,"dismiss_stale_reviews":true}
bare|0|require|required|{"required_approving_review_count":1,"dismiss_stale_reviews":true}
1|none|require|kept 1|
2|none|require|kept 2|
0|1|require|kept 1|
none|1|require|kept 1|
none|none|require|no-rule|
0|PLAN|require|unavailable|
1|none|release|released|{"required_approving_review_count":0}
1|2|release|released ruleset 2|{"required_approving_review_count":0}
2|none|release|kept 2|
0|none|release|nothing|
none|none|release|nothing|
0|PLAN|release|nothing|
CASES
}

@test "what GitHub does not show or refuses is an error with no answer, never a state (case table)" {
  local name mode
  while IFS='|' read -r name mode; do
    echo "case: $name"
    RULE="$(rule_with 1)" RULES='[]' QUEUE='[]'
    unset PATCH_FAILS PATCH_ANSWER
    : >"$WRITES"
    case "$name" in
      rule-denied) RULE=denied ;;
      rulesets-unread) RULES=FAIL ;;
      patch-refused) export PATCH_FAILS=1 ;;
      patch-without-effect) export PATCH_ANSWER='{"required_approving_review_count":1}' ;;
      queue-unread) QUEUE=FAIL ;;
      queue-not-a-list) QUEUE='{}' ;;
      queue-cut-off) QUEUE="$(jq -nc '[range(1000) | {number: ., title: "x", autoMergeRequest: null}]')" ;;
    esac
    run_script "$mode"
    [ "$status" -eq 1 ] || { echo "exit $status: $output"; return 1; }
    [ -z "$output" ] || { echo "answered: $output"; return 1; }
    [ -n "$stderr" ] || return 1
    case "$name" in patch-*) ;; *) [ ! -s "$WRITES" ] || return 1 ;; esac
  done <<'CASES'
rule-denied|status
rule-denied|require
rulesets-unread|release
patch-refused|release
patch-without-effect|release
queue-unread|queued
queue-not-a-list|queued
queue-cut-off|queued
CASES
}

@test "queued lists only the pull requests with a queued merge" {
  QUEUE='[{"number":4,"title":"Add a page","autoMergeRequest":{"mergeMethod":"SQUASH"}},{"number":5,"title":"Other","autoMergeRequest":null}]'
  run_script queued
  [ "$status" -eq 0 ]
  [ "$output" = '#4 Add a page' ]
  QUEUE='[]'
  run_script queued
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}
