#!/usr/bin/env bats
# Tests for .gaia/tests/shell-lint.sh: the whole-tree guards the deterministic
# local shell gate folds in (.gaia/scripts/lint-*.sh), and the concurrent
# linter harness those passes run alongside. Each detector's own
# correctness is covered by its own suite; this one covers the wiring.
#
# The gate's bash-3.2 parse pass, its `--only` flag, and its argument parsing
# live in the sibling suite .gaia/scripts/tests/shell-lint-bash32.bats, split
# out along the seam the gate itself has -- `--only bash32-parse` names that
# pass precisely because it is separable from everything here.
#
# Why two files rather than one. A shard's cost is the sum of its files'
# runtimes and the sharder assigns whole files, so a suite that outruns the
# group's ~150s floor becomes an irreducible leg that no repartition can
# relieve; one file holding every gate run here reached the 13-minute cap in
# .github/workflows/audit-ci-tests.yml and was cancelled (#1619). The seam is
# the gate's own, not an arbitrary cut: a test belongs here if it drives the
# gate's whole run, and there if it drives the pass `--only` can select.
#
# The split divides the text and not the cost, which is worth knowing before
# reaching for it again: each half keeps whatever whole-tree runs its tests
# drive, so the two are nowhere near an even division. What the split bought
# is a smaller unit for the sharder to place, not a cheaper one. Lowering the
# number here means
# reducing how many times the tests below re-drive the whole-tree gate, which
# is why every test here but the single real-tree guard run stubs the folded
# guards.
#
# The shellcheck binary is stubbed with an always-clean, pinned-version fake on
# PATH so the suite runs on the audit-ci-tests box (bats installed, no linter
# binary). The rig below is duplicated in the sibling rather than shared:
# this repo has no bats helper-loading precedent, and a helper file would land
# under .gaia/scripts/tests/ carrying an extension that escapes shell-lint's
# own *.sh discovery.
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
  printf 'ShellCheck - shell script analysis tool\nversion: 0.12.0\n'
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
}

teardown() {
  [ -n "$STUB_DIRECTORY" ] && [ -d "$STUB_DIRECTORY" ] && rm -rf "$STUB_DIRECTORY"
  return 0
}

# Derive a rig path the way the gate discovers its file list: NUL-delimited with
# `core.quotepath` off. A plain `git ls-files '*.sh' | head -n 1` disagrees with
# the gate under git's default quoting -- a tracked path carrying a non-ASCII
# byte comes back C-quoted, so SHELLCHECK_FAIL_ON would name a path the pass
# never lints, and the two worker-chunk tests below would assert the gate fails
# closed on a finding that was never planted in either chunk.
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
  # gaia-lint-ignore whole-tree-mark-guard: the callers, the first-chunk and
  # last-chunk fail-closed tests, each carry the per-test whole-tree mark.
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

# The gate folds a set of whole-tree guard passes into its run, and the class
# this asserts is one of them losing its invocation while its header echo stays.
# The size of that set is derived below rather than written here, per
# .claude/rules/bats-assertions.md: a cardinal in the prose rots the next time
# the gate gains a guard, and the rotted number reads as a checked assertion.
#
# ONE gate run covers the whole set, not one run per guard: a run is the same
# execution whichever proof line is grepped afterwards, so splitting it across
# @test bodies buys no isolation, and a run that fails reds every one of them
# together.
#
# The set is derived from the gate rather than listed here, for the reason the
# --only absence loop below records: a hand-written list falls behind the gate
# silently, and a pass it never named could lose its invocation with nothing
# red. Deriving it means a guard folded in tomorrow is covered the day
# it lands.
#
# SHELLCHECK_LOG is set on this run so the git hooks dialect assertion rides along
# rather than paying for a run of its own. The stub is a pure always-clean fake
# with the variable unset, and recording argv changes nothing else it does.

