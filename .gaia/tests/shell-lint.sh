#!/usr/bin/env bash
# shell-lint.sh: run shellcheck over every tracked shell script, bats suite, and
# git hook, then parse every tracked shell script with bash 3.2, then the
# repo-authored guards shellcheck cannot model: the hook
# array-guard (.gaia/scripts/lint-hook-array-guard.sh), the git path-quoting
# guard (.gaia/scripts/lint-git-path-quoting.sh), the workflow
# run-interpolation guard (.gaia/scripts/lint-workflow-run-interpolation.sh),
# the errexit status-read guard (.gaia/scripts/lint-errexit-status-read.sh),
# the SIGPIPE-reader guard (.gaia/scripts/lint-sigpipe-readers.sh), the hook
# cwd-relative-load guard (.gaia/scripts/lint-hook-cwd-relative-loads.sh), the
# hook jq-availability guard (.gaia/scripts/lint-hook-jq-availability.sh), the
# jq `as`-binding guard (.gaia/scripts/lint-jq-as-binding.sh), and the
# safe-read guard (.gaia/scripts/lint-safe-read.sh).
# Exit 0 when clean, 1 on any finding at or above the severity floor, and 1 on
# a pass that cannot run at all (no shellcheck binary, an empty *.sh discovery
# set, an unusable bash-3.2 interpreter). A red gate is therefore not always a
# findings list; the ERROR line says which case it is. Exit 2 is neither: it is
# a usage error, a bad argument, and no pass ran at all.
# Run it directly from anywhere: `bash .gaia/tests/shell-lint.sh`.
#
# Usage: shell-lint.sh [--only bash32-parse|guards] [--paths-from <file>]
#
# `--paths-from` narrows the shellcheck passes and the bash-3.2 parse pass to
# the tracked files the given NUL-delimited list names; a pass whose set comes
# back empty is skipped, not failed. It narrows lint-errexit-status-read,
# lint-git-path-quoting and lint-sigpipe-readers the same way, through
# GAIA_GUARD_DELTA_FILE (.gaia/scripts/guard-discovery-lib.sh), unless the delta
# changes that guard's own sources. The other folded guards scan the whole tree.
# `verify-harness.sh round` passes the
# round's delta here; branch mode and CI lint the whole tree.
#
# `--only bash32-parse` runs the bash-3.2 parse pass and nothing else. That is
# how .github/workflows/shell-lint.yml arms that pass on a job carrying a real
# bash 3.2 (through SHELL_LINT_BASH32), without the shellcheck harness there:
# every other pass either needs shellcheck or reads a surface the shell-lint
# job already covers. The parse pass is the one whose verdict depends on the
# interpreter, so it is the one worth a second job.
#
# `--only guards` runs the folded guards and nothing else: no shellcheck binary
# is required and neither the shellcheck passes nor the bash-3.2 parse pass
# run. `verify-harness.sh` uses it on a host without shellcheck, so the guards'
# verdict over the real tree is never skipped along with the linter.
#
# Maintainer-only. Adopters run GAIA's bash but never author it, so the linter
# guarding the framework's own shell has no adopter surface. Excluded from the
# release tarball by the `.gaia/tests` entry in `.gaia/release-exclude`.
#
# Why a gate and not just the audit agent: the code-audit-maintainer-shell agent
# is model-dispatched, so nothing deterministic enforces a clean tree through
# it. Hand-applied linting regresses silently. This is the deterministic
# backstop: `verify-harness.sh branch` runs it before the first member
# dispatch and `verify-harness.sh round` runs it in every audit round, so a
# member is dispatched on a tree that already passed it. The agent keeps the
# lenses shellcheck cannot model (hook fail-open, stdin-JSON shape,
# `jq -n` injection safety).
#
# Two severity floors over three discovery passes, because the file types carry
# different noise profiles:
#
#   *.sh   -> `style`, the strictest floor. The genuine style/info-tier codes are
#            curated: SC1091/SC1090 (shellcheck cannot follow a dynamically
#            sourced path) are excluded below as pure tooling artifacts, and the
#            intentional single-quoted jq/awk programs (SC2016) carry file-level
#            `# shellcheck disable=SC2016` directives, so the gate stays live to a
#            genuine SC2016 bug in any file that does not opt out.
#
#   .githooks/* -> `style` as well, but linted as POSIX `sh` in a pass of its own.
#            The hooks are extensionless, so no glob above reaches them, and
#            git runs each one directly as a POSIX sh script, so bash-only
#            constructs must fail here even though they pass in the *.sh pass.
#
#   *.bats -> `warning`. Errors and warnings are the tiers with live failure
#            modes (a masked `!` assertion that never fails a test [SC2314], a
#            `local x=$(...)` that swallows the command's exit [SC2155], a `cd`
#            with no `|| exit` guard [SC2164]). The `info`/`style` tiers on bats
#            carry structural false positives from the bats execution model
#            (SC2030/SC2031 subshell state from `run`, SC2016 assertion
#            strings); those sit below the `warning` floor and never fire, so
#            bats needs no blunt per-code exclude list. Run
#            `shellcheck -S style <file>` by hand to see the sub-floor tiers.
#
# Never begin a comment line with the bare word `shellcheck`: a comment of that
# shape is parsed as a directive, and a malformed one (SC1072/SC1073) aborts the
# parse of the whole file, silently leaving it unlinted. Write "Run shellcheck
# ..." or "The shellcheck binary ..." instead. Two lines in this very file tripped
# that trap on the gate's first CI run.
#
# Prerequisites:
#   the shellcheck binary on PATH; install via:
#     brew install shellcheck          (macOS)
#     https://github.com/koalaman/shellcheck/releases  (pinned tarball, as CI does)
#
# CI: .github/workflows/shell-lint.yml
set -euo pipefail

