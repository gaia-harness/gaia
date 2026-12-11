#!/usr/bin/env bats
#
# The pre-checkout fork guard, .claude/hooks/block-fork-pr-checkout.sh: a
# PreToolUse Bash hook that denies `gh pr checkout <n>` and a `git fetch` of
# `pull/<n>/head` when gh reports pull request <n> as cross-repository, or
# cannot say. Driven directly with PreToolUse payloads and a logging gh stub
# that answers per pull request number.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/block-fork-pr-checkout.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  HOOK="$REPO_ROOT/.claude/hooks/block-fork-pr-checkout.sh"
  SETTINGS="$REPO_ROOT/.claude/settings.json"
  STUB_DIRECTORY="$BATS_TEST_TMPDIR/gh-stub"
  GH_LOG="$STUB_DIRECTORY/gh.log"
  mkdir -p "$STUB_DIRECTORY/bin"
  : >"$GH_LOG"
  # Pull request 34 is a fork and 12 is not; `$STUB_DIRECTORY/fail` makes every
  # `pr view` fail the way an unreachable API does.
  cat >"$STUB_DIRECTORY/bin/gh" <<EOF
#!/usr/bin/env bash
stub_directory="$STUB_DIRECTORY"
EOF
  cat >>"$STUB_DIRECTORY/bin/gh" <<'EOF'
printf '%s\n' "$*" >>"$stub_directory/gh.log"
if [ -f "$stub_directory/fail" ]; then
  echo "HTTP 502: Bad Gateway (https://api.github.com/graphql)" >&2
  exit 1
fi
case "$*" in
  "repo view --json nameWithOwner --jq .nameWithOwner") echo o/r ;;
  "pr view 34 --json isCrossRepository --jq .isCrossRepository") echo true ;;
  "pr view 12 --json isCrossRepository --jq .isCrossRepository") echo false ;;
  *) echo "Could not resolve to a PullRequest" >&2; exit 1 ;;
esac
EOF
  chmod +x "$STUB_DIRECTORY/bin/gh"
  MESSAGE="$(bash -c '. "$1"; printf "%s" "$GAIA_CROSS_REPO_REFUSAL_MESSAGE"' _ "$REPO_ROOT/.claude/hooks/lib/cross-repo-refusal.sh")"
}

# run_guard <command> [hook]
run_guard() {
  local payload
  payload="$(jq -n -c --arg command "$1" '{tool_name: "Bash", tool_input: {command: $command}}')"
  run env PATH="$STUB_DIRECTORY/bin:$PATH" bash -c 'cd "$1" && printf %s "$2" | bash "$3"' _ "$BATS_TEST_TMPDIR" "$payload" "${2:-$HOOK}"
}

reason() {
  jq -r '.hookSpecificOutput.permissionDecisionReason' <<<"$output"
}

# assert_reason_has <fragment>: the denial reason carries it; an empty fragment
# asserts nothing.
assert_reason_has() {
  if [ -n "$1" ]; then
    reason | grep -qF -- "$1"
  fi
}

# assert_gh_asked_about <pull request number>: the stub saw the cross-repo
# query for it.
assert_gh_asked_about() {
  grep -qxF -- "pr view $1 --json isCrossRepository --jq .isCrossRepository" "$GH_LOG"
}

# bats test_tags=protected
@test "UAT-010: gh pr checkout of a fork pull request is denied with the refusal" {
  run_guard 'gh pr checkout 34'
  assert_denied_by_json
  reason | grep -qF -- "$MESSAGE"
  reason | grep -qF -- 'review the harness diff by hand'
  grep -qxF -- 'pr view 34 --json isCrossRepository --jq .isCrossRepository' "$GH_LOG"
}

