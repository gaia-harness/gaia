#!/usr/bin/env bash
#
# The one door every tech-debt filing passes through (the file-tech-debt
# skill, .claude/skills/file-tech-debt/SKILL.md, tells every caller to run it).
# It screens a finding for security class FIRST, refuses a non-security site the
# branch itself wrote, probes the issue backend,
# re-reads repository visibility immediately before any write, and then either
# files (dedup, labels, metadata check, create, verify-after-file), refuses, or writes a
# redacted local record and reports only a count. No security-class finding's
# detail reaches a public or internal GitHub surface from any caller.
#
# Usage:
#   file-tech-debt.sh probe  --repo <owner/name>
#   file-tech-debt.sh screen --finding <json-file>
#   file-tech-debt.sh screen-text --text-file <path>
#   file-tech-debt.sh file   --finding <json-file> --outcome-file <path>
#                            [--repo <owner/name>] [--disposition file|divert]
#                            [--key-only]   (dedup matches keys only; debt-dedup.sh)
#
# probe: stdout `present` (exit 0), `absent` (10) or `transient` (11), usage 2.
#   absent is a definitive answer (repo unresolvable, gh unauthenticated,
#   Issues disabled, viewer lacks write permission); transient is a timeout,
#   rate limit, 5xx or any answer that cannot be classified. A transient answer,
#   from probe or file, names the gh call and its error on stderr.
# screen: stdout `clear` (exit 0) or `security <trigger>` (exit 1). Triggers:
#   flag-true, flag-absent, flag-non-boolean, severity-critical,
#   issue-severity-critical, secret-shaped, class-absent, class-malformed.
#   `holistic/unclassified` is a fileable class and never a trigger by itself.
#   The class check asks the CLI, so when the CLI cannot run or the project
#   vocabulary is malformed every class, that one included, answers
#   class-malformed. Membership in the closed vocabulary is not required.
# screen-text: exit 1 with `security secret-shaped` when the text holds a
#   secret-shaped token (ghp_/gho_/ghs_/github_pat_ tokens, AKIA access keys, a
#   PEM private-key header), 0 with `clear` otherwise.
# file: appends exactly one JSON line to --outcome-file:
#   {"key":{"member","finding_class","path","line"},"disposition":"file|divert",
#    "outcome":"filed|matched|diverted|refused-authored|absent|transient|failed",
#    "issue":<int|null>,"record":"<path|null>"[,"authorship":"unchecked"]}
#   and prints one stdout line: `filed <n>`, `matched <n>`,
#   `diverted <count> <record-path>`, `refused-authored`, `absent`, `transient` or
#   `failed <reason>`. A finding with missing or misnamed fields has each
#   named on stderr and fails with the first; a bad label value fails later, as
#   `metadata-check`. `failed create` prints gh's error on stderr.
#   `refused-authored` means the finding's site is in the
#   committed diff of the tree holding this script against its merge base with
#   the default branch: no issue is created, any retry copy is removed, and
#   stderr names the outcomes (fixed on the branch; parked when too large; a
#   Minor deferred when it meets a criterion) and the wiki section that owns
#   them. Line 0 (a file-level finding) on a changed path counts as authored. The `authorship` note
#   appears when that diff could not be computed and the filing went ahead.
#   There is no flag or variable that bypasses it; the subject is the
#   script's own tree, never `--repo`, a source branch or the main checkout. `matched <n>` means dedup found issue <n> already
#   carrying the key and nothing was created; it is never a new filing. A
#   `verify-after-file-*` reason means the create itself succeeded and the
#   issue may exist; the caller reconciles by dedup before any retry. Exit 0
#   for filed, matched, diverted, refused-authored, absent and transient; 1 for failed; 2 usage;
#   3 unreadable input or a missing tool (jq, a sha256 tool).
#   The outcome line keeps the key fields so the caller can reconcile it with
#   its dispositions; it never carries a title, failure mode, fix or trigger.
#   The outcome file lives under .gaia/local on the one machine.
#
# The finding's severity: `severity` critical|major|minor|investigate, or
# `issue_severity` Critical|Major|Minor|Investigate, which wins when both are
# set. The screen reads each of the two on its own, so a caller re-rating a
# reviewer's finding to investigate sets `issue_severity` and leaves the
# reviewer's `severity` in place: overwriting a `critical` would drop the
# finding off the security path. An investigate severity also needs two non-empty strings,
# `investigate_question` (the fact whose value decides the severity) and
# `investigate_settled_by` (the evidence that would establish it); each is
# folded onto one line and written into the body's research block:
#   <!-- gaia-investigate: v1 -->
#   **Question:** <investigate_question>
#   **Settled by:** <investigate_settled_by>
# Either field empty fails `missing-investigate-question` or
# `missing-investigate-settled-by`; either field set on any other severity fails
# `investigate-fields-on-graded-finding`. Every filing then runs the
# investigate-cap check, which reads the network only for an investigate severity:
# a full queue fails `investigate-cap` with the check's report, naming the open
# investigations, on stderr; a tracker it cannot read is reported on stderr and
# the filing goes on.
#
# The optional label fields, each becoming one label when set and none when
# absent or empty: `grade` easy|medium|hard (the `difficulty:` label; a
# `difficulty` key with no `grade` fails `difficulty-key-use-grade`), `footprint`
# narrow|wide|unknown (the `footprint:` label). The metadata check refuses a value
# outside its vocabulary as `metadata-check`.
# gaia:maintainer-only:start
# On the maintainer repository, `audience` adopter|maintainer is required and
# becomes the `audience:` label.
# gaia:maintainer-only:end
# gaia:maintainer-only:start
# Source line: the body's line 2 is `<!-- gaia-debt-source: v1 branch=<value> -->`,
# directly after the key line. <value> is a 12-hex digest of the branch (the digest
# rule is in the header of debt-source-lib.sh), `detached`, or `unknown`. The branch
# is the finding's `source_branch` field when present (an empty string means
# detached), else `--source-branch <name>`, else the branch checked out in the tree
# holding this script; a tree git cannot read is `unknown`. The raw branch name is
# never written to the body.
# gaia:maintainer-only:end
#
# Order for file: screen, then (non-security only) the authorship test and the
# field checks, then (security-class only) a first visibility read, probe, dedup,
# (security-class only) the field checks and a second visibility read as the last
# gh call before the first write, label creation, create, verify-after-file. A security-class finding
# files only when BOTH reads answer exactly PRIVATE and the backend is present;
# every other path runs no gh write verb (issue create/edit, label
# create, api POST/PATCH/PUT): it diverts, ends `failed <reason>` when a check
# fails, or ends `matched` on a dedup match. Before the issue create, a failed second
# label read or a missing required label can also divert or fail after a
# `label create`, which carries only label names. A divert writes
# <root>/.gaia/local/audit/security/<sha256 of the wrapped key>.md and nothing
# else leaves the machine. Visibility counts as PRIVATE only when
# `gh repo view <repo> --json visibility` answers exactly `PRIVATE`; an error,
# empty answer, PUBLIC or INTERNAL is not PRIVATE. No environment variable
# overrides it.
#
# Transient retention: a non-security finding whose outcome is `transient` is
# copied byte for byte to <dirname of --outcome-file>/filing-retry/<sha256 of
# the wrapped key>.json. A later run for the same key that ends filed, matched,
# refused-authored, absent or failed removes it, except `failed label-missing`, which
# asks for a refiling; another transient leaves it. Security-class findings never
# reach that directory.
# gaia:maintainer-only:start
# On this repository the retained copy then gains `source_branch` (the resolved raw
# branch) when the finding lacks it, so a replay records the first attempt's branch;
# a file that already carries it is left as copied.
# gaia:maintainer-only:end
#
# Dedup choices. The lists are fetched here, with --repo, and handed to
# debt-dedup.sh through its test seams, which owns the matching rules. An open
# match (keyed or keyless) is not filed again and is recorded as outcome
# `matched` with the matched issue's number. A declined-closed match goes the
# same way: no second filing, outcome `matched`
# with the matched number. A list that cannot be fetched completely, a failed
# or partial paginated read, is transient (non-security) or a divert
# (security-class).
#
# Honest limits. An issue filed while the repository is PRIVATE becomes public
# if visibility later flips. A caller that mislabels `security` as false
# defeats the screen's flag test, which is why the content and severity
# triggers exist beside it. Labels are created with plain `gh label create`
# when missing, and the labels are then read again. A missing `tech-debt` or
# `severity:*` label fails `label-missing` before the issue create; any other label
# still missing is left off and named on stderr.
# `gaia labels sync` (missing labels and colors) is the operator's job.
#
# Every gh call carries --repo. Without --repo it is resolved once from
# `gh repo view --json nameWithOwner` run in the working root.

