#!/usr/bin/env bats
#
# Suite for .gaia/scripts/harness-split-issues.sh: each file the line-limit
# rules name, new files and test files without an exemption comment excepted,
# goes to the filer once, a new issue takes the highest open x.y.z milestone, a
# new or matched issue gets its line-count line set, and any other filer outcome
# fails the run. The script runs from a copy beside a stub file-tech-debt.sh,
# against a stub fitness CLI and a stub gh, in a temporary repository.
# The last test runs the run step of .github/workflows/harness-split-issues.yml
# under a logging git, to hold where its token goes.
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
  cp "$REAL_ROOT/.gaia/scripts/harness-split-issues.sh" "$REAL_ROOT/.gaia/scripts/debt-list-lib.sh" \
    "$REAL_ROOT/.gaia/scripts/debt-dedup.sh" "$SCRIPTS/"
  export STUB_DIR="$STUB"
  export GAIA_CLI="$BATS_TEST_TMPDIR/bin/gaia"

  # The filer: logs each finding's path, answers from $STUB/answer-<basename>.
  cat >"$SCRIPTS/file-tech-debt.sh" <<'FILER'
#!/usr/bin/env bash
finding="$3"
printf '%s\n' "$*" >>"$STUB_DIR/filer-arguments"
path="$(jq -r .path "$finding")"
jq -r '.title, .failure_mode' "$finding" >"$STUB_DIR/text-$(basename "$path")"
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
  "api --paginate repos/owner/name/issues?labels=tech-debt&state=open"*)
    [ -z "${STUB_LIST_READ_FAILS:-}" ] || exit 1
    [ ! -e "$STUB_DIR/open.json" ] || cat "$STUB_DIR/open.json"
    ;;
  "api repos/owner/name/milestones"*)
    [ -z "${STUB_MILESTONE_READ_FAILS:-}" ] || exit 1
    printf '%b' "${STUB_MILESTONES-2.4.0\n2.10.0\n2.9.1\nBacklog\n}"
    ;;
  "issue view "*) cat "$STUB_DIR/body-$3" ;;
  "issue close "*) [ -z "${STUB_CLOSE_FAILS:-}" ] || exit 1 ;;
  "issue edit "*"--milestone "*) [ "$3" != "${STUB_MILESTONE_EDIT_FAILS:-}" ] || exit 1 ;;
  "issue edit "*"--body-file "*)
    [ "$3" != "${STUB_EDIT_FAILS:-}" ] || exit 1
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
    {rule_id: "authoring.harness.tests.max-lines", file: ".gaia/hooks/tests/grown.bats", line: 1, severity: "warning"},
    {rule_id: "authoring.harness.new-file", file: ".gaia/hooks/new.sh", line: 1, severity: "error"},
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
  [ "$output" = "$(printf 'skipped (new since base123) .gaia/hooks/new.sh\nmatched 7 .gaia/hooks/doubled.sh\nfiled 41 .gaia/hooks/grown.sh')" ]

  # One filing per line-limit file, none for a new file, a test file or another rule, on
  # the dedup key.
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

@test "an exempted file gets an issue though it is a test or new, and a stale exemption gets none" {
  jq -n '{findings: [
    {rule_id: "authoring.harness.exempt", file: ".gaia/hooks/grown.sh", line: 1, severity: "warning"},
    {rule_id: "authoring.harness.tests.exempt", file: ".gaia/hooks/doubled.sh", line: 1, severity: "warning"},
    {rule_id: "authoring.harness.stale-exemption", file: ".gaia/hooks/short.sh", line: 1, severity: "warning"},
    {rule_id: "authoring.harness.tests.stale-exemption", file: ".gaia/hooks/tests/short.bats", line: 1, severity: "warning"}
  ]}' >"$STUB/report.json"
  printf 'matched 7\n' >"$STUB/answer-grown.sh"
  printf 'matched 8\n' >"$STUB/answer-doubled.sh"
  printf 'Body.\n' >"$STUB/body-7"
  printf 'Body.\n' >"$STUB/body-8"

  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf 'matched 8 .gaia/hooks/doubled.sh\nmatched 7 .gaia/hooks/grown.sh')" ]
  [ "$(wc -l <"$STUB/filer-log")" -eq 2 ]
}

