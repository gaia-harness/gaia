#!/usr/bin/env bats

# The three workflows that retest only what changed since a pull request's last
# green run: what makes the required check green, what that run records for the
# next push, and what the next push reads.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=../helpers/require-yaml-parser.sh
  source "$REPO_ROOT/.gaia/tests/helpers/require-yaml-parser.sh"
  WORKFLOWS="$REPO_ROOT/.github/workflows"
  RESOLVER="$REPO_ROOT/.github/audit/resolve-check-base.sh"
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
  local workflow job name legs gate title record pattern lookup
  title="$(sed -n "s/^RECORD_TITLE='\(.*\)'$/\1/p" "$RESOLVER")"
  [ -n "$title" ]
  while IFS='|' read -r workflow job name legs; do
    record="$(field "$workflow" "jobs['$job']['steps'][-1]['run']")"
    [ "$(TESTED_COMMIT=abc TESTED_VITEST_PINNED=true TESTED_PLAYWRIGHT_PINNED=true TESTED_VITEST_26=true bash -c "$record")" = "::notice title=$title::abc" ]
    # shellcheck disable=SC2016 # a workflow expression
    [ "$(field "$workflow" "jobs['$job']['steps'][-1]['env']['TESTED_COMMIT']")" = '${{ github.sha }}' ]
    pattern="--pull-request \"\\\$PULL_REQUEST\" --head-commit \"\\\$HEAD_COMMIT\" --print (tested|commit) '$(sed 's/[().]/\\&/g' <<<"$name")'"
    [ "$(grep -cE -- "$pattern" "$WORKFLOWS/$workflow")" -eq 1 ]
    # The step gets the head under test, and its job may read what the lookup
    # reads: without `actions`, no record would ever count.
    lookup="[(j, s) for j in jobs.values() for s in j['steps'] if '--pull-request' in s.get('run', '')][0]"
    # shellcheck disable=SC2016 # a workflow expression
    [ "$(field "$workflow" "${lookup}[1]['env']['HEAD_COMMIT']")" = '${{ github.event.pull_request.head.sha }}' ]
    [ "$(field "$workflow" "[${lookup}[0]['permissions'].get(k) for k in ('actions', 'checks', 'pull-requests')]")" = "['read', 'read', 'read']" ]
  done < <(retesting_checks)

  [ "$(field audit-ci-tests.yml "jobs['audit-ci-tests']['steps'][-1]['if']")" = "needs.shards.result == 'success'" ]
  [ "$(field cli-tests.yml "jobs['vitest']['steps'][-1]['if']")" = "needs.cli-tests.outputs.tested_pinned == 'true' && needs.cli-tests.outputs.tested_26 == 'true'" ]
  # The app suite's record step decides in its script, from every leg's output.
  local leg variable variables=() overrides expected checked=0
  record="$(field tests.yml "jobs['vitest-and-playwright']['steps'][-1]['run']")"
  for leg in vitest_pinned playwright_pinned vitest_26; do
    variable="TESTED_$(tr '[:lower:]' '[:upper:]' <<<"$leg")"
    # shellcheck disable=SC2016 # a workflow expression
    [ "$(field tests.yml "jobs['vitest-and-playwright']['steps'][-1]['env']['$variable']")" = "\${{ needs.tests.outputs.tested_$leg }}" ]
    variables+=("$variable")
  done
  # Every leg tested it, then each one alone not.
  for leg in none "${variables[@]}"; do
    overrides=()
    for variable in "${variables[@]}"; do
      if [ "$variable" = "$leg" ]; then overrides+=("$variable="); else overrides+=("$variable=true"); fi
    done
    run env TESTED_COMMIT=abc "${overrides[@]}" bash -c "$record"
    [ "$status" -eq 0 ]
    expected=''
    [ "$leg" != none ] || expected="::notice title=$title::abc"
    [ "$output" = "$expected" ] || { echo "with $leg untested it recorded: $output"; return 1; }
    checked=$((checked + 1))
  done
  [ "$checked" -eq 4 ]
  local matrix
  while IFS='^' read -r workflow job legs matrix expected gate; do
    # Every leg exists, and each reports in its last step, so an earlier failure
    # leaves nothing to record.
    [ "$(field "$workflow" "$matrix")" = "$expected" ]
    [ "$(field "$workflow" "jobs['$legs']['steps'][-1]['id']")" = tested ]
    [ "$(field "$workflow" "jobs['$legs']['steps'][-1]['if']")" = "$gate" ]
  done <<'EOF'