set -u

program_name="file-tech-debt"

die_usage() {
  printf '%s: %s\n' "$program_name" "$1" >&2
  exit 2
}

die_input() {
  printf '%s: %s\n' "$program_name" "$1" >&2
  exit 3
}

command -v jq >/dev/null 2>&1 || die_input "jq is not installed; refusing to continue"

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" || die_input "cannot resolve the script directory"
# shellcheck source=/dev/null
. "$script_directory/debt-list-lib.sh" || die_input "cannot read the list library"
# shellcheck source=/dev/null
. "$script_directory/branch-authorship-lib.sh" || die_input "cannot read the authorship library"

work_directory=""
# shellcheck disable=SC2329
cleanup() {
  [ -n "$work_directory" ] && rm -rf "$work_directory"
  return 0
}
trap cleanup EXIT

make_work_directory() {
  work_directory="$(mktemp -d "${TMPDIR:-/tmp}/file-tech-debt.XXXXXX")" || die_input "cannot create a scratch directory"
}

sha256_of_text() {
  if command -v shasum >/dev/null 2>&1; then
    printf '%s' "$1" | shasum -a 256 | cut -d' ' -f1
  elif command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "$1" | sha256sum | cut -d' ' -f1
  else
    die_input "neither shasum nor sha256sum is installed"
  fi
}

