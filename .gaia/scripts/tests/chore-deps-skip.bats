#!/usr/bin/env bats
# .gaia/scripts/chore-deps-skip.sh: the shared chore(deps) predicate, and the
# CI workflow steps that call it.
#
# The workflow tests below extract and execute the real `run:` body from each
# workflow file against a sandbox repo, so they exercise shipped code rather
# than a description of it.
#
# Assertion style per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  THIS_DIRECTORY="$( cd "$( dirname "$BATS_TEST_FILENAME" )" && pwd )"
  REPO_ROOT="$( cd "$THIS_DIRECTORY/../../.." && pwd )"
  PREDICATE="$REPO_ROOT/.gaia/scripts/chore-deps-skip.sh"
  . "$REPO_ROOT/.gaia/tests/hooks/helpers/package-fixture.sh"
  # A missing predicate is a real regression (a rename or deletion), not an
  # environment gap, so this suite fails rather than skips: a skip here would
  # green the whole file with nothing checked (guards-must-fail.md).
  [ -f "$PREDICATE" ] || { echo "missing $PREDICATE" >&2; return 1; }
}

# -----------------------------------------------------------------------------
# Predicate truth table
# -----------------------------------------------------------------------------

@test "predicate truth table" {
  run bash "$PREDICATE" 'chore(deps): x' <<<$'package.json\npnpm-lock.yaml'
  [ "$status" -eq 0 ]
  [ "$output" = "true" ]

  run bash "$PREDICATE" 'chore(deps-dev): x' <<<'pnpm-workspace.yaml'
  [ "$status" -eq 0 ]
  [ "$output" = "true" ]

  run bash "$PREDICATE" 'chore(deps): x' <<<$'.gaia/cli/package.json\npnpm-lock.yaml'
  [ "$status" -eq 0 ]
  [ "$output" = "true" ]

  run bash "$PREDICATE" 'chore(deps): x' <<<$'.gaia/cli/package.json\n.gaia/cli/src/index.ts'
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]

  run bash "$PREDICATE" 'chore(deps): x' <<<$'package.json\napp/x.ts'
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]

  run bash "$PREDICATE" 'chore(deps): x' <<<''
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]

  run bash "$PREDICATE" 'chore(deps): x' </dev/null
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]

  run bash "$PREDICATE" 'fix: x' <<<'package.json'
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]

  run bash "$PREDICATE" 'chore: bump' <<<'package.json'
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]

  # Nested manifest, not on the list: decided.
  run bash "$PREDICATE" 'chore(deps): x' <<<'app/foo/package.json'
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]

  run bash "$PREDICATE" 'chore(deps): x' <<<'test/fixtures/pnpm-lock.yaml'
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]

  run bash "$PREDICATE"
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]

  # Blank lines ignored, not counted.
  run bash "$PREDICATE" 'chore(deps): x' <<<$'\npackage.json\n\npnpm-lock.yaml\n'
  [ "$status" -eq 0 ]
  [ "$output" = "true" ]

  # Exact match only.
  run bash "$PREDICATE" 'chore(deps): x' <<<'./package.json'
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]

  # stdin fully drained even on a non-matching title, so a `set -o pipefail`
  # caller piping a live writer directly in never sees SIGPIPE.
  run bash -c "set -o pipefail; seq 1 5000 | bash '$PREDICATE' 'fix: x' >/dev/null"
  [ "$status" -eq 0 ]

  run bash -c "bash '$PREDICATE' 'chore(deps): x' <&-"
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]
}

# -----------------------------------------------------------------------------
# Workflow waiver steps: extract and execute the real `run:` body against a
# sandbox repo.
# -----------------------------------------------------------------------------