@test "the issue of a file over only ESLint's limit names that limit, and any other the harness limit" {
  # The first message is the one the rule writes for that case.
  jq -n '{findings: [
    {rule_id: "authoring.harness.exempt", file: ".gaia/hooks/grown.sh", line: 1, severity: "warning",
      message: "The file is over ESLint\u0027s max-lines limit, and a comment exempts it until it is split."},
    {rule_id: "authoring.harness.exempt", file: ".gaia/hooks/doubled.sh", line: 1, severity: "warning",
      message: "The file is 420 lines, over the 400 line limit for a harness code file and over ESLint\u0027s max-lines limit, and a comment exempts it from ESLint\u0027s until it is split."}
  ]}' >"$STUB/report.json"
  printf 'matched 7\n' >"$STUB/answer-grown.sh"
  printf 'matched 8\n' >"$STUB/answer-doubled.sh"
  printf 'Body.\n' >"$STUB/body-7"
  printf 'Body.\n' >"$STUB/body-8"

  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 0 ]
  [ "$(grep -c "ESLint's max-lines limit" "$STUB/text-grown.sh")" -eq 2 ]
  [ "$(grep -c 'harness' "$STUB/text-grown.sh")" -eq 0 ]
  [ "$(grep -c 'the harness line limit' "$STUB/text-doubled.sh")" -eq 2 ]
}

@test "a file with two open split issues keeps the lower-numbered one and closes the higher" {
  jq -n '{findings: [{rule_id: "authoring.harness.max-lines", file: ".gaia/hooks/grown.sh", line: 1, severity: "warning"}]}' >"$STUB/report.json"
  printf 'filed 52\n' >"$STUB/answer-grown.sh"
  local key='<!-- gaia-debt-key: v1 class=holistic/unclassified path=.gaia/hooks/grown.sh line=1 -->'
  local other_key='<!-- gaia-debt-key: v1 class=holistic/unclassified path=.gaia/hooks/doubled.sh line=1 -->'
  jq -n --arg key "$key" --arg other "$other_key" \
    '[{number: 52, body: ($key + "\nSecond.")}, {number: 41, body: ($key + "\nFirst.")}, {number: 3, body: $other}]' >"$STUB/open.json"
  printf 'First.\n' >"$STUB/body-41"
  printf '%s\nSecond.\n' "$key" >"$STUB/body-52"

  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 0 ]
  [ "$output" = 'matched 41 .gaia/hooks/grown.sh' ]

  grep -qx 'issue close 52 --repo owner/name --reason not planned --comment duplicate of #41' "$STUB/gh-log"
  [ "$(grep -c '^issue close ' "$STUB/gh-log")" -eq 1 ]
  grep -qF -- '**Line count:** `.gaia/hooks/grown.sh` is 420 lines' "$STUB/edited-41"
  # The closed duplicate drops its key, so the dedup check cannot match it later.
  [ "$(cat "$STUB/edited-52")" = 'Second.' ]
}

@test "duplicates are picked by the dedup identity, including a filed issue the list does not show yet" {
  jq -n '{findings: [{rule_id: "authoring.harness.max-lines", file: ".gaia/hooks/grown.sh", line: 1, severity: "warning"}]}' >"$STUB/report.json"
  printf 'filed 55\n' >"$STUB/answer-grown.sh"
  local other_class='<!-- gaia-debt-key: v1 class=maintainability/size path=.gaia/hooks/grown.sh line=1 -->'
  local first_key='<!-- gaia-debt-key: v1 class=holistic/unclassified path=.gaia/hooks/doubled.sh line=1 -->'
  local second_key='<!-- gaia-debt-key: v1 class=holistic/unclassified path=.gaia/hooks/grown.sh line=1 -->'
  # 30 names the file only in a second key, so it is another file's split issue.
  jq -n --arg other "$other_class" --arg first "$first_key" --arg second "$second_key" \
    '[{number: 41, body: $other}, {number: 30, body: ($first + "\n" + $second)}]' >"$STUB/open.json"
  printf 'First.\n' >"$STUB/body-41"
  printf '%s\nNew.\n%s\n' "$second_key" "$first_key" >"$STUB/body-55"

  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 0 ]
  [ "$output" = 'matched 41 .gaia/hooks/grown.sh' ]
  grep -qx 'issue close 55 --repo owner/name --reason not planned --comment duplicate of #41' "$STUB/gh-log"
  [ "$(grep -c '^issue close ' "$STUB/gh-log")" -eq 1 ]
  # No key is left behind: the next one down would become the one dedup reads.
  [ "$(cat "$STUB/edited-55")" = 'New.' ]
}

