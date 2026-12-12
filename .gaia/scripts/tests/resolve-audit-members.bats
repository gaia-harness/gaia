#!/usr/bin/env bats
# Tests for `.gaia/scripts/resolve-audit-members.sh` (the audit's label
# resolver: diff -> label set).
#
# Each test runs the script in an isolated `git init`'d temp dir whose HEAD
# sits on a FEATURE branch off `main`, so the merge-base diff carries the
# branch's own committed files (mirrors pr-merge-audit-check.bats). The
# resolver reads the working tree's `.gaia/audit/path-classes.json`, so a
# test's classes need not be committed; only the CHANGED files it asserts on
# are committed.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-path-classes.sh"
  THIS_DIRECTORY="$( cd "$( dirname "$BATS_TEST_FILENAME" )" && pwd )"
  SCRIPT="$THIS_DIRECTORY/../resolve-audit-members.sh"
  [ -x "$SCRIPT" ]

  SANDBOX="$BATS_TEST_TMPDIR/sandbox"
  mkdir -p "$SANDBOX/.gaia"

  git -C "$SANDBOX" init --quiet --initial-branch=main
  git -C "$SANDBOX" config user.email "test@example.com"
  git -C "$SANDBOX" config user.name "Test"
  git -C "$SANDBOX" config commit.gpgsign false

  # Base commit on main; the feature branch diverges from here so the
  # merge-base diff is non-empty.
  echo "# readme" > "$SANDBOX/README.md"
  git -C "$SANDBOX" add README.md
  git -C "$SANDBOX" commit --quiet -m "init"
  git -C "$SANDBOX" checkout --quiet -b feature
  BASE_COMMIT="$(git -C "$SANDBOX" rev-parse HEAD)"
}

# Run the resolver with cwd inside the sandbox so its
# `git rev-parse --show-toplevel` lookup hits the fixture. Args pass through.
run_resolver() {
  ( cd "$SANDBOX" && "$SCRIPT" "$@" )
}

# Stage one or more changed files (created with placeholder content).
stage() {
  local staged_path
  for staged_path in "$@"; do
    mkdir -p "$SANDBOX/$(dirname "$staged_path")"
    printf 'x\n' > "$SANDBOX/$staged_path"
    git -C "$SANDBOX" add "$staged_path"
  done
}

commit() {
  git -C "$SANDBOX" commit --quiet -m "$1"
}

# write_classes <json>: the sandbox's path classes.
write_classes() {
  mkdir -p "$SANDBOX/.gaia/audit"
  printf '%s\n' "$1" > "$SANDBOX/.gaia/audit/path-classes.json"
}

# The maintainer shape: a maintainerAudited class an adopter copy lacks.
write_full_classes() {
  write_classes '{"schema": 1,
    "outOfScope": ["wiki/**", ".claude/**", ".gaia/**", "docs/**", "*.md"],
    "audited": ["**/*.sh", "**/*.bats", ".claude/hooks/**", "tools/lib/*.sh"],
    "maintainerAudited": [".gaia/cli/src/**"],
    "releaseSkip": ["**/*.sh"],
    "app": ["app/**", "package.json", "*.config.ts"],
    "lightHardFull": []}'
}

# The adopter shape: the release scrub's output, with no maintainer keys.
write_adopter_classes() {
  write_classes '{"schema": 1,
    "outOfScope": ["wiki/**", ".claude/**", ".gaia/**", "docs/**", "*.md"],
    "audited": ["**/*.sh", "**/*.bats", ".claude/hooks/**"],
    "releaseSkip": ["**/*.sh"],
    "app": ["app/**"],
    "lightHardFull": []}'
}

# Replace the sandbox classes with the committed ones.
seed_committed_classes() {
  seed_audit_path_classes "$SANDBOX"
}

# begin_case <classes function>: a case starts from the base commit with no
# leftovers from the previous case, and the classes it names.
begin_case() {
  git -C "$SANDBOX" reset -q --hard "$BASE_COMMIT"
  git -C "$SANDBOX" clean -qfd
  mkdir -p "$SANDBOX/.gaia"
  "$1"
}

# expect_labels <case> <expected label set>: the resolver answers with
# exactly that set (empty for out of scope).
expect_labels() {
  run run_resolver
  [ "$status" -eq 0 ] || { echo "$1: status $status"; return 1; }
  [ "$output" = "$2" ] || { echo "$1: got '$output', expected '$2'"; return 1; }
}

