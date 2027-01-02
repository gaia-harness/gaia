#!/usr/bin/env bash
# pr-merge-audit-check-bypass.sh: the pull-request record, the exempt, out-of-scope and chore(deps) bypasses, and the bypass status stamp.
#
# pr-merge-audit-check.sh sources it from its own directory; it is never run on
# its own. It reads the parent's globals ($command_line, $sha, $tree_root,
# $gate_arm_note) and the libraries the parent loaded.
#
# Bash 3.2 compatible (macOS-default bash).

# shellcheck disable=SC2034,SC2154  # the gate globals cross files: the parent and the other siblings set and read them

# resolve_pr_record: read this pull request's record once into
# $pr_record_title, $pr_record_base, $pr_record_head, $pr_record_number,
# $pr_record_files, $pr_record_body, $pr_record_head_ref and $pr_record_url. Memoized on $pr_record_read, which is what distinguishes
# "not read yet" from "read, and the answer was nothing".
#
# One read rather than one per field. `gh` carries no request timeout of its
# own, so a second round-trip is a second OS-length stall on a blackholed
# network, and the memo is what keeps every consumer to the first one. Every
# failure (no gh, no auth, no PR for this branch, network error) leaves every
# field empty and each consumer takes its own no-answer path.
#
# The consumers are the bypasses, the bypass stamp, the PR review check, the
# approval question, gate_command_names_the_record_pr, and the record check's
# head and base when the merge names this same pull request.
#
# Every field is initialized HERE, at parent level, and that placement is
# load-bearing rather than cosmetic. This script runs under `set -uo
# pipefail`, and this function returns early before reaching any jq assignment
# on its two most common paths: no `gh` on PATH, and a `gh` that answers with
# nothing. A reader that dereferences $pr_record_head after either of those
# returns would trip `set -u` and kill the hook outright, so the gate would emit
# no JSON at all exactly where it owes a deny. Initializing inside the function
# body would not fix that; the early returns sit above it.
pr_record_read=""
pr_record_title=""
pr_record_base=""
pr_record_head=""
pr_record_number=""
pr_record_files=""
pr_record_body=""
pr_record_head_ref=""
pr_record_url=""
resolve_pr_record() {
  [ -z "$pr_record_read" ] || return 0
  pr_record_read=yes

  type -P gh >/dev/null 2>&1 || return 0
  pr_record=$(gh pr view --json title,baseRefName,headRefOid,headRefName,number,files,body,url 2>/dev/null || true)
  [ -n "$pr_record" ] || return 0

  # `// ""` so a JSON null reaches the callers as the same empty string an
  # absent record does; both are "no answer" and neither is a branch name nor a
  # commit sha. A record carrying no head sha (an older stub, a trimmed
  # response) therefore reads as no answer, which FAILS the record-bound
  # conjunction below rather than passing it by default.
  pr_record_title=$(printf '%s' "$pr_record" | jq -r '.title // ""' 2>/dev/null || true)
  pr_record_base=$(printf '%s' "$pr_record" | jq -r '.baseRefName // ""' 2>/dev/null || true)
  pr_record_head=$(printf '%s' "$pr_record" | jq -r '.headRefOid // ""' 2>/dev/null || true)
  pr_record_number=$(printf '%s' "$pr_record" | jq -r '.number // ""' 2>/dev/null || true)
  pr_record_files=$(printf '%s' "$pr_record" | jq -r '(.files // [])[] | .path // empty' 2>/dev/null || true)
  pr_record_body=$(printf '%s' "$pr_record" | jq -r '.body // ""' 2>/dev/null || true)
  pr_record_head_ref=$(printf '%s' "$pr_record" | jq -r '.headRefName // ""' 2>/dev/null || true)
  pr_record_url=$(printf '%s' "$pr_record" | jq -r '.url // ""' 2>/dev/null || true)
}

