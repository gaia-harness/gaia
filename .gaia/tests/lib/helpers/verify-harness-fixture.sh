#!/usr/bin/env bash
# File-wide: the single-quoted `$` text is suite source written into fixture
# files, and the VHF_ variables are read by the sourcing suites.
# shellcheck disable=SC2016,SC2034
# Shared fixture for the verify-harness suites: a repository with a bare
# `origin`, `main` pushed to it, refs/remotes/origin/main fetched, and a
# feature branch checked out. It carries:
#
#   - stub checks at the real relative paths (shell-lint, build-staging, 01,
#     02, push-knip; the fitness CLI stub, which reports in JSON, is vhf_write_fitness_stub).
#     Each resolves its root from the working directory, logs
#     "<name>|<toplevel>" to $VERIFY_FIXTURE_LOG, and fails, printing the
#     file's content as its diagnostic, when the tracked control/<name> file is
#     non-empty. A commit flips a result and the merge base keeps its own, and
#     a runner that runs a check from the wrong directory logs the wrong root.
#   - real copies of the runner, its helpers and the script it loads, from the
#     working tree. VERIFY_HARNESS_SOURCE_DIRECTORY swaps in a scratch copy of
#     the runner and its helpers, which is how a mutant runs.
#   - fixture suites logging "bats|<suite>|<test>|<root>" per test run, should
#     anything run them: a whole-tree-marked suite, and suites naming
#     src/x-input.txt, src/s1-input.txt and .claude/rules/s2-rule.md.
#
# Only .gaia/local/ is ignored, so every stub, control file and suite is
# tracked. Everything lands under $BATS_TEST_TMPDIR.
#
# Variables set: VHF_ROOT (physical root), VHF_ORIGIN, VHF_SHIM (a stub
# linter and a logging bats), VERIFY_FIXTURE_LOG (exported), VHF_RUNS (the
# run record file, under the fixture, which is its own main checkout).
#
# vhf_init leaves the feature branch feat/verify checked out; with
# --no-branch it stops on main's root commit, and vhf_branch cuts the branch
# after main has been given its own commits.

# vhf_git <args...>: git in the fixture with a fixed identity.
vhf_git() {
  git -C "$VHF_ROOT" -c user.email=gaia-test@example.com -c user.name="GAIA Test" -c commit.gpgsign=false "$@"
}

# vhf_write_stub <relative path> <control name>
vhf_write_stub() {
  local stub_path="$VHF_ROOT/$1" control_name="$2"
  mkdir -p "${stub_path%/*}"
  cat >"$stub_path" <<EOF
#!/usr/bin/env bash
toplevel="\$(git rev-parse --show-toplevel)"
printf '%s|%s\n' "$control_name" "\$toplevel" >>"\${VERIFY_FIXTURE_LOG:?}"
if [ "$control_name" = build-staging ]; then
  if [ "\$#" -ne 1 ] || [ ! -d "\$1" ] || [ -n "\$(ls -A "\$1")" ]; then
    printf 'Output dir does not exist or is not empty: %s\n' "\${1:-}" >&2
    exit 1
  fi
fi
if [ -s "\$toplevel/control/$control_name" ]; then
  cat "\$toplevel/control/$control_name" >&2
  exit 1
fi
printf '%s passed\n' "$control_name"
EOF
  chmod +x "$stub_path"
}

# vhf_write_fitness_stub: a stub .gaia/cli/gaia that logs
# "line-limit|<toplevel>", writes its arguments to
# $VERIFY_FIXTURE_LOG.line-limit-arguments, and, while control/line-limit is
# non-empty, reports each of its lines as an over-limit file in the CLI's JSON
# shape and exits 1.
vhf_write_fitness_stub() {
  cat >"$VHF_ROOT/.gaia/cli/gaia" <<'EOF'
#!/usr/bin/env bash
toplevel="$(git rev-parse --show-toplevel)"
printf 'line-limit|%s\n' "$toplevel" >>"${VERIFY_FIXTURE_LOG:?}"
printf '%s\n' "$*" >"$VERIFY_FIXTURE_LOG.line-limit-arguments"
if [ -s "$toplevel/control/line-limit" ]; then
  jq -R '{rule_id: "authoring.harness.growth", severity: "error", file: ., line: 1, message: "over the limit"}' \
    "$toplevel/control/line-limit" | jq -s '{findings: .}'
  exit 1
fi
printf '{"findings":[]}\n'
EOF
  chmod +x "$VHF_ROOT/.gaia/cli/gaia"
}

