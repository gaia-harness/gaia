#!/usr/bin/env bats
# Flow test: /gaia-next's backlog job moves past a security-class issue
# /gaia-debt would refuse, so the next run does not pick it again. The picker
# cannot read issue content, so the command makes that read and hands the
# numbers to the backlog pass.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/gaia-next-backlog-security.bats < /dev/null

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  COMMAND_FILE="$REPO_ROOT/.claude/skills/gaia-next/SKILL.md"
}

# The `backlog` bullet of step 2, through the line before the next job bullet.
backlog_bullet() {
  awk '
    found && /^- \*\*/ { exit }
    /^- \*\*`backlog`\*\*/ { found = 1 }
    found { print }
  ' "$COMMAND_FILE"
}

@test "/gaia-next: the backlog job reads the picked issue by the security screen unless the repository is confirmed private, withholds it and picks again" {
  local bullet
  bullet=$(backlog_bullet)
  [ -n "$bullet" ]
  [[ "$bullet" == *'gh repo view --json visibility'* ]]
  [[ "$bullet" == *'failed or unknown'*'not private'* ]]
  [[ "$bullet" == *'## Fix-time security screen'* ]]
  [[ "$bullet" == *'--withheld "<withheld numbers>"'* ]]
  [[ "$bullet" == *'run `gaia-next.sh debt` with it, and judge the new pick the same way'* ]]
}

@test "/gaia-next: the pick-again loop ends on none and reports only the count held back" {
  local bullet
  bullet=$(backlog_bullet)
  [ -n "$bullet" ]
  [[ "$bullet" == *'ends at an issue to fix or at `none`'*'left-out line of `debt.md` (`### Offer-time reads`) with the count'* ]]
  [[ "$bullet" == *'no number, title, path or body'* ]]
}

# The script half: what the command's loop relies on.
@test "gaia-next.sh debt: a withheld top candidate is passed over, and a fully withheld backlog answers none" {
  local backlog report
  backlog="$BATS_TEST_TMPDIR/backlog.json"
  report="$BATS_TEST_TMPDIR/report.json"
  printf '%s\n' '[{"number":1,"labels":[],"key":null,"body":""},{"number":2,"labels":[],"key":null,"body":""}]' >"$backlog"

  bash "$REPO_ROOT/.gaia/scripts/debt-backlog.sh" --backlog "$backlog" --withheld "1" >"$report"
  run --separate-stderr bash "$REPO_ROOT/.gaia/scripts/gaia-next.sh" debt --backlog "$backlog" --report "$report" --root "$REPO_ROOT"
  [ "$status" -eq 0 ]
  [ "$(printf '%s' "$output" | jq -c '[.job, .issue]')" = '["debt",2]' ]

  bash "$REPO_ROOT/.gaia/scripts/debt-backlog.sh" --backlog "$backlog" --withheld "1,2" >"$report"
  run --separate-stderr bash "$REPO_ROOT/.gaia/scripts/gaia-next.sh" debt --backlog "$backlog" --report "$report" --root "$REPO_ROOT"
  [ "$status" -eq 0 ]
  [ "$(printf '%s' "$output" | jq -r '.job')" = none ]
}
