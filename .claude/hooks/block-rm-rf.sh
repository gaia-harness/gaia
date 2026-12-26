#!/usr/bin/env bash
# SC2034 and SC2154 are off because this hook and its lib/rm-*.sh files share
# variables.
# shellcheck disable=SC2034,SC2154
# PreToolUse Bash hook: deny dangerous `rm -rf` invocations.
#
# The `rm` command word is matched case-insensitively and through quote/backslash
# splitting, so `RM`, `r""m`, and `r\m` are all the command `rm`, exactly as bash
# resolves them. Flags are matched case-insensitively too.
#
# Denied targets:
#   - any command using --no-preserve-root
#   - rm -rf / (root), and any absolute path outside the whitelist below
#   - rm -rf $HOME, ${HOME}, ~, ~/, $HOME/...
#   - rm -rf .   (cwd, incl. $PWD)
#   - rm -rf *   (unscoped glob)
#   - rm -rf .*  (dotfile glob, incl. the .[!.]* / ..?* / {.,}* spellings)
#   - rm -rf .git
#   - rm -rf .claude (the Claude config: hooks, skills, agents, rules, settings)
#     and .claude/<child>
#   - an unscoped brace glob
#   - rm -rf node_modules (bare, or as a relative path's first or last segment;
#     an absolute path is denied unless it is a whitelisted scratch path such
#     as <repo>/dist/node_modules)
#
# Allowed (whitelist of safe scratch paths):
#   The safe-scratch set is declared in .gaia/state-registry.json's
#   `rm_whitelist` array, not spelled here, and read via
#   gaia_registry_rm_whitelist (.gaia/scripts/state-registry-lib.sh). See that
#   registry entry for the current list and its bare-vs-children-only shape.
#   Beside it, the children of a Claude Code session scratchpad
#   (<temp root>/claude-<uid>/.../scratchpad/<child>), which Claude Code itself
#   tells every session to use for temporary files; `_rm_in_session_scratchpad`
#   in lib/rm-scratch-paths.sh owns the shape and `main` derives the roots.
#   Beside both, a folder a GAIA run made with `mktemp -d
#   "${TMPDIR:-/tmp}/gaia-<word>.XXXXXX"` when its session lists no scratchpad:
#   a direct child of TMPDIR or /tmp named by that template, never TMPDIR, a
#   physical ancestor of it, or anything deeper.
#   `_rm_in_gaia_temporary_folder` owns the shape.
#
# Each entry is whitelisted in both its relative and its absolute spelling, so
# `rm -rf /path/to/repo/dist` is allowed exactly as `rm -rf dist` is. The absolute
# form is what .claude/rules/shell-cwd.md requires of every Bash call, and a guard
# that took only the relative one denied the form the rule mandates. The relative
# spelling needs no explicit arm: it is caught by no deny arm and reaches the
# catch-all allow. The absolute spelling is matched by `_rm_whitelisted_absolute`
# against the registry-read list, once per invocation.
#
# Anything that does not match a denied pattern AND is not on the whitelist
# falls through (exit 0), this hook intentionally only blocks the well-known
# footguns; broader policy lives in settings.json permissions.
#
# SCOPE, read before trusting this guard. It text-matches target tokens, so it
# is porous by construction. Do not read the deny list above as a guarantee.
#
# A target the shell *computes* rather than spells is out of reach by design:
# command substitution (`rm -rf "$(git rev-parse --show-toplevel)"`), an
# arbitrary variable holding a dangerous path, a relative escape
# (`rm -rf ../..`), and targets arriving via `xargs` all pass.
#
# Some *literally spelled* targets also pass. Treat the deny list as a floor,
# never a ceiling: it is not exhaustive, and for a heuristic text matcher
# completeness was never on offer.
#
# That incompleteness is the design, not a standing defect backlog. Do NOT file a
# porosity finding on the strength of a hypothesis, a hole reasoned to from the
# source, or an audit that enumerates shapes this guard does not catch. The supply
# of those is unbounded, each one costs real review, and this guard is explicitly
# the second layer behind settings.json permissions rather than the thing standing
# between anyone and disaster.
#
# A porosity finding requires a CONCRETE, RUNNABLE ARTIFACT, in one of two forms.
# Either an observed incident, a command that actually ran and should not have, or
# was actually denied and should not have been, with the transcript that shows it;
# or an executable reproduction, a failing test case against this hook that anyone
# can re-run. The second is if anything the stronger evidence, being deterministic
# and re-runnable rather than a one-time observation, and constructing commands
# against the hook is how these bugs actually get found; it is not the speculation
# this policy bars. What the bar excludes is the ARGUMENT with no artifact behind
# it. Bring either and it is worth fixing. Bring neither, and the correct response
# to "this guard could be evaded" is yes, it could
# (wiki/concepts/Machinery Threat Model.md).
#
# One such hole sits at the seam between the two halves. When the command word is
# not literally spelled (`$RMBIN`, an alias), no anchor matches, so the guard never
# identifies the command as an `rm` at all and every protected target passes: that
# is the computed-command case above. A target whose final path component is
# literally `rm` (`$RMBIN /usr/bin/rm -rf`) is the same hole, not a narrower one:
# it lands where the command word would sit, and the word is skipped by position.
# Nothing the deny list claims is lost, because a computed command word already
# carried `/`, `$HOME`, `.git`, `.claude`, and `node_modules` straight through.
#
# One direction is deliberately NOT repaired, and it looks like a bug. The guard
# denies commands that merely *mention* a flagged target in a quoted string, so
# `git commit -m "fix: rm -rf $HOME bypass"` is a false deny. Making a quoted
# `rm` not-a-command would fix that, and would also allow `bash -c "rm -rf /"`,
# `ssh host "rm -rf /"`, and `eval "rm -rf /"`. A text matcher cannot tell a
# quoted command from a quoted string; of the two failure directions the false
# deny is the safe one, so it stays. Deliver such text via `--body-file` / `-F`,
# or through a variable.
#
# The word FLAGGED is load-bearing there. Each segment is judged only when it
# carries its own `-r`/`-f`, so quoting a non-recursive `rm` is not a false deny
# even beside a real removal. That narrowing is exact rather than a partial repair
# of the above: it turns on the destructive flag, which the guard already required,
# and never on whether a token sits in command position, which it cannot know.
#
# `jq` is a hard dependency, and its absence refuses rather than falling through:
# the arm in `main` denies any command carrying the literal `rm` while jq is off
# PATH, and allows every other command so the install that repairs the machine
# still runs. .claude/hooks/lib/jq-availability.sh owns the shape.
#
# This is heuristic defense-in-depth behind settings.json permissions, not a
# sandbox. It is the second layer, never the first.
#
# LAYOUT. Everything above `main` loads definitions: sourcing this file defines
# the helpers and constants of its three libraries and judges nothing. The
# executed body lives in `main`, called from the bottom only when the file is
# run rather than sourced, so a test can source the file and assert an internal
# helper directly instead of inferring it from an end-to-end verdict. `set -euo
# pipefail` therefore sits inside `main`, not at the top: at the top, a `source`
# would push those options onto the *caller's* shell. Nothing above `main`
# depends on them: under errexit, a library bash 3.2 cannot parse would end the
# hook before `main` could refuse the call.