# Rows: a git fetch of the head ref, the same through `git -C` (the spelling the
# rules prescribe), a pull-request URL target read for its number, and flags
# before the target that must not hide it.
@test "a fork pull request checkout or fetch is denied" {
  local command_text
  local rows=(
    'git fetch origin pull/34/head:pr-34'
    'git -C /tmp/x fetch origin pull/34/head:pr-34'
    'gh pr checkout https://github.com/o/r/pull/34'
    'gh pr checkout --branch local-name 34'
  )
  for command_text in "${rows[@]}"; do
    echo "case: $command_text"
    : >"$GH_LOG"
    run_guard "$command_text"
    assert_denied_by_json
    assert_reason_has "$MESSAGE"
    assert_gh_asked_about 34
  done
}

# A repository flag names a repository the guard cannot ask gh about from the
# working directory, so every placement is refused before gh is called: after
# the target, ahead of the subcommand in every spelling, and on a checkout
# started by a subshell, brace group, negation or keyword.
@test "a repository flag in any placement is denied" {
  local row command_text fragment checkout
  local rows=(
    'gh pr checkout 12 --repo other/repo|names another repository (--repo)'
    'gh pr checkout 12 -R other/repo|names another repository (-R)'
    'gh pr checkout 12 \-R other/repo|names another repository (-R)'
    'gh pr checkout 12 -\R other/repo|names another repository (-R)'
    'gh pr checkout 12 \--repo other/repo|names another repository (--repo)'
    'gh pr checkout 12 --re\po other/repo|names another repository (--repo)'
    'gh pr checkout \-R other/repo 12|names another repository (-R)'
    'gh pr checkout 12 \--repo=other/repo|names another repository (--repo=other/repo)'
  )
  for command_text in 'gh \-R other/repo pr checkout 12' 'gh -\R other/repo pr checkout 12' \
    'gh \--repo other/repo pr checkout 12' 'gh --re\po=other/repo pr checkout 12'; do
    rows+=("$command_text|a repository flag before the subcommand")
  done
  for command_text in 'gh -R other/repo pr checkout 12' 'gh --repo other/repo pr checkout 12' \
    'gh --repo=other/repo pr checkout 12' 'gh pr -R other/repo checkout 12' \
    'gh pr --repo other/repo checkout 12' 'gh pr checkout 5 && gh -R other/repo pr checkout 12' \
    'gh -R a/b pr -R other/repo checkout 12' \
    'cat <(gh -R other/repo pr checkout 12)' 'cat >(gh -R other/repo pr checkout 12)' \
    'gh -R other/repo pr checkout 12 $( gh pr checkout 12 )' 'gh -R other/repo pr checkout 12 `gh pr checkout 12`'; do
    rows+=("$command_text|a repository flag before the subcommand")
  done
  for checkout in 'gh -R other/repo pr checkout 12' 'gh pr checkout 12 -R other/repo'; do
    for command_text in "($checkout)" "{ $checkout; }" "! $checkout" "if true; then $checkout; fi" \
      "for i in 1; do $checkout; done" "while $checkout; do :; done" "sleep 1 & $checkout" \
      "case x in x) $checkout;; esac" "time $checkout"; do
      rows+=("$command_text|")
    done
  done
  for row in "${rows[@]}"; do
    echo "case: $row"
    IFS='|' read -r command_text fragment <<<"$row"
    : >"$GH_LOG"
    run_guard "$command_text"
    assert_denied_by_json
    assert_reason_has "$fragment"
    [ ! -s "$GH_LOG" ]
  done
}

# A foreign URL is refused on the URL alone, never by asking gh about the
# number; a URL naming this repository is refused when gh cannot name it.
@test "a URL naming another or unknown repository is denied" {
  local row command_text unreachable fragment
  local rows=(
    'gh pr checkout https://github.com/other/repo/pull/12|no|other/repo'
    'gh pr checkout https://github.com/o/r/pull/12|yes|could not say which repository'
  )
  for row in "${rows[@]}"; do
    echo "case: $row"
    IFS='|' read -r command_text unreachable fragment <<<"$row"
    rm -f "$STUB_DIRECTORY/fail"
    if [ "$unreachable" = yes ]; then : >"$STUB_DIRECTORY/fail"; fi
    : >"$GH_LOG"
    run_guard "$command_text"
    assert_denied_by_json
    assert_reason_has "$fragment"
    if [ "$unreachable" = no ]; then
      grep -qF -- 'pr view 12' "$GH_LOG" && return 1
    fi
  done
  true
}

