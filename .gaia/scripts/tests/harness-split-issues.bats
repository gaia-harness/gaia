#!/usr/bin/env bats
#
# Suite for .gaia/scripts/harness-split-issues.sh: each file the line-limit
# rules name goes to the filer once, a new issue takes the highest open x.y.z
# milestone, a new or matched issue gets its line-count line set, and any other
# filer outcome fails the run. The script runs from a copy beside a stub
# file-tech-debt.sh, against a stub fitness CLI and a stub gh, in a temporary
# repository.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/harness-split-issues.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REAL_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  STUB="$BATS_TEST_TMPDIR/stub"
  SCRIPTS="$BATS_TEST_TMPDIR/scripts"
  WORK_REPO="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$STUB" "$SCRIPTS" "$WORK_REPO/.gaia/hooks" "$BATS_TEST_TMPDIR/bin"
  cp "$REAL_ROOT/.gaia/scripts/harness-split-issues.sh" "$SCRIPTS/"
  export STUB_DIR="$STUB"
  export GAIA_CLI="$BATS_TEST_TMPDIR/bin/gaia"

  # The filer: logs each finding's path, answers from $STUB/answer-<basename>.
  cat >"$SCRIPTS/file-tech-debt.sh" <<'FILER'
#!/usr/bin/env bash
finding="$3"
path="$(jq -r .path "$finding")"
jq -c '{member, finding_class, path, line, severity, security, grade, footprint, audience}' "$finding" >>"$STUB_DIR/filer-log"
cat "$STUB_DIR/answer-$(basename "$path")"
FILER

  cat >"$GAIA_CLI" <<'CLI'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_DIR/cli-log"
cat "$STUB_DIR/report.json"
exit 1
CLI

  cat >"$BATS_TEST_TMPDIR/bin/gh" <<'GH'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_DIR/gh-log"
case "$*" in
  "api repos/owner/name/milestones"*) printf '2.4.0\n2.10.0\n2.9.1\nBacklog\n' ;;
  "issue view "*) cat "$STUB_DIR/body-$3" ;;
  "issue edit "*"--body-file "*)
    previous=""
    for argument in "$@"; do
      [ "$previous" = --body-file ] && cp "$argument" "$STUB_DIR/edited-$3"
      previous="$argument"
    done
    ;;
esac
exit 0
GH
  chmod +x "$GAIA_CLI" "$BATS_TEST_TMPDIR/bin/gh"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH"

  git -C "$WORK_REPO" init -q
  awk 'BEGIN { for (line = 1; line <= 420; line++) print "echo " line }' >"$WORK_REPO/.gaia/hooks/grown.sh"
  awk 'BEGIN { for (line = 1; line <= 600; line++) print "echo " line }' >"$WORK_REPO/.gaia/hooks/doubled.sh"
  git -C "$WORK_REPO" add -A
  git -C "$WORK_REPO" -c user.name=t -c user.email=t@example.com commit -qm fixture
  cd "$WORK_REPO" || return 1
}

write_report() {
  jq -n '{findings: [
    {rule_id: "authoring.harness.max-lines", file: ".gaia/hooks/grown.sh", line: 1, severity: "warning"},
    {rule_id: "authoring.harness.growth", file: ".gaia/hooks/doubled.sh", line: 1, severity: "error"},
    {rule_id: "frontmatter.missing", file: ".claude/rules/x.md", line: 1, severity: "error"}
  ]}' >"$STUB/report.json"
}

@test "a new crossing is filed with the highest open milestone and a matched one has its line count replaced" {
  write_report
  printf 'filed 41\n' >"$STUB/answer-grown.sh"
  printf 'matched 7\n' >"$STUB/answer-doubled.sh"
  printf 'Body text.\n' >"$STUB/body-41"
  printf 'Intro.\n**Line count:** `.gaia/hooks/doubled.sh` is 500 lines at abc1234.\nTail.\n' >"$STUB/body-7"

  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf 'matched 7 .gaia/hooks/doubled.sh\nfiled 41 .gaia/hooks/grown.sh')" ]

  # One filing per line-limit file, none for another rule, on the dedup key.
  [ "$(wc -l <"$STUB/filer-log")" -eq 2 ]
  grep -qx '{"member":"line-limit","finding_class":"holistic/unclassified","path":".gaia/hooks/grown.sh","line":1,"severity":"minor","security":false,"grade":"medium","footprint":"narrow","audience":"maintainer"}' "$STUB/filer-log"
  grep -qx -- '--json --scope all --only authoring.harness --base base123' <(sed 's/^fitness check //' "$STUB/cli-log")

  # The milestone goes only on the new issue, and sorts numerically.
  grep -qx 'issue edit 41 --repo owner/name --milestone 2.10.0' "$STUB/gh-log"
  [ "$(grep -c -- '--milestone' "$STUB/gh-log")" -eq 1 ]

  head_commit="$(git rev-parse --short HEAD)"
  [ "$(cat "$STUB/edited-41")" = "$(printf 'Body text.\n\n**Line count:** `.gaia/hooks/grown.sh` is 420 lines at %s.' "$head_commit")" ]
  [ "$(cat "$STUB/edited-7")" = "$(printf 'Intro.\n**Line count:** `.gaia/hooks/doubled.sh` is 600 lines at %s.\nTail.' "$head_commit")" ]
}

@test "any outcome other than filed or matched fails the run and edits nothing for that file" {
  write_report
  printf 'refused-authored\n' >"$STUB/answer-grown.sh"
  printf 'matched 7\n' >"$STUB/answer-doubled.sh"
  printf 'Body.\n' >"$STUB/body-7"

  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 1 ]
  [[ "$output" == *".gaia/hooks/grown.sh: refused-authored"* ]]
  [[ "$output" == *"matched 7 .gaia/hooks/doubled.sh"* ]]
  [ ! -e "$STUB/edited-41" ]
  grep -q -- '--milestone' "$STUB/gh-log" && return 1
  true
}

@test "a fitness run that yields no report fails before any filing" {
  printf 'boom\n' >"$STUB/report.json"
  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 1 ]
  [[ "$output" == *"produced no report"* ]]
  [ ! -e "$STUB/filer-log" ]
}

@test "--base is required" {
  run bash "$SCRIPTS/harness-split-issues.sh" --repo owner/name
  [ "$status" -eq 2 ]
}