@test "a failed reconcile fails the run and never leaves a duplicate closed with its key, or open without it" {
  jq -n '{findings: [{rule_id: "authoring.harness.max-lines", file: ".gaia/hooks/grown.sh", line: 1, severity: "warning"}]}' >"$STUB/report.json"
  printf 'filed 52\n' >"$STUB/answer-grown.sh"
  local key='<!-- gaia-debt-key: v1 class=holistic/unclassified path=.gaia/hooks/grown.sh line=1 -->'
  jq -n --arg key "$key" '[{number: 41, body: $key}]' >"$STUB/open.json"
  printf 'First.\n' >"$STUB/body-41"
  printf '%s\nSecond.\n' "$key" >"$STUB/body-52"

  # A grep that errors on the key strip, as on a full disk.
  local real_grep
  real_grep="$(command -v grep)"
  mkdir -p "$BATS_TEST_TMPDIR/broken-grep"
  printf '#!/usr/bin/env bash\n[ "$1" != -vF ] || exit 2\nexec %q "$@"\n' "$real_grep" >"$BATS_TEST_TMPDIR/broken-grep/grep"
  chmod +x "$BATS_TEST_TMPDIR/broken-grep/grep"

  local failure
  for failure in STUB_LIST_READ_FAILS=1 STUB_EDIT_FAILS=52 STUB_CLOSE_FAILS=1 "PATH=$BATS_TEST_TMPDIR/broken-grep:$PATH"; do
    rm -f "$STUB/gh-log" "$STUB/edited-52"
    run env "$failure" bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
    [ "$status" -eq 1 ] || { printf '%s: exit %s\n' "$failure" "$status" >&2; return 1; }
    grep -qF -- 'could not reconcile duplicate split issues' <<<"$output" ||
      { printf '%s: %s\n' "$failure" "$output" >&2; return 1; }
    if [ "$failure" = STUB_CLOSE_FAILS=1 ]; then
      [ "$(cat "$STUB/edited-52")" = "$(cat "$STUB/body-52")" ] || { printf '%s: key not restored\n' "$failure" >&2; return 1; }
    else
      # The line count may still be written to it; its key stays either way.
      [ ! -e "$STUB/edited-52" ] || grep -qF -- "$key" "$STUB/edited-52" ||
        { printf '%s: key stripped\n' "$failure" >&2; return 1; }
      grep -q '^issue close ' "$STUB/gh-log" && { printf '%s: closed with its key\n' "$failure" >&2; return 1; }
    fi
  done
  true
}

@test "any outcome other than filed or matched fails the run and edits nothing for that file" {
  write_report
  printf 'refused-authored\n' >"$STUB/answer-grown.sh"
  printf 'matched 7\n' >"$STUB/answer-doubled.sh"
  printf 'Body.\n' >"$STUB/body-7"

  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 1 ]
  grep -qF -- '.gaia/hooks/grown.sh: refused-authored' <<<"$output" || return 1
  grep -qF -- 'matched 7 .gaia/hooks/doubled.sh' <<<"$output" || return 1
  # The only edit is the matched file's body.
  [ "$(grep -c '^issue edit ' "$STUB/gh-log")" -eq 1 ]
  grep -q '^issue edit 7 --repo owner/name --body-file ' "$STUB/gh-log"
}

