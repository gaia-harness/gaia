#!/usr/bin/env bash
# shellcheck shell=bash
#
# The shared jq-availability arm for the PreToolUse hook layer.
#
# CONTRACT WITH THE CALLER. Source this file, then call gaia_require_jq as the
# first thing after the payload is read. With jq on PATH the call returns 0 and
# the hook proceeds unchanged. With jq absent the call never returns: it writes
# a plain-text reason to stderr and exits 2, or exits 0 when the caller supplied
# binding literals and the region of the payload its own predicate reads carries
# none of them.
#
# WHY THE HOOK'S OWN jq READ CANNOT BE LEFT TO FAIL. Under `set -euo pipefail` a
# missing jq ends the payload read at status 127, and the PreToolUse contract
# (`wiki/concepts/Claude Hooks.md`) reads every non-zero status other than 2 as
# a NON-BLOCKING error: the tool call proceeds, with no denial and no diagnostic
# the operator will see. A fail-closed hook that cannot read its payload has to
# refuse loudly instead, and the refusal cannot route through the caller's own
# deny() helper, because that helper builds its JSON response with jq. The
# exit-code contract needs no interpreter at all, which is why this arm uses it.
#
# WHY THE LITERALS NARROW THE REFUSAL. A hook that cannot read its payload also
# cannot tell whether the call is one it binds, so an unconditional refusal on a
# hook registered against the Bash matcher denies every command in the session,
# the one that installs jq among them: a session with no way out from inside it.
# A caller on that matcher passes the literal, or literals, whose ABSENCE from
# the payload proves the call sits outside its remit; absence allows, exactly as
# a parsed non-member is allowed. Presence is not proof of membership, since an
# ordinary command merely naming one satisfies it, and that over-deny is the
# safe direction. A caller whose matcher cannot reach the install command passes
# no literal at all and refuses unconditionally within that matcher.
#
# WHY THE REGION IS THE CALLER'S TO NAME, and why the whole document is the
# wrong surface. A PreToolUse payload carries `session_id`, `transcript_path`
# and `cwd` alongside the field the caller's predicate actually reads, and every
# one of those is a filesystem path nobody chose for this purpose. Matched
# against the whole document, `rm` is satisfied by a checkout under a `terraform`
# directory and `env` by one under a `.venv`, so on such a machine the arm denies
# EVERY call on that matcher, the jq install included -- the exact session with
# no way out the literals exist to prevent, arrived at by the mechanism meant to
# prevent it. So the caller names the region: a JSON key to narrow at, or `-` for
# the whole document, which is right only for a caller whose predicate reads a
# top-level field.
#
# The narrowing is a prefix strip at the key, because a hook that has no jq has
# no JSON parser either. It drops every field emitted BEFORE the key, which is
# where the harness puts all three path-bearing fields, and it is honest about
# what it does not do: a field emitted after the key stays in the surface, and a
# payload that carries the key nowhere falls back to the whole document rather
# than to an empty one, because an empty haystack would allow instead of refuse.
#
# That prefix strip is the first of two narrowing stages, so "a field emitted
# after the key stays in the surface" holds for every such field except one. The
# second stage drops the model-authored `description` field's own value, from
# either side of the key, because no caller predicate reads it. The in-body
# comment at that cut owns the reasoning, the ordering hazard it exists to close,
# and the shapes it does not reach.
#
# The literal set is a reading of the caller's own binding predicate rather than
# a policy choice about it, so it belongs at the call site and never here. Each
# caller states beside its call which spellings its literals cannot reach.
#
# Matching is case-insensitive and unanchored, which can only widen a refusal.
#
# Bash 3.2 compatible: no associative arrays, no `${x,,}`.

# Sourced by several hooks in one process only when one hook sources another,
# which none do; the guard is here so a caller may source it defensively.
if [ -n "${GAIA_JQ_AVAILABILITY_SH:-}" ]; then
  return 0
fi
GAIA_JQ_AVAILABILITY_SH=1

