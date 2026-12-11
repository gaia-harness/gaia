#!/usr/bin/env bash
# lint-safe-read.sh: flag a read on the autonomy gate's clearance path, or in
# the write readings it relies on, that can fail and still look like an empty
# result. Run it from the repo root: `bash .gaia/scripts/lint-safe-read.sh`.
#
# Exit 0 when clean; 1 with a file:line report on any hit, or when a file the
# list below names is missing, so a rename cannot shrink the scan to nothing.
# gaia:maintainer-only:start
#
# Enforced by the sibling bats suite .gaia/scripts/tests/lint-safe-read.bats,
# and folded into .gaia/tests/shell-lint.sh so every shell-lint caller runs it.
# gaia:maintainer-only:end
#
# Why: each caller of these files reads "nothing found" as "no write" and
# allows. A here-string bash 3.2 cannot write to its temp file reads no line; a
# `tr` or process substitution that fails prints nothing; a jq read with a
# fallback assignment turns "could not read" into an empty value. Every read
# here goes through .claude/hooks/lib/safe-read.sh instead, which reports
# "could not read" apart from an empty result.
#
# The shapes it bans, on any line that is not a full-line comment:
#   - a here-string, `<<<`
#   - a pipe into `tr`
#   - a loop fed by process substitution, `done < <(`
#   - a jq read whose failure is swallowed: `jq ... || name=` (the value empty,
#     '', "" or null), `|| true`, `|| :` or `|| echo` (empty or no argument)
#
# Reviewed exceptions, all in autonomy-gate.sh, where no write verdict rests on
# the read: the ask_gate function (the AskUserQuestion path), the repair arm's
# unmerged-path list (an unread list allows no repair) and load's lookup that
# only words a refusal.
#
# The single-quoted literal '<<<' is text, not a read, and is dropped from a
# line before the match: the heredoc view matches and re-emits that operator.
#
# Honest limit: it reads lines, not shell. A banned shape split across a line
# continuation, or spelled through a variable command word, passes; a trailing
# comment that mentions one is a hit, which costs a rewording, never an allow.

set -euo pipefail

# The files to scan, repo-relative.
files=( # subset of .gaia/scripts/audit-fix-verify-state-lib.sh#ENFORCEMENT_PATHS
  .claude/hooks/autonomy-gate.sh
  .claude/hooks/lib/autonomy-guarded-spellings.sh
  .claude/hooks/lib/autonomy-protected-glob.sh
  .claude/hooks/lib/autonomy-clearance.sh
  .claude/hooks/lib/autonomy-statements.sh
  .claude/hooks/lib/autonomy-assignments.sh
  .claude/hooks/lib/audit-loop-write-scan.sh
  .claude/hooks/lib/bash-write-target.sh
  .claude/hooks/lib/verb-arming-walk.sh
  .claude/hooks/lib/verb-arming-view.sh
  .claude/hooks/lib/verb-arming-live-helpers.sh
  .claude/hooks/lib/verb-arming-live-view.sh
  .claude/hooks/lib/write-programs.sh
  .claude/hooks/lib/safe-read.sh
  .claude/hooks/lib/rate-limits-guard.sh
  .claude/hooks/lib/jq-availability.sh
  .claude/hooks/lib/hook-payload.sh
  .claude/hooks/lib/gaia-packages.sh
  .gaia/scripts/autonomy-lib.sh
)

here_string='<<<'
quoted_here_string="'<<<'"
tr_pipe='\|[[:space:]]*(LC_ALL=[^[:space:]]+[[:space:]]+)?tr([[:space:]]|$)'
process_substitution_loop='done[[:space:]]*<[[:space:]]*<\('
jq_fallback="(^|[^A-Za-z0-9_])jq([^A-Za-z0-9_]|$).*\\|\\|[[:space:]]*([A-Za-z_][A-Za-z0-9_]*=(''|\"\"|null)?|true|:|echo([[:space:]]+(''|\"\"))?)([[:space:]]*([;)#&|}]|$))"
banned="$here_string|$tr_pipe|$process_substitution_loop|$jq_fallback"

gate=.claude/hooks/autonomy-gate.sh
function_end='^}[[:space:]]*(#.*)?$'
# shellcheck disable=SC2016 # literal source text, matched as written
repair_list_read='done < <(git -C "$target" ls-files -u -z 2>/dev/null)'
# shellcheck disable=SC2016 # literal source text, matched as written
refusal_lookup='library=$(grep -F "/${1##*/}" <<<"$_gate_conflict_libraries")'

status=0
for file in ${files[@]+"${files[@]}"}; do
  if [ ! -f "$file" ]; then
    printf 'lint-safe-read: %s is missing; update the list in this script when a file moves\n' "$file" >&2
    status=1
    continue
  fi
  line_number=0
  in_ask_gate=0
  is_gate=0
  [ "$file" != "$gate" ] || is_gate=1
  while IFS= read -r line || [ -n "$line" ]; do
    line_number=$((line_number + 1))
    [[ ! "$line" =~ ^[[:space:]]*# ]] || continue
    if [ "$is_gate" -eq 1 ]; then
      [ "$line" != 'ask_gate() {' ] || in_ask_gate=1
      if [ "$in_ask_gate" -eq 1 ]; then
        [[ ! "$line" =~ $function_end ]] || in_ask_gate=0
        continue
      fi
      case "$line" in *"$repair_list_read"* | *"$refusal_lookup"*) continue ;; esac
    fi
    if [[ "${line//$quoted_here_string/}" =~ $banned ]]; then
      printf '%s:%s: %s\n' "$file" "$line_number" "$line"
      status=1
    fi
  done <"$file"
  if [ "$in_ask_gate" -eq 1 ]; then
    printf 'lint-safe-read: %s ends inside the ask_gate exemption; close the function with a } at the start of its line\n' "$file" >&2
    status=1
  fi
done

if [ "$status" -ne 0 ]; then
  printf 'lint-safe-read: a read above can fail and look empty; read through .claude/hooks/lib/safe-read.sh\n' >&2
  exit 1
fi
printf 'lint-safe-read: clean (%s files)\n' "${#files[@]}"