@test "with no x.y.z milestone to give, or a failed milestone read, every file still gets its line count" {
  write_report
  printf 'filed 41\n' >"$STUB/answer-grown.sh"
  printf 'filed 42\n' >"$STUB/answer-doubled.sh"
  printf 'Body.\n' >"$STUB/body-41"
  printf 'Body.\n' >"$STUB/body-42"

  local milestone_case
  for milestone_case in 'STUB_MILESTONES=Backlog\n' 'STUB_MILESTONE_READ_FAILS=1'; do
    rm -f "$STUB/edited-41" "$STUB/edited-42"
    run env "$milestone_case" bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
    [ "$status" -eq 0 ] || { printf '%s: exit %s\n' "$milestone_case" "$status" >&2; return 1; }
    [ -e "$STUB/edited-41" ] && [ -e "$STUB/edited-42" ] || { printf '%s: a line count is missing\n' "$milestone_case" >&2; return 1; }
    # Only a failed read is reported, once per file it leaves bare.
    local reported=0
    [ "$milestone_case" = 'STUB_MILESTONE_READ_FAILS=1' ] && reported=2
    [ "$(grep -c 'could not read milestones; .gaia/hooks/[a-z]*\.sh filed without one$' <<<"$output")" -eq "$reported" ] ||
      { printf '%s: %s\n' "$milestone_case" "$output" >&2; return 1; }
  done
  grep -q -- '--milestone' "$STUB/gh-log" && return 1
  true
}

@test "a failed milestone or line-count write fails the run and still reaches every file" {
  write_report
  printf 'filed 41\n' >"$STUB/answer-grown.sh"
  printf 'filed 42\n' >"$STUB/answer-doubled.sh"
  printf 'Body.\n' >"$STUB/body-41"
  printf 'Body.\n' >"$STUB/body-42"

  # doubled.sh is processed first, so its failure comes before grown.sh's turn.
  local failure
  for failure in STUB_MILESTONE_EDIT_FAILS=42 STUB_EDIT_FAILS=42; do
    rm -f "$STUB/edited-41"
    run env "$failure" bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
    [ "$status" -eq 1 ] || { printf '%s: exit %s\n' "$failure" "$status" >&2; return 1; }
    grep -qF -- 'filed 41 .gaia/hooks/grown.sh' <<<"$output" && [ -e "$STUB/edited-41" ] ||
      { printf '%s: %s\n' "$failure" "$output" >&2; return 1; }
    grep -qF -- 'on #42' <<<"$output" || { printf '%s: %s\n' "$failure" "$output" >&2; return 1; }
  done
  true
}

@test "the line count counts newline characters, as the lint does" {
  jq -n '{findings: [{rule_id: "authoring.harness.max-lines", file: ".gaia/hooks/grown.sh", line: 1, severity: "warning"}]}' >"$STUB/report.json"
  printf 'echo 1\necho 2' >"$WORK_REPO/.gaia/hooks/grown.sh"
  printf 'matched 7\n' >"$STUB/answer-grown.sh"
  printf 'Body.\n' >"$STUB/body-7"

  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 0 ]
  grep -qF -- '`.gaia/hooks/grown.sh` is 1 lines at' "$STUB/edited-7"
}

@test "a keyless issue citing the file is not taken as its split issue" {
  write_report
  printf 'matched 7\n' >"$STUB/answer-grown.sh"
  printf 'matched 7\n' >"$STUB/answer-doubled.sh"
  printf 'Body.\n' >"$STUB/body-7"
  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 0 ]
  [ "$(grep -c -- ' --key-only$' "$STUB/filer-arguments")" -eq 2 ]

  jq -n '[{number: 9, body: "Split .gaia/hooks/grown.sh:1 and .gaia/hooks/doubled.sh:1"}]' >"$STUB/open.json"
  printf '[]\n' >"$STUB/closed.json"
  run bash "$SCRIPTS/debt-dedup.sh" --path .gaia/hooks/grown.sh --line 1 \
    --open-json "$STUB/open.json" --closed-json "$STUB/closed.json" --key-only
  [ "$status" -eq 0 ]
  [ "$output" = '{"match":false}' ]
}

