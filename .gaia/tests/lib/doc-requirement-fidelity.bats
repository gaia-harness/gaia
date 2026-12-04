#!/usr/bin/env bats
#
# Doc-conformance suite for the clauses that keep an audit fix faithful to its
# requirement sources: a `wiki/decisions/` page, or a rule the code or docs
# state, and the choices the branch states on purpose.
#
# Without them the audit fixer facing a failing test may rewrite the test to
# match the code, so a label, role or message a requirement states ships
# changed. And once the fixer disputes a guard for lack of a requirement, the
# main thread may put its own question recommending that guard and add it
# outside the fix round, so the fixer's requirement rule never applies. A model
# executes these passages, so an edit that drops one clause would ship
# silently. This suite pins each clause.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  ROUND_REL="wiki/concepts/Audit Round Procedure.md"
  MERGE_REL="wiki/concepts/PR Merge Workflow.md"
}

# ---------- helpers ----------

# range_of <file> <start> <end>: the lines from the first start match up to,
# not including, the first end match after it.
range_of() {
  awk -v start="$2" -v stop="$3" '
    !inside && index($0, start) { inside = 1; print; next }
    inside && index($0, stop) { exit }
    inside { print }' "$1"
}

# joined <text>: the text on one line, so a wrapped sentence matches whole.
joined() {
  printf '%s\n' "$1" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | tr '\n' ' '
}

# in_order <text> <anchor>...: every anchor appears, each after the one before.
in_order() {
  local rest="$1" anchor after
  shift
  for anchor in "$@"; do
    after="${rest#*"$anchor"}"
    if [ "$after" = "$rest" ]; then
      printf 'anchor missing or out of order: %s\n' "$anchor" >&2
      return 1
    fi
    rest="$after"
  done
}

need_text() {
  [ -n "$2" ] || { printf 'region not found: %s\n' "$1" >&2; return 1; }
}

green() {
  run "$1" "$REPO_ROOT"
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
}

# ---------- checks ----------

check_audit_fixer_keeps_requirements() {
  local region
  region="$(joined "$(range_of "$1/$ROUND_REL" '**Fixer dispatch.**' '**Classify the fixer from its file**')")"
  need_text 'audit fixer dispatch prompt' "$region" || return 1
  in_order "$region" \
    'A repair never moves a label, role, message or URL away from what such a requirement states, nor changes a test'"'"'s assertion of one to match the code;' \
    'repair the code to the stated value instead;' \
    'only when the code cannot be brought to it, return the entry disputed with a reason that starts `conflicts with requirement:` and quotes the requirement line.' || return 1
}

# A guard the fixer disputed reaches the human only through the checkpoint,
# and only the fix round edits a file a finding names.
check_disputes_stay_with_the_fixer() {
  local disputes veto hands_off
  disputes="$(joined "$(range_of "$1/$MERGE_REL" '**Disputed fix entries.**' '**The merge report.**')")"
  need_text 'disputed fix entries paragraph' "$disputes" || return 1
  in_order "$disputes" \
    'goes to the human only through the branch checkpoint ([[#The branch checkpoint]]) or a question a `stop_reason` row asks; the main thread asks no question of its own about it.' \
    'recommends adding it only when it quotes the line that requires it, from a `wiki/decisions/` page, or the code or docs.' || return 1
  veto="$(joined "$(range_of "$1/$MERGE_REL" '**The waiver table and the veto.**' 'After a veto, rewrite')")"
  need_text 'veto paragraph' "$veto" || return 1
  in_order "$veto" \
    'Only the loop'"'"'s fixer or a human writes that fix:' \
    'the main thread may commit the fixer'"'"'s own uncommitted edits on a human'"'"'s answer at a `needs-human` stop,' \
    'but never writes a new edit to satisfy a veto, by hand or through an agent outside the fix round.' || return 1
  hands_off="$(grep -F -- '- **During the loop the main thread never hand-edits a file a finding names.**' "$1/$ROUND_REL")"
  need_text 'hands-off bullet' "$hands_off" || return 1
  in_order "$hands_off" 'Nor does the unit, and neither dispatches any agent to edit one but the round'"'"'s fixer and the worthiness step'"'"'s fixer, which edits only the tests that step routes to it' || return 1
  in_order "$(joined "$(cat "$1/$ROUND_REL")")" \
    'or states the rule where the fixer can cite it: in a `wiki/decisions/` page, or in the code or docs,' \
    'What a question about such an entry may recommend: [[PR Merge Workflow#Dispatch the audit loop unit]].' || return 1
}

# Unless the entry's direction asks for it, the fixer never reverts a choice
# the branch states on purpose: the entry goes to the human disputed. The
# member still keeps a handed finding whose fix would reverse one, because the statement is usually written by the agent
# whose work is under review, so it is no drop evidence.
check_stated_choice_goes_to_the_human() {
  local region keep_rule
  region="$(joined "$(range_of "$1/$ROUND_REL" '**Fixer dispatch.**' '**Classify the fixer from its file**')")"
  need_text 'audit fixer dispatch prompt' "$region" || return 1
  in_order "$region" \
    'Unless the entry'"'"'s direction asks for it, a repair never undoes a choice the branch says it made on purpose,' \
    'in the pull request'"'"'s body (gh pr view --json body), a commit message on the branch, or a comment beside the changed line:' \
    'return that entry disputed with a reason that starts `conflicts with requirement:` and quotes the statement and names its source.' || return 1
  in_order "$region" \
    'Before returning any entry `conflicts with requirement:`, look for a repair that satisfies the finding and the requirement both, reading what the code already does' \
    'and make it; dispute only when no such repair exists, and say in the reason why none does.' \
    'When the requirement is a line of a tracked file, that result also carries `"requirement": {"path": "<repo-relative>", "line": <1-based>, "quote": "<text copied verbatim from that line>"}`;' \
    'a requirement from the pull request'"'"'s body or a commit message carries none.' || return 1
  keep_rule="$(grep -F -- '- **Keep wins over the proof gate.**' "$1/.claude/hooks/lib/audit-member-protocol.md")"
  need_text 'member keep rule' "$keep_rule" || return 1
  in_order "$keep_rule" 'You drop a handed finding only on cited concrete evidence: a guard at `file:line` that prevents the input or state, a test that already asserts the correct behavior, or a demonstration that the failure path is unreachable.' || return 1
  grep -qiE -- 'pull request|commit message|on purpose|states' <<<"$keep_rule" && { printf 'the keep rule names a stated choice as drop evidence: %s\n' "$keep_rule" >&2; return 1; }
  in_order "$(joined "$(cat "$1/$ROUND_REL")")" \
    'is disposed `accept-residual`, never `fix`, unless it is Critical or security-class or an unsatisfied veto names it.' || return 1
}

# ---------- tests ----------

@test "a fix reverting a choice the branch states goes to the human, and the member still keeps the finding" {
  green check_stated_choice_goes_to_the_human
}

@test "the audit fixer disputes a repair that changes stated wording or its test" {
  green check_audit_fixer_keeps_requirements
}

@test "a disputed guard reaches the human only through the checkpoint and only the fix round edits" {
  green check_disputes_stay_with_the_fixer
}
