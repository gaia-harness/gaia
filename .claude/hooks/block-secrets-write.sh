#!/usr/bin/env bash
# PreToolUse Edit/Write hook: deny writes that contain obvious secrets.
#
# Patterns:
#   - AWS access key prefix:   AKIA[0-9A-Z]{16}
#   - GitHub PATs:             ghp_, gho_, ghu_, ghs_, ghr_  (followed by token chars)
#   - Private key headers:     -----BEGIN [A-Z ]*PRIVATE KEY-----
#   - a target path whose basename is `.env` or `.env.<anything>`, refused
#     before any content is read, in any capitalization, because the default
#     macOS filesystem is case-insensitive; `.env.example` is the one exemption
#   - dotenv-style assignment to suspicious names, with or without a leading
#     export / declare / typeset / local / readonly and that keyword's own
#     options. In a write whose destination is named `.env.example`, this rule
#     alone drops its placeholder allowlist and judges the value by SHAPE only,
#     the way the dotenv path deny and the read guard special-case that file; the three
#     rules above still run on it:
#       (_TOKEN|_SECRET|_KEY|_PASSWORD)=<non-placeholder-value>
#       Placeholders allowed: empty, "", '', x, xxx, changeme, REPLACE_ME,
#       TODO, PLACEHOLDER, ${...}, $VAR, and three whole-value shapes: $(...)
#       (unnested), <...>, and a your-* / fake-* / dummy-* / example*
#       placeholder (case-insensitive).
#     A shell declaration additionally allows the ordinary expansion forms as
#     whole values: a positional ($1, ${1}), an EMPTY operand (${VAR:-}), a
#     value that is nothing but braced references (${A}${B}), and ${VAR}
#     followed by a segment-bounded path. A trailing comment or ; && || clause
#     comes off before the value is read, and it is read rather than
#     discarded: a tail carrying an assignment is judged by the same
#     allowlist, and any other tail by shape, a 13+ alphanumeric run mixing
#     letters and digits. That shape bound is the honest limit, an all-letter
#     or under-13 secret parked in a comment clears it.
set -euo pipefail

payload=''
IFS= read -r -d '' payload || :
# jq-availability arm: refuse loudly rather than fail open when the interpreter
# this hook reads its payload with is absent. This matcher cannot reach the jq
# install itself, so the refusal is unconditional within it and the call below
# passes no binding literal; the contract lives in
# .claude/hooks/lib/jq-availability.sh.
_jq_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _jq_library_directory=''
set +e
# shellcheck source=lib/jq-availability.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/jq-availability.sh" ] && . "$_jq_library_directory/jq-availability.sh" 2>/dev/null
set -e
if ! type gaia_require_jq >/dev/null 2>&1; then
  printf 'BLOCKED: block-secrets-write.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the secret-content write guard' "$payload" tool_input

set +e
# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
set -e
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: block-secrets-write.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read_or_refuse "$payload" block-secrets-write.sh
# The destination, read for the one path-scoped exemption in rule 4 below. Every
# tool on this matcher (Edit, Write, MultiEdit) carries it; a payload without one
# resolves to empty, matches no exemption, and is scanned in full.
file_path=$GAIA_HOOK_FILE_PATH

