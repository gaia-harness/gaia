#!/usr/bin/env bash
# PreToolUse Bash hook: block commits on main/master, force-push naming main/master,
# any push from main/master or with a main/master/HEAD refspec source or destination,
# a `git reset --hard` that moves HEAD to another commit on any branch,
# the history rules lib/main-git-guard-history.sh owns, a stash pop, apply,
# drop, branch or clear of an entry another branch made
# (lib/main-git-guard-stash.sh),
# a `-c`, `--config-env` or `git config` write of a key git runs as a command
# (lib/git-command-config.sh), any git command where the shells disagree on a
# word glued to a redirect (`10>file`), and block a peer session moving the main
# checkout's HEAD off a branch another session holds there with an open pull
# request.
#
# The sub-agent rule denies a sub-agent the git that changes state;
# lib/subagent-git-policy.sh holds the subcommands. Its outcome for each
# payload, read by lib/payload-agent.sh:
#   - no `agent_id` key (the main thread): allowed;
#   - any sub-agent, a fork included: a listed subcommand in this
#     repository is denied, except the few lib/subagent-git-policy.sh allows
#     in the linked worktree isolation made for that agent; read-only git (`status`, `diff`, `log`,
#     `stash list`, `stash show`) and git aimed at another repository are
#     allowed;
#   - an `agent_id` key whose value is malformed, or an `agent_type` that is
#     missing or malformed: still a sub-agent, so denied;
#   - a payload lib/hook-payload.sh cannot read: refused.
#
# Honest limits of the command-config rule: a file edit inside `.git/` is not a
# git invocation (block-git-internals-write.sh denies the edit-tool route), and
# the environment forms (`GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_<n>`/
# `GIT_CONFIG_VALUE_<n>`, `GIT_CONFIG_PARAMETERS`, `GIT_SSH_COMMAND` and the
# like) ride an env-var prefix, which classify-git-command.sh never approves,
# so a permission prompt still meets them.
#
# Command-position anchoring: the rules fire only when `git` is the command word
# of a pipeline segment (start of command, after a `| & ; ( )` separator, or
# after an env-var prefix), a real `git commit` / `git push` INVOCATION.
# Command TEXT that merely contains the words (a grep pattern, an echo string,
# a path, an argument to another program such as `grep -n -e git commit file`)
# is not an invocation and does not fire, unless a separator or newline inside
# the text puts `git` in command position (next paragraph).
#
# Text where a separator or newline puts `git` in command position is an
# exception: the walk splits on separators without modelling quoting, so it reads
# as an invocation. When a `cd` ahead of it, or its own `-C`, names a directory
# this guard cannot read, the ambiguity arm also tests the main checkout's
# branch, so it can be denied from a feature branch too. The branch-dir block
# below records what that costs and what to do about it.
#
# Policy: wiki/concepts/Git Workflow.md; the hop guard keeps a session
# from moving a main checkout that another session's branch holds.

# shellcheck disable=SC2154  # the parse globals are set in lib/main-git-guard-parse.sh
set -euo pipefail

payload=$(cat)
# jq-availability arm: refuse loudly rather than fail open when the interpreter
# this hook reads its payload with is absent. What that buys, and the contract
# the literals below satisfy, live in .claude/hooks/lib/jq-availability.sh.
_jq_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _jq_library_directory=''
set +e
# shellcheck source=lib/jq-availability.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/jq-availability.sh" ] && . "$_jq_library_directory/jq-availability.sh" 2>/dev/null
set -e
if ! type gaia_require_jq >/dev/null 2>&1; then
  printf 'BLOCKED: block-main-destructive-git.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the main-branch destructive-git guard' "$payload" tool_input 'git'

set +e
# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
set -e
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: block-main-destructive-git.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read_or_refuse "$payload" block-main-destructive-git.sh

command=$GAIA_HOOK_COMMAND