# Extract one step's `run:` shell body from a workflow YAML and dedent it.
# Matches the `- name:` line EXACTLY, and stops at the NEXT step boundary at
# the same indent regardless of that step's own first key (`- name:`,
# `- uses:`, `- if:`), since not every step in every workflow leads with
# `name:`. No bats file shares this across files, each keeps its own copy of
# what "extract the real step body" means.
extract_step_body() {
  local workflow="$1" step_name="$2" step_body_file="$BATS_TEST_TMPDIR/step-$$.sh"
  awk -v want="      - name: ${step_name}" '
    !grab && $0 == want { grab=1; next }
    grab && /^      - / { exit }
    grab && !inrun && /^        run: \|[[:space:]]*$/ { inrun=1; next }
    inrun { print }
  ' "$workflow" | sed 's/^          //' > "$step_body_file"
  [ -s "$step_body_file" ] || return 1
  printf '%s' "$step_body_file"
}

# Run an extracted step body under `bash -e` in $SANDBOX with the given
# env assignments (NAME=value, one per remaining arg), predicate on PATH at
# .gaia/scripts/chore-deps-skip.sh, GITHUB_OUTPUT at a fresh temp file.
# Prints two lines, "exit_status=<n>" then "skip=<value>" (value may be empty when
# GITHUB_OUTPUT never got a skip= line). Command substitution runs the whole
# function in a subshell, so the caller reads both off the captured output
# rather than off a variable this function sets, which a subshell cannot
# leak back to the caller's own shell.
run_step_capture() {
  local body="$1"; shift
  local gh_output="$BATS_TEST_TMPDIR/gh-output-$$-$RANDOM" exit_status=0 skip=""
  : > "$gh_output"
  ( cd "$SANDBOX" && env "$@" GITHUB_OUTPUT="$gh_output" bash -e "$body" ) || exit_status=$?
  skip="$(awk -F= '$1 == "skip" { skip_value = $2 } END { print skip_value }' "$gh_output")"
  printf 'exit_status=%s\nskip=%s\n' "$exit_status" "$skip"
}

# Parse "skip=" or "exit_status=" out of run_step_capture's two-line output.
field() { sed -n "s/^${2}=//p" <<<"$1"; }

setup_sandbox_repo() {
  SANDBOX="$BATS_TEST_TMPDIR/sandbox"
  mkdir -p "$SANDBOX/.gaia/scripts" "$SANDBOX/.claude/hooks/lib"
  cp "$PREDICATE" "$SANDBOX/.gaia/scripts/chore-deps-skip.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/gaia-packages.sh" "$SANDBOX/.claude/hooks/lib/gaia-packages.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/safe-read.sh" "$SANDBOX/.claude/hooks/lib/safe-read.sh"
  write_builtin_descriptor "$SANDBOX"
  git -C "$SANDBOX" init --quiet --initial-branch=main
  git -C "$SANDBOX" config user.email "test@example.com"
  git -C "$SANDBOX" config user.name "Test"
  git -C "$SANDBOX" config commit.gpgsign false
  git -C "$SANDBOX" add .gaia/scripts/chore-deps-skip.sh .claude/hooks/lib/gaia-packages.sh
  git -C "$SANDBOX" commit --quiet -m "init"
}

commit_file() {
  local path="$1" content="$2" message="${3:-commit $1}"
  mkdir -p "$SANDBOX/$(dirname "$path")"
  printf '%s\n' "$content" > "$SANDBOX/$path"
  git -C "$SANDBOX" add "$path"
  git -C "$SANDBOX" commit --quiet -m "$message"
}

@test "tests.yml 'Check chore-deps title': an unknown PR_BASE_SHA exits 0 with skip=false" {
  body="$(extract_step_body "$REPO_ROOT/.github/workflows/tests.yml" "Check chore-deps title")"
  [ -n "$body" ]
  setup_sandbox_repo
  commit_file package.json '{}'
  result="$(run_step_capture "$body" PR_TITLE="chore(deps): bump x" "PR_BASE_SHA=0000000000000000000000000000000000dead" "EVENT_NAME=pull_request")"
  [ "$(field "$result" exit_status)" -eq 0 ]
  [ "$(field "$result" skip)" = "false" ]
}