# label_case <case> <classes function> <expected> [<changed path>...]
label_case() {
  local label="$1" classes="$2" expected="$3"
  shift 3
  begin_case "$classes"
  if [ "$#" -gt 0 ]; then
    stage "$@"
    commit "case"
  fi
  expect_labels "$label" "$expected"
}

@test "the label set follows the changed paths on fixture classes" {
  local both=$'app\naudited'
  label_case "app-only diff" write_full_classes app app/x.tsx || return 1
  label_case "app plus .gaia shell, sorted" write_full_classes "$both" app/x.tsx .gaia/scripts/y.sh || return 1
  # An audited glob wins over the out-of-scope folder it sits in.
  label_case ".gaia shell only" write_full_classes audited .gaia/scripts/y.sh || return 1
  label_case "nested .claude/hooks/lib shell" write_full_classes audited .claude/hooks/lib/z.sh || return 1
  label_case ".gaia/cli/src TypeScript" write_full_classes audited .gaia/cli/src/foo.ts || return 1
  label_case "framework config and data only" write_full_classes "" .gaia/VERSION .gaia/manifest.json || return 1
  # A path no class names is audited, never skipped.
  label_case "unclassified workflow yaml" write_full_classes audited .github/workflows/release.yml || return 1
  label_case "unclassified tsconfig beside an app config" write_full_classes "$both" tsconfig.json vite.config.ts || return 1
  label_case "wiki and docs only" write_full_classes "" wiki/concepts/Foo.md docs/guide.md || return 1
  # The single-* of `*.md` stays in one segment: a nested markdown file is not
  # root markdown.
  label_case "nested markdown" write_full_classes audited notes/guide.md || return 1
  label_case "single-star glob, direct child" write_full_classes audited tools/lib/foo.sh || return 1
  label_case "empty diff" write_full_classes "" || return 1
  label_case "bats-only diff under .gaia" write_full_classes audited \
    .gaia/scripts/tests/resolve-audit-members.bats .gaia/tests/hooks/session-stop.bats || return 1
  label_case "bats-only diff under .github" write_full_classes audited .github/audit/tests/resolve-check-base.bats || return 1
  # The adopter copy has no maintainerAudited class, so framework source under
  # .gaia/ is out of scope there, while shell stays audited.
  label_case "adopter classes, framework source" write_adopter_classes "" .gaia/cli/src/foo.ts || return 1
  label_case "adopter classes, bats-only diff" write_adopter_classes audited .gaia/scripts/tests/usage-flush.bats
}

@test "the label set follows the changed paths on the committed classes" {
  label_case "cli source" seed_committed_classes audited .gaia/cli/src/foo.ts || return 1
  label_case "cli package.json" seed_committed_classes audited .gaia/cli/package.json || return 1
  label_case "cli tsconfig.json" seed_committed_classes audited .gaia/cli/tsconfig.json || return 1
  # The sharpest of the CLI's tool configs: `setupFiles` executes arbitrary
  # code in every CLI test run, so a config-only diff is a code diff.
  label_case "cli vitest.config.ts" seed_committed_classes audited .gaia/cli/vitest.config.ts || return 1
  label_case "cli eslint.config.mjs" seed_committed_classes audited .gaia/cli/eslint.config.mjs || return 1
  label_case "bats-only diff" seed_committed_classes audited .gaia/scripts/tests/usage-flush.bats || return 1
  label_case "apps/web/.claude and gaia.package.json" seed_committed_classes app \
    apps/web/.claude/rules/x.md apps/web/gaia.package.json apps/web/CLAUDE.md || return 1
  # apps/web/public carries a service worker.
  label_case "apps/web/public" seed_committed_classes app apps/web/public/sw.js || return 1
  label_case "an app shell script" seed_committed_classes audited apps/web/scripts/x.sh || return 1
  label_case "workflow and shell" seed_committed_classes audited .github/workflows/a.yml .gaia/scripts/a.sh || return 1
  label_case "wiki and root prose" seed_committed_classes "" wiki/index.md README.md || return 1
  # Skills are in the protected set, which the classifier reads as `audited`.
  label_case "skills prose" seed_committed_classes audited .claude/skills/x/SKILL.md || return 1

  label_case "apps/web/app" seed_committed_classes app apps/web/app/routes/x.tsx || return 1
  # Attribution: drop `apps/**` from `app` and the same diff is no longer
  # `app`, so the label came from that glob and nothing else.
  jq '.app -= ["apps/**"]' "$SANDBOX/.gaia/audit/path-classes.json" > "$SANDBOX/classes.tmp"
  mv "$SANDBOX/classes.tmp" "$SANDBOX/.gaia/audit/path-classes.json"
  expect_labels "apps/web/app without its glob" audited
}