# A command continued over lines with a backslash is read joined as well as line
# by line, because the walk below cuts at every newline. For that walk neither
# reading alone is enough: the join can take a comment's end for text (the honest
# limits in block-sensitive-read.sh) and fold the next command into that comment.
# Joined before the fast path, which a `git` glued to its backslash would not
# match.
joined_command=''
case "$command" in
  *$'\\\n'*)
    set +e
    # shellcheck source=lib/safe-read.sh
    [ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/safe-read.sh" ] && . "$_jq_library_directory/safe-read.sh" 2>/dev/null
    set -e
    if ! type gaia_safe_join_wrapped_lines >/dev/null 2>&1 || ! joined_command=$(gaia_safe_join_wrapped_lines "$command"); then
      printf 'BLOCKED: block-main-destructive-git.sh cannot join the lines of this command with lib/safe-read.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
      exit 2
    fi
    ;;
esac

# Only act on git commands, short-circuit everything else. (Fast path only;
# correctness comes from the command-position scan below.)
[[ "$command"$'\n'"$joined_command" =~ (^|[[:space:]&;|()])git([[:space:]\<\>]|$) ]] || exit 0

# Segment helpers shared with the other git deny guard, loaded after the fast
# path so a non-git call never pays for them. Same errexit bracket and
# fail-closed degrade as the jq-availability load above.
set +e
# shellcheck source=lib/git-segments.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/git-segments.sh" ] && . "$_jq_library_directory/git-segments.sh" 2>/dev/null
set -e
if ! type gaia_collapsed_substitutions >/dev/null 2>&1 || ! type gaia_segment_command_word >/dev/null 2>&1; then
  printf 'BLOCKED: block-main-destructive-git.sh cannot load lib/git-segments.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi

# Repo-scope: this repo's main-branch policy governs this repo only. A git
# command aimed at a different repo (e.g. `git -C ../other push origin main`
# or `cd ../other && git push`) is out of scope, allow it. Fail-closed: any
# ambiguity falls through and the policy still enforces.
#
# Bracketed in `set +e` because errexit is armed above. An unparseable copy (an
# unresolved merge conflict, a truncated write) would otherwise abandon the shell
# before the `type` check below can degrade, and that exit is 2 -- the deny code --
# refusing every matching call including the edit that would repair the library.
# Suspending errexit for the one command lets the `type` check do the degrading, at
# no fork and at any source depth. `bash -n` cannot: it does not recurse.
#
# Rooted at this file's own on-disk location, never at the process working
# directory. A bare `.claude/hooks/lib/repo-scope.sh` test is false from
# anywhere below the repository root, and the `type` degrade below cannot tell
# that from a missing library: the foreign-repo carve-out would be lost and a
# `-C`-scoped push at a different repository denied with a message about this
# one's `main`.
#
# Resolved through the ANCESTOR (`../..`) rather than through a `lib` child, the
# same way the main-root load below resolves, and deliberately: a hook's own
# directory was read to run it and an ancestor of it contains it, so this
# substitution has no reachable failure to degrade from, while one that changes
# directory into a lib child does.
# gaia:maintainer-only:start
# That warrant covers this ancestor resolve alone, and not the file. The hook is
# a DRIVEN member of the lib-degrade suite in
# .gaia/tests/hooks/audit-hook-lib-degrade.bats, reached through the
# jq-availability load above, which does resolve a `lib` child. That suite
# derives its membership from the hooks themselves and is the authority on which
# side of its table this file sits, so the answer is not restated here: a
# restatement nothing couples to that suite is how the claim this replaces went
# stale, and a corrected one would start the same decay again.
# gaia:maintainer-only:end
_hook_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)" || _hook_root=''
_repo_scope_library="$_hook_root/.claude/hooks/lib/repo-scope.sh"
set +e
# shellcheck source=/dev/null
[ -n "$_hook_root" ] && [ -f "$_repo_scope_library" ] && . "$_repo_scope_library" 2>/dev/null
set -e
#
# This verdict stands down every rule below except the ambiguous-redirect deny,
# the command-config rule and the hop guard.
# The helper answers "same repository", and every linked worktree of THIS
# repository is the same repository. The hop guard asks a narrower question,
# whether the target is the main checkout itself, so it makes its own test.
foreign_repo=0
if type command_targets_foreign_repo >/dev/null 2>&1 \
   && command_targets_foreign_repo "$command"; then
  foreign_repo=1
fi