# vhf_write_suite <relative path> <mark: yes|no|tests:<slug,slug>|tests+:<slug,slug>> <names...>:
# a suite whose tests each fail while control/<test file stem>-<test slug> is
# non-empty. `yes` marks the whole file; `tests:` marks only the listed tests
# with the per-test tag, and `tests+:` does the same with the tag in a comma
# list (`slow,<tag>`). The mark lines are assembled at run time, so they never
# sit at column 0 here.
vhf_write_suite() {
  local relative_path="$1" suite_path="$VHF_ROOT/$1" marked="$2" stem test_slug marked_tests=""
  case "$marked" in
    tests:*) marked_tests=",${marked#tests:}," ;;
    tests+:*) marked_tests=",${marked#tests+:}," ;;
  esac
  shift 2
  stem="${suite_path##*/}"
  stem="${stem%.bats}"
  mkdir -p "${suite_path%/*}"
  {
    printf '#!/usr/bin/env bats\n'
    [ "$marked" = yes ] && printf '# bats %s\n' 'file_tags=whole-tree'
    printf 'setup() {\n'
    printf '  fixture_root="$(cd "$BATS_TEST_DIRNAME/.." && pwd -P)"\n'
    printf '  printf "bats|%%s|%%s|%%s\\n" "%s" "$BATS_TEST_DESCRIPTION" "$fixture_root" >>"${VERIFY_FIXTURE_LOG:?}"\n' "$relative_path"
    printf '}\n'
    for test_slug in "$@"; do
      if [ -n "$marked_tests" ] && [ "${marked_tests#*",$test_slug,"}" != "$marked_tests" ]; then
        case "$marked" in
          tests+:*) printf '# bats %s\n' 'test_tags=slow,whole-tree' ;;
          *) printf '# bats %s\n' 'test_tags=whole-tree' ;;
        esac
      fi
      printf '@test "%s %s" {\n  [ ! -s "$fixture_root/control/%s-%s" ]\n}\n' "$stem" "$test_slug" "$stem" "$test_slug"
    done
  } >"$suite_path"
}

# vhf_add_test <relative suite path> <slug>: append one control-file test.
vhf_add_test() {
  local suite_path="$VHF_ROOT/$1" stem
  stem="${suite_path##*/}"
  stem="${stem%.bats}"
  printf '@test "%s %s" {\n  [ ! -s "$fixture_root/control/%s-%s" ]\n}\n' "$stem" "$2" "$stem" "$2" >>"$suite_path"
}

# vhf_control <name> <diagnostic text|"">: set a control file (not committed).
vhf_control() {
  mkdir -p "$VHF_ROOT/control"
  printf '%s' "$2" >"$VHF_ROOT/control/$1"
  [ -z "$2" ] || printf '\n' >>"$VHF_ROOT/control/$1"
}

# vhf_commit [message]: commit everything.
vhf_commit() {
  vhf_git add -A && vhf_git commit -q -m "${1:-change}"
}

# vhf_main_change <path> <text> [message]: land a commit on origin's main and
# fetch it, leaving the feature branch where it was.
vhf_main_change() {
  local branch
  branch="$(vhf_git branch --show-current)"
  vhf_git checkout -q main || return 1
  mkdir -p "$(dirname "$VHF_ROOT/$1")"
  printf '%s\n' "$2" >"$VHF_ROOT/$1"
  vhf_commit "${3:-main change}" && vhf_git push -q origin main 2>/dev/null || return 1
  vhf_git fetch -q origin && vhf_git checkout -q "$branch"
}

