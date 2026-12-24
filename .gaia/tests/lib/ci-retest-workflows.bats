#!/usr/bin/env bats

# The three workflows that retest only what changed since a pull request's last
# green run: what makes the required check green, what that run records for the
# next push, and what the next push reads.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  WORKFLOWS="$REPO_ROOT/.github/workflows"
  RESOLVER="$REPO_ROOT/.github/audit/resolve-check-base.sh"
}

require_yaml_parser() {
  if command -v python3 >/dev/null 2>&1 && python3 -c 'import yaml' >/dev/null 2>&1; then
    return 0
  fi
  [ -z "${CI:-}" ] || { echo "python3 with PyYAML is missing in CI" >&2; return 1; }
  skip "needs python3 with PyYAML"
}

# One `<workflow>|<job that carries the required name>|<required name>|<job whose
# legs it adjudicates>` line per workflow.
retesting_checks() {
  printf '%s\n' \
    'audit-ci-tests.yml|audit-ci-tests|Audit CI Tests|shards' \
    'cli-tests.yml|vitest|Vitest (.gaia/cli)|cli-tests' \
    'tests.yml|vitest-and-playwright|Vitest and Playwright|tests'
}

# field <workflow> <python expression over `jobs`>
field() {
  python3 -c 'import sys, yaml
jobs = yaml.safe_load(open(sys.argv[1]))["jobs"]
print(eval(sys.argv[2]))' "$WORKFLOWS/$1" "$2"
}

# bats test_tags=whole-tree,protected
@test "each required check fails unless its legs concluded success (case table: success, failure, cancelled, skipped, empty)" {
  require_yaml_parser
  local workflow job name legs result body variable checked=0
  while IFS='|' read -r workflow job name legs; do
    [ "$(field "$workflow" "jobs['$job']['name']")" = "$name" ]
    grep -q '^always()' <<<"$(field "$workflow" "jobs['$job']['if']")"
    grep -qF "'$legs'" <<<"$(field "$workflow" "jobs['$job']['needs']")"
    body="$(field "$workflow" "[s['run'] for s in jobs['$job']['steps'] if any('needs.$legs.result' in str(v) for v in (s.get('env') or {}).values())][0]")"
    variable="$(field "$workflow" "[k for s in jobs['$job']['steps'] for k, v in (s.get('env') or {}).items() if 'needs.$legs.result' in str(v)][0]")"
    for result in success failure cancelled skipped ''; do
      # The audit check reads its release job too, which passes here so that each
      # case varies the legs alone.
      run env RELEASE_RESULT=success "$variable=$result" bash -c "$body"
      if [ "$result" = success ]; then
        [ "$status" -eq 0 ] || { echo "$workflow: success did not pass: $output"; return 1; }
      else
        [ "$status" -ne 0 ] || { echo "$workflow: '$result' passed"; return 1; }
        grep -qF '::error::' <<<"$output"
      fi
      checked=$((checked + 1))
    done
  done < <(retesting_checks)
  [ "$checked" -eq 15 ]
}

# bats test_tags=whole-tree
@test "each Node-matrix required check marks cancelled legs, under the title the audit driver reads, and no other result (case table: success, failure, cancelled, skipped, empty)" {
  require_yaml_parser
  local workflow job name legs title body result checked=0
  title="$(sed -n "s/^const CANCELLED_LEGS_TITLE = '\(.*\)';$/\1/p" "$REPO_ROOT/.gaia/cli/src/audit/ci-checks.ts")"
  [ -n "$title" ]
  while IFS='|' read -r workflow job name legs; do
    [ "$legs" != shards ] || continue
    body="$(field "$workflow" "jobs['$job']['steps'][0]['run']")"
    for result in success failure cancelled skipped ''; do
      run env SUITES_RESULT="$result" bash -c "$body"
      if [ "$result" = cancelled ]; then
        grep -qF "::notice title=$title::" <<<"$output"
      elif grep -qF "::notice title=$title::" <<<"$output"; then
        echo "$workflow: '$result' was marked as cancelled"
        return 1
      fi
      checked=$((checked + 1))
    done
  done < <(retesting_checks)
  [ "$checked" -eq 10 ]
}

# bats test_tags=whole-tree
@test "each required check records the commit it tested, under the title and check name the lookup reads, and only when its legs tested it" {
  require_yaml_parser
  local workflow job name legs gate title record pattern
  title="$(sed -n "s/^RECORD_TITLE='\(.*\)'$/\1/p" "$RESOLVER")"
  [ -n "$title" ]
  while IFS='|' read -r workflow job name legs; do
    record="$(field "$workflow" "jobs['$job']['steps'][-1]['run']")"
    [ "$(TESTED_COMMIT=abc bash -c "$record")" = "::notice title=$title::abc" ]
    # shellcheck disable=SC2016 # a workflow expression
    [ "$(field "$workflow" "jobs['$job']['steps'][-1]['env']['TESTED_COMMIT']")" = '${{ github.sha }}' ]
    pattern="--pull-request \"\\\$PULL_REQUEST\" --print (tested|commit) '$(sed 's/[().]/\\&/g' <<<"$name")'"
    [ "$(grep -cE -- "$pattern" "$WORKFLOWS/$workflow")" -eq 1 ]
  done < <(retesting_checks)

  [ "$(field audit-ci-tests.yml "jobs['audit-ci-tests']['steps'][-1]['if']")" = "needs.shards.result == 'success'" ]
  while IFS='|' read -r workflow job legs gate; do
    [ "$(field "$workflow" "jobs['$job']['steps'][-1]['if']")" = "needs.$legs.outputs.tested_pinned == 'true' && needs.$legs.outputs.tested_26 == 'true'" ]
    # Both legs exist, and each reports in its last step, so an earlier failure
    # leaves nothing to record.
    [ "$(field "$workflow" "jobs['$legs']['strategy']['matrix']['node']")" = "['pinned', '26']" ]
    [ "$(field "$workflow" "jobs['$legs']['steps'][-1]['id']")" = tested ]
    [ "$(field "$workflow" "jobs['$legs']['steps'][-1]['if']")" = "$gate" ]
  done <<'EOF'
cli-tests.yml|vitest|cli-tests|steps.release.outputs.fast != 'true'
tests.yml|vitest-and-playwright|tests|steps.chore-deps.outputs.skip == 'false'
EOF
}