# The shared main-root resolver, sourced from this hook's own on-disk location
# (never cwd): the setup-in-progress sentinel below is main-anchored machine
# state (.gaia/state-registry.json scope=main-only), not a property of
# whichever tree this hook happens to run in. A load or resolve failure here
# must not weaken this guard's deny logic below, so it falls back to the prior
# bare-relative (process-cwd) derivation rather than exiting -- this guard is
# fail-closed on ambiguity, never fail-open.
repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)" || true
# The `|| true` arm is not enough on stock bash 3.2: an unparseable lib abandons
# the shell before the arm on that line runs. Same errexit bracket as the
# repo-scope load above, for the same reason.
set +e
if [ -n "${repository_root:-}" ] && [ -f "$repository_root/.gaia/scripts/main-root-lib.sh" ]; then
  # shellcheck source=/dev/null
  . "$repository_root/.gaia/scripts/main-root-lib.sh" 2>/dev/null
fi
set -e
main_root=""
if command -v gaia_resolve_main_root >/dev/null 2>&1; then
  main_root="$(gaia_resolve_main_root 2>/dev/null)" || main_root=""
fi
[ -n "$main_root" ] || main_root="$PWD"

# Setup standdown: on a new repo or an existing one, /setup-gaia lands its own
# configuration commits directly on main (the CODEOWNERS owner, the isolation
# policy, the recorded setup decisions), with no code in them to audit, and
# /gaia-init lands its init output the same way before any remote exists. Each
# creates this machine-local sentinel around each such commit (and its push, if
# any) and removes it right after, suspending the PR-only policy only for that
# window.
# The sentinel lives in .gaia/local/ (gitignored), so it never rides along in a
# teammate's clone: a fresh checkout always has this hook fully enforcing. The
# resting state is ON; this is the one explicit, temporary exception.
#
# Self-healing freshness bound: the sentinel is honored only while its mtime is
# within the last 10 minutes. Each such commit and push completes in seconds, so
# a live setup is always inside that window; a sentinel a crashed or killed
# setup left behind goes stale on its own and enforcement resumes WITHOUT
# waiting for a /setup-gaia re-run to remove it. `find` returning empty (stale,
# missing, or unreadable) falls through to full enforcement, fail-closed.
if [ -f "$main_root/.gaia/local/setup-in-progress" ] \
   && [ -n "$(find "$main_root/.gaia/local/setup-in-progress" -mmin -10 2>/dev/null)" ]; then
  exit 0
fi

# The guard's word parser and checkout readers, then the main-checkout hop
# guard, loaded past the setup standdown so a call it answers never pays for
# them. Same errexit bracket and fail-closed degrade as the git-segments load
# above.
set +e
# shellcheck source=lib/main-git-guard-parse.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/main-git-guard-parse.sh" ] && . "$_jq_library_directory/main-git-guard-parse.sh" 2>/dev/null
set -e
if ! type deny >/dev/null 2>&1 || ! type reset_hard_moves_head >/dev/null 2>&1; then
  printf 'BLOCKED: block-main-destructive-git.sh cannot load lib/main-git-guard-parse.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
set +e
# shellcheck source=lib/main-checkout-hop-guard.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/main-checkout-hop-guard.sh" ] && . "$_jq_library_directory/main-checkout-hop-guard.sh" 2>/dev/null
set -e
if ! type hop_target >/dev/null 2>&1 || ! type hop_guard >/dev/null 2>&1; then
  printf 'BLOCKED: block-main-destructive-git.sh cannot load lib/main-checkout-hop-guard.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
set +e
# shellcheck source=lib/main-git-guard-history.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/main-git-guard-history.sh" ] && . "$_jq_library_directory/main-git-guard-history.sh" 2>/dev/null
# shellcheck source=lib/git-command-config.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/git-command-config.sh" ] && . "$_jq_library_directory/git-command-config.sh" 2>/dev/null
# shellcheck source=lib/main-git-guard-stash.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/main-git-guard-stash.sh" ] && . "$_jq_library_directory/main-git-guard-stash.sh" 2>/dev/null
set -e
for _required in history_rule_reason:main-git-guard-history push_refspec_targets_main:main-git-guard-history gaia_git_config_key_class:git-command-config stash_rule_reason:main-git-guard-stash; do
  if ! type "${_required%%:*}" >/dev/null 2>&1; then
    printf 'BLOCKED: block-main-destructive-git.sh cannot load lib/%s.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' "${_required#*:}" >&2
    exit 2
  fi
