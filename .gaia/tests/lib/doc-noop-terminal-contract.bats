#!/usr/bin/env bats
# Doc-conformance for the no-op guard's TERMINAL action, the step taken after a
# second consecutive no-op. Detection and the single hardened re-dispatch are
# stated per surface and are not this suite's subject; the ending is, because
# the ending is what drifted.
#
# The shape of the defect this guards: the terminal action is restated on
# several prose surfaces, and one of them states a DIFFERENT ending on purpose:
# the worthiness step halts rather than letting its caller grade its own code
# inline. An undeclared deliberate exception is worse than drift: the
# safe-looking reading of an unexplained difference is that the agreeing sites
# are right and the odd one is stale.
#
# The general ending lives in the always-loaded subagent dispatch rule and the
# owner page, so a surface that agrees with it does not restate it (the single
# source of truth rule). A surface states an ending only to depart from it, or
# to add a consequence specific to that surface; the roster below is those
# surfaces.
#
# So the assertions come in two halves. The roster half derives the set of
# surfaces stating a terminal action FROM THE TREE rather than restating it, so
# a further surface added with a third ending stops the suite instead of being
# silently uncovered, and a surface that drops the statement stops it too. The
# declaration half pins that the owner page states the general ending once and
# admits the worthiness step's exception rather than asserting uniformity, and
# that the worthiness step declares its own departure and names the owner.
#
# Derivation, and why by phrase. No machine-readable artifact enumerates these
# surfaces; the coupling is prose-to-prose. The marker is the terminal-statement
# phrasing itself (`second consecutive no-op`, and the shorter `second no-op`),
# which is what a surface has to write to state an ending at all. A short read
# is the hazard the bats-assertion rule names, so the roster test reconciles in
# BOTH directions and fails on an empty derivation rather than passing over one.
#
# Deliberately not members, each considered rather than missed:
#   - `.gaia/tests/`, `.gaia/local/`: this suite's own tree and untracked local
#     state, neither of which is a prose surface a reader consults.
#   - `CHANGELOG.md`: a historical record, exempt
#     from the present-tense prose rules generally, and a past ending recorded
#     there is not a claim about current behaviour.
#   - `.gaia/audit-residual-dismissals.jsonl`: the residue dismissal store. Each
#     record quotes the source line its finding cited, so a rule line quoted
#     there is data, not a surface anyone reads for instructions.
#
# Honest limit: this pins what the surfaces SAY, never what a caller does when
# an agent no-ops twice. There is no oracle for the second thing.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"

  # The owner of the general terminal action.
  OWNER_RELATIVE_PATH='wiki/concepts/Workflow Doctrine.md'
  OWNER="$ROOT/$OWNER_RELATIVE_PATH"
  # The one surface that departs from it, deliberately.
  WORTHINESS_RELATIVE_PATH='.claude/skills/gaia/references/worthiness-step.md'
  WORTHINESS="$ROOT/$WORTHINESS_RELATIVE_PATH"

  # Every surface expected to state a terminal action. The roster test
  # reconciles this against the tree in both directions.
  ROSTER=(
    '.claude/skills/gaia/references/worthiness-step.md'
    '.claude/rules/subagent-dispatch.md'
  )

  TERMINAL_REGEX='second( consecutive)? no-op'
}

# derive_surfaces
# Prints, one repo-relative path per line, every tracked file stating a
# terminal action. Sorted, deduped, exclusions applied.
# Exit 0 with the paths on stdout, 1 for a clean read that matched nothing, 2
# for a derivation that could not run. Piping straight into `sort` would take
# sort's status instead, which makes a repository git cannot read produce the
# same empty result as a marker phrase that moved, and those want opposite
# repairs. `git grep` exits 1 on no-match and above 1 on a real failure.
derive_surfaces() {
  local raw exit_status
  # `|| exit_status=$?`, never a bare assignment then a `$?` read: an assignment takes
  # its command substitution's status, so under the errexit bats runs each body
  # with, the bare form abandons the caller HERE and every arm below is dead.
  #
  # `-z` keeps git from C-quoting a surface whose path carries a non-ASCII
  # byte; the `tr` back to newlines is the boundary the newline-joined consumers
  # below cannot move. The pipeline runs under `set -o pipefail` inside the
  # substitution so the status captured is still git's own -- without it `$?`
  # would be tr's, which is always 0, and the exit_status>1 arm that separates "git could
  # not read this repository" from "the marker phrase moved" would go dead.
  exit_status=0
  # gaia-lint-ignore whole-tree-mark-guard: every test that reaches this search carries the per-test mark
  raw="$(set -o pipefail; git -C "$ROOT" grep -lEI -z -- "$TERMINAL_REGEX" -- \
    ':!.gaia/tests/*' ':!.gaia/local/*' \
    ':!CHANGELOG.md' ':!.gaia/audit-residual-dismissals.jsonl' | tr '\0' '\n')" || exit_status=$?
  if [ "$exit_status" -gt 1 ]; then
    return 2
  fi
  if [ -z "$raw" ]; then
    return 1
  fi
  printf '%s\n' "$raw" | LC_ALL=C sort -u
  return 0
}

