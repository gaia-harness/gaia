#!/usr/bin/env bats
#
# Doc-conformance suite for the budget batch in /gaia-debt's playbook
# (.claude/skills/gaia/references/debt.md and debt/recommend.md): the
# fail-closed arms of the offer's security read, the degrade-to-plain-offer
# arms, and the revert and claim release of a dropped member.
#
# Each row names one clause and is scoped to the section that owns it.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  REFS="$REPO_ROOT/.claude/skills/gaia/references"
  OFFER_HEADING='## Recommend and present'
}

# extract_section <file> <heading-line-prefix>: the first matching section's
# body, heading included, up to the next heading of the same or shallower
# level. Prints nothing when no heading matches.
extract_section() {
  awk -v want="$2" '
    !found && index($0, want) == 1 {
      found = 1
      match($0, /^#+/)
      level = RLENGTH
      print
      next
    }
    found && /^#+ / {
      match($0, /^#+/)
      if (RLENGTH <= level) exit
    }
    found { print }
  ' "$1"
}

# section_has <file> <heading> <marker> <needle>: the section is
# non-empty and, among its lines containing the marker (all lines when the
# marker is empty), one contains the needle.
section_has() {
  local section lines
  section="$(extract_section "$REFS/$1" "$2")"
  [ -n "$section" ] || return 1
  if [ -n "$3" ]; then
    lines="$(grep -F -- "$3" <<<"$section")" || return 1
  else
    lines="$section"
  fi
  grep -qF -- "$4" <<<"$lines"
}

# check_row <case name> <file> <heading> <marker> <needle>: runs the check and
# names the case that failed.
check_row() {
  local case_name="$1"
  shift
  section_has "$@" || {
    printf 'failed case: %s\n' "$case_name" >&2
    return 1
  }
}

@test "the budget batch's security read fails closed and every member passes the fix-time security screen" {
  check_row "an empty list without classifying is the confirmed-PRIVATE arm only" debt/recommend.md "$OFFER_HEADING" 'Confirmed PRIVATE' 'pass an empty list, with no classification'
  check_row "a completed classification that finds nothing passes an empty list and the option still shows" debt/recommend.md "$OFFER_HEADING" 'classification complete on every candidate' 'The list may be empty, and the budget option still shows'
  check_row "PUBLIC counts as non-PRIVATE" debt/recommend.md "$OFFER_HEADING" 'count as non-PRIVATE' 'PUBLIC'
  check_row "INTERNAL counts as non-PRIVATE" debt/recommend.md "$OFFER_HEADING" 'count as non-PRIVATE' 'INTERNAL'
  check_row "a failed visibility read counts as non-PRIVATE" debt/recommend.md "$OFFER_HEADING" 'count as non-PRIVATE' 'a failed visibility read'
  check_row "a failed or absent classification withholds the option and makes no call" debt/recommend.md "$OFFER_HEADING" 'classification failed or absent' 'make no offer-mode call and show no budget option'
  check_row "every budget batch member passes the fix-time security screen" debt.md '## Fix-time security screen' 'The three screens run' 'over every member'
}

@test "the guard allows the staleness probe command in a fallback offer directory" {
  local section command offer_directory payload output
  section="$(extract_section "$REFS/debt.md" '### Staleness probe')"
  command="$(grep -F -- 'debt-path-probe.sh <' <<<"$section")"
  [ -n "$command" ]
  offer_directory="$BATS_TEST_TMPDIR/gaia-debt.Ab12Cd"
  mkdir -p "$offer_directory"
  command="${command//<offer directory>/$offer_directory}"
  payload="$(jq -n --arg command "$command" '{tool_name: "Bash", tool_input: {command: $command}}')"
  output="$(TMPDIR="$BATS_TEST_TMPDIR" bash "$REPO_ROOT/.claude/hooks/block-rm-rf.sh" <<<"$payload")"
  [ -z "$output" ]
}

@test "a failed probe or run degrades to the plain offer" {
  check_row "a failed probe runs offer mode without the probe report" debt/recommend.md "$OFFER_HEADING" 'A failed probe' 'run offer mode without `--probe-report`'
  check_row "a failed probe is covered by the fix-time staleness screen" debt/recommend.md "$OFFER_HEADING" 'A failed probe' 'the fix-time staleness screen re-checks the selected part'
  check_row "a failed run costs one reported line" debt/recommend.md "$OFFER_HEADING" 'A failed run' 'report one line saying the budget option could not be computed'
  check_row "a failed run presents the offer without the option" debt/recommend.md "$OFFER_HEADING" 'A failed run' 'present the offer without it'
  check_row "a failed run does not stop the run" debt/recommend.md "$OFFER_HEADING" 'A failed run' 'The run does not stop'
}

@test "a dropped budget batch member is reverted and the claim released" {
  local heading='### Dropping a member after its commits are written'
  check_row "a revert comes first on a budget batch" debt.md "$heading" '1. On a budget batch' 'revert the commit that holds the member'
  check_row "a revert uses a Conventional Commits revert subject naming what was dropped" debt.md "$heading" '1. On a budget batch' '`revert: <what was dropped>`'
  check_row "issues sharing the reverted commit are dropped with it" debt.md "$heading" '1. On a budget batch' 'Every other issue in that commit is dropped with it'
  check_row "the claim is released" debt.md "$heading" '2. ' 'Release its claim'
  check_row "a member found security-class after its commit is rewritten out with a count-only report" debt.md "$heading" 'turns out to be security-class' 'Rewrite the branch without that commit, force-push, and tell the user only the count'
  check_row "every member dropped closes the pull request unmerged and ends the run" debt.md "$heading" 'When no member is left' 'close the pull request unmerged if one is open, and end the run'
  check_row "every ended run goes through the cost record" debt.md '# /gaia-debt' '**To end the run**' '`## Cost record (run end)`'
}