done
set +e
# shellcheck source=lib/payload-agent.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/payload-agent.sh" ] && . "$_jq_library_directory/payload-agent.sh" 2>/dev/null
# shellcheck source=lib/subagent-git-policy.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/subagent-git-policy.sh" ] && . "$_jq_library_directory/subagent-git-policy.sh" 2>/dev/null
set -e
for _required in gaia_payload_agent_read:payload-agent subagent_git_segment_denied:subagent-git-policy; do
  if ! type "${_required%%:*}" >/dev/null 2>&1; then
    printf 'BLOCKED: block-main-destructive-git.sh cannot load lib/%s.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' "${_required#*:}" >&2
    exit 2
  fi
done

# The sub-agent rule (outcomes in the header). A PreToolUse deny from any hook
# beats classify-git-command.sh's allow (wiki/concepts/Git Workflow.md,
# `**Precedence.**`), so a sub-agent's commit that hook approves is still
# refused here.
gaia_payload_agent_read "$payload"
subagent_git_restricted=0
if [ "$GAIA_PAYLOAD_AGENT_PRESENT" -eq 1 ]; then
  subagent_git_restricted=1
  if subagent_git_own_tree_command "$GAIA_PAYLOAD_AGENT_ID" "${joined_command:-$command}"; then
    subagent_git_restricted=0
  fi
fi

# Walk each command-position segment. Separators (`| & ; ( )`, newlines) become
# line breaks so every line begins at a command word; leading env-var
# assignments are stripped to expose it. The commit/push rules act only on
# segments whose command word is `git`, so `git commit` / `git push` appearing
# as TEXT in another program's arguments does not trip the gate, bar the
# exception the header states.
# The directory a `cd` moves into governs every segment after it, so it is
# tracked as the walk goes rather than resolved once for the whole command. A
# command-wide value could not be replaced by a later `cd`, so a command that
# stepped into a worktree and back read the worktree's branch for a commit that
# landed on main.

lead_cd=""
# Set when a `cd` target did not resolve, which leaves the acting checkout
# genuinely unknown rather than merely untracked: the walk cannot tell a `cd`
# the shell FAILED to make (still in the previous checkout) from one it MADE
# into a checkout the scan could not expand (`cd -`, `cd "$SOMEWHERE"`), and
# those two land the command in different trees. A later `cd` that does
# resolve settles the question and clears it.
cd_ambiguous=0
cd_tracking=1
hop_checked=0
checked_hop_directory=""
if command_has_unquoted_group "$command"; then cd_tracking=0; fi

# The joined text and the collapsed line are further readings of the WHOLE
# command, its own `cd` segments included, so the walk enters each with no tracked
# directory standing and lets that reading re-derive one. Carrying the first reading's final `cd`
# across would put a `cd` that FOLLOWS a git segment in FRONT of that segment
# on the second reading, and a commit made before the command steps into
# another checkout would be read against the checkout it steps into.
#
# The boundary travels in band, on the same line stream the command text
# travels on, so its spelling is DERIVED per run rather than fixed. A fixed
# word would be one the guarded command can write for itself, and the arm below
# clears the tracked directory on any segment that matches: a command spelling
# it between two separators takes its own `cd` off the walk, and the commit
# after it is read against the checkout the command never lands in. That is a
# disarm rather than an over-block, which is the direction this guard must
# never fail in. The hook's pid and `$RANDOM` are both readable on bash 3.2 and
# neither is reachable from the command text.
#
# The spelling carries none of `| & ; ( )`, so the `tr` below leaves it
# standing on a line of its own, and it is not a command word any rule arms on.
walk_reset="__gaia_walk_reset_${$}_${RANDOM}__"
command_readings=$command
if [ -n "$joined_command" ]; then command_readings="$command"$'\n'"$walk_reset"$'\n'"$joined_command"; fi
collapsed=$(gaia_collapsed_substitutions "$command_readings")

