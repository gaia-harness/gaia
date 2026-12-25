#!/usr/bin/env bats
# Release steps, each run from its own script text: the release workflow's
# CHANGELOG extraction, which composes the GitHub release body, and in
# /gaia-release the create-gaia blocks and the release notes block. The
# create-gaia blocks must stop on work already in that checkout or a failed
# update of it. Each block run here names its sibling itself, because no shell
# variable survives from one Bash call to the next.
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

# Writes each bash block of the /gaia-release step numbered `$1` to its own file,
# `block-<n>.sh`, in the current directory.
step_blocks() {
  awk -v heading="### $1." '
    index($0, heading) == 1 { seen = 1; next }
    seen && !inside && /^##/ { exit }
    seen && /^```bash$/ { inside = 1; count++; next }
    inside && /^```$/ { inside = 0; next }
    inside { print > ("block-" count ".sh") }
  ' "$RELEASE_SKILL"
}

# Fills the placeholders a block leaves to the session, in every extracted block:
# `$1` is the sibling checkout, `$2` the version.
fill_placeholders() {
  local file
  for file in block-*.sh; do
    sed -e "s|/abs/path/to/create-gaia|$1|g" \
      -e "s|/abs/path/to/website|$1|g" \
      -e 's|<RELEASE_BRANCH>|release/9.9.9|g' \
      -e "s|<NEW_VERSION>|$2|g" \
      -e 's|<CG_N>|1|g' "$file" > filled && cp filled "$file"
  done
}

# Puts `gh` and `npm` stubs first on PATH; `gh` logs its arguments.
stub_remote_tools() {
  mkdir -p "$BATS_TEST_TMPDIR/stubs"
  printf '#!/bin/sh\necho "$*" >> "%s/gh.log"\n' "$BATS_TEST_TMPDIR" > "$BATS_TEST_TMPDIR/stubs/gh"
  printf '#!/bin/sh\n' > "$BATS_TEST_TMPDIR/stubs/npm"
  chmod +x "$BATS_TEST_TMPDIR/stubs/gh" "$BATS_TEST_TMPDIR/stubs/npm"
  PATH="$BATS_TEST_TMPDIR/stubs:$PATH"
}

# A gaia checkout with one commit and a passing merge wait, beside create-gaia.
make_release_checkouts() {
  make_checkouts "$1"
  git -C "$1/gaia" commit -q --allow-empty -m initial
  mkdir -p "$1/gaia/.gaia/scripts"
  echo 'exit 0' > "$1/gaia/.gaia/scripts/pr-wait-merge.sh"
}

@test "every step 12 block, run in its own shell, acts on create-gaia and leaves gaia alone" {
  cd "$BATS_TEST_TMPDIR" || return 1
  # A space in the path: each block has to quote it.
  local root="$BATS_TEST_TMPDIR/release checkouts"
  make_release_checkouts "$root"
  stub_remote_tools
  step_blocks 12
  [ -s block-2.sh ]
  fill_placeholders "$root/create-gaia" 9.9.9
  grep -qF 'checkout -b' block-*.sh
  local gaia_head
  gaia_head="$(git -C "$root/gaia" rev-parse HEAD)"

  local number=1
  cd "$root/gaia" || return 1
  while [ -f "$BATS_TEST_TMPDIR/block-$number.sh" ]; do
    run bash "$BATS_TEST_TMPDIR/block-$number.sh"
    [ "$status" -eq 0 ] || { echo "block $number: $output"; return 1; }
    # The session edits the version files after creating the branch.
    if grep -qF 'checkout -b' "$BATS_TEST_TMPDIR/block-$number.sh"; then
      echo '{"version":"9.9.9"}' > "$root/create-gaia/package.json"
    fi
    number=$((number + 1))
  done

  [ "$(git -C "$root/gaia" branch --format='%(refname:short)')" = main ]
  [ "$(git -C "$root/gaia" rev-parse HEAD)" = "$gaia_head" ]
  [ -z "$(git -C "$root/gaia" tag)" ]
  git -C "$root/origin.git" rev-parse -q --verify refs/heads/release/9.9.9
  git -C "$root/origin.git" rev-parse -q --verify refs/tags/v9.9.9
}

# bats test_tags=protected
@test "/gaia-release creates no create-gaia tag when updating its main fails" {
  cd "$BATS_TEST_TMPDIR" || return 1
  local root="$BATS_TEST_TMPDIR/offline"
  make_release_checkouts "$root"
  git -C "$root/create-gaia" remote set-url origin "$root/missing.git"
  stub_remote_tools
  step_blocks 12
  fill_placeholders "$root/create-gaia" 9.9.9
  local tag_block
  tag_block="$(grep -l 'tag "v9.9.9"$' block-*.sh)"
  [ -f "$tag_block" ]

  cd "$root/gaia" || return 1
  # CG is set, so a block that reads it fails for the update and nothing else.
  CG="$root/create-gaia" run bash "$BATS_TEST_TMPDIR/$tag_block"
  [ "$status" -ne 0 ]
  [ -z "$(git -C "$root/create-gaia" tag)" ]
}

@test "the release notes block renders from the website checkout in its own shell, and edits no release when rendering fails" {
  cd "$BATS_TEST_TMPDIR" || return 1
  local version="0.0.0-bats-$$"
  local website="$BATS_TEST_TMPDIR/website"
  local notes="/tmp/gh-notes-v$version.md"
  mkdir -p "$website/scripts"
  echo 'process.stdout.write("adopter notes\n")' > "$website/scripts/render-release-md.mjs"
  stub_remote_tools
  step_blocks 13
  fill_placeholders "$website" "$version"
  local notes_block
  notes_block="$(grep -l 'render-release-md' block-*.sh)"
  [ -f "$notes_block" ]

  run bash "$notes_block"
  [ "$status" -eq 0 ]
  [ "$(cat "$notes")" = 'adopter notes' ]
  grep -qF "release edit v$version" gh.log

  rm "$website/scripts/render-release-md.mjs" gh.log
  run bash "$notes_block"
  rm -f "$notes"
  [ "$status" -ne 0 ]
  [ ! -e gh.log ]
}
