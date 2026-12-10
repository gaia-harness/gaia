#!/usr/bin/env bats
#
# The context checkpoint line has one tracked source,
# .gaia/scripts/context-checkpoint-lib.sh, read by both the statusline's bar
# (red from the line) and the context checkpoint hook's red band. Two halves:
#
# - Behavioral: in a scratch copy of the scripts, the statusline and the hook,
#   change GAIA_CONTEXT_ASK_TOKENS_DEFAULT once and assert that the statusline's
#   red boundary and the hook's firing point both move with it.
# - Textual: no other tracked shell file spells the line as a whole word.
#   Yellow has no token constant to spell: the lib derives it from the line
#   and the window.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/context-threshold-single-source.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

# bats file_tags=whole-tree

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/scripts/context-checkpoint-lib.sh"
  ORIGINAL_LINE="$GAIA_CONTEXT_ASK_TOKENS_DEFAULT"
  # shellcheck source=/dev/null
  . "$REPO_ROOT/.gaia/tests/helpers/audit-loop-fixture.sh"
  alf_init
  alf_branch feat/single-source
  SID=0a1b2c3d-1111-4222-8333-444455556666
  WINDOW=1000000
  build_scratch
}

# build_scratch: a scratch install of the scripts, the statusline and the hook.
build_scratch() {
  SCRATCH="$BATS_TEST_TMPDIR/scratch"
  mkdir -p "$SCRATCH/.claude/hooks" "$SCRATCH/.claude/doctrine" "$SCRATCH/.gaia"
  cp -R "$REPO_ROOT/.gaia/scripts" "$SCRATCH/.gaia/scripts"
  cp -R "$REPO_ROOT/.gaia/statusline" "$SCRATCH/.gaia/statusline"
  cp "$REPO_ROOT/.claude/hooks/context-checkpoint-inject.sh" "$SCRATCH/.claude/hooks/"
  cp "$REPO_ROOT/.claude/doctrine/context-checkpoint.md" "$SCRATCH/.claude/doctrine/"
  ln -sfn "$REPO_ROOT/.claude/hooks/lib" "$SCRATCH/.claude/hooks/lib"
}

# set_line <tokens>: change the default line in the scratch lib, exactly once.
set_line() {
  local library_path="$SCRATCH/.gaia/scripts/context-checkpoint-lib.sh"
  [ "$(grep -c '^GAIA_CONTEXT_ASK_TOKENS_DEFAULT=' "$library_path")" -eq 1 ]
  sed "s/^GAIA_CONTEXT_ASK_TOKENS_DEFAULT=.*/GAIA_CONTEXT_ASK_TOKENS_DEFAULT=$1/" "$library_path" >"$library_path.new"
  mv "$library_path.new" "$library_path"
  grep -qx "GAIA_CONTEXT_ASK_TOKENS_DEFAULT=$1" "$library_path"
}

# bar_is_red <tokens>: exit_status 0 when the scratch statusline colors the bar red, 1
# when it renders another color, 2 when it renders nothing.
bar_is_red() {
  local statusline_output escape_character=$'\033'
  statusline_output="$(bash -c '. "$1/.gaia/scripts/context-checkpoint-lib.sh" && . "$1/.gaia/statusline/gaia-statusline-left.sh" &&
    gaia_statusline_left "$2" "" false "" "" "$3" "$4" "$5" && printf "%s" "$_GAIA_STATUSLINE_LEFT"' \
    _ "$SCRATCH" "$ALF_ROOT" "$(($1 * 100 / WINDOW))" "$WINDOW" "$1")" || return 2
  [ -n "$statusline_output" ] || return 2
  if [[ $statusline_output == *"${escape_character}[01;31m"* ]]; then return 0; fi
  return 1
}

# hook_fires <tokens>: exit_status 0 when the scratch context checkpoint hook
# injects the checkpoint at that reading, 1 when it stays silent, 2 when it
# prints something else; the session's band marker is reset first.
hook_fires() {
  local payload hook_output
  rm -rf "$ALF_ROOT/.gaia/local/cache/context-checkpoint"
  gaia_context_write "$ALF_ROOT" "$SID" "$(($1 * 100 / WINDOW))" "$1" "$WINDOW" "$(date +%s)"
  payload="$(jq -n -c --arg s "$SID" --arg root "$ALF_ROOT" '{session_id: $s, hook_event_name: "PostToolUse", tool_name: "Bash", cwd: $root}')"
  hook_output="$(printf '%s' "$payload" | bash "$SCRATCH/.claude/hooks/context-checkpoint-inject.sh")"
  if [ -z "$hook_output" ]; then return 1; fi
  jq -e '.hookSpecificOutput.additionalContext | length > 0' <<<"$hook_output" >/dev/null ||
    { printf 'unexpected output: %s\n' "$hook_output" >&2; return 2; }
}

@test "one change to the default line moves both the statusline red boundary and the checkpoint hook's firing point" {
  local probe=$((ORIGINAL_LINE * 3 / 4)) exit_status
  exit_status=0
  bar_is_red "$probe" || exit_status=$?
  [ "$exit_status" -eq 1 ]
  exit_status=0
  hook_fires "$probe" || exit_status=$?
  [ "$exit_status" -eq 1 ]
  bar_is_red "$ORIGINAL_LINE"
  hook_fires "$ORIGINAL_LINE"
  set_line $((ORIGINAL_LINE / 2))
  bar_is_red "$probe"
  hook_fires "$probe"
}

@test "no tracked shell file other than the lib spells the line as a word" {
  local hits
  [[ $ORIGINAL_LINE =~ ^[0-9]+$ ]] || return 1
  hits="$(git -C "$REPO_ROOT" grep -lw "$ORIGINAL_LINE" -- '*.sh' ':!*.bats' ':!*/fixtures/*')"
  [ "$hits" = ".gaia/scripts/context-checkpoint-lib.sh" ] || { printf 'unexpected files:\n%s\n' "$hits" >&2; return 1; }
}

