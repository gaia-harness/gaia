#!/usr/bin/env bats
# Release steps, each run from its own script text: the release workflow's
# CHANGELOG extraction, which composes the GitHub release body, and in
# /gaia-release the create-gaia blocks, the publish wait and the release notes
# block. The create-gaia blocks must stop on work already in that checkout or a
# failed update of it. A block that acts on a sibling checkout names it itself,
# because no shell variable survives from one Bash call to the next.
#
# Assertion style per .claude/rules/bats-assertions.md: no bare mid-test
# [[ ... ]]; POSIX [ ] and grep.
#
# Maintainer-only. `.gaia/tests` is wholesale release-excluded.

setup() {
  REPO_ROOT="$(cd "$(dirname "$BATS_TEST_FILENAME")/../../.." && pwd)"
  RELEASE_YML="$REPO_ROOT/.github/workflows/release.yml"
  source "$REPO_ROOT/.gaia/tests/helpers/release-step.sh"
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

# Puts `gh`, `npm`, `curl` and `sleep` stubs first on PATH. Each of the first
# three logs its arguments to calls.log, and `gh` to gh.log too. A publish run
# exists and succeeds, the registry names a tarball and the tarball answers,
# unless a marker file in the stubs directory says otherwise:
#   publish-failed    `gh run watch` exits 1
#   tarball-unlisted  `npm view ... dist.tarball` prints nothing
#   tarball-missing   `curl` exits 22, as it does on a 404
stub_remote_tools() {
  local stubs="$BATS_TEST_TMPDIR/stubs" log="$BATS_TEST_TMPDIR/calls.log"
  mkdir -p "$stubs"
  cat > "$stubs/gh" <<STUB
#!/bin/sh
echo "\$*" >> "$BATS_TEST_TMPDIR/gh.log"
echo "gh \$*" >> "$log"
case "\$1 \$2" in
  'run list') echo 4242 ;;
  'run watch') [ ! -e "$stubs/publish-failed" ] ;;
esac
STUB
  cat > "$stubs/npm" <<STUB
#!/bin/sh
echo "npm \$*" >> "$log"
[ -e "$stubs/tarball-unlisted" ] || echo https://registry.invalid/create-gaia.tgz
STUB
  cat > "$stubs/curl" <<STUB
#!/bin/sh
echo "curl \$*" >> "$log"
[ ! -e "$stubs/tarball-missing" ] || exit 22
STUB
  printf '#!/bin/sh\n' > "$stubs/sleep"
  chmod +x "$stubs/gh" "$stubs/npm" "$stubs/curl" "$stubs/sleep"
  PATH="$stubs:$PATH"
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
  # The opening block stops too, though the stale origin/main it holds matches main.
  run bash "$BATS_TEST_TMPDIR/block-1.sh"
  [ "$status" -ne 0 ]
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

# Runs the step 12 blocks that confirm the publish, in order, each in its own
# shell, stopping at the first that fails.
run_publish_blocks() {
  local file
  for file in $(grep -lE 'gh run (list|watch)|dist\.tarball' block-*.sh | sort -V); do
    run bash "$file"
    [ "$status" -eq 0 ] || return 0
  done
}

@test "/gaia-release completes step 12 only when the publish succeeded and the npm tarball answers, and never asks for the tarball before the publish succeeds and the registry lists it" {
  cd "$BATS_TEST_TMPDIR" || return 1
  stub_remote_tools
  step_blocks 12
  fill_placeholders "$BATS_TEST_TMPDIR/create-gaia" 9.9.9

  run_publish_blocks
  [ "$status" -eq 0 ]
  grep -qF -- '--branch v9.9.9' calls.log
  grep -qF 'curl ' calls.log

  rm calls.log
  touch stubs/publish-failed
  run_publish_blocks
  [ "$status" -ne 0 ]
  grep -qE '^(npm|curl) ' calls.log && return 1

  rm stubs/publish-failed calls.log
  touch stubs/tarball-unlisted
  run_publish_blocks
  [ "$status" -ne 0 ]
  grep -qE '^curl ' calls.log && return 1

  rm stubs/tarball-unlisted calls.log
  touch stubs/tarball-missing
  run_publish_blocks
  [ "$status" -ne 0 ]
  grep -qE '^curl .*create-gaia\.tgz' calls.log
}

# bats test_tags=protected
@test "/gaia-release stops when the create-gaia release branch already exists" {
  cd "$BATS_TEST_TMPDIR" || return 1
  local root="$BATS_TEST_TMPDIR/rerun"
  make_release_checkouts "$root"
  git -C "$root/create-gaia" branch release/9.9.9
  step_blocks 12
  fill_placeholders "$root/create-gaia" 9.9.9
  local branch_block
  branch_block="$(grep -l 'checkout -b' block-*.sh)"
  [ -f "$branch_block" ]

  cd "$root/gaia" || return 1
  run bash "$BATS_TEST_TMPDIR/$branch_block"
  [ "$status" -ne 0 ]
}