# Pass selection. Empty is the default and what every existing caller passes: it
# runs every pass below, unchanged. One value is selectable, for the reason the
# header gives.
ONLY_PASS=
PATHS_FROM=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --only)
      # `--only <value>`, not `--only=<value>`: one spelling, the same one
      # .gaia/scripts/verify-required-checks.sh takes for its own flags.
      if [ "$#" -lt 2 ]; then
        echo "ERROR: --only needs a pass name" >&2
        exit 2
      fi
      ONLY_PASS="$2"
      shift 2
      ;;
    --paths-from)
      if [ "$#" -lt 2 ] || [ ! -r "$2" ]; then
        echo "ERROR: --paths-from needs a readable file of NUL-delimited repo-relative paths" >&2
        exit 2
      fi
      PATHS_FROM="$2"
      shift 2
      ;;
    *)
      echo "ERROR: unknown argument: $1" >&2
      echo "usage: shell-lint.sh [--only bash32-parse|guards] [--paths-from <file>]" >&2
      exit 2
      ;;
  esac
done

case "$ONLY_PASS" in
  '' | bash32-parse | guards) ;;
  *)
    # Reject rather than fall through to a full run. A typo'd pass name reaching
    # the default would run the shellcheck passes on the bash32-parse job, which
    # installs no shellcheck, and report the flag's own absence as a lint
    # failure -- loud, but about the wrong thing.
    echo "ERROR: unknown --only pass: $ONLY_PASS (known: bash32-parse, guards)" >&2
    exit 2
    ;;
esac

# Per-file-type severity floors (see the block above). *.sh is held to the
# strictest `style` tier; *.bats joins at `warning`, where the structural bats
# false positives sit below the floor.
SH_SEVERITY=style
BATS_SEVERITY=warning

# Tooling-artifact codes disabled for every pass: SC1091/SC1090 are "shellcheck
# cannot resolve a sourced path computed at runtime", which carries no failure
# mode and fires across the tree wherever a script sources a sibling by a derived
# path. Passed on the command line rather than a repo-root .shellcheckrc, so this
# config stays inside the maintainer-only gate and never ships to adopters as a
# newly-distributed file.
TOOLING_EXCLUDE=SC1091,SC1090

# Pin the linter version so the gate's verdict cannot depend on which machine ran
# it. Ubuntu's apt ships 0.9.0 while Homebrew ships newer, and their directive
# parsers disagree: 0.9.0 flags a comment beginning with whitespace + the word
# `shellcheck` and 0.11.0 does not, so this script passed locally and failed in CI
# on its own first run. CI installs exactly this version; a local mismatch warns
# rather than blocks, because CI is the authority.
SHELLCHECK_PIN=0.11.0

REPO_ROOT="$(git -C "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" rev-parse --show-toplevel)"

echo "==> .gaia/tests/shell-lint.sh"