# gate_resolve_labels: set $gate_labels to the audit labels this diff carries,
# one per line, from the ACTING tree's resolver
# (.gaia/scripts/resolve-audit-members.sh), the same one PR Merge Workflow's
# out-of-scope rule names. An empty set is what lets the out-of-scope bypass
# fire. A resolver that is absent, not executable, or exits non-zero returns 1:
# an unanswerable label query is not an empty set, so neither bypass that reads
# the labels fires and the record check decides, which never needs the label set. The `cd` lives in
# a command substitution, so it never reaches the rest of the hook.
gate_labels=""
gate_resolve_labels() {
  local resolver_exit_status=0
  if [ ! -x "${tree_root}/.gaia/scripts/resolve-audit-members.sh" ]; then
    echo "PR merge gate: the audit label resolver is missing or not executable in the tree at ${tree_root}, so neither the out-of-scope nor the chore(deps) bypass can fire; the audit record decides." >&2
    return 1
  fi
  gate_labels="$( cd "$tree_root" && bash .gaia/scripts/resolve-audit-members.sh 2>/dev/null )" \
    || resolver_exit_status=$?
  [ "$resolver_exit_status" -eq 0 ] && return 0
  echo "PR merge gate: .gaia/scripts/resolve-audit-members.sh exited ${resolver_exit_status} for the tree at ${tree_root}, so neither the out-of-scope nor the chore(deps) bypass can fire; the audit record decides." >&2
  return 1
}

# gate_bypass_head_is_bound: does the pull request's recorded head equal local
# HEAD? The exempt and out-of-scope bypasses classify the ACTING tree's diff, so when
# another machine has pushed since, the head the remote would merge is not the
# one classified and the bypass would clear content nobody looked at. The
# chore(deps) bypass reads the record's title and file list but takes the same
# binding, so none fires when the recorded head differs from local HEAD. An
# empty recorded head is no answer: it fails without the flag and the record
# check decides. A differing head sets $bypass_head_unbound so the gate denies
# with the pull-or-push instruction rather than an unexplained record deny.
bypass_head_unbound=0
gate_bypass_head_is_bound() {
  resolve_pr_record
  [ -n "$pr_record_head" ] || return 1
  [ "$pr_record_head" = "$sha" ] && return 0
  bypass_head_unbound=1
  return 1
}

# chore(deps) bypass: PRs whose title matches `^chore\(deps(-dev)?\):` AND
# whose recorded file list is confined to a dependency manifest are
# pre-verified by the /update-deps wrapper's local quality gate (typecheck +
# lint + vitest + playwright + build), so the audit record requirement is
# waived for this PR class. The predicate itself lives in one place,
# .gaia/scripts/chore-deps-skip.sh, shared with the CI workflows that skip
# the same pull requests. A dep-bump PR that also
# carries a non-manifest path (a migration edit, a rebuilt bundle) does not
# waive; it needs a clean audit record.
#
# The title and file list come from the shared PR-record read above. On any
# failure (no gh, no auth, no PR for the current branch, network error, an
# empty file list, or an unresolved repo root) the bypass does not fire and the
# record check decides; the bypass is opt-in proof, not a fallback.
#
# Sets $chore_deps_unbound when the record qualifies and only the command
# binding fails, so a deny can name the spelling that binds instead of
# claiming the title or file list disqualified the pull request.
chore_deps_unbound=0
check_chore_deps_pr() {
  resolve_pr_record
  [ -n "$pr_record_title" ] || return 1
  # tree_root, not root: the predicate is executable code, so it comes from the
  # ACTING tree that carries it. root is the main checkout, which from a linked
  # worktree is a different branch entirely and need not have the script at all.
  [ -n "$tree_root" ] || return 1
  [ "$(bash "$tree_root/.gaia/scripts/chore-deps-skip.sh" "$pr_record_title" <<<"$pr_record_files")" = "true" ] || return 1
  # Bind the bypass to the pull request the COMMAND names. The title above came
  # from `gh pr view` with no number, so on its own it proves a property of the
  # CURRENT BRANCH's pull request while the merge being gated names one this
  # function never parsed: from a checkout sitting on a dep-bump branch, a merge
  # naming an arbitrary unaudited number cleared with no audit at all.
  # A command carrying no positional still permits,
  # since that is gh's current-branch default and therefore the very pull
  # request the title was read for, which is what leaves the turnkey
  # `gh pr merge --squash` dep-bump path unaffected.
  if ! gate_command_names_the_record_pr; then
    chore_deps_unbound=1
    return 1
  fi
  gate_bypass_head_is_bound || return 1
  return 0
}

