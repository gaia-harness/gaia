#!/usr/bin/env bash
# pr-merge-audit-check-binding.sh: which pull request the gated merge names, and the audit record check for that pull request's head.
#
# pr-merge-audit-check.sh sources it from its own directory; it is never run on
# its own. It reads the parent's globals ($command_line, $sha, $root,
# $gate_arm_note), the libraries the parent loaded, gate_gh_failure_hint from
# the github sibling, gate_allow_merge from the approval sibling, and
# resolve_pr_record, gate_deny_stale_head_bypass and the *_unbound flags from the
# bypass sibling. $root is
# the main checkout, which the parent derives through main-root-lib.sh
# (gaia_resolve_main_root); the record lives there, never in the acting worktree.
#
# .gaia/scripts/pr-review-gate.sh sources it too, only to run
# gate_require_clean_record: it stubs gate_merge_command_readable,
# gate_merge_flags_bind_head, gate_gh_failure_hint, gate_emit_deny and
# resolve_pr_record, and it sets that function's globals and loads
# audit-scope.sh itself. A rename of any of them, or a new parent global or
# library the record check uses, breaks that caller.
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
# pull request, the one resolve_pr_record read? Every bypass reads that record,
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

# gate_merge_flags_bind_head <number> <head> [<head label>]: deny a merge
# command whose `--match-head-commit` names a head other than <head>, the head
# the record or the bypass cleared, or that runs `--auto` without that flag. An empty <number>
# (a bypass whose pull request record carried none) leaves the number out of
# the suggested command, since gh takes no prose in that slot. <head label>
# names what cleared <head>; a bypass passes its own, because "the audited
# head" sends the reader to an audit the bypass says is not owed. Auto-merge lands
# whatever head the pull request holds when its checks pass, and a push after
# this check would merge a head no audit cleared. A plain merge without the
# flag is bound only by the moment between this check and gh's call, a race
# this gate accepts. Both flags come from the shared scanner, which knows
# which flags take a value: a `--match-head-commit=<head>` word that is a
# subject's value binds nothing, and `--auto=true` is still auto. A command the
# scanner cannot read denies here too, so no caller can reach the binding
# without it.
gate_merge_flags_bind_head() {
  local number="$1" expected_head="$2" head_label="${3:-the audited head}" auto match pull_request command_number=""
  pull_request="the current branch's pull request"
  if [ -n "$number" ]; then
    pull_request="pull request ${number}" command_number=" ${number}"
  fi
  gate_merge_command_readable || gate_emit_deny "PR merge gate: this gate cannot read the merge command well enough to tell whether it binds the head of ${pull_request}.

${gate_spelling_help}"
  auto="$GAIA_GH_MERGE_AUTO" match="$GAIA_GH_MERGE_MATCH_HEAD"
  if [ -n "$match" ] && [ "$match" != "$expected_head" ]; then
    gate_emit_deny "PR merge gate: the merge names --match-head-commit ${match}, but ${head_label} of ${pull_request} is ${expected_head}, so it does not clear this merge. Name ${head_label}:
  gh pr merge${command_number} --squash --match-head-commit ${expected_head}"
  fi
  if [ "$auto" -eq 1 ] && [ -z "$match" ]; then
    gate_emit_deny "PR merge gate: --auto merges whatever head ${pull_request} holds when its checks pass, so it must name ${head_label}:
  gh pr merge${command_number} --auto --squash --match-head-commit ${expected_head}"
  fi
  return 0
}