# Both are preconditions of the shellcheck passes below and of nothing else,
# so either `--only` mode skips them. Demanding the binary unconditionally
# would red the bash32-parse job, which installs no
# linter at all. (That last line deliberately does not begin with the bare word
# a directive is spelled with, per the trap this file's header records.)
if [ -z "$ONLY_PASS" ]; then
  if ! command -v shellcheck >/dev/null 2>&1; then
    echo "ERROR: shellcheck not found on PATH. Install it first:" >&2
    echo "  brew install shellcheck        (macOS)" >&2
    echo "  apt-get install -y shellcheck  (Debian/Ubuntu)" >&2
    exit 1
  fi

  have_version="$(shellcheck --version 2>/dev/null | awk '/^version:/ {print $2}')"
  if [ -n "$have_version" ] && [ "$have_version" != "$SHELLCHECK_PIN" ]; then
    echo "WARN: local shellcheck is $have_version but CI pins $SHELLCHECK_PIN;" >&2
    echo "      verdicts can differ between versions. CI is the authority." >&2
  fi
fi

# narrow_to_paths_from: pass through, NUL-delimited, the paths on stdin that the
# --paths-from list names; with no list, every path. A case match on the joined
# list rather than an associative array, which bash 3.2 lacks.
paths_from_joined=""
if [ -n "$PATHS_FROM" ]; then
  paths_from_joined="$(tr '\0' '\n' < "$PATHS_FROM")"
fi
narrow_to_paths_from() {
  local candidate_path
  while IFS= read -r -d '' candidate_path; do
    if [ -z "$PATHS_FROM" ]; then
      printf '%s\0' "$candidate_path"
      continue
    fi
    case $'\n'"$paths_from_joined"$'\n' in
      *$'\n'"$candidate_path"$'\n'*) printf '%s\0' "$candidate_path" ;;
    esac
  done
}

# Tracked files only. Worktrees under .claude/worktrees/ are untracked checkouts
# of these same scripts, so `git ls-files` never double-counts them.
#
# Collected with a read loop rather than `mapfile`: mapfile is bash 4+, and these
# scripts are authored and run on stock macOS /bin/bash (3.2.57).
#
# NUL-delimited, because under git's default `core.quotePath` a tracked path
# carrying a non-ASCII byte prints C-quoted (`"caf\303\251.sh"`). The quoted
# form fails the `[ -f ]` test every consumer applies and is dropped silently,
# so the pass reports clean having never opened the file. The empty-set guard
# below cannot catch that: the other files match normally, so the set is not
# empty. `.gaia/scripts/lint-git-path-quoting.sh` is the check that keeps this
# whole family quoted.
sh_scripts=()
while IFS= read -r -d '' tracked_path; do
  sh_scripts+=("$tracked_path")
done < <(git -C "$REPO_ROOT" -c core.quotepath=false ls-files -z '*.sh' | narrow_to_paths_from)

bats_scripts=()
while IFS= read -r -d '' tracked_path; do
  bats_scripts+=("$tracked_path")
done < <(git -C "$REPO_ROOT" -c core.quotepath=false ls-files -z '*.bats' | narrow_to_paths_from)

githook_hooks=()
while IFS= read -r -d '' tracked_path; do
  githook_hooks+=("$tracked_path")
done < <(git -C "$REPO_ROOT" -c core.quotepath=false ls-files -z '.githooks/*' | narrow_to_paths_from)

# Guard the expansion below: on bash 3.2 a bare "${sh_scripts[@]}" over an EMPTY
# array aborts with `unbound variable` under `set -u`. An empty *.sh result also
# means the glob or the repo root resolved wrong, which should fail loudly, not
# lint nothing and report success. The *.bats set is allowed to be empty and is
# simply skipped; only the always-present *.sh set is a hard precondition. A
# --paths-from list legitimately names no script, so there it is skipped too.
if [ "${#sh_scripts[@]}" -eq 0 ] && [ -z "$PATHS_FROM" ]; then
  echo "ERROR: no tracked *.sh files found under $REPO_ROOT" >&2
  exit 1
fi
if [ -n "$PATHS_FROM" ]; then
  echo "    scope: shellcheck and the bash-3.2 parse cover only the files $PATHS_FROM lists, as do lint-errexit-status-read, lint-git-path-quoting and lint-sigpipe-readers; the other folded guards scan the whole tree"
fi