# A leg's plan and its run step must read one change, capped at the whole pull
# request.
# bats test_tags=whole-tree
@test "every change-scoped command of the shards job compares with the chosen commit, within the whole pull request" {
  require_yaml_parser
  local commands command_count
  # shellcheck disable=SC2016 # the workflow's own variables
  commands="$(grep -E 'bats-shards\.sh (plan|run-for-change) "\$SHARD"' "$WORKFLOWS/audit-ci-tests.yml" | grep -v -- '--full')"
  command_count="$(grep -c . <<<"$commands")"
  [ "$command_count" -ge 2 ]
  # shellcheck disable=SC2016
  [ "$(grep -cF -- '"$SHARD" --within "$MERGE_COMMIT^1..$MERGE_COMMIT" "$CHANGE_BASE" "$MERGE_COMMIT"' <<<"$commands")" -eq "$command_count" ]
  [ "$(field audit-ci-tests.yml "sum(1 for s in jobs['shards']['steps'] if (s.get('env') or {}).get('CHANGE_BASE') == '\${{ steps.change.outputs.base }}')")" -eq "$command_count" ]
  # With an earlier green run the plan decides, never the whole-shard flag.
  # shellcheck disable=SC2016
  [ "$(field audit-ci-tests.yml "[s['env']['FULL_RUN'] for s in jobs['shards']['steps'] if s.get('id') == 'selection'][0]")" = '${{ (steps.filter.outputs.code == '"'true'"' && steps.change.outputs.tested == '"''"') || github.event_name == '"'push'"' || github.event_name == '"'workflow_dispatch'"' }}' ]
}

# The sharder and selector are under test, so a push that changes them must not
# be planned by them.
# bats test_tags=whole-tree,protected
@test "the plan step runs the whole shard for a code file changed since the base or a changed base chooser, whatever the sharder would plan (case table)" {
  require_yaml_parser
  local body repository base head full_run selection code_files expected checked=0
  body="$(field audit-ci-tests.yml "[s['run'] for s in jobs['shards']['steps'] if s.get('id') == 'selection'][0]")"
  repository="$BATS_TEST_TMPDIR/repository"
  git init -q "$repository"
  mkdir -p "$repository/.gaia/tests"
  # shellcheck disable=SC2016 # the stub's own arguments
  printf 'case "$*" in *--full*) echo mode=full ;; *) echo mode=none ;; esac\n' >"$repository/.gaia/tests/bats-shards.sh"
  git -C "$repository" add -A
  git -C "$repository" -c user.name=t -c user.email=t@t commit -qm base
  base="$(git -C "$repository" rev-parse HEAD)"
  printf 'x\n' >"$repository/changed"
  git -C "$repository" add -A
  git -C "$repository" -c user.name=t -c user.email=t@t commit -qm head
  head="$(git -C "$repository" rev-parse HEAD)"

  # FULL_RUN | base-selection | code_files | expected mode
  while IFS='|' read -r full_run selection code_files expected; do
    : >"$BATS_TEST_TMPDIR/output"
    run env -C "$repository" SHARD=misc FULL_RUN="$full_run" BASE_SELECTION_CHANGED="$selection" \
      CODE_FILES="$code_files" CHANGE_BASE="$base" MERGE_COMMIT="$head" \
      GITHUB_OUTPUT="$BATS_TEST_TMPDIR/output" bash -c "$body"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(cat "$BATS_TEST_TMPDIR/output")" = "mode=$expected" ] \
      || { echo "$full_run|$selection|$code_files gave $(cat "$BATS_TEST_TMPDIR/output")"; return 1; }
    checked=$((checked + 1))
  done <<'EOF'
false|false|["changed"]|full
false|true|[]|full
true|false|[]|full
false|false|["other"]|none
false|false|[]|none
false|false||none
EOF
  [ "$checked" -eq 6 ]
}

# The rule: a filter arms the CLI suite when the whole pull request matches it
# and, with an earlier green run, the change since that run matches it too.
# bats test_tags=whole-tree
@test "the CLI suite arms on what both the whole pull request and the change since the last green run match" {
  require_yaml_parser
  local name upper
  [ "$(field cli-tests.yml "len(set(s['with']['filters'] for s in jobs['cli-tests']['steps'] if 'paths-filter' in s.get('uses', ''))), sum('paths-filter' in s.get('uses', '') for s in jobs['cli-tests']['steps'])")" = "(1, 2)" ]
  for name in code fitness; do
    upper="$(tr '[:lower:]' '[:upper:]' <<<"$name")"
    [ "$(field cli-tests.yml "[s['env']['$upper'] for s in jobs['cli-tests']['steps'] if s.get('id') == 'filter'][0]")" = "\${{ steps.whole-pull-request.outputs.$name == 'true' && (steps.change.outputs.tested == '' || steps.since-green.outputs.$name == 'true') }}" ]
  done
}