# Dotenv path deny, ahead of the content scan and independent of it: a write to
# `.env` or `.env.<anything>` is refused whatever it contains, and an empty
# write is refused too. Only the basename `.env.example` passes through to the
# scan below.
is_env_example=0
if [[ -n "$file_path" ]]; then
  # No process: a failed `basename` would end the hook with a non-blocking status.
  # A regex, not `##*/`: bash 3.2's longest-prefix strip takes minutes on a long
  # name with an early or no slash. Trailing slashes come off, as `basename` does.
  dotenv_base=''
  if [[ "$file_path" =~ ^(.*/)?([^/]+)/*$ ]]; then dotenv_base=${BASH_REMATCH[2]}; fi
  is_dotenv=0
  shopt -s nocasematch
  [[ "$dotenv_base" == ".env.example" ]] && is_env_example=1
  [[ "$dotenv_base" == ".env" || "$dotenv_base" == .env.* ]] && is_dotenv=1
  shopt -u nocasematch
  if [[ "$is_env_example" -eq 0 && "$is_dotenv" -eq 1 ]]; then
    gaia_print_deny "BLOCKED: writes to '$file_path' are forbidden. .env files must remain gitignored and edited manually by the developer. They hold local secrets this session is kept from reading, so a write here would overwrite values it cannot see."
    exit 0
  fi
fi

# Pull whichever field carries the new content (Edit uses new_string, Write uses content,
# MultiEdit uses edits[].new_string). Concatenate so a single pattern scan covers all.
content=$(jq -r '
  ( .tool_input.new_string // "" ) + "\n" +
  ( .tool_input.content    // "" ) + "\n" +
  ( ( .tool_input.edits // [] ) | map(.new_string // "") | join("\n") )
' <<<"$payload") || gaia_hook_payload_refuse block-secrets-write.sh

[[ -n "$content" && "$content" != $'\n\n\n' ]] || exit 0

deny() {
  gaia_print_deny "$1"
  exit 0
}

# Every scan reads its text through process substitution, never a here-string:
# bash writes one to a temp file (3.2 always, 5.1 and later past a pipe's
# capacity), and when that fails the command does not run, which reads as no
# match.
#
# grep answers 0 for a match and 1 for none. Any other status (an error, no
# grep, a signal) means the scan did not run, so the write is refused. Each scan
# assigns its status inside the redirected group and starts it at 2, so a
# substitution that cannot be created leaves 2 rather than grep's "no match".
# Each grep stays at the top level of the script, where its status can end the
# hook.
require_scan() {
  [ "$1" -le 1 ] && return 0
  printf 'BLOCKED: block-secrets-write.sh cannot run its secret scan (grep or its input failed), so this call cannot be checked. Retry the call; if it is refused again, stop and report it.\n' >&2
  exit 2
}

# 1. AWS access keys.
scan_status=2
{ grep -Eq 'AKIA[0-9A-Z]{16}'; scan_status=$?; } < <(printf '%s\n' "$content") || true
require_scan "$scan_status"
if [ "$scan_status" -eq 0 ]; then
  deny "BLOCKED: write contains an AWS access-key id (AKIA…). Use environment variables, never commit secrets."
fi

# 2. GitHub PATs.
scan_status=2
{ grep -Eq '\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}'; scan_status=$?; } < <(printf '%s\n' "$content") || true
require_scan "$scan_status"
if [ "$scan_status" -eq 0 ]; then
  deny "BLOCKED: write contains a GitHub personal-access-token. Use environment variables, never commit secrets."
fi

# 3. Private key headers.
scan_status=2
{ grep -Eq -- '-----BEGIN [A-Z ]*PRIVATE KEY-----'; scan_status=$?; } < <(printf '%s\n' "$content") || true
require_scan "$scan_status"
if [ "$scan_status" -eq 0 ]; then
  deny "BLOCKED: write contains a PEM private-key header. Never commit private keys."
fi

# 4. dotenv-style assignments to suspicious names with non-placeholder values.
#    Iterate matching lines and apply the placeholder allowlist.

# A deny reason quotes at most this much of its line: the reason reaches jq as an
# argument, and a long enough one fails to spawn, which would allow the write.
quoted_line_limit=200

# The suspicious-name grammar, named once because TWO callers read it: the loop
# feeder at the bottom, and the executable-tail rescan inside the loop, which
# has to recognize a second assignment parked after `;` / `&&` / `||` by the
# same rule that recognized the first one. A private copy in either place is a
# copy that drifts.
#
# The declaration keyword carries its own options, so the group has to accept
# them too. `declare -r` and `local -r` are the idiomatic spellings in careful
# bash, and a group that only accepts the bare keyword takes exactly those lines
# back out of the scan, which is the failure recognizing the keywords exists to
# close. `typeset` is bash's synonym for `declare` and belongs with the others.
#
# Statement separators may stand ahead of the name: `; B_KEY=…` or `&& B_KEY=…`
# runs the assignment as surely as a line that begins with it, so a line is not
# let past by opening with them.
name_re='^[[:space:];&|]*((export|declare|typeset|local|readonly)[[:space:]]+(-[A-Za-z-]+[[:space:]]+)*)?[A-Za-z_][A-Za-z0-9_]*(_TOKEN|_SECRET|_KEY|_PASSWORD)[[:space:]]*='

# The value judgement (after_equals, trim_value, secret_shaped, value_allowed).
# shellcheck source=lib/secret-value-allowlist.sh
set +e
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/secret-value-allowlist.sh" ] && . "$_jq_library_directory/secret-value-allowlist.sh" 2>/dev/null
set -e
if ! type value_allowed >/dev/null 2>&1 || ! type secret_shaped >/dev/null 2>&1 || ! type trim_value >/dev/null 2>&1 || ! type after_equals >/dev/null 2>&1; then
  printf 'BLOCKED: block-secrets-write.sh cannot load lib/secret-value-allowlist.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi

# The assignment lines both branches below judge. The lines are selected in the
# shell, never from grep's answer: a grep that wrongly reports "no match", or a
# capture whose inner pipe cannot be created, would read as no assignments, which
# no status can tell apart from a real absence. grep's status only has to say it
# could run. `set -f` stays on to the end of the hook.
scan_status=2
{ grep -Eq "$name_re"; scan_status=$?; } < <(printf '%s\n' "$content") || true
require_scan "$scan_status"
set -f
assignments=()
# The glob runs before the regex: bash 3.2 compiles the regex on every `=~`, and a
# megabyte of short `=` lines would outrun the hook timeout. The lines that pass
# the glob are still bounded, since each one pays the regex and, when it matches,
# the value judgement below; a hook past its timeout does not block, so a write
# with more than this many refuses instead.
candidate_line_limit=75000
candidate_lines=0
IFS=$'\n'
# shellcheck disable=SC2206 # split into lines on purpose
content_lines=($content)
unset IFS
for line in ${content_lines[@]+"${content_lines[@]}"}; do
  case "$line" in
    *_TOKEN* | *_SECRET* | *_KEY* | *_PASSWORD*) ;;
    *) continue ;;
  esac
  case "$line" in *=*) ;; *) continue ;; esac
  candidate_lines=$((candidate_lines + 1))
  if [ "$candidate_lines" -gt "$candidate_line_limit" ]; then
    # shellcheck disable=SC2016 # backticks quote a literal `=` in the message, not a command substitution
    printf 'BLOCKED: block-secrets-write.sh will not judge a write with more than %s lines that mention a guarded suffix (_TOKEN, _SECRET, _KEY, _PASSWORD) and an `=`. Split the write.\n' "$candidate_line_limit" >&2
    exit 2
  fi
  if [[ "$line" =~ $name_re ]]; then assignments+=("$line"); fi
done

# `.env.example` is judged by SHAPE alone, skipping the placeholder allowlist
# below: a committed file whose purpose is placeholders, so the allowlist
# elsewhere would refuse its own real content. The dotenv path deny above and
# `block-sensitive-read.sh` exempt it by the same basename.
#
# Its honest limit is the shape rule's own, stated where that rule is defined:
# the bound is on the RUN, so a value whose every alphanumeric run is under 13
# or unmixed clears. The segmented case is what that admits furthest past the
# allowlist it replaces, and it is the one worth naming here: a UUID-format key,
# or a base64 secret broken by `/` or `+`, writes into this tracked file while
# the same value stays denied at every other path. The cost runs the other way
# too, and is accepted rather than hidden: an ordinary value carrying a 13+
# mixed run, say a hostname like `myapp123456789.example.com`, is refused here.
#
# The match is this exact basename in any capitalization, so any other file
# reaches the full allowlist below (`.env` and `.env.*` never get that far: the
# dotenv path deny above refuses them).
if [ "$is_env_example" -eq 1 ]; then
  for line in ${assignments[@]+"${assignments[@]}"}; do
    after_equals "$line"
    # shellcheck disable=SC2154 # set by lib/secret-value-allowlist.sh
    if secret_shaped "$after_equals_value"; then
      deny "BLOCKED: write assigns secret-shaped material in .env.example: '${line:0:quoted_line_limit}'. That file carries placeholders; keep the real value in a gitignored .env."
    fi
  done
  exit 0
fi

# collapse_separators <text>: separated_tail is <text> with each `||` and `&&`
# turned into `;`. Chunked, because bash 3.2's pattern substitution grows with
# matches times length and a hook past its timeout does not block. The pairs are
# replaced first, and only then is a lone `|` or `&` ending the chunk carried
# into the next, so a pair straddling a chunk edge still collapses.
collapse_separators() {
  local text=$1 carry='' block chunk piece offset chunk_offset length=${#1}
  separated_tail=''
  for ((offset = 0; offset < length; offset += 4096)); do
    block=${text:offset:4096}
    piece=''
    for ((chunk_offset = 0; chunk_offset < ${#block}; chunk_offset += 256)); do
      chunk=$carry${block:chunk_offset:256}
      carry=''
      chunk=${chunk//'||'/;}
      chunk=${chunk//'&&'/;}
      case $chunk in *'|' | *'&') carry=${chunk: -1} chunk=${chunk%?} ;; esac
      piece+=$chunk
    done
    separated_tail+=$piece
  done
  separated_tail+=$carry
}

# A tail opens at a separator preceded by whitespace; group 1 is the separator.
tail_pattern='[[:space:]]+(#|[|][|]|&&|;).*$'
comment_pattern='[[:space:]]+#.*$'
statement_pattern='[[:space:]]+([|][|]|&&|;).*$'

for line in ${assignments[@]+"${assignments[@]}"}; do
  after_equals "$line"
  rest=$after_equals_value

  # Judge the value UNTRIMMED first, and only fall through to the tail handling
  # when nothing matches. A `;`, `&&`, `||`, or `#` can sit INSIDE the value
  # rather than after it, and the tail strip cannot tell the two apart: it is a
  # regex, not a parser, so it has no substitution or quoting context.
  # `$(cmd 2>/dev/null || true)` is the shape that matters, since it is how this
  # repo's own scripts guard a command substitution, and truncating it at the
  # `||` leaves a value with no closing paren that no arm can match. Ordering
  # the untrimmed judgement first is what bounds the strip: it can turn a deny
  # into an allow, never an allow into a deny.
  trim_value "$rest"
  # shellcheck disable=SC2154 # set by lib/secret-value-allowlist.sh
  if value_allowed "$trimmed_value"; then
    continue
  fi

  # A shell line carries a tail a dotenv line never does: a trailing comment, or
  # a second statement after `;`, `&&`, `||`. It has to come off before the
  # allowlist reads the value, or the whole remainder of the line becomes the
  # value, no arm can match, and an ordinary secret-free
  # `export FOO_KEY="$BAR" # note` is hard-blocked by a deny that tells its
  # author to use the environment variable the line already uses.
  #
  # The tail comes off, but it is never DISCARDED unread. A comment beside a
  # placeholder, or a second assignment after `;`, is exactly where a real key
  # gets parked, so dropping it unexamined would trade the false positive above
  # for a hole. How it is read depends on which separator opened it, because the
  # two tails differ in kind and only one of them has structure worth reusing.
  if [[ "$rest" =~ $tail_pattern ]]; then
    tail=${BASH_REMATCH[0]}
    sep=${BASH_REMATCH[1]}
    tail_has_assignment=0
    if [ "$sep" != "#" ]; then
      # An EXECUTABLE tail carrying an assignment is judged by the assignment
      # rule, not by shape: split on the separators and run the same name
      # grammar and the same allowlist over each fragment. Shape alone lets a
      # parked key through whenever it is under 13 characters or all letters,
      # and the feeder matches name_re per line, anchored, so it never re-reads
      # a fragment.
      #
      # The grammar is tested per FRAGMENT, never against the whole tail: it is
      # anchored at `^`, and the tail still opens with its own separator, so a
      # whole-tail test can never match and would silently downgrade every one
      # of these to the shape rule.
      #
      # The operators collapse to `;`, then the shell splits on it; globbing is
      # already off.
      collapse_separators "$tail"
      IFS=';'
      # shellcheck disable=SC2206 # split at the separators on purpose
      fragments=($separated_tail)
      unset IFS
      for frag in ${fragments[@]+"${fragments[@]}"}; do
        # The glob first: a long run of separators leaves a fragment per pair,
        # and a regex per empty one outruns the hook timeout.
        case "$frag" in *=*) ;; *) continue ;; esac
        [[ "$frag" =~ $name_re ]] || continue
        tail_has_assignment=1
        after_equals "$frag"
        trim_value "$after_equals_value"
        if ! value_allowed "$trimmed_value"; then
          deny "BLOCKED: write parks a secret assignment after a shell separator: '${line:0:quoted_line_limit}'. Use environment variables / .env (gitignored), not committed source."
        fi
      done
    fi
    # A comment tail, or an executable tail carrying no assignment at all, has
    # no structure to reuse, so it falls back to the shape rule.
    if [ "$tail_has_assignment" -eq 0 ] && secret_shaped "$tail"; then
      deny "BLOCKED: write parks secret-shaped material in a trailing comment or statement: '${line:0:quoted_line_limit}'. Use environment variables / .env (gitignored), not committed source."
    fi
  fi

  # Now the value itself, with the tail off. The comment separator has to be
  # preceded by whitespace so a `#` inside the value itself is not read as one.
  assigned_value=$rest
  # Each match runs to the end of the value, so the strip is a slice by length:
  # bash 3.2's `%` with a long literal pattern grows with the square of it.
  if [[ "$assigned_value" =~ $comment_pattern ]]; then assigned_value=${assigned_value:0:$((${#assigned_value} - ${#BASH_REMATCH[0]}))}; fi
  if [[ "$assigned_value" =~ $statement_pattern ]]; then assigned_value=${assigned_value:0:$((${#assigned_value} - ${#BASH_REMATCH[0]}))}; fi
  trim_value "$assigned_value"
  if value_allowed "$trimmed_value"; then
    continue
  fi
  deny "BLOCKED: write contains a non-placeholder secret assignment: '${line:0:quoted_line_limit}'. Use environment variables / .env (gitignored), not committed source."
done

exit 0