# vhf_init [--no-branch]: build the fixture; a feature branch unless asked not.
vhf_init() {
  [ -n "${BATS_TEST_TMPDIR:-}" ] || { printf 'vhf_init: BATS_TEST_TMPDIR is unset\n' >&2; return 1; }
  local source_root source_tests repository script_name real_bats
  source_root="$(cd "${BASH_SOURCE[0]%/*}/../../../.." && pwd -P)" || return 1
  source_tests="${VERIFY_HARNESS_SOURCE_DIRECTORY:-$source_root/.gaia/tests}"
  repository="$BATS_TEST_TMPDIR/repo"
  VHF_ORIGIN="$BATS_TEST_TMPDIR/origin.git"
  VERIFY_FIXTURE_LOG="$BATS_TEST_TMPDIR/checks.log"
  export VERIFY_FIXTURE_LOG
  : >"$VERIFY_FIXTURE_LOG"
  git init -q --bare -b main "$VHF_ORIGIN" || return 1
  git init -q -b main "$repository" || return 1
  VHF_ROOT="$(cd "$repository" && pwd -P)" || return 1
  printf '.gaia/local/\n' >"$VHF_ROOT/.gitignore"

  mkdir -p "$VHF_ROOT/.gaia/scripts" "$VHF_ROOT/.gaia/tests/helpers" "$VHF_ROOT/.gaia/cli" "$VHF_ROOT/.claude" || return 1
  cp "$source_root/.gaia/scripts/main-root-lib.sh" "$VHF_ROOT/.gaia/scripts/main-root-lib.sh" || return 1
  cp "$source_root/.gaia/scripts/exclusive-lock-lib.sh" "$VHF_ROOT/.gaia/scripts/exclusive-lock-lib.sh" || return 1
  cp "$source_tests/verify-harness.sh" "$VHF_ROOT/.gaia/tests/verify-harness.sh" || return 1
  for script_name in verify-harness-lib.sh verify-harness-base-lib.sh verify-harness-modes-lib.sh verify-run-record.sh verify-run-record.jq; do
    cp "$source_tests/helpers/$script_name" "$VHF_ROOT/.gaia/tests/helpers/$script_name" || return 1
  done

  vhf_write_stub .gaia/tests/shell-lint.sh shell-lint
  vhf_write_stub .gaia/tests/distribution/lib/build-staging.sh build-staging
  vhf_write_stub .gaia/tests/distribution/01-files-present.sh 01-files-present
  vhf_write_stub .gaia/tests/distribution/02-marker-strip.sh 02-marker-strip
  vhf_write_stub .gaia/scripts/push-knip.sh push-knip
  printf '#!/bin/sh\nexit 0\n' >"$VHF_ROOT/.gaia/cli/gaia-maintainer"
  chmod +x "$VHF_ROOT/.gaia/cli/gaia-maintainer"
  vhf_write_fitness_stub
  printf '{}\n' >"$VHF_ROOT/.claude/gaia-fitness.json"

  vhf_write_suite suites/whole.bats yes zero one
  # The whole-tree behavior: an outcome that depends on files no suite names.
  printf '@test "whole content" {\n  run grep -rlF FORBIDDEN "$fixture_root/content"\n  [ "$status" -ne 0 ]\n}\n' \
    >>"$VHF_ROOT/suites/whole.bats"
  vhf_write_suite suites/x.bats no input
  vhf_write_suite suites/s1.bats no input
  vhf_write_suite suites/s2.bats no rule
  # Each suite names a file, so a change there would select it.
  printf '# reads src/x-input.txt\n' >>"$VHF_ROOT/suites/x.bats"
  printf '# reads src/s1-input.txt\n' >>"$VHF_ROOT/suites/s1.bats"
  printf '# reads .claude/rules/s2-rule.md\n' >>"$VHF_ROOT/suites/s2.bats"
  mkdir -p "$VHF_ROOT/src" "$VHF_ROOT/.claude/rules" "$VHF_ROOT/apps/web/app" "$VHF_ROOT/control"
  printf 'x\n' >"$VHF_ROOT/src/x-input.txt"
  printf 's1\n' >"$VHF_ROOT/src/s1-input.txt"
  printf 's2\n' >"$VHF_ROOT/.claude/rules/s2-rule.md"
  printf 'page\n' >"$VHF_ROOT/apps/web/app/page.txt"
  # Tracked and empty, so a test's uncommitted edit to one is a tracked change.
  for script_name in shell-lint line-limit build-staging 01-files-present 02-marker-strip; do
    : >"$VHF_ROOT/control/$script_name"
  done

  VHF_SHIM="$BATS_TEST_TMPDIR/shim"
  mkdir -p "$VHF_SHIM"
  printf '#!/bin/sh\nexit 0\n' >"$VHF_SHIM/shellcheck"
  real_bats="$(command -v bats)" || return 1
  cat >"$VHF_SHIM/bats" <<EOF
#!/usr/bin/env bash
printf 'bats-process|%s\n' "\$*" >>"\${VERIFY_FIXTURE_LOG:?}"
exec "$real_bats" "\$@"
EOF
  chmod +x "$VHF_SHIM/shellcheck" "$VHF_SHIM/bats"

  vhf_commit base || return 1
  vhf_git remote add origin "$VHF_ORIGIN" && vhf_git push -q origin main 2>/dev/null || return 1
  vhf_git fetch -q origin || return 1
  VHF_RUNS="$VHF_ROOT/.gaia/local/protected/verify-runs/runs.jsonl"
  [ "${1:-}" = --no-branch ] && return 0
  vhf_git checkout -q -b feat/verify
}

# vhf_branch: push main as it stands, fetch it, and cut the feature branch.
vhf_branch() {
  vhf_git push -q origin main 2>/dev/null && vhf_git fetch -q origin && vhf_git checkout -q -b feat/verify
}

# vhf_path_without <tool...>: print a PATH directory holding every command of
# the current PATH except the named ones. Each name links to its first
# executable non-directory entry on PATH, as PATH lookup resolves it, so a
# non-executable file or a directory earlier on PATH never shadows the command.
# The linter is always the stub, and naming it removes even that.
vhf_path_without() {
  local farm="$BATS_TEST_TMPDIR/farm" path_directory command_path omitted
  local -a links
  local saved_ifs="$IFS"
  rm -rf "$farm"
  mkdir -p "$farm"
  IFS=:
  for path_directory in $PATH; do
    IFS="$saved_ifs"
    [ "$path_directory" = "$VHF_SHIM" ] && continue
    [ -d "$path_directory" ] || continue
    links=()
    for command_path in "$path_directory"/*; do
      [ -x "$command_path" ] && [ ! -d "$command_path" ] || continue
      [ -L "$farm/${command_path##*/}" ] && continue
      links+=("$command_path")
    done
    # One ln per directory, not per executable: a fork per command on PATH
    # makes building the farm slow.
    [ "${#links[@]}" -eq 0 ] || ln -s "${links[@]}" "$farm/"
  done
  IFS="$saved_ifs"
  rm -f "$farm/shellcheck"
  cp "$VHF_SHIM/shellcheck" "$farm/shellcheck"
  for omitted in "$@"; do
    rm -f "${farm:?}/$omitted"
  done
  printf '%s\n' "$farm"
}