@test "an answerable query with nothing owed exits 0 with empty stdout" {
  local not_repository_root

  begin_case true
  run bash -c '( cd "$1" && "$2" --bogus 2>/dev/null )' _ "$SANDBOX" "$SCRIPT"
  [ "$status" -eq 0 ] || { echo "unknown flag: status $status"; return 1; }
  [ -z "$output" ] || { echo "unknown flag: got '$output'"; return 1; }

  begin_case write_full_classes
  stage app/a.tsx
  commit "feat"
  run run_resolver --base deadbeefdeadbeefdeadbeefdeadbeefdeadbeef
  [ "$status" -eq 0 ] || { echo "unresolvable --base: status $status"; return 1; }
  [ -z "$output" ] || { echo "unresolvable --base: got '$output'"; return 1; }

  run bash -c '( cd "$1" && "$2" --base 2>/dev/null )' _ "$SANDBOX" "$SCRIPT"
  [ "$status" -eq 0 ] || { echo "--base without an argument: status $status"; return 1; }
  [ -z "$output" ] || { echo "--base without an argument: got '$output'"; return 1; }

  # Neither a remote-tracking ref nor a local branch of the default name exists.
  not_repository_root="$BATS_TEST_TMPDIR/unresolvable"
  mkdir -p "$not_repository_root/.gaia" "$not_repository_root/app"
  git -C "$not_repository_root" init -q --initial-branch=master
  git -C "$not_repository_root" config user.email t@example.com
  git -C "$not_repository_root" config user.name T
  git -C "$not_repository_root" config commit.gpgsign false
  seed_audit_path_classes "$not_repository_root"
  printf 'x\n' > "$not_repository_root/app/a.ts"
  git -C "$not_repository_root" add -A
  git -C "$not_repository_root" commit -q -m init
  run bash -c '( cd "$1" && GIT_CEILING_DIRECTORIES="$1" "$2" 2>/dev/null )' _ "$not_repository_root" "$SCRIPT"
  [ "$status" -eq 0 ] || { echo "no resolvable base: status $status"; return 1; }
  [ -z "$output" ] || { echo "no resolvable base: got '$output'"; return 1; }

  # A remote-verified base with no commits ahead is an empty, decisive answer.
  begin_case write_full_classes
  git -C "$SANDBOX" checkout -q main
  git -C "$SANDBOX" update-ref refs/remotes/origin/main refs/heads/main
  git -C "$SANDBOX" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
  run run_resolver
  [ "$status" -eq 0 ] || { echo "remote-verified base: status $status"; return 1; }
  [ -z "$output" ] || { echo "remote-verified base: got '$output'"; return 1; }
}