# bats test_tags=protected
@test "the split-issue job runs only on the default branch" {
  grep -qF -- "    if: github.ref == format('refs/heads/{0}', github.event.repository.default_branch)" \
    "$REAL_ROOT/.github/workflows/harness-split-issues.yml"

  python3 -c 'import yaml' >/dev/null 2>&1 || { echo "this test needs python3 + PyYAML" >&2; return 1; }

  # Each job that can write issues has its own `if` evaluated against the refs a
  # run can start from. The evaluator reads one `==` of context names, string
  # literals and format() calls; any other condition fails here unread.
  run python3 -I - "$REAL_ROOT/.github/workflows/harness-split-issues.yml" <<'PY'
import re, sys, yaml

with open(sys.argv[1]) as handle:
    document = yaml.safe_load(handle)

def writes_issues(permissions):
    # An absent block leaves the token at the repository default, which may write.
    if permissions is None or permissions == "write-all":
        return True
    return isinstance(permissions, dict) and permissions.get("issues") == "write"

holders = {
    name: job
    for name, job in document["jobs"].items()
    if writes_issues(job.get("permissions", document.get("permissions")))
}
if "split-issues" not in holders:
    sys.exit("split-issues is not among the jobs holding issues: write: %s" % sorted(holders))

literal = r"'[^']*'"
name_ = r"github(?:\.\w+)+"
operand = r"(?:format\(\s*%s(?:\s*,\s*%s)*\s*\)|%s|%s)" % (literal, name_, literal, name_)

def value(text, context):
    if text.startswith("'"):
        return text[1:-1]
    if text.startswith("format("):
        parts = re.findall(r"%s|%s" % (literal, name_), text[len("format("):])
        template, arguments = parts[0][1:-1], [value(part, context) for part in parts[1:]]
        return template.format(*arguments)
    if text not in context:
        sys.exit("unmodeled context name: %s" % text)
    return context[text]

def runs(condition, context):
    if condition is None:
        return True
    text = str(condition).strip()
    wrapped = re.fullmatch(r"\$\{\{(.*)\}\}", text, re.S)
    if wrapped:
        text = wrapped.group(1).strip()
    match = re.fullmatch(r"(%s)\s*==\s*(%s)" % (operand, operand), text)
    if not match:
        sys.exit("unreadable job condition: %r" % condition)
    # GitHub compares strings ignoring case.
    return value(match.group(1), context).lower() == value(match.group(2), context).lower()

# (default branch, ref the run starts from, whether the job may run)
cases = [
    ("main", "refs/heads/main", True),
    ("trunk", "refs/heads/trunk", True),
    ("main", "refs/heads/feature", False),
    ("main", "refs/heads/main-next", False),
    ("main", "refs/heads/release/main", False),
    ("trunk", "refs/heads/main", False),
    ("main", "refs/tags/main", False),
    ("main", "refs/pull/1/merge", False),
]

failures = []
for job_name, job in sorted(holders.items()):
    for default_branch, ref, allowed in cases:
        kind = "tag" if ref.startswith("refs/tags/") else "branch"
        context = {
            "github.ref": ref,
            "github.ref_name": re.sub(r"^refs/(heads|tags|pull)/", "", ref),
            "github.ref_type": kind,
            "github.event.repository.default_branch": default_branch,
        }
        if runs(job.get("if"), context) != allowed:
            failures.append(
                "%s: default %s, ref %s: expected %s"
                % (job_name, default_branch, ref, "to run" if allowed else "to be skipped")
            )
if failures:
    sys.exit("\n".join(failures))
PY
  [ "$status" -eq 0 ] || { printf '%s\n' "$output" >&2; return 1; }
}

@test "a fitness run that yields no report fails before any filing" {
  printf 'boom\n' >"$STUB/report.json"
  run bash "$SCRIPTS/harness-split-issues.sh" --base base123 --repo owner/name
  [ "$status" -eq 1 ]
  grep -qF -- 'produced no report' <<<"$output" || return 1
  [ ! -e "$STUB/filer-log" ]
}

@test "--base is required" {
  run bash "$SCRIPTS/harness-split-issues.sh" --repo owner/name
  [ "$status" -eq 2 ]
}