# gate_require_readable_path_classes <number> <head> <base>: deny when the pull
# request's own copy of the path classes does not read, since every later pull
# request would then lose the bypasses that read them and, for a copy that is there
# but invalid, fail the audit's preflight. The copy comes from <head>, never the
# acting tree: a merge named by number can run from a checkout on another
# branch. It is held to the reader it merges with: the class keys come from
# <head>'s audit-scope.sh, read as text and never run. A <head> whose read rules
# differ from the loaded ones, or whose keys are not on one line, is not judged. A head that carries no copy
# denies only when <base>, the merge base the audit reviewed from, has one, so a
# branch older than the file still merges. A head this checkout does not hold is
# not read. The caller has loaded audit-scope.sh.
gate_require_readable_path_classes() {
  local number="$1" head="$2" base="$3" classes_path=.gaia/audit/path-classes.json classes_copy reader_text reader_keys="" reason=""
  git -C "$root" cat-file -e "${head}^{commit}" 2>/dev/null || return 0
  if git -C "$root" cat-file -e "${head}:${classes_path}" 2>/dev/null; then
    if reader_text="$(git -C "$root" show "${head}:.claude/hooks/lib/audit-scope.sh" 2>/dev/null)"; then
      case "$reader_text" in *"$_AUDIT_SCOPE_CLASSES_JQ"*) ;; *) return 0 ;; esac
      reader_keys="$(sed -n 's/^_AUDIT_SCOPE_CLASS_KEYS=(\(.*\))$/\1/p' <<<"$reader_text")"
      [ -n "$reader_keys" ] || return 0
    fi
    classes_copy="$(mktemp "${TMPDIR:-/tmp}/pr-merge-gate-classes.XXXXXX")" || gate_emit_deny "PR merge gate: cannot create a temporary file to check pull request ${number}'s ${classes_path}, so it denies. Retry."
    git -C "$root" show "${head}:${classes_path}" >"$classes_copy" 2>/dev/null
    reason="$(
      [ -z "$reader_keys" ] || IFS=' ' read -r -a _AUDIT_SCOPE_CLASS_KEYS <<<"$reader_keys"
      audit_scope_read_classes "$classes_copy" "$classes_path" 2>&1 >/dev/null | head -n 1
    )"
    rm -f "$classes_copy"
  elif git -C "$root" cat-file -e "${base}:${classes_path}" 2>/dev/null; then
    reason="the branch removes ${classes_path}; restore it from its base branch"
  fi
  [ -z "$reason" ] || gate_emit_deny "PR merge gate: pull request ${number} would merge path classes that do not read: ${reason}. Once merged, every later pull request loses the audit bypasses that read them, and an invalid file also fails the audit's preflight. Fix the file on the branch, push, and run the audit again."
}