# gate_resolve_base: resolve, ONCE per run, the diff base that scopes this pull
# request's own changes, together with the provenance that says how much that
# base deserves to be trusted. The out-of-scope bypass below reads $gate_trust,
# $gate_anchor and $gate_base and nothing else; the exempt bypass reads
# $gate_base alone, since it never clears an empty range.
#
# The resolution itself lives in the shared library
# (.claude/hooks/lib/audit-base-provenance.sh), the one place tree-wide that
# walks the supplied/record/default-branch ladder and the one definition of
# whether an empty range at a given trust level is decisive. This gate owns no
# copy of either.
#
# Every git call runs against $tree_root, the ACTING tree.
#
# The supplied-base argument is ALWAYS the empty string, deliberately. No
# gate-side consumer accepts a base override and none may gain one: a
# caller-chosen base is a caller-chosen diff, and a fail-closed check whose diff
# the caller picks is not fail-closed.
#
# The answer comes from the pull request record, never from the environment. An
# exported base-ref variable would let a caller shrink a fail-closed check's
# diff until every remaining path looked out of scope; a PR's base ref is the
# branch it actually merges into, so scoping to it concedes nothing that merging
# the PR would not already concede. The shared resolver reads no environment
# variable naming a base branch on any path.
#
# The out-of-scope check below scopes its diff to a merge base, and the branch that merge
# base is taken against decides what "this PR changes" means. The remote's
# advertised default is that branch only when the PR targets it: a PR stacked on
# another branch merges into THAT branch, and diffing against the default hands
# the check the base branch's own history instead, denying a bypass the PR had
# earned.
#
# When the record's remote-tracking ref does not verify (no gh, no auth, no PR
# for this branch, network error, a base branch this checkout has never
# fetched), the resolver falls through to the advertised default and reports
# anchor `default-branch`. That is usually the wider diff but not always: a
# backport forked from current main and targeting an older maintenance branch
# merge-bases NEARER to HEAD against main than against its own base. It is the
# safe direction regardless, for a reason that does not rest on the geometry.
# Whatever the narrower answer drops sits on commits already merged to the
# default branch, which is where they were already audited.
#
# That fall-through describes the ref-does-not-verify case ONLY. A record ref
# that verifies but whose merge-base fails (unrelated histories, a shallow HEAD)
# does not fall through at all: the resolver answers `unresolvable` with an
# empty base and the bypass does not fire: falling through there would hand
# the bypass a resolved, wider base where it must refuse.
#
# The memo is parent-level: call this function DIRECTLY, never inside a `$( )`.
# Resolution stays lazy: it derives the base's provenance and its callers diff
# the whole base-to-HEAD range, which the record check never needs.
gate_provenance_read=""
gate_trust=""
gate_anchor=""
gate_base=""
gate_resolve_base() {
  [ -z "$gate_provenance_read" ] || return 0
  gate_provenance_read=yes

  resolve_pr_record

  local base_provenance
  base_provenance="$(audit_resolve_base_provenance "$tree_root" pr-record "" "$pr_record_base")" || base_provenance=""
  # An empty $base_provenance leaves all three fields empty, which every guard below reads
  # as unresolvable and fails closed on.
  IFS=$'\t' read -r gate_trust gate_anchor gate_base <<< "$base_provenance" || true
}

# Out-of-scope bypass: accept the merge when every file this PR changes lives
# on a surface outside audit scope, so there is nothing to audit and no audit
# record is required. The classes, and the protected set and ENFORCEMENT_PATHS
# the classifier reads `audited` globs from, are the merge base's copies, read by
# the shared classifier the resolver uses too.
#
# Evaluated fail-closed: the diff base must resolve, the diff must be non-empty
# OR its emptiness must be decisive under gate_empty_is_decisive above, and
# EVERY path must carry no label. Any unresolved base, diff error, or labeled
# path leaves the merge to the record check. A PR that touches
# auditable source therefore can never reach this bypass, so it cannot mask an
# audit that parked; and a decisive empty range says the merge introduces no
# content into its base at all. No dependence on a CI stamp; the
# one network read is the base branch behind gate_resolve_base() above, whose
# failure widens the diff.
#
# Sets $out_of_scope_unbound when every changed path is out of scope and only
# the command binding fails, for the same reason $chore_deps_unbound exists.
out_of_scope_unbound=0