# bats test_tags=whole-tree
@test "the gate invokes every folded guard pass and stays green on a clean tree" {
  local overrides=() line
  while IFS= read -r line; do overrides+=("$line"); done < <(stub_all_guards "$STUB_DIRECTORY")
  run env PATH="$STUB_DIRECTORY:$PATH" ${overrides[@]+"${overrides[@]}"} SHELLCHECK_LOG="$STUB_DIRECTORY/argv.log" bash "$GATE"
  [ "$status" -eq 0 ]
  grep -qF -- "shell-lint passed" <<<"$output"

  # Each folded guard is asserted twice: the gate's own header, which says the
  # gate reached the pass, and the guard's OWN clean line, which only the
  # invoked script (here its stub) prints, so it appears only if the invocation
  # actually ran. The real guards' verdict over the tree is the real-tree test
  # below, so this run checks the wiring alone.
  # The header alone would survive exactly the edit this test exists to catch.
  local pass_name folded=0
  while IFS= read -r pass_name; do
    case "$pass_name" in lint-*) ;; *) continue ;; esac
    folded=$(( folded + 1 ))
    grep -qF -- "--> $pass_name" <<<"$output"
    grep -qF -- "$pass_name: clean" <<<"$output"
  done < <(gate_pass_headers)

  # A refused or short derivation would make the loop above assert over a subset
  # while its name still says every, so the count is taken a second way, by a
  # literal match on the gate rather than by the extraction, and a disagreement
  # reds here instead of quietly shrinking the set.
  [ "$folded" -eq "$(grep -c 'echo "--> lint-' "$GATE")" ]
  [ "$folded" -gt 1 ]

  # The git hooks are extensionless, so they match neither the *.sh nor the
  # *.bats discovery glob and need a pass of their own. Git runs each one
  # directly and the hooks are POSIX sh by convention, so that pass pins the
  # dialect: shellcheck takes one dialect per invocation, which is why this
  # cannot fold into the *.sh pass.
  grep -qE -- '(^| )-s sh( |$).*\.githooks/pre-commit' "$STUB_DIRECTORY/argv.log"
  grep -qE -- '(^| )-s sh( |$).*\.githooks/pre-push' "$STUB_DIRECTORY/argv.log"
}

# The one run of the real folded guards over the real tree in this suite, and
# the reason it exists: shell-lint.yml has no push trigger, so without this test
# no push to main would give the guards' verdict. `--only guards` keeps it free
# of the shellcheck binary the CI bats legs do not install.
# bats test_tags=whole-tree
@test "the real folded guards pass over the real tree" {
  run bash "$GATE" --only guards
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
  grep -qF -- "GUARD OVERRIDE" <<<"$output" && return 1
  grep -qF -- "shell-lint passed" <<<"$output"
}

# bats test_tags=protected
@test "shell-lint.yml's install step refuses a pin or digest that tests.yml does not carry" {
  local workflow="$REPO_ROOT/.github/workflows/shell-lint.yml"
  local sandbox="$BATS_TEST_TMPDIR/sandbox" step="$BATS_TEST_TMPDIR/step.sh"
  local version digest name
  awk '
    $0 == "        name: Install shellcheck (pinned + digest-verified)" { found = 1; next }
    found && !inrun && $0 == "        run: |" { inrun = 1; next }
    inrun && NF && !/^          / { exit }
    inrun { sub(/^          /, ""); print }
  ' "$workflow" >"$step"
  [ -s "$step" ]
  version="$(sed -n "s/^ *SHELLCHECK_VERSION: '\(.*\)'$/\1/p" "$workflow")"
  digest="$(sed -n "s/^ *SHELLCHECK_SHA256: '\(.*\)'$/\1/p" "$workflow")"
  [ -n "$version" ]
  [ -n "$digest" ]
  mkdir -p "$sandbox/.gaia/tests" "$sandbox/.github/workflows"
  cp "$GATE" "$sandbox/.gaia/tests/shell-lint.sh"
  # Whatever the guard lets through reaches the download, where the stub exits 99
  # without touching the network; the matching-pins case reads 99 as its pass.
  printf '#!/usr/bin/env bash\nexit 99\n' >"$STUB_DIRECTORY/curl"
  chmod +x "$STUB_DIRECTORY/curl"

  echo "case: matching pins reach the download"
  cp "$REPO_ROOT/.github/workflows/tests.yml" "$sandbox/.github/workflows/tests.yml"
  run env PATH="$STUB_DIRECTORY:$PATH" SHELLCHECK_VERSION="$version" SHELLCHECK_SHA256="$digest" \
    bash -c 'cd "$1" && bash -e "$2"' _ "$sandbox" "$step"
  [ "$status" -eq 99 ]
  grep -qF -- "shellcheck pin drift" <<<"$output" && return 1

  for name in SHELLCHECK_VERSION SHELLCHECK_SHA256; do
    echo "case: $name drifts in tests.yml"
    sed "s/^\( *${name}: '\)[^']*'/\10'/" "$REPO_ROOT/.github/workflows/tests.yml" >"$sandbox/.github/workflows/tests.yml"
    run env PATH="$STUB_DIRECTORY:$PATH" SHELLCHECK_VERSION="$version" SHELLCHECK_SHA256="$digest" \
      bash -c 'cd "$1" && bash -e "$2"' _ "$sandbox" "$step"
    [ "$status" -eq 1 ]
    grep -qF -- "shellcheck pin drift: $name is" <<<"$output"
  done
}