# The definitions, in three libraries beside this hook: how the command text is
# read, which absolute paths are removable, and which `rm` segments are judged and
# how. Located by parameter expansion, because this runs on every Bash call and a
# `dirname` would cost a process. When one did not load, `main` refuses a call
# that may name `rm`.
case "${BASH_SOURCE[0]}" in
  */*) _rm_library_directory="${BASH_SOURCE[0]%/*}/lib" ;;
  *) _rm_library_directory=lib ;;
esac
# Each path is written out on a line of its own, because the protected-set check
# reads from them which files this loads, and misses the second of two on a line.
for _rm_library in "$_rm_library_directory/rm-command-text.sh" \
  "$_rm_library_directory/rm-scratch-paths.sh" \
  "$_rm_library_directory/rm-target-verdict.sh"; do
  # shellcheck source=/dev/null
  [[ -f "$_rm_library" ]] && . "$_rm_library" 2>/dev/null
done
unset _rm_library _rm_library_directory

main() {
  set -euo pipefail

  # Declared, not assigned: `local value=$(command)` would mask a non-zero status behind
  # `local`'s own exit code and defeat the errexit above, so a jq that failed for
  # a reason the arm below does not cover would read as a successful empty parse.
  # The file is sourceable, so scoping these also keeps a caller that invokes
  # `main` from having its own globals clobbered.
  local payload command rm_segments rm_segment definition _jq_library_directory
  # rm_whitelist is INITIALIZED, not merely declared: it is assigned only inside the
  # `command -v` branch below, so an unreadable registry left it unset and the read at
  # the absolute-path arm died on `set -u` before any deny arm ran. That made the
  # best-effort promise above false in the worst direction -- exit 1 is not a deny, so
  # the guard stopped guarding rather than losing only the carve-outs. Empty is the
  # degrade _rm_whitelisted_absolute is already written for: it matches nothing, so an
  # absolute scratch path falls to the absolute-path deny.
  local repository_root rm_whitelist=""
  local user_id temporary_root temporary_root_alias="" scratchpad_hint=""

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
    printf 'BLOCKED: block-rm-rf.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
    exit 2
  fi
  gaia_require_jq 'the dangerous-rm guard' "$payload" tool_input 'rm'
  # The literal cannot reach the quote- and backslash-split spellings the
  # tokenizer below resolves (`r\m`, `r""m`), so those are allowed while jq is
  # absent. Strictly better than the status quo it replaces, which allowed every
  # spelling, and closing it needs the tokenizer this arm runs ahead of.

  set +e
  # shellcheck source=lib/hook-payload.sh
  [ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
  set -e
  if ! type gaia_hook_payload_read >/dev/null 2>&1; then
    printf 'BLOCKED: block-rm-rf.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
    exit 2
  fi
  gaia_hook_payload_read_or_refuse "$payload" block-rm-rf.sh

  command=$GAIA_HOOK_COMMAND

  [[ -n "$command" ]] || exit 0

  set +e
  # shellcheck source=lib/safe-read.sh
  [ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/safe-read.sh" ] && . "$_jq_library_directory/safe-read.sh" 2>/dev/null
  set -e
  if ! type gaia_safe_strip_quote_bytes_or_refuse >/dev/null 2>&1 || ! type gaia_safe_splice_continuations >/dev/null 2>&1; then
    printf 'BLOCKED: block-rm-rf.sh cannot load lib/safe-read.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
    exit 2
  fi

  # Each library's last definition, so one cut short part way refuses too. Only a
  # call that holds the word `rm` and then whitespace is refused, so the copy that
  # restores it still runs. The added leading space lets `rm` start the text.
  gaia_safe_splice_continuations "$command"
  gaia_safe_strip_quote_bytes_or_refuse "$GAIA_SAFE_STRIPPED"
  for definition in rm-command-text:neutralize_quoted_separators \
    rm-scratch-paths:_rm_repository_relative_hint rm-target-verdict:_rm_judge_segment; do
    if ! type "${definition#*:}" >/dev/null 2>&1; then
      [[ " $GAIA_SAFE_STRIPPED" == *[![:alnum:]_-][Rr][Mm][[:space:]]* ]] || exit 0
      printf 'BLOCKED: block-rm-rf.sh cannot load lib/%s.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' "${definition%%:*}" >&2
      exit 2
    fi
  done

  # Only pay for the character walk when it could change an outcome. This hook runs
  # on EVERY Bash call, and the walk is O(n) bash over the command string, so a long
  # inline `git commit -m "…" && git push` would otherwise pay for nothing.
  #
  # All three ingredients are required, and gating on `rm` is equivalence-preserving
  # rather than a heuristic: the walk only ever rewrites `;`, `&`, and `|` to spaces
  # and repeats text with a substitution emptied, its delimiters kept and a `$`
  # put between two backticks,
  # so it can neither synthesize the letters of `rm` nor remove them, and it neither
  # writes nor deletes a quote or backslash byte. The probe below therefore returns
  # the same verdict on the walked command as on the unwalked one, which makes
  # skipping the walk a no-op by construction, not a judgment call.
  #
  # The probe is the glob spelling of `rm_word` in lib/rm-target-verdict.sh, and it
  # has to stay in step with it: drop the bytes bash's quote removal drops, then match `rm`
  # case-insensitively. A gate that knows only the literal lowercase spelling skips
  # the walk for `RM -rf ";" $HOME`, segment extraction then stops at the quoted `;`,
  # and `$HOME` is never tokenized, so widening the greps alone leaves this site
  # blind and the whole fix hollow.
  #
  # The probe reads a spliced copy, so an `rm` split by a continuation is still
  # seen. The walk reads the text as sent; its own comment says why.
  #
  # The byte after `rm` is whitespace, or a separator the walk may turn into a
  # space: without either, no segment can start, and a long file that only holds a
  # word such as `format` skips the walk.
  if [[ "$GAIA_SAFE_STRIPPED" == *[Rr][Mm][[:space:]\;\&\|]* && "$command" == *[\\\"\'\`\(\{]* && "$command" == *[\;\&\|$'\n']* ]]; then
    command=$(neutralize_quoted_separators "$command" with-emptied-substitutions)
  fi

  # Splice backslash-newline continuations before either grep reads $command.
  # Both greps below are line-oriented, so a target on a continuation line carries
  # no `rm` token of its own, no segment is ever extracted for it, and it becomes
  # invisible to the guard, while the byte-identical one-line command is denied.
  # A multi-line `rm -rf \` is idiomatic, not contrived, and the target is a plain
  # literal token, exactly what this guard claims to match.
  #
  # Join with NOTHING, not a space: bash removes the backslash-newline entirely,
  # so a continuation splitting a token mid-word (`$HOM\` + newline + `E`)
  # reassembles into that one token. A space-join would instead cut it into two
  # fragments that match no pattern, which is the bypass rather than the fix. The
  # space that already precedes a normal continuation's backslash is what keeps
  # the token boundary in the idiomatic case, so nothing is lost here.
  gaia_safe_splice_continuations "$command"
  command=$GAIA_SAFE_STRIPPED

  # Short-circuit: only act on commands containing `rm` with `-rf`/`-fr`/`-r -f`/etc.
  #
  # The flag is matched anywhere in the rm segment, not just immediately after
  # `rm`. GNU getopt permutes argv, so `rm $HOME -rf` is exactly `rm -rf $HOME`
  # and deletes home on Linux (CI, devcontainers, Linux adopters); BSD/macOS `rm`
  # does not permute, which is why an operand-first invocation looks harmless when
  # hand-tested on a Mac. Requiring adjacency let both that shape and a leading
  # `--no-preserve-root` exit here, before the deny logic below ever ran.
  #
  # A looser short-circuit is fail-safe, not free. It can only ADD denials, never
  # turn a previously-denied command into an allow, because it decides what to
  # *inspect* and the arms in lib/rm-target-verdict.sh decide what to block. It does widen the
  # false-deny surface: `git rm --cached -r .` now denies (the canonical
  # `git rm -r --cached .` already did), which is annoying but safe. Widen this
  # regex only with that asymmetry in mind.
  # The command reaches each read below through process substitution, never a
  # here-string: bash 3.2 writes one to a temp file, and when that fails the
  # read does not run, which here would allow the command.
  if ! grep -Eq "${rm_anchor}${rm_flag_boundary}${rm_flag}" < <(printf '%s\n' "$command"); then
    exit 0
  fi

  # 1. --no-preserve-root is always denied.
  if grep -Eq -- '--no-preserve-root' < <(printf '%s\n' "$command"); then
    deny "BLOCKED: rm with --no-preserve-root is forbidden. It switches off rm's own refusal to remove the filesystem root."
  fi

  # 2. Catastrophic targets.
  #    We scan every whitespace-separated token after `rm`.
  # Extract the rm-segments: each runs from an `rm` to the next `;`/`&&`/`||`/`|`
  # or end-of-line. EVERY segment is inspected, not just the first: a chained
  # command whose leading `rm` is benign is an ordinary cleanup shape
  # (`rm -rf node_modules && rm -rf dist`), so stopping at the first match let a
  # dangerous target ride along behind a harmless one.
  #
  # Each segment must carry its OWN destructive flag. The short-circuit above is a
  # whole-command probe, so without this clause one real `rm -rf dist` licensed
  # judging every other `rm` in the same invocation, and `rm -rf dist && rm /abs/x`
  # denied on a target the guard allows when it stands alone.
  #
  # This is the rare narrowing that costs no coverage. The guard's entire advertised
  # scope is `rm -rf`; a segment with no `-r`/`-f` cannot recurse into a directory,
  # and its targets were already allowed in every spelling when no flagged sibling
  # shared the command. So the removed denials were reachable only by deleting the
  # harmless sibling, which is to say they stopped nobody. What they did cost was
  # every Bash call quoting a non-recursive `rm` as prose, including this repo's own
  # always-loaded shell-cwd rule and its worked example.
  #
  # A flagged segment is unaffected: `rm -rf dist && rm -rf /` is still denied, and
  # so is a flagged `rm` sitting inside a quoted string. That false deny is the
  # deliberate one documented in the header, and narrowing by flag does not touch it.
  rm_segments=$(grep -oE "${rm_anchor}${rm_flag_boundary}${rm_flag}[^;&|]*" < <(printf '%s\n' "$command") || true)
  [[ -n "$rm_segments" ]] || exit 0

  # The registry-declared safe-scratch whitelist (block-rm-rf's only registry read),
  # resolved ONCE per invocation. Best-effort: lib/rm-target-verdict.sh's
  # hardcoded deny arms do not depend on it, so if the resolver or registry is
  # unreachable the guard keeps every protection and loses only the scratch
  # carve-outs (an absolute scratch path then falls to the absolute-path deny -- the safe direction for a deny guard). No hardcoded
  # fallback list: an unreadable registry yields an empty whitelist,
  # never a hand-maintained copy of the set the registry now owns.
  # Both loads are bracketed in `set +e` because the errexit above sits in a
  # FUNCTION, not a subshell, so an abort here is the hook's exit -- and exit 2 is
  # the deny code, refusing every flagged rm, the allowed targets included.
  # The `|| true` arms do not cover it: on stock bash 3.2 an unparseable lib
  # abandons the shell before the arm on that line runs. The command -v gate below
  # is what degrades, exactly as it already did for an absent lib.
  if repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)"; then
    set +e
    # shellcheck source=/dev/null
    source "$repository_root/.gaia/scripts/main-root-lib.sh" 2>/dev/null
    # shellcheck source=/dev/null
    source "$repository_root/.gaia/scripts/state-registry-lib.sh" 2>/dev/null
    set -e
    if command -v gaia_registry_rm_whitelist >/dev/null 2>&1; then
      rm_whitelist="$(gaia_registry_rm_whitelist 2>/dev/null || true)"
    fi
  fi

  # The session scratchpad's roots. Claude Code places it under CLAUDE_CODE_TMPDIR when
  # that is set and under /tmp otherwise, never under TMPDIR (on macOS that is a
  # per-user /var/folders path the scratchpad does not use). macOS resolves /tmp to
  # /private/tmp and hands sessions the resolved spelling, so both are roots. A failed
  # `id` leaves the uid empty, which the helper treats as matching nothing.
  user_id="$(id -u 2>/dev/null)" || user_id=''
  temporary_root="${CLAUDE_CODE_TMPDIR:-/tmp}"
  [[ "$temporary_root" == /tmp || "$temporary_root" == /tmp/* ]] && temporary_root_alias="/private$temporary_root"
  [[ -n "$user_id" ]] && scratchpad_hint="${temporary_root%/}/claude-$user_id/*/scratchpad/*"

  # Process substitution keeps the loop in the current shell, so deny()'s exit is
  # the hook's exit rather than a subshell's.
  while IFS= read -r rm_segment; do
    [[ -n "$rm_segment" ]] || continue
    _rm_judge_segment "$rm_segment"
  done < <(printf '%s\n' "$rm_segments")

  exit 0
}

# Run the body only when EXECUTED. A `source` stops here with the helpers above
# defined and stdin untouched, which is what lets the suite assert
# neutralize_quoted_separators directly: its position-preserving invariant is what
# makes the walk's fast-path gate a no-op, and no end-to-end payload can reach it
# (substitution and deletion agree on every verdict a caller could ever provoke).
if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  main "$@"
fi
