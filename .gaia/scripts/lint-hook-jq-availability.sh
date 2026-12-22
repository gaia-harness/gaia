#!/usr/bin/env bash
# shellcheck shell=bash
#
# lint-hook-jq-availability.sh: flag a PreToolUse hook that parses its payload
# with jq and, when jq is absent, fails OPEN. Exit 0 when clean, 1 with a
# per-hook report on any hit, 2 on the check's own failure, and 130 or 143 when
# a SIGINT or SIGTERM interrupts it. Run it from anywhere:
# `bash .gaia/scripts/lint-hook-jq-availability.sh [<repo_root>]`.
# gaia:maintainer-only:start
#
# Enforced by the sibling bats suite
# .gaia/scripts/tests/lint-hook-jq-availability.bats, which the `Audit CI Tests`
# scripts shard runs, and folded into .gaia/tests/shell-lint.sh, whose `**/*.sh`
# and `.claude/settings.json` paths-filter entries between them arm it on both
# surfaces it reads.
# gaia:maintainer-only:end
#
# Why: a hook arms `set -euo pipefail` and reads its payload with jq. On a
# machine with no jq on PATH that read ends the script at status 127 before the
# payload has been looked at, and the PreToolUse contract
# (`wiki/concepts/Claude Hooks.md`) blocks only on exit 2 and treats every other
# non-zero status as a NON-BLOCKING error, unless the registration sets
# `"onFailure": "block"`. The tool call proceeds, so every guard registered
# without that key goes inert while the advisory hooks correctly no-op.
#
# The `|| exit 0` spelling is the same defect wearing a guard. A blocking hook
# that stands down on a missing interpreter has decided the call is allowed
# without reading it, which is the outcome the exit-127 path produces by
# accident. So this gate does not ask whether an availability guard EXISTS; it
# asks whether the guard a blocking hook carries can still refuse. A gate keyed
# on the presence of `command -v jq` reports clean over a blocking hook whose
# arm only ever stands it down.
#
# THE TWO POSTURES, and which hook takes which:
#   blocking  -- the hook can stop a tool call, so it must reach the shared arm
#                (`gaia_require_jq`, .claude/hooks/lib/jq-availability.sh), which
#                refuses with exit 2, narrowed by the caller's own binding
#                literals where its matcher can reach the jq install itself.
#   advisory  -- the hook only ever nudges, so standing down costs a reminder and
#                nothing else. `command -v jq >/dev/null 2>&1 || exit 0` is right
#                for it, and refusing would be wrong.
# Which posture a hook has is not this gate's judgement: it reads the shared
# blocking oracle out of .gaia/scripts/hook-registration-lib.sh, rather than
# deciding for itself.
#
# SCOPE is the PreToolUse registrations in .claude/settings.json, derived rather
# than listed, so a newly registered hook carries the obligation the moment it is
# registered. It is the right surface rather than `.claude/hooks/*.sh` because
# the fail-open this gate exists for is a PreToolUse semantic: a script under
# that directory which no registration names is invoked directly by a caller who
# sees its exit status, and owes nothing here.
#
# A jq use is the word `jq` outside a comment, or a command-position call of any
# function whose name begins `gaia_hook_payload_read` (the shared one-jq reader
# and its variants), so moving a hook's only jq read into that library does not
# drop it out of the subject set. A blocking hook's `gaia_require_jq` call must
# also run, on every path, before its first such reader call, following calls
# into the hook's own functions. A direct `jq` call is not ordered against it.
#
# Fail-closed by construction, at each stage guards-must-fail.md names:
#   discovery -- settings.json missing, unparseable, or registering no PreToolUse
#                hook exits 2; a surface where no hook calls jq at all, or where
#                none blocks, exits 2 rather than reporting clean over it
#   arming    -- the posture split comes from the shared oracle, not from a list
#                this gate keeps, so a hook cannot escape by being absent from one
#   match     -- the blocking arm test anchors on the shared function's COMMAND
#                POSITION, so neither a header paragraph naming it nor the loader
#                block that mentions it above the call satisfies the check
#
# Bash 3.2 compatible. Never `cd` (beyond resolving this script's own location).

set -uo pipefail

readonly PROGRAM_NAME="lint-hook-jq-availability"

readonly SETTINGS=".claude/settings.json"

# Blocking PreToolUse hooks whose jq arm still stands the hook down instead of
# refusing.
#
# No hook is baselined today. The variable stays rather than going away with its
# last entry, because the shape is what a conversion that cannot land in one
# change needs: a hook registered before its arm can be written goes here,
# tracked by issue, and is read out again by the exact-assert below.
#
# The list is asserted EXACT below: an entry that no longer fails is reported so
# it must be deleted here, which is what keeps a baseline from quietly becoming
# a permanent exemption.
BASELINE=""

