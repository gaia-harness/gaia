#!/usr/bin/env bats
# Two release steps, each run from its own script text: the release workflow's
# CHANGELOG extraction, which composes the GitHub release body, and the
# create-gaia block of /gaia-release, which must stop on work already in that
# checkout before the release publishes it to npm.
#
# Assertion style per .claude/rules/bats-assertions.md: no bare mid-test
# [[ ... ]]; POSIX [ ] and grep.
#
# Maintainer-only. `.gaia/tests` is wholesale release-excluded.

setup() {
  REPO_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../../.." && pwd)"
  RELEASE_YML="$REPO_ROOT/.github/workflows/release.yml"
  RELEASE_SKILL="$REPO_ROOT/.claude/skills/gaia-release/SKILL.md"
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
  export GIT_AUTHOR_NAME=fixture GIT_AUTHOR_EMAIL=fixture@example.com
  export GIT_COMMITTER_NAME=fixture GIT_COMMITTER_EMAIL=fixture@example.com
}

# The run script of the workflow step named `$1`.
step_script() {
  awk -v step="      - name: $1" '
    $0 == step { seen = 1; next }
    seen && !inside && /^        run: \|$/ { inside = 1; next }
    inside && /^      [^ ]/ { exit }
    inside { sub(/^          /, ""); print }
  ' "$RELEASE_YML"
}

# Writes a CHANGELOG whose 9.9.9 section is exactly `$1` bytes, and copies that
# section to expected.md.
write_changelog() {
  local heading='## [9.9.9] - 2030-01-01'
  {
    printf '%s\n' "$heading"
    head -c "$(($1 - ${#heading} - 2))" /dev/zero | tr '\0' x
    printf '\n'
  } > expected.md
  {
    printf '# Changelog\n\n'
    cat expected.md
    printf '## [9.9.8] - 2029-01-01\nolder\n'
  } > CHANGELOG.md
}

run_extract_step() {
  VERSION="$1" TAG="v$1" GITHUB_OUTPUT="$PWD/output" run bash -e step.sh
}

@test "the release body is the raw section up to 120000 bytes, a link to CHANGELOG.md above that, and a missing version fails" {
  cd "$BATS_TEST_TMPDIR" || return 1
  step_script 'Extract CHANGELOG section' > step.sh
  [ -s step.sh ]

  write_changelog 120000
  run_extract_step 9.9.9
  [ "$status" -eq 0 ]
  cmp expected.md release-notes.md

  write_changelog 120001
  run_extract_step 9.9.9
  [ "$status" -eq 0 ]
  printf '%s\n\n%s\n\n%s\n' \
    '## [9.9.9] - 2030-01-01' \
    'The full changelog for this version is too long for a release page.' \
    '[Read it in CHANGELOG.md](https://github.com/gaia-harness/gaia/blob/v9.9.9/CHANGELOG.md)' \
    > short.md
  cmp short.md release-notes.md

  run_extract_step 1.2.3
  [ "$status" -eq 1 ]
  grep -qF "Could not find '## [1.2.3]' section" <<<"$output"
}

# The fenced bash block that opens step 12 of /gaia-release.
create_gaia_block() {
  awk '
    /^### 12\./ { seen = 1; next }
    seen && /^```bash$/ { inside = 1; next }
    inside && /^```$/ { exit }
    inside { print }
  ' "$RELEASE_SKILL"
}

# A gaia checkout beside a create-gaia clone of a bare origin, under `$1`.
make_checkouts() {
  git init -q --bare -b main "$1/origin.git"
  git clone -q "$1/origin.git" "$1/create-gaia" 2>/dev/null
  git -C "$1/create-gaia" checkout -q -B main
  mkdir -p "$1/create-gaia/bin"
  echo original > "$1/create-gaia/bin/index.js"
  git -C "$1/create-gaia" add bin/index.js
  git -C "$1/create-gaia" commit -q -m initial
  git -C "$1/create-gaia" push -q origin main
  git init -q -b main "$1/gaia"
}

run_create_gaia_block() {
  cd "$1/gaia" || return 1
  run bash "$BATS_TEST_TMPDIR/block.sh"
}

# bats test_tags=protected
@test "/gaia-release stops on an uncommitted create-gaia edit and on an unpushed main commit, and passes a clean checkout" {
  create_gaia_block > "$BATS_TEST_TMPDIR/block.sh"
  [ -s "$BATS_TEST_TMPDIR/block.sh" ]

  make_checkouts "$BATS_TEST_TMPDIR/clean"
  run_create_gaia_block "$BATS_TEST_TMPDIR/clean"
  [ "$status" -eq 0 ]

  make_checkouts "$BATS_TEST_TMPDIR/dirty"
  echo unfinished > "$BATS_TEST_TMPDIR/dirty/create-gaia/bin/index.js"
  run_create_gaia_block "$BATS_TEST_TMPDIR/dirty"
  [ "$status" -eq 1 ]
  grep -qF 'has uncommitted changes' <<<"$output"

  make_checkouts "$BATS_TEST_TMPDIR/unpushed"
  git -C "$BATS_TEST_TMPDIR/unpushed/create-gaia" commit -q --allow-empty -m local
  run_create_gaia_block "$BATS_TEST_TMPDIR/unpushed"
  [ "$status" -eq 1 ]
  grep -qF 'has unpushed commits' <<<"$output"
}