@test "--paths-from narrows the shellcheck passes to the tracked files it lists" {
  local overrides=() line listed_script="$THIS_DIRECTORY/../bats-suites-for-change.sh"
  while IFS= read -r line; do overrides+=("$line"); done < <(stub_all_guards "$STUB_DIRECTORY")
  printf '%s\0' .gaia/scripts/bats-suites-for-change.sh README.md > "$STUB_DIRECTORY/paths"
  [ -f "$listed_script" ]
  run env PATH="$STUB_DIRECTORY:$PATH" ${overrides[@]+"${overrides[@]}"} SHELLCHECK_LOG="$STUB_DIRECTORY/argv.log" \
    bash "$GATE" --paths-from "$STUB_DIRECTORY/paths"
  [ "$status" -eq 0 ]
  grep -qF -- "1 tracked scripts" <<<"$output"
  [ "$(grep -c . "$STUB_DIRECTORY/argv.log")" -eq 1 ]
  grep -qE -- ' \.gaia/scripts/bats-suites-for-change\.sh$' "$STUB_DIRECTORY/argv.log"
}

# The *.sh and *.bats passes split their file list across concurrent shellcheck
# workers, one buffered log each. Two ways that aggregation goes green over a
# real finding, and one test for each end of the list: collecting the status of
# only the last worker (what a bare `wait` returns), and collecting the status of
# only the first. The gate discovers files in `git ls-files` order and slices
# that list contiguously, so the first tracked path is always in the first
# worker's chunk and the last is always in the last worker's. On a single-core
# host both tests still assert the finding fails the gate, just without
# distinguishing the two workers.

# bats test_tags=whole-tree
@test "shell-lint fails closed on a finding in the first and in the last worker's chunk" {
  local overrides=() line end_name end_path
  while IFS= read -r line; do overrides+=("$line"); done < <(stub_all_guards "$STUB_DIRECTORY")
  for end_name in first last; do
    end_path="$(tracked_sh "$end_name")"
    [ -n "$end_path" ] || { echo "$end_name: no tracked script"; return 1; }
    run env PATH="$STUB_DIRECTORY:$PATH" ${overrides[@]+"${overrides[@]}"} SHELLCHECK_FAIL_ON="$end_path" bash "$GATE"
    [ "$status" -eq 1 ] || { echo "$end_name: status $status"; return 1; }
    grep -qF -- "shell-lint FAILED" <<<"$output" || { echo "$end_name: gate did not report failure"; return 1; }
    # The failing worker's buffered log has to replay too, or the gate reds
    # without ever naming what is broken.
    grep -qF -- "In $end_path line 1:" <<<"$output" || { echo "$end_name: finding not replayed"; return 1; }
  done
}

# stub_all_guards overrides EVERY folded guard with a trivial stub that emits
# only its own "<name>: clean" line, on the stream the real guard would have
# used, so a test that fails one guard does not pay for a real tree scan per
# guard to prove every other guard still ran and reports under its own
# banner.
#
# The stdout/stderr split below is fixture data reproduced from the real
# guard scripts (the ones named here are those printing their clean line via
# a bare `printf`, no `>&2`) rather than derived live -- a stub rig is
# allowed to assume the shape it stands in for. No count here: the list goes
# stale by gaining a member, and a cardinal beside it would only go stale
# twice. Re-derive it with `grep -n ': clean' .gaia/scripts/lint-*.sh .gaia/scripts/check-*.sh` when a
# guard is folded in.
#
# Prints one `SHELL_LINT_GUARD_OVERRIDE_<slug>=<path>` line per folded guard,
# meant to be read into an array and passed to `env`; a caller needing a
# guard's real detection logic overrides that one slug again afterward, and
# the later assignment for the same name wins.
#
# Args: <directory to write stub scripts into>
stub_all_guards() {
  local directory="$1" stdout_guards pass_name script stream_redirect variable_name
  stdout_guards="lint-hook-jq-availability check-retired-paths"
  while IFS= read -r pass_name; do
    case "$pass_name" in lint-* | check-*) ;; *) continue ;; esac
    script="$directory/$pass_name.stub.sh"
    case " $stdout_guards " in
      *" $pass_name "*) stream_redirect="" ;;
      *) stream_redirect=" >&2" ;;
    esac
    cat > "$script" <<EOF
#!/usr/bin/env bash
printf '%s: clean\n' "$pass_name"$stream_redirect
exit 0
EOF
    chmod +x "$script"
    variable_name="SHELL_LINT_GUARD_OVERRIDE_$(printf '%s' "$pass_name" | tr '-' '_')"
    printf '%s=%s\n' "$variable_name" "$script"
  done < <(gate_pass_headers)
}