# gaia_require_jq <what-cannot-be-checked> <raw-payload> <region-key> [binding-literal...]
#
# <region-key> is the JSON key whose value the caller's predicate reads, or `-`
# for the whole document. It is consulted only when binding literals follow;
# a caller that passes none refuses unconditionally and the region is unread.
#
# Returns 0 when jq is on PATH. Otherwise exits: 2 with a reason on stderr when
# the call is inside the caller's remit, 0 when the literals prove it is not.
gaia_require_jq() {
  # Arity is checked before the locals below read $3, and it refuses rather than
  # returning. A caller that omits an argument would otherwise expand an unset
  # positional under the `set -u` every armed hook arms, ending the hook at
  # status 1 -- which PreToolUse reads as a non-blocking error, so a mis-arity
  # call would fail open in exactly the way a missing call does. Refusing here
  # makes a wrong call loud instead of silent.
  if [ "$#" -lt 3 ]; then
    printf 'BLOCKED: gaia_require_jq was called with %s argument(s) and needs at least 3 (subject, payload, region key). Fail-loud, not fail-open -- fix the call site.\n' "$#" >&2
    exit 2
  fi

  if command -v jq >/dev/null 2>&1; then
    return 0
  fi

  local subject="$1" payload="$2" region_key="$3"
  shift 3

  if [ "$#" -gt 0 ]; then
    local haystack="$payload" needle matched=0 cut_head cut_tail
    if [ "$region_key" != '-' ]; then
      case "$payload" in
        # The key is quoted separately inside the strip so it is matched as a
        # literal rather than as a pattern; an unquoted expansion there would
        # read a glob metacharacter in the key as one.
        *"\"$region_key\""*) haystack="${payload#*\""$region_key"\"}" ;;
      esac
      # Cutting the ambient HEAD is only half of it. Inside tool_input the Bash
      # tool carries a model-authored `description` beside the command, and no
      # caller predicate reads it, so it is the same class of field as `cwd` one
      # level deeper: `rm` is satisfied by "Confirm", "form" or "terms", `test`
      # by "latest", `env` by "environment". Left in, it denies the jq install
      # on the wording of its own description.
      #
      # TWO-SIDED, not a suffix strip, and that is the whole of why the shape is
      # what it is. Cutting from the key to the end of the region holds only
      # while `description` is emitted after the field the predicate reads.
      # Emitted FIRST, that cut takes the command or path with it: nothing any
      # binding literal would match survives in the haystack, nothing matches,
      # and the arm allows. That is the fail-open direction on the guard whose
      # purpose is to close it, and its trigger is emitted key order, which GAIA
      # does not control. Keeping the text on BOTH sides and dropping only the
      # field's own value holds for either order.
      #
      # Giving up and leaving the description in on an unexpected shape is NOT
      # the safe fallback it looks like: the description is model-authored prose,
      # so it carries the literals as substrings almost unconditionally, and
      # leaving it in denies the jq install on the wording of its own
      # description. That is the session with no way out the literals exist to
      # prevent.
      #
      # LAST occurrence, and both expansions pick the same one. In an object,
      # which is every shape the harness emits here, a payload whose own text
      # carries the field name leaves the real description standing, which only
      # widens the haystack, while cutting at the first would drop real command
      # text, the under-deny direction. The limit below is why that sentence
      # names the object shapes rather than every payload.
      #
      # The pattern is the quoted KEY alone, with no leading comma and no
      # trailing colon, because the separators are not stable: a compact encoder
      # writes `,"description":` while a pretty-printing one writes a newline and
      # indent between the comma and the key. Matching the key by itself holds
      # for both, and for a payload that carries no description at all the case
      # below matches nothing and leaves the haystack whole.
      #
      # HONEST LIMITS of the value scan, one in each direction. It ends the value
      # at the first `"` after the opening one, so a description carrying an
      # escaped quote ends early and leaves the remainder of the prose in the
      # haystack: the widening direction, the same one an unstripped description
      # produces, costing a denial rather than an allow.
      #
      # The other runs the under-deny way. The scan assumes the token it matched
      # is a KEY and drops the quoted run after it. Where the token is instead a
      # bare quoted VALUE followed by a sibling quoted run, an array of strings
      # being the shape that does that, the sibling is what gets eaten, and a
      # binding literal sitting there goes with it. No payload the harness emits
      # reaches it: JSON escapes a quoted word inside a command to
      # `\"description\"`, which the case guard does not match, and in an object
      # only the following key NAME is eaten, never its value.
      #
      # The two sides are joined with a space so the seam cannot spell a literal
      # that neither side carries on its own.
      case "$haystack" in
        *'"description"'*)
          cut_head="${haystack%\"description\"*}"
          cut_tail="${haystack##*\"description\"}"
          cut_tail="${cut_tail#*\"}"
          cut_tail="${cut_tail#*\"}"
          haystack="$cut_head $cut_tail"
          ;;
      esac
    fi
    # Matched without case in the shell: a case-fold through a filter that
    # fails leaves an empty haystack, which matches nothing and so allows.
    local nocasematch_was_on=0
    shopt -q nocasematch && nocasematch_was_on=1
    shopt -s nocasematch
    for needle in "$@"; do
      case "$haystack" in
        *"$needle"*)
          matched=1
          break
          ;;
      esac
    done
    [ "$nocasematch_was_on" -eq 1 ] || shopt -u nocasematch
    if [ "$matched" -eq 0 ]; then
      exit 0
    fi
  fi

  printf 'BLOCKED: jq is not on PATH, so this call cannot be checked against %s. Fail-loud, not fail-open -- install jq and retry.\n' "$subject" >&2
  exit 2
}

# gaia_print_deny <reason>: print the PreToolUse deny decision for <reason>.
# jq can be on PATH and still fail to print it (no free process or descriptor),
# and a deny that prints nothing lets the call through. So on that failure the
# reason goes to stderr and the hook exits 2, the exit-code contract above.
# Returns 0 once the decision is printed; the caller exits 0 after it.
gaia_print_deny() {
  jq -n --arg reason "$1" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $reason
    }
  }' || {
    printf 'BLOCKED: %s\n' "${1#BLOCKED: }" >&2
    exit 2
  }
}