cli-tests.yml^vitest^cli-tests^jobs['cli-tests']['strategy']['matrix']['node']^['pinned', '26']^steps.release.outputs.fast != 'true'
tests.yml^vitest-and-playwright^tests^[(leg['suite'], leg['node']) for leg in jobs['tests']['strategy']['matrix']['include']]^[('vitest', 'pinned'), ('vitest', '26'), ('playwright', 'pinned')]^steps.chore-deps.outputs.skip == 'false'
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
  # With an earlier green run the expression alone never forces a whole run; the
  # step body still can.
  # shellcheck disable=SC2016
  [ "$(field audit-ci-tests.yml "[s['env']['FULL_RUN'] for s in jobs['shards']['steps'] if s.get('id') == 'selection'][0]")" = '${{ (steps.filter.outputs.code == '"'true'"' && steps.change.outputs.tested == '"''"') || github.event_name == '"'push'"' || github.event_name == '"'workflow_dispatch'"' }}' ]
}

# The sharder and selector are under test, so a push that changes them must not
# be planned by them.
# bats test_tags=whole-tree,protected
@test "the plan step runs the whole shard for a code file changed since the base or a changed base chooser, whatever the sharder would plan (case table)" {
  require_yaml_parser
  local body repository base head full_run selection code_files expected reason event checked=0
  body="$(field audit-ci-tests.yml "[s['run'] for s in jobs['shards']['steps'] if s.get('id') == 'selection'][0]")"
  repository="$BATS_TEST_TMPDIR/repository"
  git init -q "$repository"
  git -C "$repository" config commit.gpgsign false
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

  # event | FULL_RUN | base-selection | code_files | expected mode | logged reason
  while IFS='|' read -r event full_run selection code_files expected reason; do
    : >"$BATS_TEST_TMPDIR/output"
    run env GITHUB_EVENT_NAME="$event" SHARD=misc FULL_RUN="$full_run" BASE_SELECTION_CHANGED="$selection" \
      CODE_FILES="$code_files" CHANGE_BASE="$base" MERGE_COMMIT="$head" \
      GITHUB_OUTPUT="$BATS_TEST_TMPDIR/output" bash -c 'cd "$1" && bash -c "$2"' _ "$repository" "$body"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(cat "$BATS_TEST_TMPDIR/output")" = "mode=$expected" ] \
      || { echo "$full_run|$selection|$code_files gave $(cat "$BATS_TEST_TMPDIR/output")"; return 1; }
    if [ -n "$reason" ]; then
      grep -qF -- "planning the whole shard: $reason" <<<"$output" \
        || { echo "$full_run|$selection|$code_files logged: $output"; return 1; }
    elif [ "$expected" = full ]; then
      echo "a whole run needs the reason it logs"
      return 1
    fi
    checked=$((checked + 1))
  done <<'EOF'
pull_request|false|false|["changed"]|full|a file the code filter matched changed since
pull_request|false|true|[]|full|the pull request changes how the commit to compare with is chosen
pull_request|true|false|["changed"]|full|the code filter matched, with no commit of an earlier green run to compare with
push|true|||full|a push run does not select from a change
workflow_dispatch|true|||full|a workflow_dispatch run does not select from a change
pull_request|false|false|["other"]|none|
pull_request|false|false|[]|none|
pull_request|false|false||none|
EOF
  [ "$checked" -eq 8 ]

  # A filter that matched and listed nothing is broken wiring, so it plans whole.
  : >"$BATS_TEST_TMPDIR/output"
  run env SHARD=misc FULL_RUN=false BASE_SELECTION_CHANGED=false CODE_CHANGED=true \
    CODE_FILES= CHANGE_BASE="$base" MERGE_COMMIT="$head" \
    GITHUB_OUTPUT="$BATS_TEST_TMPDIR/output" bash -c 'cd "$1" && bash -c "$2"' _ "$repository" "$body"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
  [ "$(cat "$BATS_TEST_TMPDIR/output")" = mode=full ]
  grep -qF -- "planning the whole shard: the code filter matched and listed no file" <<<"$output"
}