# gate_scope_init_from_base: recompile the classifier from $gate_base's copy of
# the path classes and of the owners it reads `audited` globs from (the
# protected set and ENFORCEMENT_PATHS), and derive the wiki pages instruction
# files name from $gate_base's tree, so a branch cannot shorten any of them to
# clear itself. Returns 1 when the classes are absent, any copy is
# unreadable, or the base's named wiki pages cannot be derived; an owner the base does not have adds nothing, as in the tree.
# Only an empty listing of the base's tree says it does not have one: a failed
# existence probe (`git cat-file -e`) cannot tell a missing path from a read
# error, and dropping an owner the base has unlabels what it would have labeled.
gate_scope_init_from_base() {
  local base_copies owner owner_listing status=0
  base_copies="$(mktemp -d)" || return 1
  for owner in .gaia/autonomy-protected-paths.json .gaia/scripts/audit-fix-verify-state-lib.sh; do
    owner_listing="$(git -C "$tree_root" ls-tree "$gate_base" -- "$owner" 2>/dev/null)" || { status=1; break; }
    [ -n "$owner_listing" ] || continue
    git -C "$tree_root" show "${gate_base}:${owner}" > "$base_copies/${owner##*/}" 2>/dev/null || status=1
  done
  if [ "$status" -ne 0 ] \
    || ! git -C "$tree_root" show "${gate_base}:.gaia/audit/path-classes.json" > "$base_copies/path-classes.json" 2>/dev/null \
    || ! audit_scope_init "$tree_root" "$base_copies/path-classes.json" \
      "$base_copies/autonomy-protected-paths.json" "$base_copies/audit-fix-verify-state-lib.sh" "$gate_base" 2>/dev/null; then
    status=1
  fi
  rm -rf "$base_copies"
  return "$status"
}

check_out_of_scope_pr() {
  # The merge base scopes the diff to THIS PR's changes, not unrelated drift
  # already on the base branch.
  gate_resolve_base
  [ -n "$gate_base" ] || return 1

  # Newline-delimited, derived NUL-delimited so git's default core.quotePath
  # cannot C-quote a non-ASCII path into a form the classifier below reads as an
  # unrecognized string. A non-zero return is a diff that never ran, which is
  # never an empty change set, so it denies here rather than reaching the
  # emptiness arm below.
  changed="$(audit_provenance_changed_files "$tree_root" "$gate_base")" || return 1

  # Classify by the merge base's path classes, never the branch's: a branch
  # that rewrote its own copy could otherwise declare its own change out of
  # scope. A base with no readable copy answers nothing, so the record decides.
  gate_scope_init_from_base || return 1

  # Arm the classifier against the same base: a release-bookkeeping change
  # leaves its paths unlabeled only once the release context has seen it.
  audit_scope_release_context "$tree_root" "$gate_base"

  if [ -z "$changed" ]; then
    # A REAL empty change set. Whether it clears this gate is the record-bound
    # question above, not this function's to answer: a locally-derived base, an
    # unresolvable one, or a checkout that is not on the pull request being
    # merged all deny here.
    gate_empty_is_decisive || return 1
    # The permit itself stays a silent zero exit with empty stdout, the shape
    # every other permit in this hook has. The reason is a diagnostic line on
    # stderr, not a permissionDecision emission: an explicit allow would
    # short-circuit the permission system for every `gh pr merge` this gate
    # sees, which is a far larger concession than the one being made here.
    echo "PR merge gate: no audit record required for HEAD ${sha:0:12}: the base-to-HEAD range is empty and the base carries ${gate_trust} provenance (anchor ${gate_anchor}, base ${gate_base:0:12})." >&2
    return 0
  fi

  # The resolver's empty answer is not taken on trust: it also answers empty,
  # exit 0, when its own base does not resolve. Any labeled path in this diff
  # makes the record mandatory.
  local labeled_paths
  labeled_paths="$(printf '%s\n' "$changed" | audit_labels_for_paths | awk -F'\t' '$2 != "-" { print $1 }')" || return 1
  [ -z "$labeled_paths" ] || return 1

  # Bind to the pull request the COMMAND names, for the reason the chore(deps)
  # bypass above gives: every path checked so far belongs to the CURRENT
  # BRANCH's change set, which need not be the change set of the pull request
  # being merged. Placed here rather than at the top of this function on
  # purpose: the empty-change-set arm above routes through
  # gate_empty_is_decisive, which owns a strictly larger conjunct set including
  # this one, so hoisting would duplicate that call and blur which arm answers
  # for which conjuncts.
  if ! gate_command_names_the_record_pr; then
    out_of_scope_unbound=1
    return 1
  fi

  # The record's head must be the head classified above (see
  # gate_bypass_head_is_bound). The empty-change-set arm already required it.
  gate_bypass_head_is_bound || return 1

  return 0
}