@test "tests.yml 'Check chore-deps title': manifest-only diff skips, an app/ change does not" {
  body="$(extract_step_body "$REPO_ROOT/.github/workflows/tests.yml" "Check chore-deps title")"
  [ -n "$body" ]
  setup_sandbox_repo
  base="$(git -C "$SANDBOX" rev-parse HEAD)"
  commit_file package.json '{}'
  result="$(run_step_capture "$body" PR_TITLE="chore(deps): bump x" "PR_BASE_SHA=$base" "EVENT_NAME=pull_request")"
  [ "$(field "$result" skip)" = "true" ]

  commit_file app/x.ts "export const x = 1;"
  result="$(run_step_capture "$body" PR_TITLE="chore(deps): bump x" "PR_BASE_SHA=$base" "EVENT_NAME=pull_request")"
  [ "$(field "$result" skip)" = "false" ]
}

@test "tests.yml 'Check chore-deps title': workflow_dispatch never skips" {
  body="$(extract_step_body "$REPO_ROOT/.github/workflows/tests.yml" "Check chore-deps title")"
  [ -n "$body" ]
  setup_sandbox_repo
  base="$(git -C "$SANDBOX" rev-parse HEAD)"
  commit_file package.json '{}'
  result="$(run_step_capture "$body" PR_TITLE="chore(deps): bump x" "PR_BASE_SHA=$base" "EVENT_NAME=workflow_dispatch")"
  [ "$(field "$result" skip)" = "false" ]
}

# bats test_tags=protected
@test "tests.yml 'Check chore-deps title': a predicate that prints nothing does not skip" {
  body="$(extract_step_body "$REPO_ROOT/.github/workflows/tests.yml" "Check chore-deps title")"
  [ -n "$body" ]
  setup_sandbox_repo
  : > "$SANDBOX/.gaia/scripts/chore-deps-skip.sh"
  result="$(run_step_capture "$body" PR_TITLE="chore(deps): bump x" "PR_BASE_SHA=HEAD" "EVENT_NAME=pull_request")"
  [ "$(field "$result" exit_status)" -eq 0 ]
  [ "$(field "$result" skip)" = "false" ]
}

# chromatic.yml reads a subject off HEAD directly and needs a real remote
# (refs/remotes/origin/main) for the branch-vs-default-branch range, so it
# gets its own sandbox with a bare remote.
setup_chromatic_sandbox() {
  setup_sandbox_repo
  REMOTE="$BATS_TEST_TMPDIR/remote.git"
  git init --quiet --bare "$REMOTE"
  git -C "$SANDBOX" remote add origin "$REMOTE"
  git -C "$SANDBOX" push --quiet origin main
  git -C "$SANDBOX" update-ref refs/remotes/origin/main "$(git -C "$SANDBOX" rev-parse main)"
}

@test "chromatic.yml: a feature branch, manifest-only, skips; plus an app/ change does not" {
  body="$(extract_step_body "$REPO_ROOT/.github/workflows/chromatic.yml" "Check chore-deps commit")"
  [ -n "$body" ]
  setup_chromatic_sandbox
  git -C "$SANDBOX" checkout --quiet -b feature
  commit_file package.json '{}' "chore(deps): bump x"
  result="$(run_step_capture "$body" "DEFAULT_BRANCH=main" "REF_NAME=feature" "BEFORE=")"
  [ "$(field "$result" skip)" = "true" ]

  commit_file app/x.ts "export const x = 1;" "chore(deps): bump x"
  result="$(run_step_capture "$body" "DEFAULT_BRANCH=main" "REF_NAME=feature" "BEFORE=")"
  [ "$(field "$result" skip)" = "false" ]
}

# bats test_tags=protected
@test "chromatic.yml: a predicate that prints nothing does not skip" {
  body="$(extract_step_body "$REPO_ROOT/.github/workflows/chromatic.yml" "Check chore-deps commit")"
  [ -n "$body" ]
  setup_chromatic_sandbox
  : > "$SANDBOX/.gaia/scripts/chore-deps-skip.sh"
  result="$(run_step_capture "$body" "DEFAULT_BRANCH=main" "REF_NAME=feature" "BEFORE=")"
  [ "$(field "$result" exit_status)" -eq 0 ]
  [ "$(field "$result" skip)" = "false" ]
}