@test "when gh cannot answer or the target cannot be read, deny" {
  local row command_text unreachable fragment_one fragment_two fragment_three
  local rows=(
    'gh pr checkout 34|yes|cannot tell whether pull request 34 comes from a fork|HTTP 502: Bad Gateway|push the branch to origin'
    'gh pr checkout some-branch|no|gh pr checkout <number>||'
  )
  for row in "${rows[@]}"; do
    echo "case: $row"
    IFS='|' read -r command_text unreachable fragment_one fragment_two fragment_three <<<"$row"
    rm -f "$STUB_DIRECTORY/fail"
    if [ "$unreachable" = yes ]; then : >"$STUB_DIRECTORY/fail"; fi
    : >"$GH_LOG"
    run_guard "$command_text"
    assert_denied_by_json
    assert_reason_has "$fragment_one"
    assert_reason_has "$fragment_two"
    assert_reason_has "$fragment_three"
    if [ "$unreachable" = no ]; then
      [ ! -s "$GH_LOG" ]
    fi
  done
}

@test "same-repo and unrelated calls are allowed" {
  local command_text
  # Calls that ask gh about pull request 12, which is not a fork. A repository
  # flag ahead of another gh subcommand does not deny the home checkout after it.
  local asks_gh_rows=(
    'gh -R other/repo pr view 3 && gh pr checkout 12'
    'gh pr checkout https://github.com/o/r/pull/12'
    'gh pr checkout 12'
    # One pull request named many times is one distinct pull request.
    'gh pr checkout 12; gh pr checkout 12; gh pr checkout 12; gh pr checkout 12; gh pr checkout 12; gh pr checkout 12'
  )
  # Calls that never reach gh: unrelated, no pull-request refspec, or a
  # checkout only cited in a heredoc body.
  local no_gh_rows=(
    'git status'
    'git fetch origin main'
    $'cat > notes.txt <<EOF\ngh pr checkout 34\nEOF\n'
  )
  for command_text in "${asks_gh_rows[@]}"; do
    echo "case: asks gh: $command_text"
    : >"$GH_LOG"
    run_guard "$command_text"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    assert_gh_asked_about 12
  done
  for command_text in "${no_gh_rows[@]}"; do
    echo "case: no gh: $command_text"
    : >"$GH_LOG"
    run_guard "$command_text"
    [ "$status" -eq 0 ]
    [ -z "$output" ]
    [ ! -s "$GH_LOG" ]
  done

  echo "case: a non-Bash tool call"
  run env PATH="$STUB_DIRECTORY/bin:$PATH" bash -c 'printf %s "$1" | bash "$2"' _ \
    '{"tool_name":"Read","tool_input":{"file_path":"/tmp/x"}}' "$HOOK"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

# run_prefilter_probe <command> [hook]: drives the hook with jq and gh stubs
# first on PATH that each touch a sentinel, so a run that spawns either leaves
# it behind.
run_prefilter_probe() {
  local payload probe_bin="$BATS_TEST_TMPDIR/probe-bin"
  payload="$(jq -n -c --arg command "$1" '{tool_name: "Bash", tool_input: {command: $command}}')"
  PROBE_SENTINEL="$BATS_TEST_TMPDIR/probe-spawned"
  mkdir -p "$probe_bin"
  for tool in jq gh; do
    cat >"$probe_bin/$tool" <<EOF
#!/usr/bin/env bash
echo $tool >>"$PROBE_SENTINEL"
EOF
    chmod +x "$probe_bin/$tool"
  done
  run env PATH="$probe_bin:$PATH" bash -c 'printf %s "$1" | bash "$2"' _ "$payload" "${2:-$HOOK}"
}

@test "a command naming neither checkout nor pull exits before spawning jq or gh" {
  run_prefilter_probe 'ls -la'
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ ! -e "$PROBE_SENTINEL" ]
}

