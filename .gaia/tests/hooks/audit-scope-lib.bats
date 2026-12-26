#!/usr/bin/env bats
# Structural tests for the shared path classifier
# (.claude/hooks/lib/audit-scope.sh over .gaia/audit/path-classes.json): one
# definition, every consumer sourcing it once, the retired predicates gone, and
# an absent module denying the merge. The labels, the init, the derived wiki
# scope and the merge gate's golden table each have an audit-scope-*.bats suite.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  . "$BATS_TEST_DIRNAME/helpers/audit-scope-fixture.sh"
  audit_scope_fixture_setup
}

# Count real invocations of a symbol in a file. A presence probe -- `type X` or
# `command -v X`, the shape a consumer uses to decide whether a guarded load
# actually defined the symbol -- names it without calling it, so it is excluded.
# The count assertions below are about invocations, and a bare grep for the name
# reads a degrade guard as a second call.
#
# The probe is stripped from the line rather than dropping the line, and counted
# per occurrence rather than per line, so `type X >/dev/null && X "$arg"` still
# counts the call it carries. Dropping the whole line reads that one-liner as
# zero invocations, which greens the "calls it once" assertion over a consumer
# that calls it twice.
#
# Counting occurrences is what makes the two other filters load-bearing, and
# per-line counting hid the need for both: comments go first, because a header
# naming the symbol twice in prose now contributes two, and the match is
# bounded by a non-identifier at BOTH ends, because `audit_scope_init` is a
# prefix of any longer name someone adds later, and because a terminator that
# demands whitespace declines every other one a real second call can carry --
# `audit_scope_init;`, a bare call at end of line -- which greens the
# calls-it-once pin over exactly the drift it exists to catch.
#
# Counted by splitting on the boundaries rather than by matching across them:
# `grep -o` CONSUMES the boundary character it matched and resumes after it, so
# two occurrences separated by exactly one non-identifier character -- the
# `audit_scope_init;audit_scope_init` spelling -- leave the second with no
# boundary left and it goes uncounted, which is the same green-over-drift the
# widened terminator was meant to end.
count_invocations() {
  sed -e 's/[[:space:]]#.*$//' -e 's/^[[:space:]]*#.*$//' "$1" \
    | sed -E "s/(^|[[:space:]])(type|command -v)[[:space:]]+$2([[:space:]]|\$)/\1 /g" \
    | awk -v sym="$2" '
        { gsub(/[^A-Za-z0-9_]/, " ")
          n = split($0, w, " ")
          for (i = 1; i <= n; i++) if (w[i] == sym) c++ }
        END { print c + 0 }
      '
}

# ---------------------------------------------------------------------------
# Part 1: exactly one definition. The out-of-scope folders live in
# path-classes.json, and no tracked shell file carries them as the case arms
# the classifier used before the file existed.
# ---------------------------------------------------------------------------

# bats test_tags=whole-tree
@test "exactly one definition: the out-of-scope classes live in path-classes.json and in no shell case arm" {
  local out_of_scope
  out_of_scope="$(jq -r '.outOfScope[]' "$CLASSES")"
  grep -qxF 'wiki/**' <<<"$out_of_scope" || return 1
  grep -qxF '.claude/**' <<<"$out_of_scope" || return 1
  matches="$(git -C "$REPO_ROOT" grep -lF -- 'wiki/*|.claude/*|.gaia/*' -- '*.sh' || true)"
  [ -z "$matches" ] || { printf 'a shell copy of the out-of-scope arms: %s\n' "$matches" >&2; return 1; }
  true
}

# ---------------------------------------------------------------------------
# Part 2: every consumer sources the module and calls audit_scope_init a fixed
# number of times per run, never once per path.
# ---------------------------------------------------------------------------

@test "surfaces exist: the classifier, its classes, the machinery list, and every consumer" {
  [ -f "$SCOPE_LIBRARY" ]
  [ -f "$CLASSES" ]
  [ -f "$MACHINERY_LIBRARY" ]
  [ -f "$RESOLVER" ]
  [ -f "$HOOK" ]
}