@test "chromatic.yml: a manifest-only last commit on a branch whose earlier commit changed app/ does not skip" {
  body="$(extract_step_body "$REPO_ROOT/.github/workflows/chromatic.yml" "Check chore-deps commit")"
  [ -n "$body" ]
  setup_chromatic_sandbox
  git -C "$SANDBOX" checkout --quiet -b feature
  commit_file app/x.ts "export const x = 1;" "unrelated change"
  commit_file package.json '{}' "chore(deps): bump x"
  result="$(run_step_capture "$body" "DEFAULT_BRANCH=main" "REF_NAME=feature" "BEFORE=")"
  [ "$(field "$result" skip)" = "false" ]
}

@test "chromatic.yml: on the default branch, an all-zero BEFORE does not skip" {
  body="$(extract_step_body "$REPO_ROOT/.github/workflows/chromatic.yml" "Check chore-deps commit")"
  [ -n "$body" ]
  setup_chromatic_sandbox
  commit_file package.json '{}' "chore(deps): bump x"
  result="$(run_step_capture "$body" "DEFAULT_BRANCH=main" "REF_NAME=main" "BEFORE=0000000000000000000000000000000000000000")"
  [ "$(field "$result" skip)" = "false" ]
}

@test "chromatic.yml: on the default branch, BEFORE=parent and a manifest-only commit skips" {
  body="$(extract_step_body "$REPO_ROOT/.github/workflows/chromatic.yml" "Check chore-deps commit")"
  [ -n "$body" ]
  setup_chromatic_sandbox
  parent="$(git -C "$SANDBOX" rev-parse HEAD)"
  commit_file package.json '{}' "chore(deps): bump x"
  result="$(run_step_capture "$body" "DEFAULT_BRANCH=main" "REF_NAME=main" "BEFORE=$parent")"
  [ "$(field "$result" skip)" = "true" ]
}

# -----------------------------------------------------------------------------
# Registered-package manifests (SPEC-092 coupling 7)
#
# The predicate reads the package registry and each descriptor's
# `dependencyManifests` globs from the tree the script sits in, so these tests
# run a sandbox copy of the script beside a literal registry and descriptor.
# The live registry and descriptor are never copied.
# -----------------------------------------------------------------------------

make_sandbox() {
  SANDBOX="$BATS_TEST_TMPDIR/sandbox"
  mkdir -p "$SANDBOX/.gaia/scripts" "$SANDBOX/.claude/hooks/lib"
  cp "$PREDICATE" "$SANDBOX/.gaia/scripts/"
  cp "$REPO_ROOT/.claude/hooks/lib/gaia-packages.sh" "$SANDBOX/.claude/hooks/lib/"
  cp "$REPO_ROOT/.claude/hooks/lib/safe-read.sh" "$SANDBOX/.claude/hooks/lib/"
  SANDBOX_PREDICATE="$SANDBOX/.gaia/scripts/chore-deps-skip.sh"
}

write_package() {
  local directory="$1"
  mkdir -p "$SANDBOX/$directory"
  cat > "$SANDBOX/$directory/gaia.package.json" <<'JSON'
{
  "schemaVersion": 1,
  "name": "web",
  "globs": {
    "unitTests": ["app/**/*.test.ts"],
    "strictCandidates": ["app/utils/**"],
    "emergentTests": ["app/components/**/*.test.ts"],
    "preCommitSource": ["app/**"],
    "doctorConfigs": ["doctor.config.*"],
    "dependencyManifests": ["package.json"]
  },
  "wiki": { "sourcePaths": ["app/"], "inventoryPaths": ["app/"], "flowPaths": ["app/"] }
}
JSON
}

use_frontend_registry() {
  make_sandbox
  printf '[{"name":"web","path":"apps/web"}]\n' > "$SANDBOX/.gaia/packages.json"
  write_package apps/web
}

use_root_registry() {
  make_sandbox
  printf '[{"name":"web","path":"."}]\n' > "$SANDBOX/.gaia/packages.json"
  write_package .
}