# Secret-shaped content, the pattern set the dispositions check shares through
# the screen-text subcommand. Fail-safe direction: a false hit diverts.
secret_pattern='(ghp|gho|ghs)_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----'

text_has_secret() {
  grep -Eq -e "$secret_pattern"
}

# finding_text <json-file>: every string value in the finding, one per line.
finding_text() {
  jq -r '[.. | strings] | join("\n")' "$1" 2>/dev/null
}

# class_is_well_formed <class>: asks the CLI in its --filing mode, which reads
# the project's .gaia/finding-classes.json from the caller's checkout. The
# header's `screen` section says what passes and what a failed check answers.
class_is_well_formed() {
  "$script_directory/../cli/gaia" finding-class --filing "$1" >/dev/null 2>&1
}

# screen_trigger <json-file>: prints the trigger, or nothing when clear.
screen_trigger() {
  local screened_file="$1" flag_trigger class_state class_value
  flag_trigger="$(jq -r '
    if (has("security") | not) or .security == null then "flag-absent"
    elif (.security | type) != "boolean" then "flag-non-boolean"
    elif .security then "flag-true"
    elif .severity == "critical" then "severity-critical"
    elif .issue_severity == "Critical" then "issue-severity-critical"
    else empty end' "$screened_file")" || return 3
  if [ -n "$flag_trigger" ]; then
    printf '%s\n' "$flag_trigger"
    return 0
  fi
  if finding_text "$screened_file" | text_has_secret; then
    printf 'secret-shaped\n'
    return 0
  fi
  class_state="$(jq -r '
    if (has("finding_class") | not) or .finding_class == null or .finding_class == "" then "absent"
    elif (.finding_class | type) != "string" then "malformed"
    else "ok" end' "$screened_file")" || return 3
  case "$class_state" in
    absent) printf 'class-absent\n' ;;
    malformed) printf 'class-malformed\n' ;;
    *)
      class_value="$(jq -r '.finding_class' "$screened_file")" || return 3
      class_is_well_formed "$class_value" || printf 'class-malformed\n'
      ;;
  esac
  return 0
}

# --- gh plumbing --------------------------------------------------------------

gh_output=""
gh_error=""
gh_status=0
gh_call=""

# report_transient <detail>: names the gh call behind a transient answer, on
# stderr, so stdout stays the one-word answer and the log says what failed.
report_transient() {
  printf 'file-tech-debt: transient: %s: %s\n' "$gh_call" "$1" >&2
}

# run_gh <args...>: runs gh once, capturing stdout, stderr and the status.
run_gh() {
  gh_call="gh $1 $2"
  gh_output="$(gh "$@" 2>"$work_directory/gh-error")"
  gh_status=$?
  gh_error="$(cat "$work_directory/gh-error" 2>/dev/null)"
  return 0
}

# classify_gh_failure: absent for a definitive no (auth, missing repo, Issues
# disabled), transient for anything else, including rate limits and 5xx.
classify_gh_failure() {
  local lowered
  lowered="$(printf '%s' "$gh_error" | tr '[:upper:]' '[:lower:]')"
  case "$lowered" in
    *"rate limit"* | *"timeout"* | *"timed out"* | *"http 5"* | *"http 429"* | *"abuse"* | *"temporarily"*) ;;
    *"gh auth login"* | *"gh_token"* | *"not logged"* | *"authentication"* | *"http 401"* | *"http 404"* | *"could not resolve to a repository"* | *"none of the git remotes"* | *"not a git repository"* | *"has disabled issues"* | *"issues are disabled"*)
      printf 'absent\n'
      return 0
      ;;
  esac
  report_transient "$gh_error"
  printf 'transient\n'
}

# probe_backend <repo>: prints present, absent or transient.
probe_backend() {
  local probed_repo="$1" issues_enabled permission
  run_gh repo view "$probed_repo" --json hasIssuesEnabled,viewerPermission
  if [ "$gh_status" -ne 0 ]; then
    classify_gh_failure
    return 0
  fi
  issues_enabled="$(printf '%s' "$gh_output" | jq -r '.hasIssuesEnabled | if type == "boolean" then tostring else "unknown" end' 2>/dev/null)"
  # `gh repo view --json` prints GraphQL's null permission as the empty string.
  permission="$(printf '%s' "$gh_output" | jq -r 'if has("viewerPermission") | not then "unknown" else .viewerPermission | if . == null or . == "" then "null" elif type == "string" then . else "unknown" end end' 2>/dev/null)"
  case "$issues_enabled" in
    false)
      printf 'absent\n'
      return 0
      ;;
    true) ;;
    *)
      report_transient "unclassified hasIssuesEnabled in: $gh_output"
      printf 'transient\n'
      return 0
      ;;
  esac
  case "$permission" in
    WRITE | MAINTAIN | ADMIN) ;;
    READ | TRIAGE | NONE)
      printf 'absent\n'
      return 0
      ;;
    # GitHub answers null for a GitHub App token such as an Actions run's
    # GITHUB_TOKEN, whose write access is the job's `issues: write` grant, not a
    # role. Under Actions the issue-list read below stands in; a token without
    # that grant fails the create itself.
    null)
      if [ "${GITHUB_ACTIONS:-}" != true ]; then
        report_transient "null viewerPermission outside GitHub Actions"
        printf 'transient\n'
        return 0
      fi
      ;;
    *)
      report_transient "unclassified viewerPermission $permission in: $gh_output"
      printf 'transient\n'
      return 0
      ;;
  esac
  run_gh issue list --repo "$probed_repo" --limit 1 --json number
  if [ "$gh_status" -ne 0 ]; then
    classify_gh_failure
    return 0
  fi
  printf 'present\n'
}