@test "resolve-audit-members.sh sources audit-scope.sh and calls audit_scope_init once, and again only to read a failure's message" {
  grep -qF -- "audit-scope.sh" "$RESOLVER" || return 1
  count="$(count_invocations "$RESOLVER" audit_scope_init)"
  [ "$count" -eq 2 ]
}

# last_definition <file>: the name of the last function the file defines at top
# level, in either spelling bash accepts (`name()` and `function name`, the
# `()` optional after the keyword) and with the opening brace on the definition
# line or on the line below it. Reading only the canonical `name() {` would
# leave the pin below green when a function is appended as `function name {` or
# with extra spacing, which is the drift it exists to catch: `tail -1` would
# still return the previously-last definition.
#
# The boundary, stated rather than implied, because the pin is only as honest
# as this matcher: a definition that does not start at column 1 is out of
# reach. Both modules define at top level and neither has a reason not to, so
# an indented definition would be a larger change than the append this pin
# watches for; reaching it needs a parser rather than a line matcher, and a
# line matcher that claimed it would be the same over-claim this helper was
# repaired for.
last_definition() {
  sed -E -n \
    -e 's/^function[[:space:]]+([A-Za-z0-9_]+)[[:space:]]*(\(\)[[:space:]]*)?\{.*$/\1/p' \
    -e 's/^([A-Za-z0-9_]+)[[:space:]]*\([[:space:]]*\)[[:space:]]*\{.*$/\1/p' \
    -e 's/^function[[:space:]]+([A-Za-z0-9_]+)[[:space:]]*(\(\)[[:space:]]*)?$/\1/p' \
    -e 's/^([A-Za-z0-9_]+)[[:space:]]*\([[:space:]]*\)[[:space:]]*$/\1/p' \
    "$1" | tail -1
}

# The resolver argues that probing each module's LAST definition needs no
# reasoning about which internal call goes how deep: a truncated copy parses as
# far as the truncation and defines everything ahead of it, so an early-export
# probe answers yes for a copy missing what the call it gates will reach. That
# argument is a property of two other files, and appending a function to either
# silently demotes the probe to the early-export kind the argument rules out.
@test "each module probe in resolve-audit-members.sh names its module's last definition" {
  probed_scope="$(grep -oE '^type [A-Za-z0-9_]+' "$RESOLVER" | awk 'NR==1 {print $2}')"
  probed_prov="$(grep -oE '^type [A-Za-z0-9_]+' "$RESOLVER" | awk 'NR==2 {print $2}')"
  [ -n "$probed_scope" ]
  [ -n "$probed_prov" ]

  last_scope="$(last_definition "$SCOPE_LIBRARY")"
  last_prov="$(last_definition "$PROVENANCE_LIBRARY")"
  [ -n "$last_scope" ]
  [ -n "$last_prov" ]

  [ "$probed_scope" = "$last_scope" ]
  [ "$probed_prov" = "$last_prov" ]
}

@test "pr-merge-audit-check.sh sources audit-scope.sh and calls audit_scope_init for the acting tree's classes, again only to read a failure's message, and for the merge base's" {
  grep -qF -- "audit-scope.sh" "$HOOK_TEXT" || return 1
  count="$(count_invocations "$HOOK_TEXT" audit_scope_init)"
  [ "$count" -eq 3 ]
}

@test "no consumer calls the classifier once per path (no per-path source or init inside a changed-path loop)" {
  # A per-path fork would show the source/init call INSIDE the "while IFS= read"
  # dispatch loop bodies; those loops call only the batch predicate
  # (audit_labels_for_paths) or the single-path predicate directly, never
  # re-source or re-init. The call counts above bound each consumer's inits;
  # this test proves the dispatch loop itself never calls it.
  for consumer_file in "$RESOLVER" "$HOOK_TEXT"; do
    dispatch_loop="$(awk '/while IFS= read -r path; do/,/^done/' "$consumer_file")"
    [ -z "$dispatch_loop" ] && continue
    grep -qF "audit_scope_init" <<<"$dispatch_loop" && return 1
  done
  true
}

# The retired roster predicates are gone.