# uses_jq <hook_script_path>
#
# Succeed when the script invokes jq outside a full-line comment. The probe pads
# the line so the character before `jq` can be tested without an anchor
# alternation, and the negated class carries `_`, `.`, `-` and `/` so the
# library's own name (`lib/jq-availability.sh`), the loader variable
# (`_jq_library_directory`) and the shared function (`gaia_require_jq`) are not read as
# invocations. The accepted miss that buys: an absolute invocation
# (`/usr/bin/jq`) reads as the library's name and is not seen. No hook spells it
# that way, and one that did would be defeating PATH resolution deliberately.
uses_jq() {
  awk '
    {
      line = $0
      sub(/^[[:space:]]+/, "", line)
      if (line ~ /^#/) next
      probe = " " line " "
      if (probe ~ /[^A-Za-z0-9_.\/-]jq[[:space:]]/) { found = 1; exit }
    }
    END { exit(found ? 0 : 1) }
  ' "$1"
}

# reads_payload_with_jq <hook_script_path>
#
# Succeed when the script reads jq either directly (uses_jq) or through a
# shared payload reader call anywhere in it, so a hook that moved its only jq
# read into the library stays in the subject set. Returns 1 when it does
# neither, and 2 when a probe could not run, which is not a "no".
reads_payload_with_jq() {
  local status=0 scan
  uses_jq "$1" || status=$?
  case "$status" in
    0) return 0 ;;
    1) ;;
    *) return 2 ;;
  esac
  scan="$(payload_read_order "$1" 1)" || return 2
  [[ "$scan" == *read* ]]
}

# names_outside_comments <needle> <hook_script_path>
#
# Succeed when the fixed string appears on a line that is not a full-line
# comment. The advisory arm is a bare `command -v jq` test rather than a call, so
# it has no command position to anchor on; a hook whose header merely discusses
# it still does not satisfy this, because a full-line comment is skipped.
names_outside_comments() {
  awk -v needle="$1" '
    {
      line = $0
      sub(/^[[:space:]]+/, "", line)
      if (line ~ /^#/) next
      if (index(line, needle)) { found = 1; exit }
    }
    END { exit(found ? 0 : 1) }
  ' "$2"
}

main() {
  local root
  if [ "$#" -gt 1 ]; then
    printf '%s: too many arguments\n' "$PROGRAM_NAME" >&2
    printf 'usage: bash .gaia/scripts/%s.sh [<repo_root>]\n' "$PROGRAM_NAME" >&2
    return 2
  fi
  if [ "$#" -eq 1 ]; then
    root="$1"
    if [ ! -d "$root" ]; then
      printf '%s: not a directory: %s\n' "$PROGRAM_NAME" "$root" >&2
      return 2
    fi
  else
    root="$(git rev-parse --show-toplevel 2>/dev/null)" || root=''
    if [ -z "$root" ]; then
      printf '%s: not inside a git repository and no <repo_root> given\n' "$PROGRAM_NAME" >&2
      return 2
    fi
  fi

  if ! command -v jq >/dev/null 2>&1; then
    printf '%s: jq is required to read %s and is not on PATH\n' "$PROGRAM_NAME" "$SETTINGS" >&2
    return 2
  fi
  if [ ! -f "$root/$SETTINGS" ]; then
    printf '%s: settings file not found: %s\n' "$PROGRAM_NAME" "$SETTINGS" >&2
    return 2
  fi
  if ! jq -e . "$root/$SETTINGS" >/dev/null 2>&1; then
    printf '%s: %s is missing, unreadable, or not valid JSON\n' "$PROGRAM_NAME" "$SETTINGS" >&2
    return 2
  fi

  local registered hook path
  registered="$(gaia_pretooluse_hooks "$root")"
  if [ -z "$registered" ]; then
    printf '%s: discovery found no hook registered on PreToolUse in %s.\n' "$PROGRAM_NAME" "$SETTINGS" >&2
    printf 'This tree registers dozens; an empty set is a broken read of the registration\n' >&2
    printf 'shape, and every hook below it would then grade as correct having been compared\n' >&2
    printf 'against nothing.\n' >&2
    return 2
  fi

  local parsers=0 blocking=0 unguarded='' baselined=''
  local scan order reason status
  while IFS= read -r hook; do
    [ -n "$hook" ] || continue
    path="$root/.claude/hooks/$hook"
    # A registration naming a script that is not present is a separate defect
    # with its own owner; skipping it keeps this check speaking only about the
    # availability arm.
    [ -f "$path" ] || continue
    status=0
    reads_payload_with_jq "$path" || status=$?
    case "$status" in
      0) ;;
      1) continue ;;
      *)
        printf '%s: could not read .claude/hooks/%s\n' "$PROGRAM_NAME" "$hook" >&2
        return 2
        ;;
    esac
    parsers=$((parsers + 1))

    if gaia_hook_blocks "$path"; then
      blocking=$((blocking + 1))
      if ! scan="$(payload_read_order "$path" 1)" || ! order="$(payload_read_order "$path")"; then
        printf '%s: could not read .claude/hooks/%s\n' "$PROGRAM_NAME" "$hook" >&2
        return 2
      fi
      if [[ "$scan" != *arm* ]]; then
        reason='blocking, and no gaia_require_jq call reaches its payload read'
      elif [ "$order" = armed ] || [[ "$scan" != *read* ]]; then
        continue
      elif [ "$order" = conditional ]; then
        reason='blocking, and its gaia_require_jq call does not run on every path before its shared payload reader call'
      else
        reason='blocking, and its gaia_require_jq call comes after its shared payload reader call'
      fi
      if grep -qxF -- "$hook" <<<"$BASELINE"; then
        baselined="$baselined$hook