@test "a missing cross-repo library denies an armed call instead of allowing it" {
  local hook_copy_directory="$BATS_TEST_TMPDIR/no-cross-lib"
  mkdir -p "$hook_copy_directory/lib"
  cp "$HOOK" "$hook_copy_directory/block-fork-pr-checkout.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/jq-availability.sh" "$REPO_ROOT/.claude/hooks/lib/verb-arming.sh" \
    "$REPO_ROOT/.claude/hooks/lib/verb-arming-walk.sh" "$REPO_ROOT/.claude/hooks/lib/verb-arming-view.sh" \
    "$REPO_ROOT/.claude/hooks/lib/verb-arming-live-helpers.sh" "$REPO_ROOT/.claude/hooks/lib/verb-arming-live-view.sh" \
    "$REPO_ROOT/.claude/hooks/lib/hook-payload.sh" \
    "$hook_copy_directory/lib/"
  run_guard 'gh pr checkout 12' "$hook_copy_directory/block-fork-pr-checkout.sh"
  assert_denied_by_json
  reason | grep -qF -- 'cross-repo-refusal.sh'
}

# Pull request 12 is not a fork, so the intact hook allows both calls and a
# refusal can only come from the library that cannot be loaded.
# bats test_tags=protected
@test "an armed call is denied when lib/git-segments.sh cannot be loaded" {
  local scratch_hooks="$BATS_TEST_TMPDIR/scratch-hooks" state command_text interpreter payload failures=''
  local library="$scratch_hooks/lib/git-segments.sh"
  local rows=(
    'gh pr checkout 12'
    'git fetch origin pull/12/head:pr-12'
    $'echo x; gh pr \\\ncheckout 12'
    'gh pr "checkout" 12'
    'gh pr che""ckout 12'
  )
  mkdir -p "$scratch_hooks"
  cp -R "$REPO_ROOT/.claude/hooks/." "$scratch_hooks/"

  for command_text in "${rows[@]}"; do
    echo "control: $command_text"
    run_guard "$command_text" "$scratch_hooks/block-fork-pr-checkout.sh"
    [ "$status" -eq 0 ] || return 1
    [ -z "$output" ] || return 1
  done

  for state in absent conflicted; do
    if [ "$state" = absent ]; then
      rm -f "$library"
    else
      printf '%s\n' '<<<<<<< HEAD' 'x() { :; }' '=======' 'y() { :; }' '>>>>>>> other' >"$library"
    fi
    for interpreter in /bin/bash bash; do
      for command_text in "${rows[@]}"; do
        payload="$(jq -n -c --arg command "$command_text" '{tool_name: "Bash", tool_input: {command: $command}}')"
        run --separate-stderr env PATH="$STUB_DIRECTORY/bin:$PATH" \
          bash -c 'cd "$1" && printf %s "$2" | "$3" "$4"' _ \
          "$BATS_TEST_TMPDIR" "$payload" "$interpreter" "$scratch_hooks/block-fork-pr-checkout.sh"
        [ "$status" -eq 0 ] && (assert_denied_by_json && reason | grep -qF -- 'git-segments.sh') \
          || failures="$failures"$'\n'"$state, $interpreter, status $status: $command_text: $output"
      done
    done
  done

  echo "armed calls not denied:$failures"
  [ -z "$failures" ] || return 1

  # A call that names neither verb is allowed cleanly without the library.
  for command_text in 'git checkout main' 'git pull' 'git commit -m "tidy"'; do
    run_guard "$command_text" "$scratch_hooks/block-fork-pr-checkout.sh"
    [ "$status" -eq 0 ] || { echo "unarmed call, status $status: $command_text: $output"; return 1; }
    [ -z "$output" ] || { echo "unarmed call printed: $command_text: $output"; return 1; }
  done
}