# Concurrent shellcheck workers. One shellcheck invocation is single-threaded and
# CPU-bound, so a pass costs the whole file list on one core; splitting the list
# across workers costs the longest chunk. Capped rather than set to the core
# count: on a 12-core machine 6 workers lint the tree in ~8.0s and 12 in ~6.6s,
# so the last doubling buys under two seconds for twice the resident shellcheck
# processes. `getconf _NPROCESSORS_ONLN` is the portable count -- macOS has no
# `nproc` and the CI image has no `sysctl -n hw.ncpu` -- and a machine that
# answers with nothing or with non-digits falls back to 2 rather than failing.
JOBS_CAP=6
detect_jobs() {
  local processor_count
  processor_count="$(getconf _NPROCESSORS_ONLN 2>/dev/null || true)"
  case "$processor_count" in
    '' | *[!0-9]*) processor_count=2 ;;
  esac
  if [ "$processor_count" -lt 1 ]; then
    processor_count=1
  fi
  if [ "$processor_count" -gt "$JOBS_CAP" ]; then
    processor_count="$JOBS_CAP"
  fi
  printf '%s\n' "$processor_count"
}
JOBS="$(detect_jobs)"

# Per-worker logs. Removed on every exit path, including the failing one.
LINT_TEMPORARY_DIRECTORY="$(mktemp -d "${RUNNER_TEMP:-/tmp}/shell-lint.XXXXXX")"
trap 'rm -rf "$LINT_TEMPORARY_DIRECTORY"' EXIT

# Run one shellcheck pass over a file list, split across $JOBS concurrent
# workers: concurrent workers cannot write to a shared stdout, or
# findings from different chunks interleave differently on every run. Each
# worker buffers to its own log; the logs replay after every worker is waited
# on. The split is contiguous rather than round-robin so findings replay in the
# same file order one serial invocation over the whole list prints them in. The
# one divergence is cosmetic: shellcheck's trailing `For more information:`
# wiki-link block is per invocation, so a run with findings in more than one
# chunk prints that block more than once.
#
# Args: <slug> <severity> <file>...
# Every pass split this way lets shellcheck read each file's own shebang, so
# there is no dialect argument; the githooks pass, which needs an explicit `-s sh`,
# lints a single file and stays serial.
# Returns 0 only when every worker exited 0. A worker's status is collected per
# pid: a bare `wait` returns the last job's status only and would green a
# finding in any other chunk.
run_shellcheck_pass() {
  local slug severity
  slug="$1"
  severity="$2"
  shift 2

  local files
  files=("$@")

  local total workers base_chunk_size remainder worker_index start chunk_length pids exit_status worker_exit_status log
  total="${#files[@]}"
  workers="$JOBS"
  if [ "$workers" -gt "$total" ]; then
    workers="$total"
  fi
  base_chunk_size=$((total / workers))
  remainder=$((total % workers))

  # Every worker index below $workers gets at least one file, so no chunk is
  # ever empty. An empty one would reach shellcheck as a bare invocation with no
  # file operands, which exits non-zero on usage -- loud, not lie-green.
  pids=()
  worker_index=0
  while [ "$worker_index" -lt "$workers" ]; do
    start=$((worker_index * base_chunk_size))
    if [ "$worker_index" -lt "$remainder" ]; then
      start=$((start + worker_index))
      chunk_length=$((base_chunk_size + 1))
    else
      start=$((start + remainder))
      chunk_length="$base_chunk_size"
    fi
    # Run from the repo root so the paths the linter prints are repo-relative.
    (
      cd "$REPO_ROOT" || exit 2
      # -x: without it shellcheck follows a sourced file only when it sits in the same chunk, so the split decides the findings.
      shellcheck -x --severity="$severity" --exclude="$TOOLING_EXCLUDE" "${files[@]:$start:$chunk_length}"
    ) >"$LINT_TEMPORARY_DIRECTORY/$slug.$worker_index.log" 2>&1 &
    pids+=("$!")
    worker_index=$((worker_index + 1))
  done

  exit_status=0
  worker_index=0
  while [ "$worker_index" -lt "$workers" ]; do
    worker_exit_status=0
    # `|| worker_exit_status=$?` rather than `if ! wait ...`, because inside an `if !`
    # body $? is the negated status (0), not the command's. Nothing aborts
    # early: every worker is waited on and every log replays even when the
    # first one failed.
    wait "${pids[$worker_index]}" || worker_exit_status=$?
    if [ "$worker_exit_status" -ne 0 ]; then
      exit_status=1
    fi
    worker_index=$((worker_index + 1))
  done

  # Replay in worker order, never completion order.
  worker_index=0
  while [ "$worker_index" -lt "$workers" ]; do
    log="$LINT_TEMPORARY_DIRECTORY/$slug.$worker_index.log"
    if [ -f "$log" ]; then
      cat "$log"
    else
      # A worker that produced no log ran no lint, so its files went unchecked.
      echo "ERROR: missing worker log $log" >&2
      exit_status=1
    fi
    worker_index=$((worker_index + 1))
  done

  return "$exit_status"
}