# repo_is_private <repo>: true only on an exact PRIVATE answer.
repo_is_private() {
  run_gh repo view "$1" --json visibility --jq .visibility
  [ "$gh_status" -eq 0 ] && [ "$gh_output" = PRIVATE ]
}

# --- subcommands --------------------------------------------------------------

cmd_probe() {
  local probe_repo=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --repo)
        [ "$#" -ge 2 ] || die_usage "--repo needs a value"
        probe_repo="$2"
        shift 2
        ;;
      *) die_usage "unknown argument $1" ;;
    esac
  done
  [ -n "$probe_repo" ] || die_usage "probe needs --repo"
  make_work_directory
  local probe_answer
  probe_answer="$(probe_backend "$probe_repo")"
  printf '%s\n' "$probe_answer"
  case "$probe_answer" in
    present) exit 0 ;;
    absent) exit 10 ;;
    *) exit 11 ;;
  esac
}

cmd_screen() {
  local finding_file=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --finding)
        [ "$#" -ge 2 ] || die_usage "--finding needs a value"
        finding_file="$2"
        shift 2
        ;;
      *) die_usage "unknown argument $1" ;;
    esac
  done
  [ -n "$finding_file" ] || die_usage "screen needs --finding"
  jq -e 'type == "object"' "$finding_file" >/dev/null 2>&1 || die_input "cannot read $finding_file as a JSON object"
  local trigger
  trigger="$(screen_trigger "$finding_file")" || die_input "cannot screen $finding_file"
  if [ -n "$trigger" ]; then
    printf 'security %s\n' "$trigger"
    exit 1
  fi
  printf 'clear\n'
  exit 0
}

cmd_screen_text() {
  local text_file=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --text-file)
        [ "$#" -ge 2 ] || die_usage "--text-file needs a value"
        text_file="$2"
        shift 2
        ;;
      *) die_usage "unknown argument $1" ;;
    esac
  done
  [ -n "$text_file" ] || die_usage "screen-text needs --text-file"
  [ -r "$text_file" ] || die_input "cannot read $text_file"
  if text_has_secret <"$text_file"; then
    printf 'security secret-shaped\n'
    exit 1
  fi
  printf 'clear\n'
  exit 0
}

# --- file ---------------------------------------------------------------------

finding_file=""
outcome_file=""
repo=""
disposition="file"
key_only_arguments=()
root=""
member=""
finding_class_text=""
finding_path=""
finding_line=""
wrapped_key=""
key_hash=""
retry_file=""
security_trigger=""
authorship_note=""
# The tree holding this script is the subject, never $root (the main checkout),
# and neither --repo nor a source branch moves it.
authorship_subject="$(cd "$script_directory/../.." && pwd)"
# gaia:maintainer-only:start
source_branch_flag=""
source_line=""
# gaia:maintainer-only:end

# append_outcome <outcome> <issue-or-null> <record-or-empty>
append_outcome() {
  local outcome_issue="$2" outcome_record="$3"
  mkdir -p "$(dirname "$outcome_file")" 2>/dev/null || die_input "cannot create the outcome directory"
  jq -n -c --arg member "$member" --arg finding_class "$finding_class_text" --arg path "$finding_path" \
    --argjson line "$finding_line" --arg disposition "$disposition" --arg outcome "$1" \
    --argjson issue "$outcome_issue" --arg record "$outcome_record" --arg authorship "$authorship_note" \
    '{key: {member: $member, finding_class: (if $finding_class == "" then null else $finding_class end), path: $path, line: $line},
      disposition: $disposition, outcome: $outcome, issue: $issue,
      record: (if $record == "" then null else $record end)}
      + (if $authorship == "" then {} else {authorship: $authorship} end)' >>"$outcome_file" \
    || die_input "cannot append to $outcome_file"
}

drop_retry_file() {
  [ -n "$retry_file" ] && rm -f "$retry_file"
  return 0
}

finish_filed() {
  append_outcome filed "$1" ""
  drop_retry_file
  printf 'filed %s\n' "$1"
  exit 0
}