# Run the sandbox predicate keeping stdout (STDOUT_TEXT) and stderr (STDERR_TEXT)
# apart; the exit status must be 0.
sandbox_predicate_split() {
  local status_code=0
  STDOUT_TEXT=$(bash "$SANDBOX_PREDICATE" "$1" <<<"$2" 2>"$BATS_TEST_TMPDIR/stderr") || status_code=$?
  STDERR_TEXT=$(cat "$BATS_TEST_TMPDIR/stderr")
  [ "$status_code" -eq 0 ]
}

sandbox_predicate() {
  run bash "$SANDBOX_PREDICATE" "$1" <<<"$2"
  [ "$status" -eq 0 ]
}

# expect_decision <label> <expected> <subject> <changed paths>: one row of a case
# table. The label is echoed first, so a red row names itself in the bats output.
expect_decision() {
  echo "case: $1"
  sandbox_predicate "$3" "$4"
  [ "$output" = "$2" ]
}

@test "package manifests: dependency-only decision per registered package manifest layout" {
  use_frontend_registry
  expect_decision "a lockfile plus apps/web/package.json is dependency-only" true \
    'chore(deps): bump x' $'pnpm-lock.yaml\napps/web/package.json'
  expect_decision "the same paths under a feat subject are not" false \
    'feat: x' $'pnpm-lock.yaml\napps/web/package.json'
  expect_decision "a frontend source file beside the manifests is not dependency-only" false \
    'chore(deps): bump x' $'pnpm-lock.yaml\napps/web/package.json\napps/web/app/a.ts'
  expect_decision "a nested package.json under the package is not a manifest" false \
    'chore(deps): bump x' 'apps/web/app/foo/package.json'
  expect_decision "package.json under an unregistered directory is not a manifest" false \
    'chore(deps): bump x' 'x/package.json'
  expect_decision "a root source path beside the lockfile is not dependency-only" false \
    'chore(deps): bump x' $'pnpm-lock.yaml\napp/a.ts'
  expect_decision "security resolutions: an override plus the lockfile under a chore(deps) subject is dependency-only" true \
    'chore(deps): resolve 1 security advisory (cookie)' $'pnpm-workspace.yaml\npnpm-lock.yaml'

  echo "case: a registered package manifest is not accepted when the registry omits it"
  make_sandbox
  printf '[{"name":"web","path":"apps/web"}]\n' > "$SANDBOX/.gaia/packages.json"
  write_package apps/web
  printf '[]\n' > "$SANDBOX/.gaia/packages.json"
  sandbox_predicate 'chore(deps): bump x' 'apps/web/package.json'
  [ "$output" = "false" ]

  echo "case: with no registry the built-in frontend package is used"
  make_sandbox
  rm -rf "$SANDBOX/.gaia/packages.json" "$SANDBOX/apps"
  write_builtin_descriptor "$SANDBOX"
  sandbox_predicate 'chore(deps): bump x' $'pnpm-lock.yaml\napps/web/package.json'
  [ "$output" = "true" ]

  use_root_registry
  expect_decision "path-dot layout: root package.json plus the lockfile is dependency-only" true \
    'chore(deps): bump x' $'package.json\npnpm-lock.yaml'
  expect_decision "path-dot layout: an app/ source file beside the lockfile is not" false \
    'chore(deps): bump x' $'pnpm-lock.yaml\napp/a.ts'
}