# bats test_tags=whole-tree
@test "the roster predicates are gone from the library and every shell consumer" {
  local retired
  for retired in audit_owner_for_path audit_owners_for_paths audit_out_of_scope_allowlisted \
    audit_roster_light_config audit_roster_member_names audit_roster_release_skip_members \
    _audit_scope_parse_auditors _audit_scope_parse_unowned; do
    matches="$(git -C "$REPO_ROOT" grep -lw -- "$retired" -- '*.sh' '*.bats' ':!.gaia/tests/hooks/audit-scope-lib.bats' || true)"
    [ -z "$matches" ] || { printf '%s still named in: %s\n' "$retired" "$matches" >&2; return 1; }
  done
  true
}

# ---------------------------------------------------------------------------
# Part 3: absent module -> DENY. A COPY of the hook in a sandbox
# `.claude/hooks/` with no `lib/` at all must deny, never allow. Never `mv`
# the real module aside: a bats run must not mutate the working tree, and a
# copied hook exercises the same BASH_SOURCE-relative miss.
# ---------------------------------------------------------------------------

@test "absent classifier module: a copied hook with no lib/ directory denies, never allows" {
  SANDBOX=$(mktemp -d -t audit-scope-absent-XXXXXX)
  mkdir -p "$SANDBOX/.claude/hooks"
  cp "$HOOK" "${HOOK%.sh}"-*.sh "$SANDBOX/.claude/hooks/"
  chmod +x "$SANDBOX/.claude/hooks/pr-merge-audit-check.sh"

  # Seed the libraries the gate reaches BEFORE its classifier load, and no
  # others, so it arms normally and reaches ITS OWN classifier-absent deny
  # below rather than an earlier one. Only jq-availability.sh, hook-payload.sh
  # and verb-arming.sh can send it to a different arm: the first refuses
  # fail-loud with its own text, ahead of even the arming library, the second
  # (the payload reader, loaded right after the first) refuses the same way
  # naming itself, and the third denies every Bash tool call with its own. The rest keep the gate on
  # its ordinary path rather than change which arm it lands on, so a miss
  # there is invisible to the assertions below: repo-scope.sh is one of the
  # libraries the classifier deny itself names, so its own miss reads verbatim
  # as the text grepped for, and an absent verb-arming-walk.sh only degrades
  # the arming decision to its raw match.
  mkdir -p "$SANDBOX/.claude/hooks/lib"
  cp "$REPO_ROOT/.claude/hooks/lib/jq-availability.sh" "$SANDBOX/.claude/hooks/lib/jq-availability.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/hook-payload.sh" "$SANDBOX/.claude/hooks/lib/hook-payload.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming.sh" "$SANDBOX/.claude/hooks/lib/verb-arming.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-walk.sh" "$SANDBOX/.claude/hooks/lib/verb-arming-walk.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-view.sh" "$SANDBOX/.claude/hooks/lib/verb-arming-view.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-live-helpers.sh" "$SANDBOX/.claude/hooks/lib/verb-arming-live-helpers.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-live-view.sh" "$SANDBOX/.claude/hooks/lib/verb-arming-live-view.sh"
  cp "$REPO_ROOT"/.claude/hooks/lib/repo-scope*.sh "$REPO_ROOT/.claude/hooks/lib/safe-read.sh" "$SANDBOX/.claude/hooks/lib/"
  # The unattended-merge sibling denies without the autonomy library, ahead of
  # the classifier, so the sandbox carries it.
  mkdir -p "$SANDBOX/.gaia/scripts"
  cp "$REPO_ROOT/.gaia/scripts/autonomy-lib.sh" "$REPO_ROOT/.gaia/scripts/main-root-lib.sh" "$SANDBOX/.gaia/scripts/"

  json=$(jq -n '{tool_name: "Bash", tool_input: {command: "gh pr merge 1 --squash"}}')
  invoke_hook_in "$SANDBOX" "$json" "$SANDBOX/.claude/hooks/pr-merge-audit-check.sh"
  rm -rf "$SANDBOX"

  [ "$status" -eq 0 ]
  grep -qF -- '"permissionDecision": "deny"' <<<"$output" || return 1
  # The classifier-specific deny text, not the arming library's: proves the
  # gate reached the classifier check rather than denying earlier for an
  # unrelated reason.
  grep -qF -- 'cannot load .claude/hooks/lib/audit-scope.sh' <<<"$output" || return 1
}