# gate_require_clean_record: return when the audit driver's record for the
# named pull request's current head says clean; otherwise print the deny and
# exit. The head comes from GitHub (`gh pr view <n>`), never local HEAD: the
# merge lands what GitHub holds, and a push after the audit must need a new one.
# The record's own `pr` and `head` fields are compared too, so a record copied
# or renamed onto another head's path does not clear it, and its `base`, the
# merge base the audit reviewed from, must lie on the pull request's current
# base branch, so a retarget after the audit needs a new one. Its `driver`,
# the bundle that wrote it, must be the main checkout's own `.gaia/cli/gaia`:
# a branch's changed driver, run from its worktree, does not clear a merge.
# The driver refuses to run from any other bundle; a process that forges the
# field still gets past this check, which reads only what the record says.
# A clean record whose route is `loop` denies: an older CLI wrote it for the
# `--loop` option, a flow the audit no longer has.
# A clean record still denies when the head's path classes do not read
# (gate_require_readable_path_classes).
gate_require_clean_record() {
  local number head base_ref pr_answer record_file record_pr record_head record_base record_verdict record_reason
  local record_driver record_route main_driver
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
    [ -n "$number" ] || gate_emit_deny "PR merge gate: the merge names no pull request and gh returned none for the current branch, so there is no audit record to check. $(gate_gh_failure_hint) Retry, or name the pull request by number."
  fi

  run_hint="Run the audit, \`<main checkout>/.gaia/cli/gaia audit run --pr ${number}\` (wiki/concepts/PR Merge Workflow.md, ## Run the audit), and merge once its last line reads \`audit clean\`."

  # A head and base the pull-request record already read for this same number
  # are reused rather than fetched again (resolve_pr_record's memo): each gh
  # call can cost the whole per-call bound on a hung network.
  head="" base_ref=""
  if [ -n "$pr_record_read" ] && [ "$pr_record_number" = "$number" ] && [ -n "$pr_record_head" ]; then
    head="$pr_record_head"
    base_ref="$pr_record_base"
  else
    pr_answer=$(gh pr view "$number" --json headRefOid,baseRefName --jq '.headRefOid + " " + .baseRefName' 2>/dev/null) || pr_answer=""
    read -r head base_ref <<<"$pr_answer" || true
  fi
  [[ $head =~ ^[0-9a-f]{40}$ ]] || gate_emit_deny "PR merge gate: cannot read a full commit sha for the head of pull request ${number} from GitHub (got '${head}'), so it cannot find that head's audit record, and it denies. $(gate_gh_failure_hint) Retry."

  record_file="${root}/.gaia/local/protected/audit/record-${head}.json"
  if [ ! -f "$record_file" ]; then
    gate_emit_deny "PR merge gate: pull request ${number} has no audit record for its head ${head:0:12} (${record_file} is missing). An audit of an earlier head does not count: a push after the audit needs a new one.

${run_hint}"
  fi

  record_pr="" record_head="" record_base="" record_verdict="" record_reason="" record_driver="" record_route=""
  # One read of every field. The separator is the unit separator, not a tab:
  # a whitespace IFS collapses an empty field and would shift the ones after it.
  IFS=$'\037' read -r record_pr record_head record_base record_verdict record_driver record_route record_reason < <(jq -r 'select(type == "object" and (.pr | type) == "number" and (.head | type) == "string" and (.base | type) == "string" and (.verdict | type) == "string") | [(.pr | tostring), .head, .base, .verdict, (.driver // "" | tostring), (.route // "" | tostring), (.reason // "" | tostring)] | join("\u001f")' "$record_file" 2>/dev/null)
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
  if [ "$record_route" = loop ]; then
    gate_emit_deny "PR merge gate: the audit record for head ${head:0:12} came from the removed \`--loop\` option, not from the audit that clears a merge.

${run_hint}"
  fi
  # Both sides resolve symlinks, as the driver does when it records its path.
  main_driver="$(cd "${root}/.gaia/cli" 2>/dev/null && printf '%s/gaia' "$(pwd -P)")" || main_driver=""
  if [ -z "$main_driver" ] || [ "$record_driver" != "$main_driver" ]; then
    gate_emit_deny "PR merge gate: the audit record for head ${head:0:12} was written by '${record_driver:-no recorded driver}', not the main checkout's own driver ${main_driver:-<main checkout>/.gaia/cli/gaia}, so it does not clear this merge. A branch's own bundle may audit differently from the one that merged.

${run_hint}"
  fi
  # The ancestry test reads the main checkout's remote-tracking ref, which the
  # driver fetched for this audit; a ref that is missing denies.
  if [ -z "$base_ref" ] || ! [[ $record_base =~ ^[0-9a-f]{40}$ ]] \
     || ! git -C "$root" merge-base --is-ancestor "$record_base" "refs/remotes/origin/${base_ref}" 2>/dev/null; then
    gate_emit_deny "PR merge gate: the audit of pull request ${number} reviewed from merge base ${record_base:0:12}, which is not on its base branch '${base_ref:-unreadable}' (origin/${base_ref:-?}). The pull request was retargeted after the audit, or that branch is not fetched, so the audit did not review what this merge lands. Run \`git fetch origin ${base_ref:-<base>}\` if it is not fetched, and retry; otherwise run the audit again.

${run_hint}"
  fi
  gate_merge_flags_bind_head "$number" "$head"
  gate_require_readable_path_classes "$number" "$head" "$record_base"
  return 0
}

