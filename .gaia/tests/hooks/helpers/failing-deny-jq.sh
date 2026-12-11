#!/usr/bin/env bash
# write_failing_deny_jq <directory>: put a `jq` in <directory> that fails only
# the call printing a PreToolUse decision (an argument names
# permissionDecision) and runs the real jq for every other call, so a hook
# still reads its payload and reaches its deny. Put <directory> first on PATH
# for the hook's run only: a suite's own payload and output reads need the
# real jq.
write_failing_deny_jq() {
  local real_jq
  real_jq=$(command -v jq) || return 1
  mkdir -p "$1" || return 1
  # shellcheck disable=SC2016 # literal source text for the stub
  printf '%s\n' '#!/bin/sh' \
    'for argument in "$@"; do' \
    '  case "$argument" in *permissionDecision*) exit 1 ;; esac' \
    'done' \
    "exec '$real_jq' \"\$@\"" >"$1/jq" || return 1
  chmod +x "$1/jq"
}