# The plan step's inputs come from the filter step by name, and a renamed output
# expands to an empty string with nothing red.
# bats test_tags=whole-tree
@test "the plan step reads the code and base-selection outputs, listed as JSON, of filters that name what chooses the base" {
  require_yaml_parser
  local selection filter="[s for s in jobs['shards']['steps'] if s.get('id') == 'filter'][0]['with']"
  selection="[s['env'] for s in jobs['shards']['steps'] if s.get('id') == 'selection'][0]"
  [ "$(field audit-ci-tests.yml "${filter}['list-files']")" = json ]
  # shellcheck disable=SC2016 # workflow expressions
  {
    [ "$(field audit-ci-tests.yml "${selection}['CODE_CHANGED']")" = '${{ steps.filter.outputs.code }}' ]
    [ "$(field audit-ci-tests.yml "${selection}['CODE_FILES']")" = '${{ steps.filter.outputs.code_files }}' ]
    [ "$(field audit-ci-tests.yml "${selection}['BASE_SELECTION_CHANGED']")" = '${{ steps.filter.outputs.base-selection }}' ]
  }
  [ "$(field audit-ci-tests.yml "'code' in yaml.safe_load(${filter}['filters'])")" = True ]
  [ "$(field audit-ci-tests.yml "sorted(yaml.safe_load(${filter}['filters'])['base-selection'])")" = \
    "['.gaia/tests/ci-change-base.sh', '.github/audit/resolve-check-base.sh', '.github/workflows/audit-ci-tests.yml']" ]
}

# The rule: a pull request that changes how the base is chosen is compared whole,
# without running the chooser it changes.
# bats test_tags=whole-tree,protected
@test "the CLI suite ignores the earlier green run when the pull request changes what chooses the base (case table: changed, unchanged)" {
  require_yaml_parser
  local body selection changed expected stub="$BATS_TEST_TMPDIR/cli-chooser" checked=0
  body="$(field cli-tests.yml "[s['run'] for s in jobs['cli-tests']['steps'] if s.get('id') == 'change'][0]")"
  selection="[s['env']['BASE_SELECTION_CHANGED'] for s in jobs['cli-tests']['steps'] if s.get('id') == 'change'][0]"
  # shellcheck disable=SC2016 # a workflow expression
  [ "$(field cli-tests.yml "$selection")" = '${{ steps.whole-pull-request.outputs.base-selection }}' ]
  [ "$(field cli-tests.yml "sorted(yaml.safe_load([s for s in jobs['cli-tests']['steps'] if s.get('id') == 'whole-pull-request'][0]['with']['filters'])['base-selection'])")" = \
    "['.gaia/tests/ci-change-base.sh', '.github/audit/resolve-check-base.sh', '.github/workflows/cli-tests.yml']" ]
  mkdir -p "$stub/.gaia/tests" "$stub/.github/audit"
  # shellcheck disable=SC2016 # the stub's own variables
  printf 'echo tested=stub >>"$1"\n' >"$stub/.gaia/tests/ci-change-base.sh"
  printf 'echo stub\n' >"$stub/.github/audit/resolve-check-base.sh"
  while IFS='|' read -r changed expected; do
    : >"$BATS_TEST_TMPDIR/output"
    run env BASE_SELECTION_CHANGED="$changed" PULL_REQUEST=1 HEAD_COMMIT= GITHUB_OUTPUT="$BATS_TEST_TMPDIR/output" \
      bash -c 'cd "$1" && bash -c "$2"' _ "$stub" "$body"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(cat "$BATS_TEST_TMPDIR/output")" = "$expected" ] \
      || { echo "$changed gave $(cat "$BATS_TEST_TMPDIR/output")"; return 1; }
    checked=$((checked + 1))
  done <<'EOF'
true|tested=
false|tested=stub
EOF
  [ "$checked" -eq 2 ]
}