# Run every pass before failing, so one invocation reports every finding across
# all passes rather than hiding a later pass's findings behind an earlier one.
status=0

# The single verdict, called from both exit points -- `--only` mode stopping
# after its selected pass, and the end of a full run -- so a selected run and a
# full run cannot report the same state differently.
report_verdict() {
  if [ "$status" -ne 0 ]; then
    echo "==> shell-lint FAILED" >&2
    exit 1
  fi
  echo "==> shell-lint passed"
  exit 0
}

# The three shellcheck passes, skipped under either `--only` mode along with
# the binary they need.
if [ -z "$ONLY_PASS" ]; then
  echo "--> shellcheck *.sh (severity=$SH_SEVERITY, jobs=$JOBS): ${#sh_scripts[@]} tracked scripts"
  # Only a --paths-from list reaches here with none; an empty list would
  # divide by zero workers.
  if [ "${#sh_scripts[@]}" -gt 0 ] && ! run_shellcheck_pass sh "$SH_SEVERITY" ${sh_scripts[@]+"${sh_scripts[@]}"}; then
    status=1
  fi

  if [ "${#bats_scripts[@]}" -gt 0 ]; then
    echo "--> shellcheck *.bats (severity=$BATS_SEVERITY, jobs=$JOBS): ${#bats_scripts[@]} tracked suites"
    if ! run_shellcheck_pass bats "$BATS_SEVERITY" ${bats_scripts[@]+"${bats_scripts[@]}"}; then
      status=1
    fi
  fi

  # The git hooks are extensionless, so they match neither glob above and would
  # escape the gate entirely. `-s sh` is passed explicitly rather than left to the
  # per-file directive: git runs each hook directly and the hooks are POSIX sh by
  # convention, so the dialect is pinned per directory, and a newly added hook is
  # linted correctly whether
  # or not its author remembered the directive. It has to be its own invocation
  # because shellcheck takes one dialect per run.
  if [ "${#githook_hooks[@]}" -gt 0 ]; then
    echo "--> shellcheck .githooks/* (dialect=sh, severity=$SH_SEVERITY): ${#githook_hooks[@]} tracked hooks"
    if ! (cd "$REPO_ROOT" && shellcheck -s sh --severity="$SH_SEVERITY" --exclude="$TOOLING_EXCLUDE" ${githook_hooks[@]+"${githook_hooks[@]}"}); then
      status=1
    fi
  fi
fi