# Exempt bypass: accept the merge when every change in the pull request is
# proven to be to comments, docs or plain class names. The proof is `gaia audit
# exempt` (lib/audit-exempt.sh), run here from the main checkout's bundle over
# this gate's own merge base; nothing the pull request or a file claims stands
# in for it. An unresolved base, a bundle too old to know the command, or any
# other answer than yes leaves the merge to the checks after this one.
#
# Sets $exempt_unbound when the change is proven and only the command binding
# fails, for the same reason $chore_deps_unbound exists.
exempt_unbound=0
check_exempt_pr() {
  gate_resolve_base
  audit_change_is_exempt "$tree_root" "$gate_base" "$sha" || return 1
  if ! gate_command_names_the_record_pr; then
    exempt_unbound=1
    return 1
  fi
  gate_bypass_head_is_bound
}

# github_status_cleared: does HEAD already carry a success GAIA-Audit status?
# Asked before posting an exempt or out-of-scope stamp, so a bypass never overwrites
# the status a clean audit posted on the same head. Any failure answers no.
github_status_cleared() {
  local repository state
  type -P gh >/dev/null 2>&1 || return 1
  repository="${GITHUB_REPOSITORY:-}"
  [ -n "$repository" ] || repository=$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null || true)
  case "$repository" in */*) ;; *) return 1 ;; esac
  state=$(gh api "repos/${repository}/commits/${sha}/statuses" \
    --jq 'map(select(.context == "GAIA-Audit")) | first | .state' 2>/dev/null || true)
  [ "$state" = success ]
}

# gate_deny_stale_head_bypass <what qualifies>: the deny for a bypass that would
# fire but for the pull request recording a head other than local HEAD.
gate_deny_stale_head_bypass() {
  gate_emit_deny "PR merge gate: this checkout's pull request ${pr_record_number:-<unknown>} would bypass the audit ($1), but it records head ${pr_record_head:0:12}, not local HEAD ${sha:0:12}, so the bypass did not fire.

To unblock: \`git pull\` if the remote moved ahead, or push this branch if it is ahead, so local HEAD is the pull request's head, then retry the merge."
}

# gate_post_bypass_stamp <description>: post the GAIA-Audit bypass status for
# the pull request this run classified. Every caller has already established,
# through gate_command_names_the_record_pr, that the merge names the record's pull
# request, so the record's number is the one to stamp, and through
# gate_bypass_head_is_bound, or gate_empty_is_decisive on the empty-range arm,
# that the record's head is local HEAD, the content the classification read.
# A caller reaching here without both is a bypass that fired unbound, so the
# gate denies rather than allow a merge whose stamp would attest a head nobody
# classified. The POST goes to that verified sha ($sha), never to a second read
# of the pull request head, which a push could have moved.
gate_post_bypass_stamp() {
  local description="$1"
  resolve_pr_record
  if [ -z "$pr_record_number" ] || [ "$pr_record_head" != "$sha" ]; then
    local recorded_head="${pr_record_head:0:12}"
    gate_emit_deny "PR merge gate: a bypass (${description}) fired for pull request ${pr_record_number:-<unknown>} at recorded head ${recorded_head:-<none>}, but that is not local HEAD ${sha:0:12}, so it was never bound to the head it classified. This is a gate defect, and it denies rather than allow the merge. Report it, then run the audit, \`<main checkout>/.gaia/cli/gaia audit run --pr <N>\`, and merge once its last line reads \`audit clean\`."
  fi
  audit_post_bypass_status "$pr_record_number" "$sha" "$description"
}