# The same rule for the app suite, which finds the change with git itself.
# bats test_tags=whole-tree,protected
@test "the app suite compares the whole pull request when it changes what chooses the base (case table: resolver, workflow, neither, unreadable)" {
  require_yaml_parser
  local body repository case_name path expected reason checked=0
  body="$(field tests.yml "[s['run'] for s in jobs['tests']['steps'] if s.get('id') == 'base'][0]")"
  # A stock Mac has no `timeout`, so the step would never reach the resolver.
  mkdir -p "$BATS_TEST_TMPDIR/app-bin"
  # shellcheck disable=SC2016 # the stub's own arguments
  printf '#!/bin/sh\nshift\nexec "$@"\n' >"$BATS_TEST_TMPDIR/app-bin/timeout"
  chmod +x "$BATS_TEST_TMPDIR/app-bin/timeout"
  while IFS='|' read -r case_name path expected reason; do
    repository="$BATS_TEST_TMPDIR/app-$case_name"
    git init -q "$repository"
    git -C "$repository" config commit.gpgsign false
    mkdir -p "$repository/.github/audit" "$repository/.github/workflows"
    printf 'echo green\n' >"$repository/.github/audit/resolve-check-base.sh"
    : >"$repository/.github/workflows/tests.yml"
    git -C "$repository" add -A
    git -C "$repository" -c user.name=t -c user.email=t@t commit -qm base
    [ "$case_name" = unreadable ] || git -C "$repository" update-ref refs/remotes/origin/main HEAD
    printf '# x\n' >>"$repository/$path"
    git -C "$repository" add -A
    git -C "$repository" -c user.name=t -c user.email=t@t commit -qm head
    : >"$BATS_TEST_TMPDIR/output"
    run env PATH="$BATS_TEST_TMPDIR/app-bin:$PATH" PULL_REQUEST=1 HEAD_COMMIT= GITHUB_BASE_REF=main GITHUB_OUTPUT="$BATS_TEST_TMPDIR/output" \
      bash -c 'cd "$1" && bash -c "$2"' _ "$repository" "$body"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(cat "$BATS_TEST_TMPDIR/output")" = "base=$expected" ] \
      || { echo "$case_name gave $(cat "$BATS_TEST_TMPDIR/output")"; return 1; }
    if [ "$expected" != green ]; then
      grep -qF -- "comparing the whole pull request: $reason" <<<"$output" \
        || { echo "$case_name logged: $output"; return 1; }
    fi
    checked=$((checked + 1))
  done <<'EOF'
resolver|.github/audit/resolve-check-base.sh|refs/remotes/origin/main|it changes how
workflow|.github/workflows/tests.yml|refs/remotes/origin/main|it changes how
neither|other|green|
unreadable|other|refs/remotes/origin/main|git could not read
EOF
  [ "$checked" -eq 4 ]
}