"
        continue
      fi
      unguarded="$unguarded$hook	$reason
"
      continue
    fi

    names_outside_comments 'command -v jq' "$path" && continue
    unguarded="$unguarded$hook	advisory, and no jq-availability arm stands it down
"
  done <<EOF
$registered
EOF

  if [ "$parsers" -eq 0 ]; then
    printf '%s: discovery found no PreToolUse hook that parses its payload with jq.\n' "$PROGRAM_NAME" >&2
    printf 'Nearly every hook in this tree does, so this is the invocation probe failing to\n' >&2
    printf 'read a hook body rather than a layer that parses nothing. Every hook would grade\n' >&2
    printf 'as correct having been skipped.\n' >&2
    return 2
  fi
  if [ "$blocking" -eq 0 ]; then
    printf '%s: discovery classified every jq-parsing PreToolUse hook as advisory.\n' "$PROGRAM_NAME" >&2
    printf 'This tree registers many that deny outright, so this is the blocking oracle in\n' >&2
    printf '.gaia/scripts/hook-registration-lib.sh failing to read a hook body. The blocking\n' >&2
    printf 'obligation would then bind nothing.\n' >&2
    return 2
  fi

  # A baseline entry that no longer fails is a finding of its own: left in place
  # it becomes a standing exemption for a hook that has since been repaired, and
  # the next hook to regress under that name would be waved through.
  #
  # An entry naming a script the tree does not carry is SKIPPED rather than
  # reported. The alternative reports every baseline entry as stale against a
  # fixture tree, since a fixture registers its own hooks and carries none of
  # the ones a real baseline names; and in the real tree a deleted hook leaves
  # an entry that names nothing and exempts nothing, which is inert rather than
  # dangerous.
  local stale='' entry
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    [ -f "$root/.claude/hooks/$entry" ] || continue
    grep -qxF -- "$entry" <<<"$baselined" && continue
    stale="$stale$entry
"
  done <<EOF
$BASELINE
EOF

  local findings=0
  if [ -n "$unguarded" ]; then
    printf '%s: PreToolUse hooks whose jq arm fails open:\n' "$PROGRAM_NAME" >&2
    printf '%s' "$unguarded" | while IFS= read -r entry; do
      [ -n "$entry" ] || continue
      printf '  .claude/hooks/%s\n' "$entry" >&2
    done
    findings=1
  fi
  if [ -n "$stale" ]; then
    printf '%s: baseline entries that no longer fail:\n' "$PROGRAM_NAME" >&2
    printf '%s' "$stale" | while IFS= read -r entry; do
      [ -n "$entry" ] || continue
      printf '  %s\n' "$entry" >&2
    done
    printf 'Each is repaired, unregistered, or no longer parses its payload with jq. Delete it\n' >&2
    printf 'from BASELINE in this script so the name stops carrying an exemption.\n' >&2
    findings=1
  fi

  if [ "$findings" -ne 0 ]; then
    printf '\n%s: a blocking PreToolUse hook that cannot read its payload must refuse, not\n' "$PROGRAM_NAME" >&2
    printf 'stand down: exit 2 is the only status that blocks under every registration. Call\n' >&2
    printf 'gaia_require_jq (.claude/hooks/lib/jq-availability.sh) right after the payload is\n' >&2
    printf 'read, passing the literals whose absence proves the call sits outside the hook\n' >&2
    printf 'remit when its matcher can reach the jq install itself.\n' >&2
    return 1
  fi
  printf '%s: clean\n' "$PROGRAM_NAME"
  return 0
}

# The PreToolUse registration read, the blocking oracle and the read-order walk
# come from libraries beside this script. Rooted at its own on-disk location so
# they resolve however the gate is invoked.
_gaia_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)" || _gaia_library_directory=''
for _gaia_library in hook-registration-lib.sh hook-read-order-lib.sh; do
  if [ -z "$_gaia_library_directory" ] || [ ! -f "$_gaia_library_directory/$_gaia_library" ]; then
    printf '%s: cannot load %s beside this script\n' "$PROGRAM_NAME" "$_gaia_library" >&2
    exit 2
  fi
done
# shellcheck source=hook-registration-lib.sh
. "$_gaia_library_directory/hook-registration-lib.sh"
# shellcheck source=hook-read-order-lib.sh
. "$_gaia_library_directory/hook-read-order-lib.sh"

trap 'exit 130' INT
trap 'exit 143' TERM

main "$@"