@test "the guard is registered under PreToolUse for Bash in the rooted command form" {
  # Any matcher naming Bash: the merge gate it sits beside is registered under
  # a matcher shared with another tool.
  hook_registered "$SETTINGS" '.hooks.PreToolUse[] | select(.matcher | split("|") | index("Bash"))' block-fork-pr-checkout.sh
  # shellcheck disable=SC2016 # the expansion is literal text in settings.json
  jq -e --arg command '"$(git rev-parse --show-toplevel 2>/dev/null || printf %s "${CLAUDE_PROJECT_DIR:-.}")/.claude/hooks/block-fork-pr-checkout.sh"' \
    '[.hooks.PreToolUse[] | select(.matcher | split("|") | index("Bash")) | .hooks[].command] | index($command) != null' "$SETTINGS"
}

# --- the one-jq payload reader ---

@test "lib/hook-payload.sh absent: a payload the hook would deny exits 2 naming the library" {
  local hooks_directory scratch_hooks payload
  hooks_directory=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks" && pwd)
  scratch_hooks="$BATS_TEST_TMPDIR/scratch-hooks"
  mkdir -p "$scratch_hooks"
  cp -R "$hooks_directory/." "$scratch_hooks/"
  rm -f "$scratch_hooks/lib/hook-payload.sh"
  payload=$(jq -nc --arg command 'gh pr checkout 12' '{tool_name: "Bash", tool_input: {command: $command}}')
  run bash -c 'cd "$1" && printf %s "$2" | bash "$3"' _ "$BATS_TEST_TMPDIR" "$payload" "$scratch_hooks/block-fork-pr-checkout.sh"
  [ "$status" -eq 2 ]
  grep -qF 'BLOCKED: block-fork-pr-checkout.sh cannot load lib/hook-payload.sh' <<<"$output"
}

# A hook past its timeout does not block. CPU time is the bound, and the wide
# wall-clock bound catches a cost paid in forked children, which `ulimit -t`
# misses.
# bats test_tags=protected
@test "a fork checkout behind 300 KB of text is denied within the hook timeout" {
  local payload_file="$BATS_TEST_TMPDIR/payload.json" command_file="$BATS_TEST_TMPDIR/command.txt"
  local started elapsed
  awk 'BEGIN { for (i = 0; i < 40000; i++) printf "echo a; "; printf "gh pr checkout 34" }' >"$command_file"
  [ "$(wc -c <"$command_file")" -ge 307200 ] || return 1
  jq -Rs '{tool_name: "Bash", tool_input: {command: .}}' "$command_file" >"$payload_file"

  started=$SECONDS
  run env PATH="$STUB_DIRECTORY/bin:$PATH" bash -c 'cd "$1" && ulimit -t 45 && /bin/bash "$2" <"$3"' _ \
    "$BATS_TEST_TMPDIR" "$HOOK" "$payload_file"
  elapsed=$((SECONDS - started))

  echo "status $status after ${elapsed}s: $output"
  assert_denied_by_json
  [ "$elapsed" -lt 300 ] || return 1
}

# The quote strip is the cost here: one argument holding many quote bytes.
# bats test_tags=protected
@test "a fork checkout followed by 300 KB of empty quotes is denied within the hook timeout" {
  local payload_file="$BATS_TEST_TMPDIR/payload.json" command_file="$BATS_TEST_TMPDIR/command.txt"
  awk 'BEGIN { printf "gh pr checkout 34 "; for (i = 0; i < 160000; i++) printf "\"\"" }' >"$command_file"
  [ "$(wc -c <"$command_file")" -ge 307200 ] || return 1
  jq -Rs '{tool_name: "Bash", tool_input: {command: .}}' "$command_file" >"$payload_file"

  run env PATH="$STUB_DIRECTORY/bin:$PATH" bash -c 'cd "$1" && ulimit -t 45 && /bin/bash "$2" <"$3"' _ \
    "$BATS_TEST_TMPDIR" "$HOOK" "$payload_file"

  echo "status $status: $output"
  assert_denied_by_json
}