@test "package manifests: an unreadable registry, a missing descriptor or a missing registry reader prints false with a gaia-packages reason" {
  echo "case: an unparseable registry prints false and the reason on stderr"
  use_frontend_registry
  printf 'not json {\n' > "$SANDBOX/.gaia/packages.json"
  sandbox_predicate_split 'chore(deps): bump x' $'pnpm-lock.yaml\napps/web/package.json'
  [ "$STDOUT_TEXT" = "false" ]
  grep -qF -- "gaia-packages: " <<<"$STDERR_TEXT"

  echo "case: a missing descriptor prints false, even for root manifests only"
  use_frontend_registry
  rm "$SANDBOX/apps/web/gaia.package.json"
  sandbox_predicate_split 'chore(deps): bump x' $'pnpm-lock.yaml\npackage.json'
  [ "$STDOUT_TEXT" = "false" ]
  grep -qF -- "gaia-packages: " <<<"$STDERR_TEXT"

  echo "case: a missing registry reader prints false"
  use_frontend_registry
  rm "$SANDBOX/.claude/hooks/lib/gaia-packages.sh"
  sandbox_predicate_split 'chore(deps): bump x' 'package.json'
  [ "$STDOUT_TEXT" = "false" ]
  grep -qF -- "gaia-packages: " <<<"$STDERR_TEXT"
}

# Runs $1 on stdin path list $2 where no file over 64 blocks can be written. A
# here-string fed to the script's reads would then fail: bash 5.1+ writes one
# past the pipe buffer to a temporary file, and older bash writes every one.
predicate_without_temporary_files() {
  run bash -c 'trap "" XFSZ; ulimit -f 64; bash "$1" "chore(deps): bump x" < "$2"' _ "$1" "$2"
}

# bats test_tags=protected
@test "a large path list is still decided when no temporary file can be written" {
  setup_sandbox_repo
  { awk 'BEGIN { for (i = 0; i < 20000; i++) print "package.json" }'; printf 'app/x.ts\n'; } > "$BATS_TEST_TMPDIR/paths"
  predicate_without_temporary_files "$SANDBOX/.gaia/scripts/chore-deps-skip.sh" "$BATS_TEST_TMPDIR/paths"
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]
}

# bats test_tags=protected
@test "a long manifest path is still matched when no temporary file can be written" {
  make_sandbox
  printf '[{"name":"web","path":"."}]\n' > "$SANDBOX/.gaia/packages.json"
  write_package .
  sed 's|"dependencyManifests": \["package.json"\]|"dependencyManifests": ["**/package.json"]|' \
    "$SANDBOX/gaia.package.json" > "$BATS_TEST_TMPDIR/descriptor"
  cp "$BATS_TEST_TMPDIR/descriptor" "$SANDBOX/gaia.package.json"
  printf '%s/package.json\n' "$(printf 'a%.0s' $(seq 1 200000))" > "$BATS_TEST_TMPDIR/paths"
  predicate_without_temporary_files "$SANDBOX_PREDICATE" "$BATS_TEST_TMPDIR/paths"
  [ "$status" -eq 0 ]
  [ "$output" = "true" ]
}

# bats test_tags=protected
@test "--base: an msw bump does not skip when no temporary file can be written" {
  setup_sandbox_repo
  commit_file package.json $'{\n"msw": "3.0.1"\n}'
  base="$(git -C "$SANDBOX" rev-parse HEAD)"
  # Guards against feeding the msw search a here-string: the diff has to outgrow
  # both a pipe buffer, past which bash 5.1+ spools a here-string to a temporary
  # file, and the file-size limit, which makes that write fail. The limit is
  # above zero because older bash spools every here-string, and the registry
  # load's small ones have to succeed.
  commit_file package.json "$(printf '{\n"msw": "3.0.2",\n'; seq -f '"filler-%g": "1",' 1 20000; printf '"end": "1"}')"
  run bash -c 'trap "" XFSZ; ulimit -f 64; bash "$1" --base "$2" "chore(deps): bump msw"' _ "$SANDBOX/.gaia/scripts/chore-deps-skip.sh" "$base"
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]
}