# Parse every tracked *.sh with bash 3.2. The passes above run shellcheck, which
# does not implement bash 3.2's command-substitution lexer, so a construct that
# parses on bash 5 and is a syntax error on 3.2 clears all of them. The runners'
# own bash is 5, and stock macOS ships 3.2.57 as /bin/bash, the version these
# scripts declare support for, so without the bash32-parse CI job the divergence
# is observable only on a maintainer's own machine. That is where
# the one shipped instance of the class sat undetected: an apostrophe in a
# comment inside a quoted heredoc nested in a command substitution made
# .claude/hooks/lib/audit-rules-changed.sh unparseable on 3.2, and sourcing it
# aborted .github/audit/resolve-audit-base.sh with no output at all, emptying
# the audit review scope at status 0.
#
# Scoped to *.sh. Bats syntax is not bash syntax -- a bare `@test "..." {` is a
# syntax error to every bash -- so `-n` over a .bats file would report on the
# wrong grammar; covering the suites needs bats' own expansion and is not this
# pass.
#
# SHELL_LINT_BASH32 overrides the interpreter, which is what lets the bats
# suite drive the fail-closed and loud-skip branches on a host carrying only
# one bash.
if [ "$ONLY_PASS" != guards ]; then
  BASH32="${SHELL_LINT_BASH32:-/bin/bash}"
  echo "--> bash-3.2 parse ($BASH32 -n): ${#sh_scripts[@]} tracked scripts"
  if [ ! -x "$BASH32" ]; then
    # Fail closed, the same precondition the empty-*.sh-set guard above carries:
    # a pass that cannot run has to say so, never report clean having parsed
    # nothing.
    echo "ERROR: $BASH32 is not executable; the bash-3.2 parse pass cannot run" >&2
    status=1
  else
    # SC2016: the single quotes are intentional. BASH_VERSINFO has to expand
    # inside the resolved interpreter, not in this shell.
    # shellcheck disable=SC2016
    bash32_major="$("$BASH32" -c 'printf "%s\n" "${BASH_VERSINFO[0]}"' 2>/dev/null || true)"
    case "$bash32_major" in
      '' | *[!0-9]*)
        # Fail closed for the same reason: an interpreter that will not report a
        # version is one this pass cannot reason about.
        echo "ERROR: $BASH32 reported no numeric major version; the bash-3.2 parse pass cannot run" >&2
        status=1
        ;;
      *)
        if [ "$bash32_major" -ge 4 ]; then
          # Skip LOUDLY, the posture .gaia/scripts/bats5.sh already takes on the
          # mirror-image gap. A silent skip on every bash-5 host would reproduce
          # one layer up the exact failure this pass exists to close: the tree
          # would read clean everywhere and be parsed nowhere.
          echo "############################################################" >&2
          echo "# WARNING: $BASH32 is bash $bash32_major, so the bash-3.2" >&2
          echo "# parse pass was SKIPPED. A 3.2-only syntax error is invisible" >&2
          echo "# to this run. Re-run on stock macOS /bin/bash (3.2.57) before" >&2
          echo "# trusting this gate over shell syntax." >&2
          echo "############################################################" >&2
        else
          # One subshell for the whole sweep rather than one per file, and run
          # from the repo root so the file:line the interpreter prints is
          # repo-relative. Every file is parsed before the sweep reports, so one
          # invocation names every broken script rather than only the first.
          if ! (
            cd "$REPO_ROOT" || exit 2
            sweep_exit_status=0
            for tracked_path in ${sh_scripts[@]+"${sh_scripts[@]}"}; do
              "$BASH32" -n "$tracked_path" || sweep_exit_status=1
            done
            exit "$sweep_exit_status"
          ); then
            status=1
          fi
        fi
        ;;
    esac
  fi
fi

# `--only bash32-parse` has run its pass and stops here. The guards below
# read the tree with tools that do not depend on the bash interpreter, so the
# bash32-parse job would only re-run what the shell-lint job already did.
if [ "$ONLY_PASS" = bash32-parse ]; then
  report_verdict
fi

# The banner stays a literal `echo` line per guard: `--> <name>
# (<parenthetical>)`, same indentation, same position, one per guard.
# .gaia/scripts/tests/shell-lint.bats derives its own roster from these
# literal lines, in the order they appear, so a reworded or table-driven
# banner makes that helper refuse.

# Test-only seam, unset in every real invocation and named after the
# SHELL_LINT_BASH32 seam above, which establishes the same shape for the
# bash-3.2 pass: an env var a bats fixture sets to drive a branch no ordinary
# run reaches. SHELL_LINT_GUARD_OVERRIDE_<slug, hyphens as underscores> swaps
# one guard's script for a stub, so a suite can fail a chosen guard without
# editing the guard itself or the tree it scans.
guard_script_path() {
  local slug="$1" override_var value
  override_var="SHELL_LINT_GUARD_OVERRIDE_$(printf '%s' "$slug" | tr '-' '_')"
  value="${!override_var:-}"
  if [ -n "$value" ]; then
    # A seam that swaps what the gate EXECUTES has to announce itself, or a
    # run with it set is byte-identical to a real one: same banner, same exit
    # 0, same `shell-lint passed`, with the substituted guard's own `: clean`
    # line merely absent and nothing looking for it. The
    # SHELL_LINT_BASH32 seam this family is modelled on already has the
    # property, printing its interpreter into its own banner; this restores it
    # here. On stderr, which the caller's command substitution does not
    # capture, so it reaches the run output without corrupting the path.
    printf '%s: GUARD OVERRIDE, running %s instead of the real guard\n' \
      "$slug" "$value" >&2
    printf '%s\n' "$value"
  else
    printf '%s\n' "$REPO_ROOT/.gaia/scripts/$slug.sh"
  fi
}