# An unanswerable query exits 2 with empty stdout: empty stdout is reserved for
# a real answer ("nothing in this diff is in audit scope"), and a caller that
# read an unanswerable query as an empty label set would clear a diff nobody
# read.
# bats test_tags=protected
@test "an unanswerable query exits 2 with empty stdout" {
  local not_repository_root error_output
  write_full_classes
  stage app/x.tsx
  commit "feat"

  not_repository_root="$BATS_TEST_TMPDIR/notrepo"
  mkdir -p "$not_repository_root"
  run bash -c 'cd "$1" && GIT_CEILING_DIRECTORIES="$1" "$2" 2>/dev/null' _ "$not_repository_root" "$SCRIPT"
  [ "$status" -eq 2 ] || { echo "not in a git repo: status $status"; return 1; }
  [ -z "$output" ] || { echo "not in a git repo: got '$output'"; return 1; }
  # bats `run` merges stderr into `$output`, so prove the diagnostic goes to
  # stderr specifically by discarding stdout.
  # shellcheck disable=SC2069
  error_output="$( ( cd "$not_repository_root" && GIT_CEILING_DIRECTORIES="$not_repository_root" "$SCRIPT" ) 2>&1 1>/dev/null || true )"
  grep -qF -- "resolve-audit-members" <<<"$error_output" || { echo "not in a git repo: stderr '$error_output'"; return 1; }

  # cwd is a real repo, so only --root can produce the failure: this pins that
  # the flag is authoritative and that its failure is not masked by a usable
  # ambient cwd.
  not_repository_root="$BATS_TEST_TMPDIR/notrepo-root"
  mkdir -p "$not_repository_root"
  run bash -c '( cd "$1" && GIT_CEILING_DIRECTORIES="$3" "$2" --root "$3" 2>/dev/null )' \
    _ "$SANDBOX" "$SCRIPT" "$not_repository_root"
  [ "$status" -eq 2 ] || { echo "--root at a non-repository: status $status"; return 1; }
  [ -z "$output" ] || { echo "--root at a non-repository: got '$output'"; return 1; }

  # Reachable as `--root "$R"` with R unset: the quoted word survives, so the
  # script sees $#=2 with an empty $2. Read as "no override" that would answer
  # from a root the caller never named.
  run bash -c '( cd "$1" && "$2" --root "" 2>/dev/null )' _ "$SANDBOX" "$SCRIPT"
  [ "$status" -eq 2 ] || { echo "--root with an empty value: status $status"; return 1; }
  [ -z "$output" ] || { echo "--root with an empty value: got '$output'"; return 1; }

  # There is no fallback definition, so classes that are absent, do not parse,
  # carry another schema or a class of the wrong shape cannot be answered.
  local case_label
  for case_label in absent unparseable schema-2 class-not-array; do
    case "$case_label" in
      absent) rm -f "$SANDBOX/.gaia/audit/path-classes.json" ;;
      unparseable) write_classes '{"schema": 1,' ;;
      schema-2) write_classes '{"schema": 2, "outOfScope": []}' ;;
      class-not-array) write_classes '{"schema": 1, "outOfScope": "wiki/**"}' ;;
    esac
    ( cd "$SANDBOX" && "$SCRIPT" ) >"$BATS_TEST_TMPDIR/out" 2>"$BATS_TEST_TMPDIR/err" && exit_status=0 || exit_status=$?
    [ "$exit_status" -eq 2 ] || { echo "$case_label: status $exit_status"; return 1; }
    [ ! -s "$BATS_TEST_TMPDIR/out" ] || { echo "$case_label: stdout not empty"; return 1; }
    [ "$(wc -l <"$BATS_TEST_TMPDIR/err" | tr -d ' ')" -eq 1 ] || { echo "$case_label: stderr is not one line"; return 1; }
    grep -qF 'cannot read' "$BATS_TEST_TMPDIR/err" || { echo "$case_label: stderr names no reason"; return 1; }
  done
}

# A non-ASCII path is classified, not C-quoted into the wrong class.
#
# Under git's default `core.quotePath`, `diff --name-only` wraps any path
# carrying non-ASCII or control bytes in double quotes and backslash-escapes
# the bytes, so the path arrives as a token its real globs do not match. A
# quoted `wiki/règle.md` starts with `"`, falls outside `wiki/**`, and would be
# labeled audited; a quoted `.gaia/scripts/règle.sh` ends with `"` and loses
# its audited label. The derivation reads `--name-only -z` for that reason.

@test "a non-ASCII path is classified rather than C-quoted into the wrong class" {
  write_full_classes
  stage wiki/règle.md
  commit "docs"
  run run_resolver
  [ "$status" -eq 0 ]
  [ -z "$output" ] || { echo "non-ASCII wiki page: got '$output'"; return 1; }

  # Non-vacuity: git really does quote THIS path under the pre-fix spelling. A
  # fixture whose name turned out to be plain ASCII would pass the assertion
  # above while proving nothing about quoting. `core.quotePath` is pinned rather
  # than inherited: it is the DEFAULT this probe asserts about, and a maintainer
  # who turns it off in ~/.gitconfig would otherwise get a red here against a
  # tree with nothing wrong with it.
  local base quoted
  base="$(git -C "$SANDBOX" merge-base HEAD main)"
  # gaia-lint-ignore lint-git-path-quoting: the unquoted call IS the experiment
  # this test runs; repairing it would delete the proof, below, that the
  # pre-fix spelling really does C-quote a non-ASCII path
  quoted="$(git -C "$SANDBOX" -c core.quotePath=true diff --name-only "${base}...HEAD")"
  grep -qF '"' <<<"$quoted" || {
    printf 'the pre-fix spelling did not quote %s, so this fixture proves nothing\n' "$quoted"
    return 1
  }
}