finish_matched() {
  append_outcome matched "$1" ""
  drop_retry_file
  printf 'matched %s\n' "$1"
  exit 0
}

finish_refused_authored() {
  append_outcome refused-authored null ""
  drop_retry_file
  printf 'file-tech-debt: %s:%s is a site this branch wrote; no issue was created\n' "$finding_path" "$finding_line" >&2
  printf '  never waived: fix it on the branch; park it when too large; defer a Minor that meets a criterion there. See wiki/concepts/Audit Disposition and Debt Fix.md, section Findings on lines the branch wrote\n' >&2
  printf 'refused-authored\n'
  exit 0
}

finish_failed() {
  append_outcome failed null ""
  drop_retry_file
  printf 'failed %s\n' "$1"
  exit 1
}

finish_absent() {
  append_outcome absent null ""
  drop_retry_file
  printf 'absent\n'
  exit 0
}

finish_transient() {
  append_outcome transient null ""
  if [ -z "$security_trigger" ] && [ "$disposition" = file ]; then
    mkdir -p "$(dirname "$retry_file")" 2>/dev/null && { [ "$finding_file" -ef "$retry_file" ] || cp "$finding_file" "$retry_file"; }
    # gaia:maintainer-only:start
    command -v gaia_debt_source_retain >/dev/null 2>&1 && [ -f "$retry_file" ] && gaia_debt_source_retain "$retry_file"
    # gaia:maintainer-only:end
  fi
  printf 'transient\n'
  exit 0
}

# finish_diverted <trigger>: writes the redacted local record, then reports the
# count and the record path only.
finish_diverted() {
  local record_directory record_path
  record_directory="$root/.gaia/local/audit/security"
  record_path="$record_directory/$key_hash.md"
  if ! (umask 077 && mkdir -p "$record_directory" && {
    printf '# Diverted security-class finding\n\n'
    printf 'Time: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'Repo: %s\n' "${repo:-unknown}"
    printf 'Member: %s\n' "$member"
    printf 'Location: %s:%s\n' "$finding_path" "$finding_line"
    printf 'Trigger: %s\n\n' "$1"
    printf 'Title: %s\n\n' "$(jq -r '.title // ""' "$finding_file")"
    printf 'Failure mode: %s\n\n' "$(jq -r '.failure_mode // ""' "$finding_file")"
    printf 'Suggested fix: %s\n' "$(jq -r '.suggested_fix // ""' "$finding_file")"
  } >"$record_path") 2>/dev/null; then
    append_outcome failed null ""
    printf 'failed record-write\n'
    exit 1
  fi
  append_outcome diverted null "$record_path"
  printf 'diverted 1 %s\n' "$record_path"
  exit 0
}

# fetch_lists: the open and closed tech-debt lists into the work directory.
# Sets list_status: 0 ok, 1 gh could not answer.
fetch_lists() {
  local list_state
  for list_state in open closed; do
    gaia_debt_list_read "$repo" "$list_state" "$work_directory/$list_state.json" 2>"$work_directory/gh-error" && continue
    gh_call="gh api (tech-debt issues, $list_state)"
    report_transient "$(cat "$work_directory/gh-error" 2>/dev/null)"
    return 1
  done
  return 0
}

