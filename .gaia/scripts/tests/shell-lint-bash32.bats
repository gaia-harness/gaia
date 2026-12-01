#!/usr/bin/env bats
# Tests for the bash-3.2 parse pass in .gaia/tests/shell-lint.sh, the `--only`
# flag that selects it, and the gate's argument parsing.
#
# The parse pass has no separate detector to cover it, so its branches are
# asserted here directly, through the SHELL_LINT_BASH32 seam: a clean sweep, a
# parse error, a too-new interpreter that must skip LOUDLY, and an interpreter
# this pass cannot reason about, which must fail closed. Driving them through a
# stub rather than the host's real /bin/bash is what makes the suite give the
# same verdict on an ubuntu runner and on macOS -- the exact host-dependence the
# pass under test exists to surface.
#
# Split out of .gaia/scripts/tests/shell-lint.bats, which keeps the folded
# whole-tree guards and the shellcheck harness. The seam is the gate's own:
# `--only bash32-parse` names this pass precisely because it is separable. See
# that file's header for why the suite is two files, and for why the rig below
# is duplicated rather than shared.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  THIS_DIRECTORY="$( cd "$( dirname "$BATS_TEST_FILENAME" )" && pwd )"
  REPO_ROOT="$( cd "$THIS_DIRECTORY/../../.." && pwd )"
  GATE="$REPO_ROOT/.gaia/tests/shell-lint.sh"
  # A clean, pinned-version shellcheck stub lets the gate clear both shellcheck
  # passes and reach the array-guard pass without a real shellcheck binary. Its
  # `version:` tracks SHELLCHECK_PIN in shell-lint.sh; a stale stub after a pin
  # bump only makes the gate emit a non-fatal version-drift WARN (stderr, no
  # exit-status change), so this suite still passes -- keep them in sync anyway.
  STUB_DIRECTORY="$(mktemp -d -t shell-lint-stub-XXXXXX)"
  cat > "$STUB_DIRECTORY/shellcheck" <<'STUB'
#!/usr/bin/env bash
if [ "$1" = "--version" ]; then
  printf 'ShellCheck - shell script analysis tool\nversion: 0.11.0\n'
  exit 0
fi
# Record one line per invocation when a log path is set, so a test can assert
# which files a pass linted and with which dialect. Unset by default, so the
# stub stays a pure always-clean fake for every other test.
if [ -n "${SHELLCHECK_LOG:-}" ]; then
  printf '%s\n' "$*" >> "$SHELLCHECK_LOG"
fi
# Report a finding for exactly one named file, so a test can place a failure in
# a chosen worker's chunk. Quoted inside the pattern, so a path is matched
# literally rather than as a glob. Unset by default.
if [ -n "${SHELLCHECK_FAIL_ON:-}" ]; then
  case " $* " in
    *" $SHELLCHECK_FAIL_ON "*)
      printf 'In %s line 1:\nSC9999 (error): stub finding\n' "$SHELLCHECK_FAIL_ON"
      exit 1
      ;;
  esac
fi
exit 0
STUB
  chmod +x "$STUB_DIRECTORY/shellcheck"

  # A fake interpreter for the bash-3.2 parse pass. BASH32_MAJOR is the major
  # version it reports when the gate asks (default 3, an in-range interpreter);
  # BASH32_FAIL_ON is a space-separated LIST of files it rejects, so a test can
  # place parse errors at chosen positions in the sweep without authoring files
  # no bash can parse. A list rather than one name because proving the sweep
  # reports EVERY broken script takes two failures in a single run; matched with
  # the same quoted `case` shape the shellcheck stub above uses, so a path is
  # compared literally rather than as a glob.
  cat > "$STUB_DIRECTORY/bash32" <<'STUB'
#!/usr/bin/env bash
if [ "$1" = "-c" ]; then
  printf '%s\n' "${BASH32_MAJOR-3}"
  exit 0
fi
if [ "$1" = "-n" ]; then
  if [ -n "${BASH32_FAIL_ON:-}" ]; then
    case " $BASH32_FAIL_ON " in
      *" $2 "*)
        printf '%s: line 1: syntax error: unexpected end of file\n' "$2" >&2
        exit 2
        ;;
    esac
  fi
  exit 0
fi
exit 0
STUB
  chmod +x "$STUB_DIRECTORY/bash32"
}

teardown() {
  [ -n "$STUB_DIRECTORY" ] && [ -d "$STUB_DIRECTORY" ] && rm -rf "$STUB_DIRECTORY"
  return 0
}