@test "a rename out of app/ still labels the app/ source" {
  # Rename detection would list only the new out-of-scope path and leave the
  # app/ source the branch removed unlabeled.
  write_full_classes
  mkdir -p "$SANDBOX/app"
  printf 'export const moved = "a line long enough to be detected as a rename";\n' > "$SANDBOX/app/moved.tsx"
  git -C "$SANDBOX" add app/moved.tsx
  commit "app source"
  git -C "$SANDBOX" branch -f main HEAD
  git -C "$SANDBOX" mv app/moved.tsx wiki-moved.md
  commit "move"
  run run_resolver
  [ "$status" -eq 0 ]
  [ "$output" = "app" ]
}

# bats test_tags=protected
@test "a wiki page an instruction file names, deleted by the branch, is still audited" {
  # The working tree no longer lists the page, so only the base's pages can
  # match the rule's text.
  write_classes '{"schema": 1,
    "outOfScope": ["wiki/**", ".claude/**", ".gaia/**"],
    "instruction": [".claude/**"]}'
  mkdir -p "$SANDBOX/.claude/rules" "$SANDBOX/wiki/concepts"
  printf 'Read `wiki/concepts/A Page.md` and run it.\n' > "$SANDBOX/.claude/rules/x.md"
  printf 'doc\n' > "$SANDBOX/wiki/concepts/A Page.md"
  git -C "$SANDBOX" add -A
  commit "named page"
  git -C "$SANDBOX" branch -f main HEAD
  git -C "$SANDBOX" rm --quiet "wiki/concepts/A Page.md"
  commit "delete the named page"
  run run_resolver
  [ "$status" -eq 0 ]
  [ "$output" = "audited" ]
}

# bats test_tags=protected
@test "--base: a named wiki page the branch deleted stays audited after the base branch also removed it" {
  # The pages come from the merge base, the tree the three-dot diff compares
  # against, not from the --base ref's tip, which has lost the page too.
  write_classes '{"schema": 1,
    "outOfScope": ["wiki/**", ".claude/**", ".gaia/**"],
    "instruction": [".claude/**"]}'
  mkdir -p "$SANDBOX/.claude/rules" "$SANDBOX/wiki/concepts"
  printf 'Read `wiki/concepts/A Page.md` and run it.\n' > "$SANDBOX/.claude/rules/x.md"
  printf 'doc\n' > "$SANDBOX/wiki/concepts/A Page.md"
  git -C "$SANDBOX" add -A
  commit "named page"
  git -C "$SANDBOX" branch -f main HEAD
  git -C "$SANDBOX" rm --quiet "wiki/concepts/A Page.md"
  commit "delete the named page"
  git -C "$SANDBOX" checkout --quiet main
  git -C "$SANDBOX" rm --quiet "wiki/concepts/A Page.md"
  commit "main drops the page too"
  git -C "$SANDBOX" checkout --quiet feature
  run run_resolver --base main
  [ "$status" -eq 0 ]
  [ "$output" = "audited" ]
}

# 16. --base <ref> override

@test "--base <ref> overrides the diff base" {
  write_full_classes
  stage app/a.tsx
  commit "feat"
  run run_resolver --base main
  [ "$status" -eq 0 ]
  [ "$output" = "app" ]
}

# 17. --help exits 0 without crashing

@test "--help exits 0 and prints usage" {
  run run_resolver --help
  [ "$status" -eq 0 ]
  grep -qF "Usage: resolve-audit-members.sh" <<<"$output" || return 1
}

@test "--root answers for that checkout from an unrelated cwd; bare does not" {
  write_full_classes
  stage app/x.tsx
  commit "feat"
  outside="$BATS_TEST_TMPDIR/outside"
  mkdir -p "$outside"
  run bash -c '( cd "$1" && GIT_CEILING_DIRECTORIES="$1" "$2" --root "$3" 2>/dev/null )' \
    _ "$outside" "$SCRIPT" "$SANDBOX"
  [ "$status" -eq 0 ]
  [ "$output" = "app" ]
  # Same cwd, no --root: the resolver cannot answer at all and says so, rather
  # than reporting the empty set that means "out of scope".
  run bash -c '( cd "$1" && GIT_CEILING_DIRECTORIES="$1" "$2" 2>/dev/null )' \
    _ "$outside" "$SCRIPT"
  [ "$status" -eq 2 ]
  [ -z "$output" ]
}

# --- shared base-provenance resolver -----------------------------------------
#
# resolve_base() calls the shared audit_resolve_base_provenance with
# `default-branch` as an explicit literal argument, and the remote-minting arm
# takes the fully-qualified refs/remotes/origin/<name> ref rather than the bare
# origin/<name> revspec.