# Bash deletes backslash and quote bytes before gh sees the word, so a verb
# split by them is still the verb.
# bats test_tags=protected
@test "a fork checkout whose verb is split by backslashes or quotes is denied" {
  local command_text
  local rows=(
    'gh pr che\ckout 34'
    'gh pr che""ckout 34'
    "gh pr che''ckout 34"
    'git fetch origin pu\ll/34/head'
    $'gh pr che\\\nckout 34'
    $'git fetch origin pu\\\nll/34/head'
    "gh pr che\$''ckout 34"
    'gh pr "checkout" 34'
    'gh pr checkout 12 && gh pr che""ckout 34'
    'gh pr checkout 12; gh pr "checkout" 34'
    'git fetch origin pull/12/head pu""ll/34/head:x'
    'gh pr checkout 12 && git fetch origin pu""ll/34/head:pr34'
    'git fetch origin pull/12/head && gh pr che'"''"'ckout 34'
    'gh pr checkout 12 && gh pr che\ckout 34'
    'git fetch origin pull/12/head:pr-12 && git fetch origin pu\ll/34/head:pr-34'
    $'gh pr checkout 12 && gh pr che\\\nckout 34'
    $'gh pr checkout 12; git fetch origin pu\\\nll/34/head:pr-34'
    "gh pr checkout 12 && gh pr che\$''ckout 34"
  )
  for command_text in "${rows[@]}"; do
    echo "case: $command_text"
    run_guard "$command_text"
    assert_denied_by_json
  done
}

# Each match copies the remainder, so a call naming more than 64 checkouts or
# pull/ refs is refused by count rather than walked, even when every one names
# a same-repository pull request.
# bats test_tags=protected
@test "a call naming more than 64 checkouts or pull refs is denied unread" {
  local payload_file="$BATS_TEST_TMPDIR/payload.json" command_file="$BATS_TEST_TMPDIR/command.txt"
  local row
  # The CPU limit below, well under the hook timeout, bounds the work; a
  # wall-clock bound would flake under a parallel runner.
  local rows=(
    'checkout 12 65'
    'checkout 34 17000'
    'ref 12 65'
    'ref 34 17000'
  )
  for row in "${rows[@]}"; do
    echo "case: $row"
    : >"$GH_LOG"
    awk -v row="$row" 'BEGIN {
      split(row, field, " ")
      if (field[1] == "checkout") for (i = 0; i < field[3]; i++) printf "gh pr checkout %s;", field[2]
      else { printf "git fetch origin"; for (i = 0; i < field[3]; i++) printf " pull/%s/head", field[2] }
    }' >"$command_file"
    jq -Rs '{tool_name: "Bash", tool_input: {command: .}}' "$command_file" >"$payload_file"

    run env PATH="$STUB_DIRECTORY/bin:$PATH" bash -c 'cd "$1" && ulimit -t 45 && /bin/bash "$2" <"$3"' _ \
      "$BATS_TEST_TMPDIR" "$HOOK" "$payload_file"

    echo "status $status: $output"
    assert_denied_by_json
    assert_reason_has 'more than 64 times'
    [ ! -s "$GH_LOG" ] || return 1
  done
}

# Each distinct pull request is a gh call, so a call naming many would outlast
# the hook timeout before the fork among them is asked about.
# bats test_tags=protected
@test "a call naming more than five pull requests is denied before gh is asked" {
  local command_text
  # Six distinct pull requests each: by checkout, by refspecs of one fetch, and
  # split across both, where neither form alone passes five.
  local rows=(
    'gh pr checkout 1 || gh pr checkout 2 || gh pr checkout 3 || gh pr checkout 4 || gh pr checkout 5 || gh pr checkout 34'
    'git fetch origin pull/1/head pull/2/head pull/3/head pull/4/head pull/5/head pull/34/head'
    'git fetch origin pull/1/head pull/2/head pull/3/head && gh pr checkout 4 && gh pr checkout 5 && gh pr checkout 34'
  )
  for command_text in "${rows[@]}"; do
    echo "case: $command_text"
    : >"$GH_LOG"
    run_guard "$command_text"
    assert_denied_by_json
    assert_reason_has 'names more than 5 pull requests'
    [ ! -s "$GH_LOG" ]
  done
}