# Derive a rig path the way the gate discovers its file list: NUL-delimited with
# `core.quotepath` off. A plain `git ls-files '*.sh' | head -n 1` disagrees with
# the gate under git's default quoting -- a tracked path carrying a non-ASCII
# byte comes back C-quoted, so BASH32_FAIL_ON would name a path the sweep never
# sees and the absence assertion in the loud-skip test below would pass
# trivially, degrading it from "proved no sweep ran" to "the warning printed".
# A read loop rather than `head -z`: that flag is GNU-only and absent from
# macOS's head, which is the platform this whole gate exists for.
# `.gaia/scripts/lint-git-path-quoting.sh` now scans `*.bats` too, through the
# shared fixture-versus-execution discriminator, so an executed helper like
# `tracked_sh` above sits on that gate's surface rather than being exempt from
# it.
#
# Args: first|last
tracked_sh() {
  local which_end="$1" tracked_path first="" last=""
  while IFS= read -r -d '' tracked_path; do
    if [ -z "$first" ]; then
      first="$tracked_path"
    fi
    last="$tracked_path"
  # gaia-lint-ignore whole-tree-mark-guard: every test that reaches this helper
  # carries the per-test whole-tree mark, because the listing is every tracked shell script.
  done < <(git -C "$REPO_ROOT" -c core.quotepath=false ls-files -z '*.sh')
  if [ "$which_end" = "first" ]; then
    printf '%s\n' "$first"
  else
    printf '%s\n' "$last"
  fi
}