# guard_delta_file <slug>: print the absolute --paths-from list for a guard that
# takes the delta, or nothing to have it scan the whole tree. Nothing without a
# list, and nothing when the delta changes one of the guard's own sources, where
# a change to what it detects has to be judged over every file.
paths_from_absolute="$PATHS_FROM"
case "$paths_from_absolute" in
  '' | /*) ;;
  *) paths_from_absolute="$PWD/$paths_from_absolute" ;;
esac
guard_delta_file() {
  local slug="$1"
  [ -n "$PATHS_FROM" ] || return 0
  case $'\n'"$paths_from_joined"$'\n' in
    *$'\n'.gaia/scripts/guard-awk-lib.sh$'\n'* | *$'\n'.gaia/scripts/awk-interp-lib.sh$'\n'* | \
      *$'\n'.gaia/scripts/guard-discovery-lib.sh$'\n'* | \
      *$'\n'".gaia/scripts/$slug.sh"$'\n'* | *$'\n'".gaia/scripts/$slug-"*.sh$'\n'*)
      printf '    scope: %s scans the whole tree, because the delta changes its own sources\n' "$slug" >&2
      return 0
      ;;
  esac
  printf '%s\n' "$paths_from_absolute"
}

# Each guard writes straight to the gate's own streams. The `$(...)` captures
# only guard_script_path's stdout, so its GUARD OVERRIDE notice on stderr still
# reaches the run output. `</dev/null`: none of these guards read stdin.
# GAIA_GUARD_DELTA_FILE is set on every call, empty unless a delta is passed, so
# a value inherited from the caller's environment never narrows a guard.
run_guard() {
  local slug="$1" delta_file="${2:-}"
  (cd "$REPO_ROOT" && GAIA_GUARD_DELTA_FILE="$delta_file" bash "$(guard_script_path "$slug")") </dev/null
}

# Fold in the hook array-guard: shellcheck cannot model the bash-3.2.57
# empty-array abort -- a bare "${arr[@]}" over an EMPTY array aborts under
# `set -u`, exiting a hook before it can emit its deny JSON. Running it here
# means every shell-lint caller -- plan per-phase gates, the
# verify-harness.sh (branch and round), CI shell-lint.yml, and manual runs --
# enforces the class locally, not only the Audit CI Tests job. Run from
# the repo root so its cwd-relative .claude/hooks/*.sh scan resolves.
echo "--> lint-hook-array-guard (bash-3.2 empty-array class under set -u)"
if ! run_guard lint-hook-array-guard; then
  status=1
fi

# Fold in the git path-quoting guard, for the same reason as the array guard:
# the linter above cannot model it, and the class has been fixed seven times by
# hand and never once by a check. It reaches further than the passes above --
# its scan surface includes .github/workflows/*.yml, whose `run:` blocks are
# shell that no *.sh glob sees. It also guards this file's own three discovery
# loops above, which is how the class reached them in the first place. Run from
# the repo root so its own discovery resolves and the file:line it prints is
# repo-relative.
echo "--> lint-git-path-quoting (C-quoted paths from an unquoted diff or ls-files)"
if ! run_guard lint-git-path-quoting "$(guard_delta_file lint-git-path-quoting)"; then
  status=1
fi

# Fold in the workflow run-interpolation guard, for the same reason as the two
# above: shellcheck never sees this class at all. A `${{ }}` expression in a
# `run:` body is substituted into the script TEXT before bash parses it, so the
# hazard exists in the YAML layer that no shell linter reads -- shellcheck is
# handed the body only after the expression is already gone. Run from the repo
# root so its `git ls-files` resolves and the file:line it prints is
# repo-relative.
echo "--> lint-workflow-run-interpolation (\${{ }} substituted into run: script text)"
if ! run_guard lint-workflow-run-interpolation; then
  status=1
fi

# Fold in the errexit status-read guard, for the same reason as the two above:
# the linter above is silent on the class. An assignment takes its command
# substitution's exit status, so under `set -e` a failing command exits ON the
# assignment line and the `rc=$?` after it never runs -- every branch written to
# handle that failure is dead. SC2181 reaches the `if [ $? ]` spelling after a
# plain command and draws nothing on a capture, and shellcheck does not model
# `set -e` assignment status at all. It reaches further than the *.sh passes
# above for the same reason the path-quoting guard does: `run:` bodies are shell
# no *.sh glob sees, and that is exactly where both shipped instances of the
# class lived. Run from the repo root so its `git ls-files` discovery resolves
# and the file:line it prints is repo-relative.
echo "--> lint-errexit-status-read (\$? read after a command-substitution assignment under set -e)"
if ! run_guard lint-errexit-status-read "$(guard_delta_file lint-errexit-status-read)"; then
  status=1
fi

# Fold in the SIGPIPE-reader guard, for the same reason again: shellcheck reads
# a pipeline into a quiet grep as well-formed, and it is, right up to the point
# where the quiet grep closes the pipe on its first match, the upstream dies of
# SIGPIPE, and `pipefail` hands the caller a FALSE that means a match was found.
# A fixture carrying both live shapes returns exit 0 at the `*.sh` severity floor
# this harness sets, so nothing here saw it; the class had four known
# occurrences, three of them inside guard machinery, before this gate existed.
# Run from the repo root so its `git ls-files` discovery resolves and the
# file:line it prints is repo-relative.
echo "--> lint-sigpipe-readers (a short-circuiting reader inverting a pipeline under pipefail)"
if ! run_guard lint-sigpipe-readers "$(guard_delta_file lint-sigpipe-readers)"; then
  status=1
fi

# Fold in the hook cwd-relative-load guard, for the reason every gate above it
# rides here: shellcheck reads `[ -f .claude/hooks/lib/x.sh ] && . .claude/hooks/
# lib/x.sh` as well-formed, and it is, right up to the point where the hook runs
# from a working directory below the repository root, the test answers false for
# a library that is present, and the capability probe behind it takes the
# fail-open written for a library that is absent. Two of the hooks carrying the
# shape were blocking guards, and neither said anything when it stood down. The
# subshell `cd` below is retained only so a failure reads naturally, unlike the
# sibling gates it sits with: this one roots its own scan surface at its
# `${BASH_SOURCE[0]}` and never consults the working directory, which is the
# same property it exists to enforce, and its own suite pins that.
echo "--> lint-hook-cwd-relative-loads (a hook locating framework code from the working directory)"
if ! run_guard lint-hook-cwd-relative-loads; then
  status=1
fi

# Fold in the hook jq-availability guard, for the reason its siblings ride here:
# a `payload=$(jq -r ...)` read is well-formed to the static checker, and it is
# well-formed, right up to the point where jq is not installed, the read ends the
# hook at 127, and the PreToolUse contract reads every status but 2 as a
# non-blocking error. The refused call proceeds with no denial and no diagnostic,
# across the whole fail-closed layer at once.
echo "--> lint-hook-jq-availability (a blocking hook standing down on a missing jq)"
if ! run_guard lint-hook-jq-availability; then
  status=1
fi

# Fold in the jq `as`-binding guard: no shell linter reads the jq programs a
# script carries in quoted strings, and the class is version-dependent rather
# than wrong on its face. An operator left of an unparenthesized `as` binds
# differently in jq 1.7 and 1.8, so the program passes every test on the jq the
# author has and returns different values on the other with no error. Run from
# the repo root so its `git ls-files` discovery resolves and the file:line it
# prints is repo-relative.
echo "--> lint-jq-as-binding (an operator left of an unparenthesized jq \`as\` binding)"
if ! run_guard lint-jq-as-binding; then
  status=1
fi

# Fold in the safe-read guard: shellcheck reads a here-string, a `tr` split or
# a jq read with a fallback as well-formed, and each is, until the read fails
# and comes back empty, which the autonomy gate's clearance and the write
# readings it relies on take for "no write" and allow.
echo "--> lint-safe-read (a read on the clearance path whose failure looks empty)"
if ! run_guard lint-safe-read; then
  status=1
fi

# Fold in the generated-settings drift check: no shell linter reads it, and a
# root hook or deny that a package's generated settings lack is a guard that
# silently does not run in a session launched from that package. Not named
# lint-*, because it is a drift check over generated JSON and not a shell-class
# detector; it rides the same override seam under its own slug.
echo "--> check-settings-drift (a generated package settings file missing a root hook or deny)"
if ! run_guard check-settings-drift; then
  status=1
fi

# Fold in the retired-path gate: a harness citation of a root path that moved
# under apps/web/ resolves to nothing, so a guard keyed on it silently stops
# guarding. Not named lint-*, for the same reason as the drift check above; it
# rides the same override seam under its own slug.
echo "--> check-retired-paths (a harness citation of a root path that moved under apps/web/)"
if ! run_guard check-retired-paths; then
  status=1
fi

# Fold in the protected-test gate: deleting the only test of a security or
# enforcement behavior is otherwise caught by review alone. Not named lint-*,
# for the same reason as the drift check above.
echo "--> check-protected-tests (a protected bats test removed or untagged since the merge base)"
if ! run_guard check-protected-tests; then
  status=1
fi

report_verdict