# gate_relay_record_decision <decision> <exit status>: print the deny a
# subshell run of gate_require_clean_record produced, and exit. A subshell that
# died before printing one (a `set -u` abort, a jq failure, a killed child)
# leaves no deny, and relayed as is its blank line would reach the harness as
# an allow, so the gate denies instead.
gate_relay_record_decision() {
  if [ "$(jq -r '.hookSpecificOutput.permissionDecision // empty' <<<"$1" 2>/dev/null)" = deny ]; then
    printf '%s\n' "$1"
    exit 0
  fi
  gate_emit_deny "PR merge gate: the audit record check for this merge failed (exit $2) before it reached a decision, so the gate denies rather than allow a merge nothing checked. Retry the merge; if this repeats, report it as a gate defect."
}

# gate_decide_unbound_bypass: decide a merge whose bypass qualified but did
# not bind, and exit; return when no bypass is in that state. Such a bypass
# says nothing about the pull request the merge names, which may hold a clean
# record of its own (another pull request merged from this checkout, or this
# one's moved head). The record check decides first, in a subshell so its deny
# does not end the hook: only the word `cleared` is its allow, never empty
# output. The unbound or stale-head deny replaces only the no-record deny (its
# remedy, an audit, is not owed) and the unreadable-target denies (the binding
# failure itself). Any other record deny (parked, --auto naming no head,
# unfetched base) names its own fix, so it stands.
gate_decide_unbound_bypass() {
  if [ "$exempt_unbound" -eq 1 ] || [ "$out_of_scope_unbound" -eq 1 ] || [ "$chore_deps_unbound" -eq 1 ] || [ "$bypass_head_unbound" -eq 1 ]; then
    _gate_record_decision_exit=0
    _gate_record_decision="$(gate_require_clean_record && printf cleared)" || _gate_record_decision_exit=$?
    if [ "$_gate_record_decision_exit" -eq 0 ] && [ "$_gate_record_decision" = cleared ]; then
      gate_allow_merge
    fi
    case "$_gate_record_decision" in
      *' has no audit record for its head '* \
        | *'cannot read the merge command well enough to tell which pull request it targets'* \
        | *'not a pull request number, and this gate checks a record only'*) ;;
      *) gate_relay_record_decision "$_gate_record_decision" "$_gate_record_decision_exit" ;;
    esac
    if [ "$exempt_unbound" -eq 1 ]; then
      gate_deny_unbound_bypass 'it changes only comments, docs or class names'
    fi
    if [ "$out_of_scope_unbound" -eq 1 ]; then
      gate_deny_unbound_bypass 'every path it changes is outside audit scope'
    fi
    if [ "$chore_deps_unbound" -eq 1 ]; then
      gate_deny_unbound_bypass 'a chore(deps) pull request confined to dependency manifests'
    fi
    gate_deny_stale_head_bypass 'it changes only comments, docs or class names, is out of audit scope, or is a manifest-only chore(deps) bump'
  fi
}

# gate_deny_unclean_bypass_record: a bypass never stamps success over the
# driver's own verdict for the same head. When an audit of local HEAD parked
# or was interrupted, its failure stands and the merge denies; a record that
# does not parse denies too. No record lets the bypass go on.
# A clean record ends the bypass: gate_require_clean_record checks it in full
# and allows or denies, with no PR review and no stamp, since the review covers
# only the head it ran on and the driver posts its own status. This is how a
# commit made after the review is cleared: the driver writes the record in the
# protected folder, which block-audit-loop-write.sh denies to Claude's tools.
gate_deny_unclean_bypass_record() {
  local record_file="${root}/.gaia/local/protected/audit/record-${sha}.json" record_verdict
  [ -f "$record_file" ] || return 0
  record_verdict="$(jq -r 'if type == "object" and (.verdict | type) == "string" then .verdict else "" end' "$record_file" 2>/dev/null)" || record_verdict=""
  if [ "$record_verdict" = clean ]; then
    gate_require_clean_record
    gate_allow_merge
  fi
  gate_emit_deny "PR merge gate: this pull request needs no audit, but an audit of its head ${sha:0:12} ended ${record_verdict:-with a record that does not parse} (${record_file}), and a bypass does not override that verdict. Report it to the user; do not merge. Fix and push the cause, or run the audit again until it ends clean, then retry."
}