# gate_pass_headers: the name of every pass the gate announces, one per line,
# read off the gate itself. A pass's header is the only thing that says it ran
# whether or not it found anything, and the name is the part of that header
# carrying no interpolation, so it is the part a test can match literally.
#
# The short read is the dangerous case here, not the empty one: a header shape
# the `sed` below cannot read would drop that pass out of the set silently and
# leave a caller asserting over a subset while its name still says every. So the
# marker is counted a second way, by a plain literal match rather than by the
# extraction, and a disagreement returns non-zero instead of a shorter list.
gate_pass_headers() {
  local raw names
  raw="$(grep -c '"--> ' "$GATE")"
  names="$(sed -n 's/^[[:space:]]*echo "--> \([^(:]*\).*/\1/p' "$GATE" | sed 's/[[:space:]]*$//')"
  [ "$(printf '%s\n' "$names" | grep -c .)" -eq "$raw" ] || return 1
  printf '%s\n' "$names"
}


# The bash-3.2 parse pass. Shellcheck models bash 5's grammar, so a construct
# that is a syntax error only on 3.2 clears every pass above it; this pass is
# the one that reads the tree with the interpreter the scripts declare support
# for. Its four branches follow.
#
# Every invocation below runs `--only bash32-parse` rather than the whole gate,
# and that is load-bearing rather than tidy. Each of these tests asserts the
# bash-3.2 parse pass's own behavior plus the gate's pass/FAIL verdict, and
# nothing about the passes above it, but the whole gate now runs three shell
# guards that scan every tracked bats suite. Measured on this tree: the whole
# gate takes 69 seconds where this one pass takes 1. Six invocations at the
# wide spelling put roughly 400 seconds into one CI shard leg against a
# 780-second cap that `wiki/decisions/Sharded CI Test Matrix.md` records as
# unraisable. That page also names a suite's own runtime as the remaining
# lever for this group, which is what this is. Widening one of these back to
# the bare gate buys no assertion and costs about 68 seconds.

# bats test_tags=whole-tree
@test "the bash-3.2 parse pass fails on unparsable scripts and names every one, skips loudly when too new, and fails closed on a missing or versionless interpreter" {
  local first_sh last_sh
  first_sh="$(tracked_sh first)"
  last_sh="$(tracked_sh last)"
  [ -n "$first_sh" ]
  [ -n "$last_sh" ]
  [ "$first_sh" != "$last_sh" ]

  # The interpreter's own diagnostic has to reach the operator, or the gate
  # reds without naming the file that will not parse.
  run env PATH="$STUB_DIRECTORY:$PATH" SHELL_LINT_BASH32="$STUB_DIRECTORY/bash32" \
    BASH32_FAIL_ON="$first_sh" bash "$GATE" --only bash32-parse
  [ "$status" -eq 1 ]
  grep -qF -- "shell-lint FAILED" <<<"$output"
  grep -qF -- "$first_sh: line 1: syntax error" <<<"$output"

  # One run names every broken script. Rigging a single file cannot show it:
  # an abort after the first error prints that one diagnostic either way, so two
  # failures at the two ends of the list in ONE run is what discriminates.
  run env PATH="$STUB_DIRECTORY:$PATH" SHELL_LINT_BASH32="$STUB_DIRECTORY/bash32" \
    BASH32_FAIL_ON="$first_sh $last_sh" bash "$GATE" --only bash32-parse
  [ "$status" -eq 1 ]
  grep -qF -- "$first_sh: line 1: syntax error" <<<"$output"
  grep -qF -- "$last_sh: line 1: syntax error" <<<"$output"

  # A too-new interpreter skips loudly and does not fail: an ubuntu runner has
  # no bash 3.2 and must still clear the rest of the gate. The rigged file makes
  # the green mean "did not sweep" rather than "swept and found nothing".
  run env PATH="$STUB_DIRECTORY:$PATH" SHELL_LINT_BASH32="$STUB_DIRECTORY/bash32" \
    BASH32_MAJOR=5 BASH32_FAIL_ON="$first_sh" bash "$GATE" --only bash32-parse
  [ "$status" -eq 0 ]
  grep -qF -- "WARNING:" <<<"$output"
  grep -qF -- "parse pass was SKIPPED" <<<"$output"
  grep -qF -- "$first_sh: line 1: syntax error" <<<"$output" && return 1

  # An interpreter this pass cannot place on either side of the 3.2 line fails
  # closed rather than reporting clean over a tree it never parsed.
  run env PATH="$STUB_DIRECTORY:$PATH" SHELL_LINT_BASH32="$STUB_DIRECTORY/no-such-bash" \
    bash "$GATE" --only bash32-parse
  [ "$status" -eq 1 ]
  grep -qF -- "is not executable; the bash-3.2 parse pass cannot run" <<<"$output"
  grep -qF -- "shell-lint FAILED" <<<"$output"

  run env PATH="$STUB_DIRECTORY:$PATH" SHELL_LINT_BASH32="$STUB_DIRECTORY/bash32" \
    BASH32_MAJOR= bash "$GATE" --only bash32-parse
  [ "$status" -eq 1 ]
  grep -qF -- "reported no numeric major version" <<<"$output"
  grep -qF -- "shell-lint FAILED" <<<"$output"
}


# `--only bash32-parse`: the pass-selection flag the bash32-parse CI job in
# .github/workflows/shell-lint.yml runs on. Every runner's own bash in this repo
# is bash 5, where the parse pass above can only skip, so the pass was enforced
# by nothing mechanical until a job with a real bash 3.2 ran it. That job installs
# no shellcheck, so the flag has to reach the parse pass without shellcheck
# present at all.

# bats test_tags=whole-tree
@test "--only bash32-parse runs the parse pass and skips every other pass" {
  run env PATH="$STUB_DIRECTORY:$PATH" SHELL_LINT_BASH32="$STUB_DIRECTORY/bash32" \
    bash "$GATE" --only bash32-parse
  [ "$status" -eq 0 ]
  grep -qF -- "bash-3.2 parse ($STUB_DIRECTORY/bash32 -n)" <<<"$output"
  grep -qF -- "shell-lint passed" <<<"$output"
  # Each absence is asserted against the pass's own header line, so a pass that
  # ran is caught whether or not it found anything. Written as the bad case plus
  # an explicit `return 1` per .claude/rules/bats-assertions.md.
  #
  # The set is derived from the gate rather than listed here. A hand-written
  # list falls behind the gate silently: a pass it never named could move above
  # the early exit and leave the test green while the bash32-parse job
  # started running a pass whose verdict does not depend on the bash
  # interpreter -- the exact short read .claude/rules/bats-assertions.md names.
  local pass_name seen=0
  while IFS= read -r pass_name; do
    [ -n "$pass_name" ] || continue
    seen=$(( seen + 1 ))
    case "$pass_name" in "bash-3.2 parse") continue ;; esac
    grep -qF -- "--> $pass_name" <<<"$output" && return 1
  done < <(gate_pass_headers)
  # An empty or refused derivation would make every absence above vacuously
  # true, and a set holding only the pass this flag runs would assert nothing at
  # all, so the loop has to have consumed more than the one name it skips. The
  # parse pass has to be in the set too, or that skip is skipping nothing and
  # the assertion below it would red on the pass the flag exists to run.
  [ "$seen" -gt 1 ]
  [ "$(gate_pass_headers | grep -cxF 'bash-3.2 parse')" -eq 1 ]
}