# A substitution that cannot get its pipe returns 1 and prints nothing, the
# status of a same-repository pull request. The staged library stands in for it.
# bats test_tags=protected
@test "a pull request checkout is denied when the fork check substitution prints nothing" {
  local scratch_hooks="$BATS_TEST_TMPDIR/scratch-hooks" command_text
  mkdir -p "$scratch_hooks"
  cp -R "$REPO_ROOT/.claude/hooks/." "$scratch_hooks/"
  printf '\ngaia_cross_repo_deny_reason() { exit 1; }\n' >>"$scratch_hooks/lib/cross-repo-refusal.sh"
  # Pull request 12 is not a fork, so only the missing result can refuse it.
  local rows=(
    'gh pr checkout 34'
    'gh pr checkout 12'
    'git fetch origin pull/12/head:pr-12'
  )

  for command_text in "${rows[@]}"; do
    echo "case: $command_text"
    run_guard "$command_text" "$scratch_hooks/block-fork-pr-checkout.sh"
    assert_denied_by_json
    reason | grep -qF -- 'could not run'
  done
}

# `ulimit -f 0` with XFSZ ignored fails every file write while pipes keep
# working, and BASH_COMPAT=50 makes bash 5 back a heredoc with a temp file as
# 3.2 does. The limit is armed from BASH_ENV after the payload read: a limit in
# force from the start can refuse at that read, which proves nothing about the
# lines that judge the call.
# bats test_tags=protected
@test "a fork checkout or pull/ fetch stays denied when grep fails or no heredoc temp file can be written" {
  local interpreter command_text payload failures=''
  local grep_directory="$BATS_TEST_TMPDIR/grep-stub"
  local armed="$BATS_TEST_TMPDIR/armed" arm="$BATS_TEST_TMPDIR/arm.sh"
  local after_read='GAIA_HOOK_COMMAND=*command*'
  mkdir -p "$grep_directory"
  printf '%s\n' '#!/bin/sh' 'exit 2' >"$grep_directory/grep"
  chmod +x "$grep_directory/grep"
  # shellcheck disable=SC2016 # literal source text for the armed shell
  printf '%s\n' 'set -T' \
    'trap '\''case $BASH_COMMAND in $ARM_PATTERN) : >"$ARMED"; trap "" XFSZ; ulimit -f 0 ;; esac'\'' DEBUG' >"$arm"

  for interpreter in bash /bin/bash; do
    # The limit proves nothing unless a heredoc fails under it.
    rm -f "$armed"
    run env BASH_COMPAT=50 BASH_ENV="$arm" ARMED="$armed" ARM_PATTERN='true' \
      "$interpreter" -c $'true\ncat >/dev/null <<EOF\nproof\nEOF'
    [ "$status" -ne 0 ] || return 1
    [ -f "$armed" ] || return 1

    for command_text in 'gh pr checkout 34' 'git fetch origin pull/34/head:pr-34'; do
      payload="$(jq -n -c --arg command "$command_text" '{tool_name: "Bash", tool_input: {command: $command}}')"

      run env PATH="$grep_directory:$STUB_DIRECTORY/bin:$PATH" \
        bash -c 'printf %s "$1" | "$2" "$3"' _ "$payload" "$interpreter" "$HOOK"
      (assert_denied_by_json) || failures="$failures"$'\n'"$interpreter, grep fails, status $status: $command_text"

      # Fed from a file written here: nothing may need a write once armed.
      printf '%s' "$payload" >"$BATS_TEST_TMPDIR/payload.json"
      rm -f "$armed"
      run env PATH="$STUB_DIRECTORY/bin:$PATH" BASH_COMPAT=50 BASH_ENV="$arm" ARMED="$armed" \
        ARM_PATTERN="$after_read" \
        bash -c '"$0" "$1" <"$2"' "$interpreter" "$HOOK" "$BATS_TEST_TMPDIR/payload.json"
      [ -f "$armed" ] || failures="$failures"$'\n'"$interpreter, limit never armed: $command_text"
      (assert_denied_by_json) || failures="$failures"$'\n'"$interpreter, no temp file, status $status: $command_text"
    done
  done

  echo "calls not refused:$failures"
  [ -z "$failures" ] || return 1
}

