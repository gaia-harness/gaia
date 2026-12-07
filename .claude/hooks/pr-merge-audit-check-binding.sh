#!/usr/bin/env bash
# pr-merge-audit-check-binding.sh: which pull request the gated merge names, and the audit record check for that pull request's head.
#
# pr-merge-audit-check.sh sources it from its own directory; it is never run on
# its own. It reads the parent's globals ($command_line, $sha, $root,
# $gate_arm_note), the libraries the parent loaded, and resolve_pr_record from
# the bypass sibling. $root is the main checkout, which the parent derives
# through main-root-lib.sh (gaia_resolve_main_root); the record lives there,
# never in the acting worktree.
#
# Bash 3.2 compatible (macOS-default bash).

# shellcheck disable=SC2034,SC2154  # the gate globals cross files: the parent and the other siblings set and read them

# gate_merge_command_readable: can this gate read the merge command exactly?
#
# Everything read about the command comes from the shared scanner in
# repo-scope.sh, never from a parser written here. Two hand-rolled readings were
# tried and both were wrong in the permitting direction: skipping options by
# their leading `-` read a value-taking flag's SEPARATED value as the
# positional (`gh pr merge --body <n> <other>`), and counting the literal
# `gh pr merge` phrase missed spellings that break it (`gh pr "merge" <n>`).
#
# The scanner tokenizes the way the shell does, so it answers which reference
# the merge names and whether a separator or comment put another command beside
# it. Whether an EXPANSION smuggled one in is not a question about words, so the
# allowlist below admits only the bytes a merge invocation needs and denies
# every other one, including `$`, a backtick, every bracket, both quotes and
# every separator. An allowlist rather than a list of substitution spellings:
# which text makes a shell run a command depends on the shell and its version
# (zsh's `=(...)`, bash 5.3's `${ ...; }`), so no enumeration is complete. Blunt
# in the deny direction only: a quoted subject denies. The separator conjunct is
# subsumed by the allowlist today and kept so a future widening of the set
# cannot take the separator guarantee with it.
gate_merge_command_readable() {
  gaia_scan_gh_merge "$command_line" || return 1
  [ "$GAIA_FIRST_COMMAND_CLOSED" -eq 0 ] || return 1
  case "$command_line" in
    *[!A-Za-z0-9_\ /.,:@=+-]*) return 1 ;;
  esac
  return 0
}

# gate_command_names_the_record_pr: does the merge name the current branch's
# pull request, the one resolve_pr_record read? Both bypasses read that record,
# so without this they prove only "this checkout is on a pull request", never
# "on the one being merged". No positional is gh's current-branch default, the
# same pull request. A branch name or URL denies rather than resolve one: a
# bypass is a relaxation, so an unconfirmable target must not clear it.
gate_command_names_the_record_pr() {
  gate_merge_command_readable || return 1
  [ -n "$GAIA_GH_MERGE_REFERENCE" ] || return 0
  case "$GAIA_GH_MERGE_REFERENCE" in
    *[!0-9]*) return 1 ;;
  esac
  resolve_pr_record
  [ -n "$pr_record_number" ] || return 1
  [ "$GAIA_GH_MERGE_REFERENCE" = "$pr_record_number" ]
}