# bats test_tags=whole-tree
@test "--only bash32-parse runs with no shellcheck on PATH at all" {
  # The bash32-parse job installs no shellcheck, so an unconditional binary
  # precondition would red it on every run. A stub cannot express "absent",
  # hence a PATH trimmed to the system directories,
  # which carry git, getconf and mktemp on both platforms and carry shellcheck
  # on neither (Homebrew and the pinned CI tarball both land elsewhere). Skipped
  # rather than asserted where that does not hold, so the test never lies.
  if PATH="/usr/bin:/bin" command -v shellcheck >/dev/null 2>&1; then
    skip "this host carries shellcheck in /usr/bin or /bin"
  fi
  run env PATH="/usr/bin:/bin" SHELL_LINT_BASH32="$STUB_DIRECTORY/bash32" \
    bash "$GATE" --only bash32-parse
  [ "$status" -eq 0 ]
  grep -qF -- "bash-3.2 parse ($STUB_DIRECTORY/bash32 -n)" <<<"$output"
  grep -qF -- "shell-lint passed" <<<"$output"
}

@test "an unknown --only pass is a usage error, not a silent full run" {
  # A typo falling through to the default would run the whole gate on a host
  # that has no shellcheck, reporting the flag's own absence as a lint failure.
  run env PATH="$STUB_DIRECTORY:$PATH" bash "$GATE" --only no-such-pass
  [ "$status" -eq 2 ]
  grep -qF -- "unknown --only pass" <<<"$output"
  grep -qF -- "shell-lint passed" <<<"$output" && return 1
  true
}

@test "the CI workflow arms the parse pass on a pinned bash 3.2 interpreter" {
  # The pin that keeps the flag armed. The harness half of this fix is inert on
  # its own: every assertion above passes with the workflow job deleted, which
  # is the exact posture -- enforcement resting on a voluntary local run -- that
  # this job exists to end.
  workflow_file="$REPO_ROOT/.github/workflows/shell-lint.yml"
  [ -f "$workflow_file" ]
  # Scoped to the job's own block, never the whole file. Several of these
  # strings also appear, or could be relocated, elsewhere in this workflow: the
  # sibling shell-lint job carries a byte-identical `runs-on: ubuntu-latest`
  # and a paths-filter `- '**/*.sh'` entry, and a refactor that moved the `--only bash32-parse` step onto that
  # job would leave every string present with the pass running on bash 5, where
  # it can only take its exit-0 loud skip. A file-wide grep pins the presence of
  # strings; this pins the job being armed.
  #
  # The block runs from the job key to the next 2-space-indented key. The
  # terminator asks only whether the third character is a space, which is the
  # one thing that distinguishes a sibling key from this job's own step lines.
  # Deliberately not a job-id character class: any such class is a copy of
  # GitHub's grammar living here, free to drift from it and to miss a spelling
  # it allows, and a quoted key (`  "Smoke":`) is exactly that miss. What a
  # missed terminator costs is not a red but a green: extraction runs to EOF
  # and a later job's strings satisfy the assertions below while this job sits
  # de-armed. Nothing inside a job block sits at 2-space indent, so the
  # terminator cannot fire early; if one ever did, it would fail loudly here
  # rather than pass.
  job="$(awk '/^  bash32-parse:/{inside_job=1;next} inside_job&&/^  [^ ]/{exit} inside_job' "$workflow_file")"
  [ -n "$job" ]
  grep -qF -- "runs-on: ubuntu-latest" <<<"$job"
  grep -qF -- ".gaia/tests/shell-lint.sh --only bash32-parse" <<<"$job"
  # The seam that points the pass at the digest-pinned 3.2.57 image.
  grep -qF -- 'SHELL_LINT_BASH32=' <<<"$job"
  grep -qE -- '@sha256:[0-9a-f]{64}' <<<"$job"
  # The job's own precondition. Without it the job inherits the pass's exit-0
  # loud skip, so a digest bumped to an image that is not bash 3.2 would turn this whole
  # fix back into a green that parsed nothing.
  grep -qF -- '3.2.57*)' <<<"$job"
  # The arming entry. Narrowing this job's filter to a pathspec no pull request
  # matches retires the job on every run while leaving every string above
  # untouched, which is the quietest way this fix could be undone.
  grep -qF -- "- '**/*.sh'" <<<"$job"
}
