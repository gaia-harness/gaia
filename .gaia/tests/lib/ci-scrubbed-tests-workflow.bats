#!/usr/bin/env bats
# The tests.yml an adopter project receives: the release scrub leaves one Node
# leg, and that leg alone records the tested commit.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
}

require_yaml_parser() {
  if command -v python3 >/dev/null 2>&1 && python3 -c 'import yaml' >/dev/null 2>&1; then
    return 0
  fi
  [ -z "${CI:-}" ] || { echo "python3 with PyYAML is missing in CI" >&2; return 1; }
  skip "needs python3 with PyYAML"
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
@test "the scrubbed tests.yml runs the pinned leg alone and records the commit that leg tested" {
  require_yaml_parser
  local record
  scrub_workflow
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }

  [ "$(field "jobs['tests']['strategy']['matrix']['node']")" = "['pinned']" ]
  [ "$(field "list(jobs['tests']['outputs'])")" = "['tested_pinned']" ]
  [ "$(field "jobs['vitest-and-playwright']['name']")" = "Vitest and Playwright" ]
  grep -qE "tested_26|TESTED_26|'26'|[Bb]oth Node" "$SCRUBBED" && { echo "a second leg survives the scrub" >&2; return 1; }

  # No step condition: the script decides, from the one output the leg sets.
  [ "$(field "jobs['vitest-and-playwright']['steps'][-1].get('if')")" = None ]
  record="$(field "jobs['vitest-and-playwright']['steps'][-1]['run']")"
  run env TESTED_COMMIT=abc TESTED_PINNED=true bash -c "$record"
  [ "$status" -eq 0 ]
  [ "$output" = "::notice title=Tested commit::abc" ]
  run env TESTED_COMMIT=abc TESTED_PINNED= bash -c "$record"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}