# The settings drift and retired-path passes are not lint-* guards, so the
# guard loops above never drive them; this drives each into its failing state
# through the same override seam, together with the first folded guard.
# bats test_tags=whole-tree
@test "a failing settings drift check, retired-path check or folded guard fails the gate while every other folded guard still runs" {
  local first guard_variable stub row override_variable message banner pass_name overrides line
  first="$(gate_pass_headers | grep '^lint-' | sed -n '1p')"
  [ -n "$first" ]
  guard_variable="SHELL_LINT_GUARD_OVERRIDE_$(printf '%s' "$first" | tr '-' '_')"
  for row in \
    "SHELL_LINT_GUARD_OVERRIDE_check_settings_drift|drift|check-settings-drift" \
    "SHELL_LINT_GUARD_OVERRIDE_check_retired_paths|retired|check-retired-paths" \
    "$guard_variable|guard|$first"; do
    override_variable=${row%%|*}; message=${row#*|}; banner=${message#*|}; message=${message%%|*}
    stub="$STUB_DIRECTORY/$message-fail.sh"
    printf '#!/usr/bin/env bash\necho "stub failure: %s" >&2\nexit 1\n' "$message" > "$stub"
    chmod +x "$stub"
    overrides=()
    while IFS= read -r line; do overrides+=("$line"); done < <(stub_all_guards "$STUB_DIRECTORY")
    overrides+=("$override_variable=$stub")
    run env PATH="$STUB_DIRECTORY:$PATH" ${overrides[@]+"${overrides[@]}"} bash "$GATE"
    [ "$status" -eq 1 ] || { echo "row $message: status $status"; return 1; }
    grep -qF -- "--> $banner" <<<"$output" || { echo "row $message: banner missing"; return 1; }
    grep -qF -- "stub failure: $message" <<<"$output" || { echo "row $message: stub failure not shown"; return 1; }
    grep -qF -- "shell-lint FAILED" <<<"$output" || { echo "row $message: no FAILED verdict"; return 1; }
    # The overridden guard must carry the gate's GUARD OVERRIDE notice; without
    # it a substituted guard is invisible.
    grep -qF -- "$banner: GUARD OVERRIDE" <<<"$output" || { echo "row $message: override notice missing"; return 1; }
    while IFS= read -r pass_name; do
      case "$pass_name" in lint-*) ;; *) continue ;; esac
      [ "$pass_name" = "$banner" ] && continue
      grep -qF -- "--> $pass_name" <<<"$output" || { echo "row $message: guard $pass_name did not run"; return 1; }
    done < <(gate_pass_headers)
  done
}

# `--only guards` is how verify-harness.sh keeps the folded guards running on a
# host with no shellcheck, so it has to need no shellcheck binary and run no
# linter pass.
# bats test_tags=whole-tree
@test "--only guards runs every folded guard, no linter pass, and no shellcheck binary" {
  if PATH="/usr/bin:/bin" command -v shellcheck >/dev/null 2>&1; then
    skip "this host carries shellcheck in /usr/bin or /bin"
  fi
  local overrides=() line pass_name guard_count=0
  while IFS= read -r line; do overrides+=("$line"); done < <(stub_all_guards "$STUB_DIRECTORY")
  run env PATH="/usr/bin:/bin" ${overrides[@]+"${overrides[@]}"} bash "$GATE" --only guards
  [ "$status" -eq 0 ]
  grep -qF -- "shell-lint passed" <<<"$output"
  while IFS= read -r pass_name; do
    case "$pass_name" in
      lint-* | check-*)
        guard_count=$(( guard_count + 1 ))
        grep -qF -- "$pass_name: clean" <<<"$output" || return 1
        ;;
      *) grep -qF -- "--> $pass_name" <<<"$output" && return 1 ;;
    esac
  done < <(gate_pass_headers)
  [ "$guard_count" -gt 1 ]

  local failing_stub="$STUB_DIRECTORY/fail.sh"
  printf '#!/usr/bin/env bash\necho "stub failure" >&2\nexit 1\n' > "$failing_stub"
  chmod +x "$failing_stub"
  run env PATH="/usr/bin:/bin" ${overrides[@]+"${overrides[@]}"} \
    SHELL_LINT_GUARD_OVERRIDE_check_protected_tests="$failing_stub" bash "$GATE" --only guards
  [ "$status" -eq 1 ]
  grep -qF -- "shell-lint FAILED" <<<"$output"
}
