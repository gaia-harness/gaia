#!/usr/bin/env bats
# Flow test: /gaia-next's backlog job moves past an issue /gaia-debt would
# refuse or has handed back unfixed, so the next run does not pick it again. The picker
# cannot judge whether an issue is security-class, so the command does and hands
# the numbers to the backlog pass.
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

@test "/gaia-next: the backlog job judges the picked issue's body and labels by the security screen unless the repository is confirmed private, withholds it and picks again" {
  local bullet
  bullet=$(backlog_bullet)
  [ -n "$bullet" ]
  [[ "$bullet" == *'gh repo view --json visibility'* ]]
  [[ "$bullet" == *'failed or unknown'*'not private'* ]]
  [[ "$bullet" == *"issue's body and labels"*'## Fix-time security screen'* ]]
  [[ "$bullet" == *'`--withheld` command in `debt.md` (`### Offer-time reads`)'* ]]
  [[ "$bullet" == *'run the `debt` command above again, and judge the new pick the same way'* ]]
  [[ "$bullet" == *'only how many `gaia-next:` lines there are: a skipped issue was never screened'* ]]
}

@test "/gaia-next: the pick-again loop ends on none and reports only the count held back" {
  local bullet
  bullet=$(backlog_bullet)
  [ -n "$bullet" ]
  [[ "$bullet" == *'until one passes or the job is `none`'*'left-out line of `debt.md` (`### Offer-time reads`) with the count'* ]]
  [[ "$bullet" == *'On `none` after anything was withheld or handed back, say that no work remains that this run may take'* ]]
  [[ "$bullet" == *'no number, title, path or body'* ]]
}

@test "/gaia-next: the backlog job skips handed-back issues, on the report it writes again too" {
  local bullet
  bullet=$(backlog_bullet)
  [ -n "$bullet" ]
  [[ "$bullet" == *'debt-backlog.sh --backlog <backlog file> --skip-handed-back'* ]]
  [[ "$bullet" == *'`--withheld` command'*'keeping `--skip-handed-back`'* ]]
}

@test "/gaia-debt: the staleness screen records a hand-back after releasing the claim" {
  local screen
  screen=$(awk '/^## Fix-time staleness screen/{f=1;next} f&&/^## /{exit} f' "$REPO_ROOT/.claude/skills/gaia/references/debt.md")
  [ -n "$screen" ]
  [[ "$screen" == *'release its claim, record the hand-back'*'end the run'*'debt-backlog.sh --record-handback <n> --backlog "<offer directory>/backlog.json"'* ]]
}

@test "/gaia-debt: a member the harness re-triage hands back is recorded like a mismatch" {
  local retriage
  retriage=$(grep -F 're-triage the member' "$REPO_ROOT/.claude/skills/gaia/references/debt.md")
  [ -n "$retriage" ]
  [[ "$retriage" == *'hand it back by the steps for a mismatch above'* ]]
}

@test "/gaia-debt: the ordering command emits each issue's updated time, which the records are checked against" {
  local query
  query=$(awk "/--jq '/{f=1} f{print} f&&/^  '\$/{exit}" "$REPO_ROOT/.claude/skills/gaia/references/debt.md")
  [ -n "$query" ]
  grep -qF -- 'number,title,labels,createdAt,updatedAt,body' "$REPO_ROOT/.claude/skills/gaia/references/debt.md"
  [[ "$query" == *'updatedAt'* ]]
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