# terminal_lines <file>
# Prints only the lines of <file> that state a terminal action.
terminal_lines() {
  grep -E -- "$TERMINAL_REGEX" "$1"
}

# terminal_segments <file>
# Prints the terminal SENTENCE from each such line: the marker phrase through
# the next sentence break. These surfaces write a whole paragraph on one line,
# and every line stating an ending also names dispositions, file paths, and
# breadcrumbs further along it, some of which carry the word `inline` on their
# own terms. A whole-line read is therefore satisfied by `inline` appearing
# anywhere on the paragraph, which greens a sentence whose ending was
# rewritten to something else entirely.
#
# Per OCCURRENCE rather than per line, for the same reason one step down: a
# paragraph stating the ending twice, a drifted first sentence beside a still
# correct second one, collapses to whichever one an anchored extraction keeps,
# and the other goes unread. Every marker in the tree today sits alone on its
# line, so nothing is currently lost either way; the loop is what keeps that a
# property of the tree rather than a precondition of this check.
terminal_segments() {
  # Through the environment, not `-v`. Three regex engines now read this one
  # pattern (`git grep -E`, `grep -E`, and awk), and only awk's `-v` performs
  # escape processing on the value, stripping a backslash before the regex ever
  # compiles: `-v re='a\.b'` matches `aXb`, where both greps match a literal
  # dot. ENVIRON does no such processing, so one definition keeps one meaning
  # across all three.
  # The assignment rides awk, not terminal_lines: a `VAR=v cmd | cmd2` prefix
  # reaches only the FIRST stage, so putting it on the left of the pipe hands
  # awk an empty pattern, which matches empty at every position and spins the
  # loop below forever. The empty-pattern guard is the backstop for that class.
  terminal_lines "$1" | TERMINAL_REGEX="$TERMINAL_REGEX" awk '
    BEGIN {
      regex = ENVIRON["TERMINAL_REGEX"]
      if (regex == "") {
        print "terminal_segments: TERMINAL_REGEX did not reach awk" > "/dev/stderr"
        exit 2
      }
    }
    {
      rest = $0
      while (match(rest, regex)) {
        start = RSTART
        match_length = RLENGTH
        segment = substr(rest, start)
        rest = substr(rest, start + match_length)
        # Cut at the first sentence break. A period with no space after it sits
        # inside a path or a section number, not at the end of a sentence.
        if (match(segment, /\. /)) segment = substr(segment, 1, RSTART - 1)
        print segment
      }
    }'
}

# --- The roster: who states an ending at all --------------------------------

# bats test_tags=whole-tree
@test "the set of surfaces stating a terminal action is the roster, in both directions" {
  local derived expected exit_status
  # `|| exit_status=$?` rather than a bare assignment followed by a `$?` read. bats runs
  # each body under errexit, and an assignment takes its command substitution's
  # status, so the bare form abandons the test ON the assignment line and every
  # branch below it, this diagnostic included, becomes unreachable.
  exit_status=0
  derived="$(derive_surfaces)" || exit_status=$?
  [ "$exit_status" -eq 2 ] && {
    echo "the derivation could not run; git could not read this tree" >&2
    return 1
  }
  [ "$exit_status" -eq 1 ] && {
    echo "derivation found no surface stating a terminal action; the marker phrasing moved" >&2
    return 1
  }
  expected="$(printf '%s\n' "${ROSTER[@]}" | LC_ALL=C sort -u)"
  [ "$derived" = "$expected" ] || {
    echo "roster and tree disagree; a surface was added, removed, or renamed:" >&2
    diff <(printf '%s\n' "$expected") <(printf '%s\n' "$derived") >&2 || true
    return 1
  }
}

# --- The declaration: one owner, admitted exceptions ------------------------

@test "the owner page states the general terminal action and claims ownership of it" {
  grep -qF -- '### The terminal action' "$OWNER"
  grep -qF -- 'this section owns the general rule' "$OWNER"
  grep -qFi -- 'inline fallback wherever the caller may legitimately do the work itself' "$OWNER"
}

@test "the owner page admits the worthiness step's exception and states its reason" {
  grep -qF -- "$WORTHINESS_RELATIVE_PATH" "$OWNER"
  # The reason, not merely the fact. Without it a reader cannot tell a
  # deliberate exception from an unmaintained one, which is the whole defect.
  grep -qF -- 'an absent verdict is not a keep' "$OWNER"
}

@test "the owner page no longer asserts a uniform ending across every surface" {
  grep -qF -- 'the same one-retry-then-inline-fallback shape' "$OWNER" && {
    echo "${OWNER_RELATIVE_PATH} asserts uniformity it does not have; the worthiness step does not take that ending" >&2
    return 1
  }
  return 0
}

@test "the worthiness step declares its departure as deliberate and names the owner" {
  grep -qF -- 'This departs from the general inline ending' "$WORTHINESS"
  grep -qF -- "\`${OWNER_RELATIVE_PATH}\`" "$WORTHINESS"
  grep -qF -- 'an absent verdict is not a keep' "$WORTHINESS"
}