# bats test_tags=protected
@test "--base: an msw bump does not skip when the diff holds an invalid UTF-8 byte" {
  setup_sandbox_repo
  # The byte sits on an unchanged line above the bump, so the diff reaches it
  # before either msw line.
  commit_file package.json $'{\n"author": "\xff",\n"msw": "3.0.1"\n}'
  base="$(git -C "$SANDBOX" rev-parse HEAD)"
  commit_file package.json $'{\n"author": "\xff",\n"msw": "3.0.2"\n}'
  # Without the locale bash falls back to C, where this passes whatever the
  # script does.
  grep -qiE '^en_US\.utf-?8$' <<<"$(locale -a)" \
    || { echo "en_US.UTF-8 is not installed, so this test cannot fail here" >&2; return 1; }
  run --separate-stderr env LC_ALL=en_US.UTF-8 bash "$SANDBOX/.gaia/scripts/chore-deps-skip.sh" --base "$base" 'chore(deps): bump msw'
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]
}

@test "--base: an msw bump does not skip when a carriage return precedes the key" {
  setup_sandbox_repo
  commit_file package.json $'{\n\r"msw": "3.0.1"\n}'
  base="$(git -C "$SANDBOX" rev-parse HEAD)"
  commit_file package.json $'{\n\r"msw": "3.0.2"\n}'
  run bash "$SANDBOX/.gaia/scripts/chore-deps-skip.sh" --base "$base" 'chore(deps): bump msw'
  [ "$status" -eq 0 ]
  [ "$output" = "false" ]
}

# bats test_tags=protected
@test "--base: an msw bump does not skip when git config or attributes hide the diff text" {
  setup_sandbox_repo
  commit_file package.json $'{\n"msw": "3.0.1"\n}'
  base="$(git -C "$SANDBOX" rev-parse HEAD)"
  commit_file package.json $'{\n"msw": "3.0.2"\n}'

  # `true` as a driver prints nothing, so the diff it stands in for is empty.
  for setting in binary textconv external color; do
    echo "case: $setting"
    git -C "$SANDBOX" config --unset diff.hidden.textconv || [ "$?" -eq 5 ]
    case "$setting" in
      binary) printf 'package.json -diff\n' > "$SANDBOX/.git/info/attributes" ;;
      textconv)
        printf 'package.json diff=hidden\n' > "$SANDBOX/.git/info/attributes"
        git -C "$SANDBOX" config diff.hidden.textconv true
        ;;
      external)
        rm "$SANDBOX/.git/info/attributes"
        git -C "$SANDBOX" config diff.external true
        ;;
      color) git -C "$SANDBOX" config color.diff always ;;
    esac
    run bash "$SANDBOX/.gaia/scripts/chore-deps-skip.sh" --base "$base" 'chore(deps): bump msw'
    [ "$status" -eq 0 ]
    [ "$output" = "false" ]
  done
}

@test "tests.yml 'Check chore-deps title': a manifest-only diff skips unless it changes the msw entry" {
  body="$(extract_step_body "$REPO_ROOT/.github/workflows/tests.yml" "Check chore-deps title")"
  [ -n "$body" ]

  echo "case: a manifest-only diff that changes the msw entry does not skip"
  setup_sandbox_repo
  commit_file package.json '{"devDependencies":{
  "msw": "3.0.1"
}}'
  base="$(git -C "$SANDBOX" rev-parse HEAD)"
  commit_file package.json '{"devDependencies":{
  "msw": "3.0.2"
}}'
  result="$(run_step_capture "$body" PR_TITLE="chore(deps): bump msw" "PR_BASE_SHA=$base" "EVENT_NAME=pull_request")"
  [ "$(field "$result" exit_status)" -eq 0 ]
  [ "$(field "$result" skip)" = "false" ]

  echo "case: a manifest-only diff that changes another package still skips"
  rm -rf "$SANDBOX"
  setup_sandbox_repo
  commit_file package.json '{"devDependencies":{
  "msw": "3.0.2",
  "zod": "4.0.0"
}}'
  base="$(git -C "$SANDBOX" rev-parse HEAD)"
  commit_file package.json '{"devDependencies":{
  "msw": "3.0.2",
  "zod": "4.0.1"
}}'
  result="$(run_step_capture "$body" PR_TITLE="chore(deps): bump zod" "PR_BASE_SHA=$base" "EVENT_NAME=pull_request")"
  [ "$(field "$result" exit_status)" -eq 0 ]
  [ "$(field "$result" skip)" = "true" ]
}