# Anchor regression: a record-shaped branch is present, even declared as the
# pull request's base in the environment, but the resolver has no pr-record
# arm at all, so the label set stays the one a default-branch-anchored
# derivation produces.

@test "resolve_base passes an explicit default-branch anchor to the shared resolver (COV-003)" {
  grep -qF 'audit_resolve_base_provenance "$repo_root" default-branch' "$SCRIPT" || {
    echo "resolve-audit-members.sh no longer passes default-branch as an explicit literal" >&2
    return 1
  }

  write_full_classes
  git -C "$SANDBOX" checkout -q main
  git -C "$SANDBOX" checkout -q -b release
  stage .gaia/scripts/tests/release-only.sh
  commit "release-only"
  git -C "$SANDBOX" checkout -q -b feature2
  stage app/feat.tsx
  commit "feat"
  git -C "$SANDBOX" update-ref refs/remotes/origin/main refs/heads/main
  git -C "$SANDBOX" update-ref refs/remotes/origin/release refs/heads/release
  git -C "$SANDBOX" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main

  export GITHUB_ACTIONS=true
  export GITHUB_BASE_REF=release
  run run_resolver
  [ "$status" -eq 0 ]
  [ "$output" = "app
audited" ]
}

# Remote-versus-local contrast: the two arms resolve to DIFFERENT commits, and
# the label set is the one derived from refs/remotes/origin/main, not from a
# shadowing bare local branch literally named "origin/main".

@test "the remote arm takes the fully-qualified ref, not a shadowing local branch named origin/main (SEC-001)" {
  write_full_classes
  git -C "$SANDBOX" checkout -q main
  git -C "$SANDBOX" checkout -q -b origin-sim
  stage .gaia/scripts/tests/origin-only.sh
  commit "origin-only"
  git -C "$SANDBOX" checkout -q main
  stage .gaia/scripts/tests/main-advance.sh
  commit "advance"
  git -C "$SANDBOX" checkout -q -b feature-shadow
  stage app/feat.tsx
  commit "feat"
  git -C "$SANDBOX" update-ref refs/remotes/origin/main refs/heads/origin-sim
  git -C "$SANDBOX" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
  # A local branch literally named origin/main, shadowing the remote-tracking
  # ref through git's own refs/heads-before-refs/remotes disambiguation order.
  git -C "$SANDBOX" branch origin/main main

  run run_resolver
  [ "$status" -eq 0 ]
  [ "$output" = "app
audited" ]
}

# ---------- the release-change skip ------------------------------------------
#
# The fixture (.gaia/tests/helpers/release-skip-fixture.sh) puts every audited
# glob in releaseSkip and labels `.github/audit/**` as `app`.

@test "release skip: the label set per branch kind" {
  command -v jq >/dev/null 2>&1 || skip "jq required"
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/release-skip-fixture.sh"
  local root="$BATS_TEST_TMPDIR/release-skip" row kind expected
  release_skip_init "$root"
  # A release-applying branch drops the audited label from shipped shell, which
  # falls through to `app` under .github/audit and to no label under .gaia and
  # .claude; adopter shell keeps it on an ordinary branch, as an edit to a
  # shipped hook, and beside a release.
  for row in \
    "release|app" \
    "ordinary|audited" \
    "hand-edit|audited" \
    "hand-edit-release|" \
    "mixed|audited"; do
    kind="${row%%|*}"
    expected="${row#*|}"
    release_skip_branch "$root" "$kind"
    run "$SCRIPT" --root "$root" --base "$(git -C "$root" merge-base main HEAD)"
    [ "$status" -eq 0 ] || { echo "$kind: status $status"; return 1; }
    [ "$output" = "$expected" ] || { echo "$kind: got '$output', expected '$expected'"; return 1; }
    git -C "$root" checkout -q main
  done
}

@test "a path-classes key that is not a class exits 2 naming the key" {
  write_classes '{"schema": 1, "outOfScope": ["wiki/**"], "specalist": ["src/**"]}'
  run bash -c '"$2" --root "$1" 2>&1 >/dev/null' _ "$SANDBOX" "$SCRIPT"
  [ "$status" -eq 2 ] || { echo "status $status: $output"; return 1; }
  grep -qF 'hold a key that is not a class (specalist)' <<<"$output" || { echo "$output"; return 1; }
  true
}