# The backslash strip must not turn a real checkout into quoted data or split it
# across a newline: both are real commands to bash.
# bats test_tags=protected
@test "a fork checkout hidden by escaped quotes or a continuation line is denied" {
  run_guard 'echo \"; gh pr checkout 34; echo \"'
  assert_denied_by_json
  reason | grep -qF -- "$MESSAGE"
  assert_gh_asked_about 34
  : >"$GH_LOG"
  run_guard $'gh pr \\\ncheckout 34'
  assert_denied_by_json
  reason | grep -qF -- "$MESSAGE"
  assert_gh_asked_about 34
}

# An escaped backslash then a newline is two commands, not a continuation: the
# first fails in bash and the second is the fork checkout.
# bats test_tags=protected
@test "a fork checkout after an escaped backslash at the end of a line is denied" {
  run_guard $'gh pr checkout 12 \\\\\ngh pr checkout 34'
  assert_denied_by_json
  reason | grep -qF -- "$MESSAGE"
  assert_gh_asked_about 34
}

@test "an escaped backslash straddling a 256-byte chunk boundary keeps its newline" {
  local prefix='gh pr checkout 12 ' padding offset
  # Padding that walks the pair across the first 256-byte chunk boundary, one
  # byte at a time.
  for offset in $(seq $((253 - ${#prefix})) $((258 - ${#prefix}))); do
    padding=$(printf '%*s' "$offset" '' | tr ' ' 'a')
    : >"$GH_LOG"
    run_guard "$prefix$padding"$'\\\\\ngh pr checkout 34'
    echo "offset $offset: $output"
    assert_denied_by_json
    assert_gh_asked_about 34
  done
}

@test "a fork checkout after 100 KB of escaped-backslash line ends is denied within the hook timeout" {
  local payload_file="$BATS_TEST_TMPDIR/payload.json" command_file="$BATS_TEST_TMPDIR/command.txt"
  awk 'BEGIN { printf "echo a "; for (i = 0; i < 40000; i++) printf "\\\\\n"; printf "gh pr checkout 34" }' >"$command_file"
  [ "$(wc -c <"$command_file")" -ge 100000 ] || return 1
  jq -Rs '{tool_name: "Bash", tool_input: {command: .}}' "$command_file" >"$payload_file"

  run env PATH="$STUB_DIRECTORY/bin:$PATH" bash -c 'cd "$1" && ulimit -t 45 && /bin/bash "$2" <"$3"' _ \
    "$BATS_TEST_TMPDIR" "$HOOK" "$payload_file"

  echo "status $status: $output"
  assert_denied_by_json
}

@test "a fork checkout after a megabyte run of backslashes is denied within the hook timeout" {
  local payload_file="$BATS_TEST_TMPDIR/payload.json" command_file="$BATS_TEST_TMPDIR/command.txt"
  awk 'BEGIN { printf "echo "; for (i = 0; i < 1048576; i++) printf "\\"; printf "; gh pr checkout 34" }' >"$command_file"
  [ "$(wc -c <"$command_file")" -ge 1048576 ] || return 1
  jq -Rs '{tool_name: "Bash", tool_input: {command: .}}' "$command_file" >"$payload_file"

  run env PATH="$STUB_DIRECTORY/bin:$PATH" bash -c 'cd "$1" && ulimit -t 45 && /bin/bash "$2" <"$3"' _ \
    "$BATS_TEST_TMPDIR" "$HOOK" "$payload_file"

  echo "status $status: $output"
  assert_denied_by_json
}