severity_label() {
  jq -r '
    if (.issue_severity // "") != "" then
      ({"Critical": "critical", "Major": "major", "Minor": "minor", "Investigate": "investigate"}[.issue_severity] // empty)
    else
      ((.severity // "") | select(IN("critical", "major", "minor", "investigate")))
    end' "$1"
}

# investigate_field <json-file> <key>: the field as one line with surrounding
# whitespace trimmed, or nothing when it is absent, not a string, or blank. The
# research block is line-oriented and the metadata check reads each of its
# lines on its own, so a newline in the value would split it.
investigate_field() {
  jq -r --arg key "$2" '.[$key] | if type == "string" then gsub("\\s*\\n\\s*"; " ") | gsub("^\\s+|\\s+$"; "") else "" end' "$1"
}

# field_problem <reason> <what the finding needs>: one line on stderr. The first
# reason becomes the answer.
field_problem() {
  first_field_problem="${first_field_problem:-$1}"
  printf 'file-tech-debt: %s: %s\n' "$1" "$2" >&2
}

# check_fields: names every missing or misnamed field in one run, then fails with
# the first. Label values, `audience` included, are `metadata-check`'s.
# The messages carry field names only, never a value: the finding may be
# security-class. Reads cmd_file's locals.
# shellcheck disable=SC2016 # the backticks quote field names in the messages
check_fields() {
  local first_field_problem=""
  [ -n "$title" ] || field_problem missing-title 'the finding needs a non-empty `title`'
  [ -n "$failure_mode" ] || field_problem missing-failure-mode 'the finding needs a non-empty `failure_mode`'
  [ -n "$suggested_fix" ] || field_problem missing-suggested-fix 'the finding needs a non-empty `suggested_fix`'
  [ -n "$tier" ] || field_problem missing-severity 'the finding needs `severity` critical, major, minor or investigate, or an `issue_severity`'
  # The label is difficulty:<grade>, so `difficulty` is the natural misspelling
  # of `grade`; unrefused, it files with exit 0 and silently drops the label.
  if [ -z "$grade" ] && jq -e 'has("difficulty")' "$finding_file" >/dev/null 2>&1; then
    field_problem difficulty-key-use-grade 'name the key `grade`, not `difficulty`'
  fi
  if [ "$tier" = investigate ]; then
    [ -n "$investigate_question" ] || field_problem missing-investigate-question 'an investigate severity needs a non-empty `investigate_question`'
    [ -n "$investigate_settled_by" ] || field_problem missing-investigate-settled-by 'an investigate severity needs a non-empty `investigate_settled_by`'
  elif [ -n "$tier" ] && jq -e '(.investigate_question // "") != "" or (.investigate_settled_by // "") != ""' "$finding_file" >/dev/null 2>&1; then
    field_problem investigate-fields-on-graded-finding 'only an investigate severity takes `investigate_question` and `investigate_settled_by`'
  fi
  [ -z "$first_field_problem" ] || finish_failed "$first_field_problem"
}

cmd_file() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --finding | --outcome-file | --repo | --disposition)
        [ "$#" -ge 2 ] || die_usage "$1 needs a value"
        case "$1" in
          --finding) finding_file="$2" ;;
          --outcome-file) outcome_file="$2" ;;
          --repo) repo="$2" ;;
          --disposition) disposition="$2" ;;
        esac
        shift 2
        ;;
      --key-only)
        key_only_arguments=(--key-only)
        shift
        ;;
      # gaia:maintainer-only:start
      --source-branch)
        [ "$#" -ge 2 ] && [ -n "$2" ] || die_usage "$1 needs a value"
        source_branch_flag="$2"
        shift 2
        ;;
      # gaia:maintainer-only:end
      *) die_usage "unknown argument $1" ;;
    esac
  done
  [ -n "$finding_file" ] || die_usage "file needs --finding"
  [ -n "$outcome_file" ] || die_usage "file needs --outcome-file"
  case "$disposition" in
    file | divert) ;;
    *) die_usage "--disposition must be file or divert" ;;
  esac
  jq -e 'type == "object"' "$finding_file" >/dev/null 2>&1 || die_input "cannot read $finding_file as a JSON object"
  jq -e '(.path | type == "string" and . != "") and (.line | type == "number" and . == floor and . >= 0)' "$finding_file" >/dev/null 2>&1 \
    || die_input "$finding_file needs a non-empty string path and an integer line"
  jq -e '.member | type == "string" and . != ""' "$finding_file" >/dev/null 2>&1 \
    || die_input "$finding_file needs a non-empty string member"

  make_work_directory
  member="$(jq -r '.member // ""' "$finding_file")"
  finding_path="$(jq -r '.path' "$finding_file")"
  finding_line="$(jq -r '.line | floor | tostring' "$finding_file")"
  finding_class_text="$(jq -r 'if (.finding_class | type) == "string" then .finding_class else "" end' "$finding_file")"
  security_trigger="$(screen_trigger "$finding_file")" || die_input "cannot screen $finding_file"

  local key_class="$finding_class_text"
  class_is_well_formed "$key_class" || key_class="holistic/unclassified"
  wrapped_key="<!-- gaia-debt-key: v1 class=$key_class path=$finding_path line=$finding_line -->"
  key_hash="$(sha256_of_text "$wrapped_key")" || exit 3
  retry_file="$(dirname "$outcome_file")/filing-retry/$key_hash.json"

  # gaia:maintainer-only:start
  # shellcheck source=/dev/null disable=SC2154
  # The library is release-excluded, so shellcheck has nothing to follow here.
  if . "$script_directory/debt-source-lib.sh" 2>/dev/null; then
    gaia_debt_source_resolve "$finding_file" "$source_branch_flag" "$script_directory" sha256_of_text
    source_line="$gaia_debt_source_line_text"
  fi
  # gaia:maintainer-only:end

  root="$(bash "$script_directory/main-root-lib.sh")" || die_input "cannot resolve the working root"

  local sensitive=0
  if [ -n "$security_trigger" ] || [ "$disposition" = divert ]; then
    sensitive=1
    [ -n "$security_trigger" ] || security_trigger="caller-divert"
  fi

  [ "$disposition" = divert ] && finish_diverted "$security_trigger"

  if [ "$sensitive" -eq 0 ]; then
    case "$(gaia_authorship_site_state "$authorship_subject" "$finding_path" "$finding_line")" in
      authored) finish_refused_authored ;;
      unknown) authorship_note=unchecked ;;
    esac
  fi

  local title failure_mode suggested_fix tier grade footprint audience=""
  title="$(jq -r '.title // ""' "$finding_file")"
  failure_mode="$(jq -r '.failure_mode // ""' "$finding_file")"
  suggested_fix="$(jq -r '.suggested_fix // ""' "$finding_file")"
  tier="$(severity_label "$finding_file")"
  grade="$(jq -r '.grade // ""' "$finding_file")"
  footprint="$(jq -r '.footprint // ""' "$finding_file")"
  # gaia:maintainer-only:start
  audience="$(jq -r '.audience // ""' "$finding_file")"
  # gaia:maintainer-only:end
  local investigate_question investigate_settled_by
  investigate_question="$(investigate_field "$finding_file" investigate_question)"
  investigate_settled_by="$(investigate_field "$finding_file" investigate_settled_by)"
  [ "$sensitive" -eq 1 ] || check_fields

  if [ -z "$repo" ]; then
    gh_output="$(cd "$root" && gh repo view --json nameWithOwner --jq .nameWithOwner 2>"$work_directory/gh-error")"
    gh_status=$?
    gh_error="$(cat "$work_directory/gh-error" 2>/dev/null)"
    if [ "$gh_status" -eq 0 ] && [ -n "$gh_output" ]; then
      repo="$gh_output"
    elif [ "$sensitive" -eq 1 ]; then
      finish_diverted "$security_trigger"
    elif [ "$gh_status" -eq 0 ]; then
      gh_call="gh repo view"
      report_transient "returned no nameWithOwner"
      finish_transient
    else
      gh_call="gh repo view"
      case "$(classify_gh_failure)" in
        absent) finish_absent ;;
        *) finish_transient ;;
      esac
    fi
  fi

  if [ "$sensitive" -eq 1 ]; then
    repo_is_private "$repo" || finish_diverted "$security_trigger"
  fi

  local probe_answer
  probe_answer="$(probe_backend "$repo")"
  case "$probe_answer" in
    present) ;;
    absent)
      [ "$sensitive" -eq 1 ] && finish_diverted "$security_trigger"
      finish_absent
      ;;
    *)
      [ "$sensitive" -eq 1 ] && finish_diverted "$security_trigger"
      finish_transient
      ;;
  esac

  if ! fetch_lists; then
    [ "$sensitive" -eq 1 ] && finish_diverted "$security_trigger"
    finish_transient
  fi
  local dedup_json dedup_status matched_number
  dedup_json="$(bash "$script_directory/debt-dedup.sh" --path "$finding_path" --line "$finding_line" \
    --open-json "$work_directory/open.json" --closed-json "$work_directory/closed.json" \
    ${key_only_arguments[@]+"${key_only_arguments[@]}"} 2>"$work_directory/dedup-error")"
  dedup_status=$?
  case "$dedup_status" in
    0) ;;
    1)
      matched_number="$(printf '%s' "$dedup_json" | jq -r '.number')"
      finish_matched "$matched_number"
      ;;
    *)
      [ "$sensitive" -eq 1 ] && finish_diverted "$security_trigger"
      finish_failed "dedup-unavailable"
      ;;
  esac

  # A security-class finding waits until here for its field check: above, a
  # repository that does not read PRIVATE, or a failed probe or dedup, saves it
  # on this machine even with a field missing.
  [ "$sensitive" -eq 0 ] || check_fields

  local body_file="$work_directory/issue-body.md"
  {
    printf '%s\n' "$wrapped_key"
    # gaia:maintainer-only:start
    [ -z "$source_line" ] || printf '%s\n' "$source_line"
    # gaia:maintainer-only:end
    printf '\n'
    # shellcheck disable=SC2016
    printf '**Location:** `%s:%s`\n\n' "$finding_path" "$finding_line"
    printf '## Problem\n\n%s\n\n' "$failure_mode"
    printf '## Fix\n\n%s\n' "$suggested_fix"
    if [ "$tier" = investigate ]; then
      printf '\n<!-- gaia-investigate: v1 -->\n'
      printf '**Question:** %s\n' "$investigate_question"
      printf '**Settled by:** %s\n' "$investigate_settled_by"
    fi
  } >"$body_file"

  local labels_csv="tech-debt,severity:$tier" label_arguments
  label_arguments=(--label tech-debt --label "severity:$tier")
  if [ -n "$footprint" ]; then
    labels_csv="$labels_csv,footprint:$footprint"
    label_arguments+=(--label "footprint:$footprint")
  fi
  if [ -n "$audience" ]; then
    labels_csv="$labels_csv,audience:$audience"
    label_arguments+=(--label "audience:$audience")
  fi
  if [ -n "$grade" ]; then
    labels_csv="$labels_csv,difficulty:$grade"
    label_arguments+=(--label "difficulty:$grade")
  fi

  local metadata_report
  if ! metadata_report="$(bash "$script_directory/check-debt-issue-metadata.sh" --pre-file --labels "$labels_csv" --body-file "$body_file" 2>&1)"; then
    printf '%s\n' "$metadata_report" >&2
    finish_failed "metadata-check"
  fi

  # Exit 1 is a full queue, a refusal; exit 2 is a tracker that could not be
  # read, advisory, because refusing every filing while it is unreachable loses
  # findings. Either way its stderr reaches the caller, since the refusal names
  # the open investigations a filer can resolve instead.
  local cap_report cap_status=0
  cap_report="$(bash "$script_directory/check-debt-issue-metadata.sh" --investigate-cap --labels "$labels_csv" --repo "$repo" 2>&1)" || cap_status=$?
  case "$cap_status" in
    0) ;;
    1)
      printf '%s\n' "$cap_report" >&2
      finish_failed "investigate-cap"
      ;;
    *) printf '%s\n' "$cap_report" >&2 ;;
  esac

  run_gh label list --repo "$repo" --limit 200 --json name --jq '.[].name'
  [ "$gh_status" -eq 0 ] || { [ "$sensitive" -eq 1 ] && finish_diverted "$security_trigger"; report_transient "$gh_error"; finish_transient; }
  local present_labels="$gh_output"

  # The last gh call before the first write.
  if [ "$sensitive" -eq 1 ]; then
    repo_is_private "$repo" || finish_diverted "$security_trigger"
  fi

  local wanted_label wanted_labels create_attempted=0
  wanted_labels="$(printf '%s' "$labels_csv" | tr ',' '\n')"
  while IFS= read -r wanted_label; do
    printf '%s\n' "$present_labels" | grep -qixF -e "$wanted_label" && continue
    create_attempted=1
    gh label create "$wanted_label" --repo "$repo" >/dev/null 2>&1 || true
  done <<<"$wanted_labels"

  # `gh issue create` rejects a label the repository lacks. A create also fails
  # when a concurrent run made the label first, so only this second read says a
  # label is missing. It reaches past the first page and, like GitHub, ignores case.
  if [ "$create_attempted" -eq 1 ]; then
    run_gh label list --repo "$repo" --limit 1000 --json name --jq '.[].name'
    [ "$gh_status" -eq 0 ] || { [ "$sensitive" -eq 1 ] && finish_diverted "$security_trigger"; report_transient "$gh_error"; finish_transient; }
    present_labels="$gh_output"
    local missing_required="" dropped_notes=""
    label_arguments=()
    while IFS= read -r wanted_label; do
      if printf '%s\n' "$present_labels" | grep -qixF -e "$wanted_label"; then
        label_arguments+=(--label "$wanted_label")
        continue
      fi
      case "$wanted_label" in
        tech-debt | severity:*) missing_required="$missing_required $wanted_label" ;;
        *) dropped_notes="${dropped_notes}label $wanted_label is missing; filing without it"$'\n' ;;
      esac
    done <<<"$wanted_labels"
    # Without tech-debt the duplicate check, /gaia-debt and the debt count miss the
    # issue; without a severity label /gaia-debt ranks it as minor.
    if [ -n "$missing_required" ]; then
      printf 'missing label(s):%s. Have someone with label write access create them (.gaia/cli/gaia labels sync), then file again.\n' "$missing_required" >&2
      # Not finish_failed: that drops a retained copy this message asks to refile.
      append_outcome failed null ""
      printf 'failed label-missing\n'
      exit 1
    fi
    # Printed only past the refusal above, so no line claims a filing that stops.
    printf '%s' "$dropped_notes" >&2
  fi

  local created_url
  if ! created_url="$(gh issue create --repo "$repo" --title "$title" ${label_arguments[@]+"${label_arguments[@]}"} --body-file "$body_file" 2>"$work_directory/create-error")"; then
    printf 'file-tech-debt: create: %s\n' "$(cat "$work_directory/create-error")" >&2
    finish_failed "create"
  fi

  # Verify by the number the create returned, not by re-listing: the
  # label-filtered issue list lags a fresh create, while a read by number does
  # not, so a list read here reports a filed issue as missing.
  local verified_number
  verified_number="$(printf '%s\n' "$created_url" | sed -n 's#^https://.*/issues/\([0-9][0-9]*\)$#\1#p' | tail -n 1)"
  [ -n "$verified_number" ] || finish_failed "verify-after-file-number"
  run_gh issue view "$verified_number" --repo "$repo" --json body
  [ "$gh_status" -eq 0 ] || finish_failed "verify-after-file-fetch"
  printf '%s' "$gh_output" | jq -e --arg key "$wrapped_key" '(.body // "") | contains($key)' >/dev/null 2>&1 \
    || finish_failed "verify-after-file-missing"

  # Best-effort: nudge the statusline debt count to recompute.
  { mkdir -p "$root/.gaia/local/debt" && : >"$root/.gaia/local/debt/refresh-requested"; } 2>/dev/null || true

  finish_filed "$verified_number"
}

[ "$#" -ge 1 ] || die_usage "usage: file-tech-debt.sh probe|screen|screen-text|file ..."
subcommand="$1"
shift
case "$subcommand" in
  probe) cmd_probe "$@" ;;
  screen) cmd_screen "$@" ;;
  screen-text) cmd_screen_text "$@" ;;
  file) cmd_file "$@" ;;
  *) die_usage "unknown subcommand $subcommand" ;;
esac