# bats test_tags=protected
@test "the split-issue workflow persists no git credential and passes its token to git only for the one base fetch" {
  local workflow="$REAL_ROOT/.github/workflows/harness-split-issues.yml"

  # Every checkout persists nothing, and the token is referenced once.
  local checkouts persist_off
  checkouts="$(grep -cE 'uses:[[:space:]]*actions/checkout@' "$workflow")"
  persist_off="$(grep -cE '^[[:space:]]+persist-credentials:[[:space:]]*false[[:space:]]*$' "$workflow")"
  [ "$checkouts" -ge 1 ]
  [ "$persist_off" -eq "$checkouts" ]
  [ "$(grep -cE 'github\.token|secrets\.|GITHUB_TOKEN' "$workflow")" -eq 1 ]

  # The one run step is the whole of what the workflow executes with it.
  [ "$(grep -cE '^[[:space:]]+(- )?run:' "$workflow")" -eq 1 ]
  local step_body="$BATS_TEST_TMPDIR/step.sh"
  awk '!inside && /^        run: \|[[:space:]]*$/ { inside = 1; next }
    inside && /^      - / { exit }
    inside { print }' "$workflow" | sed 's/^          //' >"$step_body"
  [ -s "$step_body" ]

  # git logs each call, marking one that hands git a credential. A fetch stops
  # at the log, so nothing reaches a network.
  export REAL_GIT
  REAL_GIT="$(command -v git)"
  cat >"$BATS_TEST_TMPDIR/bin/git" <<'GIT'
#!/usr/bin/env bash
credential=plain
subcommand=""
skip_value=""
for argument in "$@"; do
  case "$argument" in
    credential*helper=?* | *extraheader=* | *"$TOKEN_SENTINEL"* | *://*@* | --config-env*) credential=credential ;;
  esac
  if [ -n "$skip_value" ]; then
    skip_value=""
  elif [ -z "$subcommand" ]; then
    case "$argument" in
      -c | -C) skip_value=1 ;;
      -*) ;;
      *) subcommand="$argument" ;;
    esac
  fi