# bats test_tags=whole-tree
@test "a lookup that is cut off leaves the whole pull request, and the log says so, never that no green run exists (case table)" {
  require_yaml_parser
  local workflow job step expected body repository="$BATS_TEST_TMPDIR/cut-off" bin="$BATS_TEST_TMPDIR/cut-off-bin" checked=0
  git init -q "$repository"
  git -C "$repository" -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm base --allow-empty
  git -C "$repository" update-ref refs/remotes/origin/release HEAD
  mkdir -p "$repository/.gaia/tests"
  cp "$REPO_ROOT/.gaia/tests/ci-change-base.sh" "$repository/.gaia/tests/"
  # `timeout` exits 124 when it stops a command that ran too long.
  mkdir -p "$bin"
  # shellcheck disable=SC2016 # the stub's own arguments
  printf '#!/bin/sh\n[ "$1" = 60 ] || exit 0\nexit 124\n' >"$bin/timeout"
  chmod +x "$bin/timeout"
  while IFS='|' read -r workflow job step expected; do
    body="$(field "$workflow" "[s['run'] for s in jobs['$job']['steps'] if s.get('id') == '$step'][0]")"
    : >"$BATS_TEST_TMPDIR/output"
    run env PATH="$bin:$PATH" PULL_REQUEST=1 HEAD_COMMIT= MERGE_COMMIT=merge EVENT_NAME=pull_request \
      GITHUB_BASE_REF=release GITHUB_OUTPUT="$BATS_TEST_TMPDIR/output" \
      bash -c 'cd "$1" && bash -e -c "$2"' _ "$repository" "$body"
    [ "$status" -eq 0 ] || { echo "$workflow: $output"; return 1; }
    [ "$(head -n 1 "$BATS_TEST_TMPDIR/output")" = "$expected" ] \
      || { echo "$workflow gave $(cat "$BATS_TEST_TMPDIR/output")"; return 1; }
    grep -qF "exit status 124 (124 means cut off after 60 seconds)" <<<"$output" \
      || { echo "$workflow logged: $output"; return 1; }
    if grep -qE 'no (usable )?earlier green run' <<<"$output"; then
      echo "$workflow claims there is no green run: $output"
      return 1
    fi
    checked=$((checked + 1))
  done <<'EOF'
tests.yml|tests|base|base=refs/remotes/origin/release
cli-tests.yml|cli-tests|change|tested=
audit-ci-tests.yml|release-fast-path|last-green|tested=
EOF
  [ "$checked" -eq 3 ]
}

# bats test_tags=whole-tree
@test "only a bats leg of the audit suite chooses an earlier commit, and the others log that they never narrow (case table)" {
  require_yaml_parser
  local body stub="$BATS_TEST_TMPDIR/shard-chooser" shard expected checked=0
  body="$(field audit-ci-tests.yml "[s['run'] for s in jobs['shards']['steps'] if s.get('id') == 'change'][0]")"
  # shellcheck disable=SC2016 # a workflow expression
  [ "$(field audit-ci-tests.yml "[s['env']['SHARD'] for s in jobs['shards']['steps'] if s.get('id') == 'change'][0]")" = '${{ matrix.shard }}' ]
  mkdir -p "$stub/.gaia/tests"
  # shellcheck disable=SC2016 # the stub's own variables
  printf 'echo tested=stub >>"$1"\n' >"$stub/.gaia/tests/ci-change-base.sh"
  while IFS='|' read -r shard expected; do
    : >"$BATS_TEST_TMPDIR/output"
    run env SHARD="$shard" GITHUB_OUTPUT="$BATS_TEST_TMPDIR/output" \
      bash -c 'cd "$1" && bash -c "$2"' _ "$stub" "$body"
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(cat "$BATS_TEST_TMPDIR/output")" = "$expected" ] \
      || { echo "$shard gave $(cat "$BATS_TEST_TMPDIR/output")"; return 1; }
    if [ -z "$expected" ]; then
      grep -qF "this leg never narrows" <<<"$output" || { echo "$shard logged: $output"; return 1; }
    fi
    checked=$((checked + 1))
  done <<'EOF'
sandbox|
concurrency|
commitlint|
protected-tests|
misc|tested=stub
EOF
  [ "$checked" -eq 5 ]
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