# The `&` or `|` of a redirect (`2>&1`, `>|`, `&>`) ends no command, so it goes
# before the cut: a word written after the redirect would otherwise go unread.
# A digit before `&>` is an argument to bash and a descriptor to zsh, so it is
# doubled into a number the word parser reports as ambiguous (`11>file`). The
# parser drops every other redirect.
# shellcheck disable=SC2034  # read by split_git_words in lib/main-git-guard-parse.sh
git_words_drop_redirects=1
remembered_word_pattern='(^|[[:space:]])(git|cd)([[:space:]<>]|$)'
while IFS= read -r segment; do
  if [ "$segment" = "$walk_reset" ]; then
    lead_cd=""
    cd_ambiguous=0
    _stash_shifted=0
    continue
  fi

  # Only a `git` segment is judged and only a `cd` or `git` one is remembered,
  # and the command word below forks for each segment it reads. A command word
  # stands at the start or after a blank, so `.github` or `abcd` does not count.
  [[ "$segment" =~ $remembered_word_pattern ]] || continue

  # Command word = the first token past the prefixes lib/git-segments.sh strips.
  segment_command=$(gaia_segment_command_word "$segment")

  # A target the scan cannot READ leaves the previously tracked directory
  # STANDING and marks the checkout ambiguous; it does not clear the target,
  # and it does not trust it either. Both readings are live and the scan
  # cannot separate them: a `cd` the shell FAILED to make leaves the shell in
  # the directory the preceding one moved into, while `cd -` or
  # `cd "$SOMEWHERE"` is a `cd` that most likely SUCCEEDED somewhere the scan
  # cannot name, the main checkout included. Clearing disarms the first
  # reading, trusting the kept target disarms the second, so the kept target
  # answers the ordinary case and the ambiguity flag makes the rules below
  # test every checkout the command could be standing in.
  #
  # A target that reads as ANOTHER repository is not that case. The word
  # expanded, so nothing about where the shell is standing is unknown; it is
  # simply somewhere this repository's policy does not govern. Such a target
  # drops the tracked directory and leaves the segments after it reading the
  # acting directory, which is what they did before the ambiguity arm existed.
  if [ "$cd_tracking" -eq 1 ] && [[ "$segment_command" =~ ^cd([[:space:]]|$) ]]; then
    split_git_words "$segment_command"
    cd_kind=$(resolve_directory_kind "${words[1]:-}")
    case "$cd_kind" in
      'same '*)
        lead_cd="${cd_kind#same }"
        cd_ambiguous=0
        ;;
      'foreign '*)
        lead_cd=""
        cd_ambiguous=0
        ;;
      *)
        cd_ambiguous=1
        ;;
    esac
    continue
  fi

  [[ "$segment_command" =~ ^git([[:space:]\<\>]|$) ]] || continue

  parse_git_globals "$segment"
  # Set by split_git_words. Neither reading is safe to judge alone, so this
  # precedes every rule and skip.
  [ "$git_words_ambiguous" -eq 0 ] || deny "This git command glues a number or a {name} to a redirect ('10>file', '1&>file', '{fd}>file'). Shells disagree on whether git receives that word, so this guard cannot tell what the command does. Put a space before the redirect if the word is an argument, or drop the word if it is a descriptor."
  # Config git runs as a command runs in any repository, so no skip below applies.
  command_config_rule_reason
  [ -z "$history_reason" ] || deny "$history_reason"

  # Git aimed at another repository is that repository's business, so a
  # sub-agent may run it: the whole-call foreign verdict, or this segment's
  # own `-C` naming a readable directory in another repository.
  if [ "$subagent_git_restricted" -eq 1 ] && [ "$foreign_repo" -eq 0 ] && subagent_git_segment_denied; then
    segment_kind=""
    [ -z "$git_cwd" ] || segment_kind=$(resolve_directory_kind "$git_cwd")
    case "$segment_kind" in
      'foreign '*) ;;
      *) deny "Sub-agents never run git that changes state ('git $git_subcommand' here): .claude/doctrine/execution.md, \`## Roles and git\`. Sub-agents share one working tree, so one stray commit, checkout, reset or stash discards a sibling's edits. The main thread commits: leave your changes in the working tree and report them. If this is text that only mentions a git command (a quoted string where a separator such as ;, | or a newline puts git at the start of a segment), write it with the Write tool instead of an inline shell argument. Read-only git (status, diff, log, show, stash list, stash show) stays allowed." ;;
    esac
  fi

  # The hop check is the one arm here that can spend a bounded network lookup,
  # and the collapsed line re-emits the whole command, so a checkout whose
  # operand carries a `$( )` reaches this arm twice for one target: once
  # truncated at the paren, once rejoined. Answering a target only the first
  # time keeps that from doubling the hook's worst-case wait and from printing
  # the unchecked diagnostic twice for a single command. The memo keys on the
  # resolved target, so a command hopping in two different directories is still
  # checked in each.
  #
  # It spans `hop_guard` alone, and the split is what keeps the memo from
  # taking the guard off. `hop_guard`'s verdict is a function of the target,
  # the main checkout and the payload's session id, all invariant across the
  # segments of one command, so answering it once per target is sound.
  # `hop_moves_head` reads the operands `parse_git_globals` just set for THIS
  # segment, so it has to be asked per segment: a pathspec restore and a
  # checkout of the branch HEAD already holds both move nothing, and either one
  # memoised as the answer for its target would stand in for the branch switch
  # beside it in the same command.
  case "$git_subcommand" in
    checkout | switch)
      hop_directory=$(hop_target "$git_cwd")
      if hop_moves_head "$hop_directory"; then
        if [ "$hop_checked" -eq 0 ] || [ "$hop_directory" != "$checked_hop_directory" ]; then
          hop_checked=1
          checked_hop_directory="$hop_directory"
          hop_guard "$hop_directory"
        fi
      fi
      ;;
  esac
  [ "$foreign_repo" -eq 1 ] && continue

  # History rules need no checkout resolution, so they answer before the case.
  history_rule_reason
  [ -z "$history_reason" ] || deny "$history_reason"

  # Only commit, push, reset and stash have rules past this point. Every other
  # subcommand would pay the checkout resolution below, two `git rev-parse`
  # spawns per `-C` segment, for a verdict nothing reads. Nothing carried to the
  # next segment is set below: `lead_cd` and `cd_ambiguous` belong to the `cd` arm.
  case "$git_subcommand" in
    commit | push | reset | stash) ;; # subset of .claude/hooks/lib/subagent-git-policy.sh#GAIA_SUBAGENT_DENIED_GIT_SUBCOMMANDS
    *) continue ;;
  esac

  # The checkout this segment acts on: its own `-C`, else the directory the most
  # recent preceding `cd` moved into, else empty: the branch reads and the reset rule then
  # use the acting directory (`acting_directory`). A `cd` into a linked
  # worktree is this repository but another checkout.
  #
  # The `-C` word goes through the same resolution the `cd` arm above uses
  # rather than reaching the branch read raw. The scan that produced it models
  # quoting but never expands, so a value carrying a variable or a
  # substitution is text naming no readable directory; read raw it makes the
  # branch read answer nothing, and every rule armed on the branch allows. An
  # UNREADABLE value therefore falls back to the tracked `cd`, else to the
  # empty default above, and marks the segment ambiguous so the rules below
  # test the other checkouts it could name too.
  #
  # A value naming a repository the scan CAN read does reach this line, in a
  # call that also carries a home command: the foreign stand-down above is a
  # whole-call verdict and answers home for such a call. That value names the
  # checkout outright, so it is read there, on the branch the command acts
  # on, exactly as it was before the ambiguity arm existed. Reading it as
  # ambiguous instead denied a sibling-repository commit against THIS
  # checkout's branch.
  #
  # Two populations pay for that, and the second is the larger one.
  #
  # A `-C` naming a real sibling checkout the scan could not expand is read
  # against the wrong tree and denied. That is a false deny rather than a
  # miss, and the escape is prompt-level bang mode, not a `!` written into the
  # command: this file's own command-word strip consumes a leading `!` as the
  # shell negation, so a command spelled that way is still read and still
  # denied.
  #
  # The larger one is command TEXT that merely quotes an unreadable directory
  # word. The segment walk splits on separators without modelling quoting, so
  # inside a quoted string either a segment beginning `cd <something-
  # unreadable>` with a `git commit` or `git push` word after it, or a segment
  # beginning `git -C <something-unreadable>` with one of those words in it,
  # reads as an invocation. Writing about a command of either shape is enough;
  # neither needs a `cd` and neither needs to run. That population is not new,
  # but the ambiguity arm makes it deny far more often: it consults the
  # main checkout, whose resting branch is normally `main`, where the reading
  # before it landed on the session's own checkout and a feature branch
  # allowed. Writing about these commands in a shell argument is therefore
  # denied where it used to pass, and the repair is a body FILE rather than an
  # inline argument, which is what the surrounding workflows prescribe anyway.
  # Narrowing this to a segment the walk knows is unquoted needs the shell's
  # own reading of the command, which is the same thing the honest limits on
  # `parse_git_globals` name.
  #
  # A `-C` that DOES resolve names the checkout outright, so it settles the
  # question whatever a preceding `cd` left behind.
  if [ -n "$git_cwd" ]; then
    cwd_kind=$(resolve_directory_kind "$git_cwd")
    case "$cwd_kind" in
      'same '*)
        branch_directory="${cwd_kind#same }"
        segment_ambiguous=0
        ;;
      'foreign '*)
        branch_directory="${cwd_kind#foreign }"
        segment_ambiguous=0
        ;;
      *)
        branch_directory="$lead_cd"
        segment_ambiguous=1
        ;;
    esac
  else
    branch_directory="$lead_cd"
    segment_ambiguous="$cd_ambiguous"
  fi

  # 0. A stash write verb acts only on this branch's own entries
  #    (lib/main-git-guard-stash.sh).
  if [ "$git_subcommand" = stash ]; then
    stash_rule_reason "${branch_directory:-$(acting_directory)}" "$segment_ambiguous"
    [ -z "$stash_reason" ] || deny "$stash_reason"
    continue
  fi

  # The words after the subcommand, where a push's own refspec lives. The
  # main/master tests below read these rather than the whole segment: arming the
  # rules on the parsed subcommand brings a global option's own VALUE within
  # reach of a pattern the old literal `git push` anchor kept it out of, and
  # `-c user.name=main` names no branch.
  push_args="${git_args[*]+${git_args[*]}}"

  # 1. Block commits while HEAD is on main or master.
  #
  # The two arms deny for different reasons and name different repairs, so
  # they are written separately: the first knows which checkout the commit
  # lands in, the second does not and denies because one it could reach is on
  # main. The fallback checkout of an unreadable directory word is one of
  # those, so its branch picks the second message, never the first.
  if [ "$git_subcommand" = commit ]; then
    branch=$(current_branch "$branch_directory")
    if [ "$segment_ambiguous" -eq 0 ] && [[ "$branch" == "main" || "$branch" == "master" ]]; then
      deny "Commits to '$branch' are forbidden (wiki/concepts/Git Workflow.md). Work reaches '$branch' only through a pull request, where the merge gate checks it before it merges. Create a feature branch first."
    fi
    if [ "$segment_ambiguous" -eq 1 ]; then
      ambiguous_branch=$(ambiguous_main_branch "$branch")
      if [ -n "$ambiguous_branch" ]; then
        deny "This command names a directory this guard cannot read, so which checkout the commit lands in is unknown, and one it could reach is on '$ambiguous_branch'. Commits to '$ambiguous_branch' are forbidden (wiki/concepts/Git Workflow.md). Spell the directory literally so the guard can read it, or create a feature branch first. If this text only QUOTES a command rather than running one, the guard cannot tell the two apart: pass it through a file (--body-file, git commit -F) instead of an inline argument."
      fi
    fi
  fi

  # 1b. Block a hard reset that moves HEAD to another commit, on any branch.
  #     Dropping commits is the user's call, so the repair is theirs to run.
  if [ "$git_subcommand" = reset ] && reset_hard_moves_head "$branch_directory" "$segment_ambiguous"; then
    deny "A hard reset to another commit is the user's decision, not Claude's: 'git reset --hard <target>' moves this branch to that commit, so any commit the branch holds after it is dropped and uncommitted work is discarded. Ask the user to run it themselves (in a terminal, or with the ! prefix) if they want it. Allowed instead: 'git reset --hard' with no target, or HEAD, discards only uncommitted changes; 'git revert <commit>' undoes a commit while keeping history."
  fi

  # 2. Block force-push when main or master is a whole ref name in its arguments,
  #    so a branch such as `fix-domain` or `feature/main` passes.
  if [ "$git_subcommand" = push ] \
     && [[ "$normalized_segment" =~ (--force|--force-with-lease|[[:space:]]-f([[:space:]]|$)) ]] \
     && [[ "$push_args" =~ (^|[[:space:]:+])((refs/)?heads/)?(main|master)([[:space:]]|$|:) ]]; then
    deny "Force-push to main/master is forbidden (wiki/concepts/Git Workflow.md). Its history is shared, so rewriting it pulls commits out from under every clone and branch built on it. Fix conflicts with a merge or rebase on the feature branch, then open a PR."
  fi

  # 3. Block any `git push` originating from main/master (PR-only flow).
  #    Triggers when HEAD is on main/master OR when the push refspec explicitly
  #    names main/master/HEAD as the source. Closes the "forgot to switch
  #    branches" footgun.
  if [ "$git_subcommand" = push ]; then
    branch=$(current_branch "$branch_directory")
    on_main=0
    [[ "$branch" == "main" || "$branch" == "master" ]] && on_main=1

    # Refspec-targeted push from main/master/HEAD: e.g. `git push origin main`,
    # `git push origin HEAD:main`, `git push origin main:main`. Read from the
    # operands after the subcommand, so neither a global option ahead of `push`
    # nor one ahead of the remote can carry the refspec out of reach.
    refspec_main=0
    if push_refspec_names_main || push_refspec_targets_main; then
      refspec_main=1
    fi

    # A directory word the guard could not read leaves the pushing checkout
    # unknown, so a candidate standing on main arms this rule the same way
    # reading main out of a known checkout does.
    #
    # Computed last, and only where no arm above has already answered, because
    # it is the only one that costs subprocesses: up to two `symbolic-ref` reads
    # whose answer the deny chain below would discard whenever a cause it
    # consults earlier holds.
    ambiguous_main=0
    if [ "$segment_ambiguous" -eq 1 ] && [ "$refspec_main" -eq 0 ]; then
      ambiguous_branch=$(ambiguous_main_branch "$branch")
      if [ -n "$ambiguous_branch" ]; then
        ambiguous_main=1
      fi
    fi

    # Each condition denies with its own message because the repairs differ:
    # switching branches clears the first and does nothing for the refspec,
    # which needs the refspec itself respelled. Order is by how much of the
    # verdict the message can stand behind.
    #
    # On-main in a checkout the guard could read is answered first: an operator
    # both standing on main and naming it reads the branch repair, which
    # settles the refspec too.
    #
    # The refspec is answered ahead of the ambiguity, because it holds whatever
    # checkout the push turns out to run from, and the ambiguity message's own
    # repairs do not hold for it. Told the checkout is unknown, an operator
    # already on a feature branch is offered a repair they have applied, and
    # spelling the directory literally only surfaces the refspec deny on the
    # next attempt. The ambiguity arm is last because it is the one that
    # reports an unanswered question rather than a settled cause.
    if [ "$on_main" -eq 1 ] && [ "$segment_ambiguous" -eq 0 ]; then
      deny "Plain 'git push' from main/master is forbidden (wiki/concepts/Git Workflow.md). It lands local commits on the shared branch without the pull request every change passes through. Create a feature branch and open a PR."
    elif [ "$refspec_main" -eq 1 ]; then
      deny "This push's refspec names main, master or HEAD, which is forbidden from any branch (wiki/concepts/Git Workflow.md). A main or master source lands that branch's commits on the remote without the pull request every change passes through, and a bare HEAD source is whatever happens to be checked out, which this guard cannot vouch for. Push the feature branch by its own name, 'git push -u origin <branch-name>', and open a PR."
    elif [ "$ambiguous_main" -eq 1 ]; then
      deny "This command names a directory this guard cannot read, so which checkout the push runs from is unknown, and one it could reach is on '$ambiguous_branch'. Plain 'git push' from main/master is forbidden (wiki/concepts/Git Workflow.md). Spell the directory literally so the guard can read it, or create a feature branch and open a PR. If this text only QUOTES a command rather than running one, the guard cannot tell the two apart: pass it through a file (--body-file, git commit -F) instead of an inline argument."
    fi
  fi
done < <({
  printf '%s\n' "$command_readings"
  if [ -n "$collapsed" ]; then printf '%s\n%s\n' "$walk_reset" "$collapsed"; fi
} | sed -E 's/(^|[[:space:]])([0-9])&>/\1\2\2>/g; s/([<>])&/\1/g; s/>\|/>/g; s/&>/>/g' | tr '|&;()' '\n')

exit 0
