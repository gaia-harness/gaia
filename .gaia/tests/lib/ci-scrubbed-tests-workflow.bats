#!/usr/bin/env bats
# The tests.yml an adopter project receives: the release scrub leaves the
# pinned Node's legs, and the tested commit is recorded from those alone.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=../helpers/require-yaml-parser.sh
  source "$REPO_ROOT/.gaia/tests/helpers/require-yaml-parser.sh"
}

# field <python expression over `jobs`>, read from the scrubbed file
field() {
  python3 -c 'import sys, yaml
jobs = yaml.safe_load(open(sys.argv[1]))["jobs"]
print(eval(sys.argv[2]))' "$SCRUBBED" "$1"
}

# Run the real scrub over a staging directory holding the one workflow.
scrub_workflow() {
  local staging="$BATS_TEST_TMPDIR/staging"
  mkdir -p "$staging/.github/workflows"
  cp "$REPO_ROOT/.github/workflows/tests.yml" "$staging/.github/workflows/"
  SCRUBBED="$staging/.github/workflows/tests.yml"
  run bash -c 'cd "$1" && .gaia/cli/gaia-maintainer release scrub "$2" --config .gaia/release-scrub.yml' _ "$REPO_ROOT" "$staging"
}

# bats test_tags=whole-tree
@test "the scrubbed tests.yml runs the pinned legs alone and records the commit both tested" {
  require_yaml_parser
  local record
  scrub_workflow
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }

  [ "$(field "[(leg['suite'], leg['node']) for leg in jobs['tests']['strategy']['matrix']['include']]")" = "[('vitest', 'pinned'), ('playwright', 'pinned')]" ]
  [ "$(field "list(jobs['tests']['outputs'])")" = "['tested_vitest_pinned', 'tested_playwright_pinned']" ]
  [ "$(field "jobs['vitest-and-playwright']['name']")" = "Vitest and Playwright" ]
  grep -qE "tested_vitest_26|TESTED_VITEST_26|'26'|[Bb]oth Node" "$SCRUBBED" && { echo "the Node 26 leg survives the scrub" >&2; return 1; }

  # No step condition: the script decides, from the outputs the legs set.
  [ "$(field "jobs['vitest-and-playwright']['steps'][-1].get('if')")" = None ]
  record="$(field "jobs['vitest-and-playwright']['steps'][-1]['run']")"
  run env TESTED_COMMIT=abc TESTED_VITEST_PINNED=true TESTED_PLAYWRIGHT_PINNED=true bash -c "$record"
  [ "$status" -eq 0 ]
  [ "$output" = "::notice title=Tested commit::abc" ]
  local untested
  for untested in TESTED_VITEST_PINNED TESTED_PLAYWRIGHT_PINNED; do
    run env TESTED_COMMIT=abc TESTED_VITEST_PINNED=true TESTED_PLAYWRIGHT_PINNED=true "$untested=" bash -c "$record"
    [ "$status" -eq 0 ]
    [ -z "$output" ] || { echo "recorded with $untested empty" >&2; return 1; }
  done
}

# A step gated on a suite no leg has is skipped everywhere, and the legs still
# report that they tested the commit.
# bats test_tags=whole-tree
@test "each suite step of the scrubbed tests.yml is gated on a suite a leg runs" {
  require_yaml_parser
  local step suite legs checked=0
  scrub_workflow
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
  legs="$(field "' '.join(leg['suite'] for leg in jobs['tests']['strategy']['matrix']['include'])")"
  while IFS='|' read -r step suite; do
    grep -qF "matrix.suite == '$suite' &&" <<<"$(field "[s['if'] for s in jobs['tests']['steps'] if s.get('name') == '$step'][0]")" \
      || { echo "$step is not gated on the $suite leg" >&2; return 1; }
    grep -qw "$suite" <<<"$legs" || { echo "no leg runs $suite" >&2; return 1; }
    checked=$((checked + 1))
  done <<'EOF'
Typecheck|playwright
Lint|playwright
Knip|playwright
Run Vitest tests|vitest
Build Storybook|playwright
Run Playwright tests|playwright
EOF
  [ "$checked" -eq 6 ]
}

# A required check that no job reports blocks every merge.
# bats test_tags=whole-tree
@test "the scrubbed tests.yml has no Value sets job, and /setup-gaia requires only checks it reports" {
  require_yaml_parser
  local jobs check checked=0
  scrub_workflow
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
  jobs="$(field "'\n'.join(str(job.get('name')) for job in jobs.values())")"
  grep -qxF 'Value sets' <<<"$jobs" && { echo "a release carries the Value sets job" >&2; return 1; }
  while IFS= read -r check; do
    grep -qxF -- "$check" <<<"$jobs" || { echo "no job reports the required check $check" >&2; return 1; }
    checked=$((checked + 1))
  done < <(jq -r '.features[] | select(.id == "required-ci-checks") | .checks[]' "$REPO_ROOT/.gaia/setup-features.json")
  [ "$checked" -gt 0 ]
}