# vhf_log_entries <name>: the toplevels a stub logged, one per line.
vhf_log_entries() {
  awk -F'|' -v name="$1" '$1 == name { print $2 }' "$VERIFY_FIXTURE_LOG"
}

# fixture [--no-branch]: vhf_init, the shim first on PATH, and the fixture as
# the working directory.
fixture() {
  vhf_init "$@" || return 1
  PATH="$VHF_SHIM:$PATH"
  cd "$VHF_ROOT" || return 1
}

run_runner() {
  run bash "$VHF_ROOT/.gaia/tests/verify-harness.sh" "$@"
}

# real_fitness_cli: swap the stub for the committed CLI and give the fixture
# what the line-limit rules read: the maintainer marker and a root CLAUDE.md.
real_fitness_cli() {
  cp "$REPO_ROOT/.gaia/cli/gaia" .gaia/cli/gaia
  mkdir -p .claude/rules/maintainers
  printf '# marker\n' >.claude/rules/maintainers/harness-triage-threshold.md
  printf '# root\n' >CLAUDE.md
}

# has / lacks <text>, has_line <regex>: assertions on $output that print the
# output when they fail.
has() {
  grep -qF -- "$1" <<<"$output" && return 0
  printf 'expected output to contain: %s\n--- output ---\n%s\n' "$1" "$output" >&2
  return 1
}

lacks() {
  grep -qF -- "$1" <<<"$output" || return 0
  printf 'expected output not to contain: %s\n--- output ---\n%s\n' "$1" "$output" >&2
  return 1
}

has_line() {
  grep -qE -- "$1" <<<"$output" && return 0
  printf 'expected a line matching: %s\n--- output ---\n%s\n' "$1" "$output" >&2
  return 1
}

# block_after <line prefix>: the indented lines following the first output
# line that starts with the prefix.
block_after() {
  awk -v prefix="$1" '
    found && /^  / { print; next }
    found { exit }
    index($0, prefix) == 1 { found = 1 }
  ' <<<"$output"
}

# every_label_is <SKIP|PASS> <label>...: each label's one outcome line.
every_label_is() {
  local outcome="$1" label
  shift
  for label in "$@"; do
    if [ "$outcome" = SKIP ]; then
      has_line "^SKIP  $label: " || return 1
      grep -qE -- "^PASS  $label " <<<"$output" && { printf 'skipped step printed PASS: %s\n' "$label" >&2; return 1; }
    else
      has_line "^PASS  $label \\([0-9]+s\\)$" || return 1
      grep -qE -- "^SKIP  $label: " <<<"$output" && { printf 'passing step printed SKIP: %s\n' "$label" >&2; return 1; }
    fi
  done
  true
}

# begin_case <label>: name the case in the output and start its check log
# empty, so one case's log entries never satisfy the next case's assertions.
begin_case() {
  printf 'case: %s\n' "$1"
  : >"$VERIFY_FIXTURE_LOG"
}