# The spelling a merge needs, shared by every deny that blames the command.
gate_spelling_help="Run the merge as its own command, the first and only one in its tool call,
naming the pull request by bare number or by nothing (the current branch's):
  gh pr merge <N> --squash
A separator, a comment, a flag shape the command scanner declines to model, a
branch name or URL in place of a number, or any byte outside the small set a
merge invocation needs each deny on their own. A quoted flag value is the
common case: drop it, or set it on the pull request before merging."

# gate_deny_unbound_bypass <what qualifies>: the deny for a bypass whose
# content qualified and whose command binding alone failed. The record deny
# would be false here: its remedy, an audit run, produces a record this pull
# request never owed while the respelled merge still binds the same way.
gate_deny_unbound_bypass() {
  local qualification="$1" record
  resolve_pr_record
  record="${pr_record_number:-<no pull-request record>}"
  gate_emit_deny "PR merge gate: this checkout's pull request ${record} needs no audit (${qualification}), but this gate could not bind the merge command to that pull request, so the bypass did not fire.

  Merge names:         ${GAIA_GH_MERGE_REFERENCE:-no target this gate could read}
  This checkout is on: ${record}

${gate_spelling_help}

To merge a different pull request, check out its branch so this gate reads
that pull request's own diff."
}

# gate_empty_is_decisive: may an EMPTY base-to-HEAD range clear the
# out-of-scope bypass on its own? The trust conjunct is the shared library's.
# The rest bind the relaxation to the pull-request record and the command: this
# gate scopes its range to LOCAL HEAD, so on a synced default branch, where the
# merge base IS HEAD, the range is empty and would otherwise clear
# `gh pr merge <N>` for an arbitrary unaudited pull request. A `pr-record` anchor
# means the base was taken against the pull request's own base branch; HEAD at
# the record's head means this checkout is on that pull request; the command
# binding means it is the one being merged.
gate_empty_is_decisive() {
  audit_provenance_empty_is_decisive "$gate_trust" || return 1
  [ "$gate_anchor" = "pr-record" ] || return 1
  [ -n "$pr_record_head" ] || return 1
  [ "$pr_record_head" = "$sha" ] || return 1
  gate_command_names_the_record_pr || return 1
  return 0
}

# gate_require_clean_record: return when the audit driver's record for the
# named pull request's current head says clean; otherwise print the deny and
# exit. The head comes from GitHub (`gh pr view <n>`), never local HEAD: the
# merge lands what GitHub holds, and a push after the audit must need a new one.
# The record's own `pr` and `head` fields are compared too, so a record copied
# or renamed onto another head's path does not clear it.
gate_require_clean_record() {
  local number head record_file record_pr record_head record_verdict record_reason
  local run_hint

  if ! gate_merge_command_readable; then
    gate_emit_deny "PR merge gate: this gate cannot read the merge command well enough to tell which pull request it targets, so it cannot check that pull request's audit record.

${gate_spelling_help}"
  fi

  if [ -n "$GAIA_GH_MERGE_REFERENCE" ]; then
    case "$GAIA_GH_MERGE_REFERENCE" in
      *[!0-9]*)
        gate_emit_deny "PR merge gate: the merge names '${GAIA_GH_MERGE_REFERENCE}', not a pull request number, and this gate checks a record only for a number it can read exactly.

${gate_spelling_help}"
        ;;
    esac
    number="$GAIA_GH_MERGE_REFERENCE"
  else
    resolve_pr_record
    number="$pr_record_number"
    [ -n "$number" ] || gate_emit_deny "PR merge gate: the merge names no pull request and gh returned none for the current branch, so there is no audit record to check. Check gh (\`gh auth status\`, the network), or name the pull request by number, and retry."
  fi

  run_hint="Run the audit, \`<main checkout>/.gaia/cli/gaia audit run --pr ${number}\` (wiki/concepts/PR Merge Workflow.md, ## Run the audit), and merge once its last line reads \`audit clean\`."

  # gh has no request timeout and the harness lets a timed-out hook's merge
  # through, so a head the pull-request record already read for this same
  # number is reused rather than fetched again (resolve_pr_record's memo).
  head=""
  if [ -n "$pr_record_read" ] && [ "$pr_record_number" = "$number" ] && [ -n "$pr_record_head" ]; then
    head="$pr_record_head"
  else
    command -v gh >/dev/null 2>&1 && head=$(gh pr view "$number" --json headRefOid --jq .headRefOid 2>/dev/null) || head=""
  fi
  [[ $head =~ ^[0-9a-f]{40}$ ]] || gate_emit_deny "PR merge gate: cannot read a full commit sha for the head of pull request ${number} from GitHub (got '${head}'), so it cannot find that head's audit record, and it denies. Check gh (\`gh auth status\`, the network) and retry."

  record_file="${root}/.gaia/local/protected/audit/record-${head}.json"
  if [ ! -f "$record_file" ]; then
    gate_emit_deny "PR merge gate: pull request ${number} has no audit record for its head ${head:0:12} (${record_file} is missing). An audit of an earlier head does not count: a push after the audit needs a new one.

${run_hint}"
  fi

  record_pr="" record_head="" record_verdict="" record_reason=""
  # One read of the four fields. The separator is the unit separator, not a tab:
  # a whitespace IFS collapses an empty field and would shift the ones after it.
  IFS=$'\037' read -r record_pr record_head record_verdict record_reason < <(jq -r 'select(type == "object" and (.pr | type) == "number" and (.head | type) == "string" and (.verdict | type) == "string") | [(.pr | tostring), .head, .verdict, (.reason // "" | tostring)] | join("\u001f")' "$record_file" 2>/dev/null)
  if [ -z "$record_pr" ]; then
    gate_emit_deny "PR merge gate: the audit record ${record_file} does not parse as a record, so it denies. Only the audit driver writes it.

${run_hint}"
  fi

  if [ "$record_pr" != "$number" ]; then
    gate_emit_deny "PR merge gate: the audit record for head ${head:0:12} names pull request ${record_pr}, not ${number}, so it does not clear this merge.

${run_hint}"
  fi
  if [ "$record_head" != "$head" ]; then
    gate_emit_deny "PR merge gate: the audit record at ${record_file} names head ${record_head:0:12}, not ${head:0:12}, so it does not clear this merge.

${run_hint}"
  fi
  if [ "$record_verdict" != clean ]; then
    gate_emit_deny "PR merge gate: the audit of pull request ${number} at head ${head:0:12} ended ${record_verdict}, not clean: ${record_reason:-no reason recorded}. Report it to the user; do not merge. Fix and push the cause, unless the run was interrupted, then run the audit again.

${run_hint}"
  fi
  return 0
}