done
[ -z "${GIT_ASKPASS:-}${GIT_CONFIG_PARAMETERS:-}${GIT_CONFIG_COUNT:-}" ] || credential=credential
printf '%s %s %s\n' "$credential" "$subcommand" "$*" >>"$STUB_DIR/git-log"
[ "$subcommand" = fetch ] && exit 0
exec "$REAL_GIT" "$@"
GIT
  chmod +x "$BATS_TEST_TMPDIR/bin/git"

  mkdir -p "$WORK_REPO/.gaia/scripts"
  cp "$SCRIPTS/harness-split-issues.sh" "$SCRIPTS/file-tech-debt.sh" "$SCRIPTS/debt-list-lib.sh" \
    "$SCRIPTS/debt-dedup.sh" "$WORK_REPO/.gaia/scripts/"
  write_report
  printf 'filed 41\n' >"$STUB/answer-grown.sh"
  printf 'matched 7\n' >"$STUB/answer-doubled.sh"
  printf 'Body.\n' >"$STUB/body-41"
  printf 'Body.\n' >"$STUB/body-7"

  local token=ghs_sentinel0123456789 missing_base=1111111111111111111111111111111111111111
  local present_base home base expected_fetches
  present_base="$("$REAL_GIT" -C "$WORK_REPO" rev-parse HEAD)"

  for base in "$missing_base" "$present_base"; do
    expected_fetches=0
    [ "$base" = "$missing_base" ] && expected_fetches=1
    home="$BATS_TEST_TMPDIR/home-$expected_fetches"
    mkdir -p "$home"
    rm -f "$STUB/git-log" "$STUB/gh-log"

    run env -u GIT_ASKPASS -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT -u GIT_CONFIG_GLOBAL -u XDG_CONFIG_HOME \
      HOME="$home" TOKEN_SENTINEL="$token" GH_TOKEN="$token" PUSH_BEFORE="$base" DISPATCH_BASE= \
      GITHUB_EVENT_NAME=push GITHUB_REPOSITORY=owner/name bash -e "$step_body"
    [ "$status" -eq 0 ] || { printf 'base %s: exit %s: %s\n' "$base" "$status" "$output" >&2; return 1; }

    # The log is live: the step and the script both reached git and gh.
    grep -q '^plain cat-file ' "$STUB/git-log"
    grep -q '^plain rev-parse ' "$STUB/git-log"
    [ -s "$STUB/gh-log" ]

    # Only the base fetch is handed a credential, and only when it is needed.
    [ "$(grep -c '^credential ' "$STUB/git-log")" -eq "$expected_fetches" ] || { cat "$STUB/git-log" >&2; return 1; }
    [ "$(grep -cE '^[a-z]+ fetch ' "$STUB/git-log")" -eq "$expected_fetches" ]
    if [ "$expected_fetches" -eq 1 ]; then
      grep -qE "^credential fetch .* origin $base\$" "$STUB/git-log"
    fi

    # Nothing is persisted: no token or credential setting in any config or file.
    grep -qE '^[a-z]+ (config|remote) ' "$STUB/git-log" && return 1
    grep -qE '^auth ' "$STUB/gh-log" && return 1
    grep -rqF -- "$token" "$home" "$WORK_REPO" "$STUB" && return 1
    local scope
    for scope in --local --global; do
      grep -qiE '^(credential\.|http\..*extraheader=)' \
        <(HOME="$home" "$REAL_GIT" -C "$WORK_REPO" config "$scope" --list 2>/dev/null) && return 1
    done
    [ ! -e "$home/.git-credentials" ]
  done

  # A full commit id is taken in either case.
  run env GITHUB_EVENT_NAME=workflow_dispatch TOKEN_SENTINEL="$token" GH_TOKEN="$token" \
    DISPATCH_BASE="$(printf '%s' "$present_base" | tr 'a-f' 'A-F')" \
    GITHUB_REPOSITORY=owner/name bash -e "$step_body"
  [ "$status" -eq 0 ] || { printf 'uppercase base: exit %s: %s\n' "$status" "$output" >&2; return 1; }

  # A dispatched base git would read as an option is refused before git sees it.
  rm -f "$STUB/git-log"
  run env GITHUB_EVENT_NAME=workflow_dispatch DISPATCH_BASE='--upload-pack=true' \
    GITHUB_REPOSITORY=owner/name bash -e "$step_body"
  [ "$status" -eq 1 ]
  grep -qF -- 'base must be a full 40-character commit SHA' <<<"$output" || return 1
  [ ! -e "$STUB/git-log" ]

  # A base that is not a full commit id is refused before git sees it, whichever
  # event names it: an option, a revision name, a short, short-by-one or
  # long-by-one id, a non-hex character, and a full id with more after it.
  local sha39=111111111111111111111111111111111111111
  local refused event push_before dispatch_base
  for refused in \
    '--upload-pack=true' \
    'HEAD^' \
    'main' \
    '1111111' \
    "$sha39" \
    "${sha39}11" \
    "${sha39}g" \
    "$present_base^{commit}" \
    "$present_base --upload-pack=true" \
    "$present_base"$'\n''--upload-pack=true'; do
    for event in push workflow_dispatch; do
      push_before="" dispatch_base=""
      if [ "$event" = push ]; then
        push_before="$refused"
      else
        dispatch_base="$refused"
      fi
      rm -f "$STUB/git-log"
      run env GITHUB_EVENT_NAME="$event" PUSH_BEFORE="$push_before" DISPATCH_BASE="$dispatch_base" \
        TOKEN_SENTINEL="$token" GH_TOKEN="$token" GITHUB_REPOSITORY=owner/name bash -e "$step_body"
      [ "$status" -eq 1 ] || { printf '%s base %q: exit %s\n' "$event" "$refused" "$status" >&2; return 1; }
      grep -qF -- 'base must be a full 40-character commit SHA' <<<"$output" ||
        { printf '%s base %q: %s\n' "$event" "$refused" "$output" >&2; return 1; }
      [ ! -e "$STUB/git-log" ] || { printf '%s base %q reached git:\n' "$event" "$refused" >&2; cat "$STUB/git-log" >&2; return 1; }
    done
  done
}
