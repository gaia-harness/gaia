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
#   - JavaScript and TypeScript string literal given to a suspicious name, in a
#     file of any type but `.env.example`; the names, forms and limits are in
#     lib/secret-literals.sh

# shellcheck disable=SC2154  # the secret_* patterns are set in lib/secret-literals.sh
set -euo pipefail

payload=$(cat)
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

set +e
# shellcheck source=lib/secret-literals.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/secret-literals.sh" ] && . "$_jq_library_directory/secret-literals.sh" 2>/dev/null
set -e
if ! type secret_shaped >/dev/null 2>&1 || ! type find_secret_literal >/dev/null 2>&1; then
  printf 'BLOCKED: block-secrets-write.sh cannot load lib/secret-literals.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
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
#
# The basename is matched case-insensitively, because the default macOS
# filesystem is, so `.ENV` names the same file as `.env`.
is_env_example=0
if [[ -n "$file_path" ]]; then
  dotenv_base=$(basename -- "$file_path")
  is_dotenv=0
  shopt -s nocasematch
  [[ "$dotenv_base" == ".env.example" ]] && is_env_example=1
  [[ "$dotenv_base" == ".env" || "$dotenv_base" == .env.* ]] && is_dotenv=1
  shopt -u nocasematch
  if [[ "$is_env_example" -eq 0 && "$is_dotenv" -eq 1 ]]; then
    jq -n --arg reason "BLOCKED: writes to '$file_path' are forbidden. .env files must remain gitignored and edited manually by the developer. They hold local secrets this session is kept from reading, so a write here would overwrite values it cannot see." '{
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: $reason
      }
    }'
    exit 0
  fi
fi

# Pull whichever field carries the new content (Edit uses new_string, Write uses content,
# MultiEdit uses edits[].new_string). Concatenate so a single pattern scan covers all.
content=$(printf '%s' "$payload" | jq -r '
  ( .tool_input.new_string // "" ) + "\n" +
  ( .tool_input.content    // "" ) + "\n" +
  ( ( .tool_input.edits // [] ) | map(.new_string // "") | join("\n") )
' 2>/dev/null) || gaia_hook_payload_refuse block-secrets-write.sh

[[ -n "$content" && "$content" != $'\n\n\n' ]] || exit 0

deny() {
  jq -n --arg reason "$1" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $reason
    }
  }'
  exit 0
}

# Every scan reads its text through process substitution, never a here-string:
# bash 3.2 writes one to a temp file, and when that fails the command does not
# run, which reads as no match.
#
# grep answers 0 for a match and 1 for none. Any other status (an error, no
# grep, a signal) means the scan did not run, so the write is refused. Each grep
# stays at the top level of the script, where its status can end the hook.
require_scan() {
  [ "$1" -le 1 ] && return 0
  printf 'BLOCKED: block-secrets-write.sh cannot run its secret scan (grep failed), so this call cannot be checked. Retry the call; if it is refused again, stop and report it.\n' >&2
  exit 2
}

# 1. AWS access keys.
scan_status=0
grep -Eq 'AKIA[0-9A-Z]{16}' < <(printf '%s\n' "$content") || scan_status=$?
require_scan "$scan_status"
if [ "$scan_status" -eq 0 ]; then
  deny "BLOCKED: write contains an AWS access-key id (AKIA…). Use environment variables, never commit secrets."
fi

# 2. GitHub PATs.
scan_status=0
grep -Eq '\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}' < <(printf '%s\n' "$content") || scan_status=$?
require_scan "$scan_status"
if [ "$scan_status" -eq 0 ]; then
  deny "BLOCKED: write contains a GitHub personal-access-token. Use environment variables, never commit secrets."
fi

# 3. Private key headers.
scan_status=0
grep -Eq -- '-----BEGIN [A-Z ]*PRIVATE KEY-----' < <(printf '%s\n' "$content") || scan_status=$?
require_scan "$scan_status"
if [ "$scan_status" -eq 0 ]; then
  deny "BLOCKED: write contains a PEM private-key header. Never commit private keys."
fi

# 4. dotenv-style assignments to suspicious names with non-placeholder values.
#    Iterate matching lines and apply the placeholder allowlist.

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
name_re='^[[:space:]]*((export|declare|typeset|local|readonly)[[:space:]]+(-[A-Za-z-]+[[:space:]]+)*)?[A-Za-z_][A-Za-z0-9_]*('"$secret_name_endings"')[[:space:]]*='

# Everything run once per matching line matches in bash and returns through a
# variable: a command substitution, grep or sed per line adds processes, and a
# hook that outruns its timeout does not block.
surrounding_space_pattern='^[[:space:]]*(.*[^[:space:]])?[[:space:]]*$'
double_quoted_pattern='^"(.*)"$'
single_quoted_pattern="^'(.*)'\$"

# Strip surrounding whitespace, then one matched pair of surrounding quotes,
# into trimmed_value. A pattern that cannot match leaves the text as it was,
# never empty, since an empty value is allowed.
trim_value() {
  trimmed_value=$1
  if [[ "$trimmed_value" =~ $surrounding_space_pattern ]]; then trimmed_value=${BASH_REMATCH[1]}; fi
  if [[ "$trimmed_value" =~ $double_quoted_pattern ]]; then trimmed_value=${BASH_REMATCH[1]}; fi
  if [[ "$trimmed_value" =~ $single_quoted_pattern ]]; then trimmed_value=${BASH_REMATCH[1]}; fi
}

# The -i of the placeholder shapes is nocasematch, switched on for that one
# match only, so the literal list above it stays case-sensitive.
placeholder_pattern='^\$\{[A-Za-z_][A-Za-z0-9_]*\}$|^\$[A-Za-z_][A-Za-z0-9_]*$|^\$\([^)]+\)$|^<.+>$|^(your|fake|dummy)[-_]|^example'
reference_pattern='^\$[0-9]$|^\$\{[0-9]+\}$|^\$\{[A-Za-z_][A-Za-z0-9_]*:?[-+?=]\}$|^(\$\{[A-Za-z_][A-Za-z0-9_]*\})+$|^\$\{[A-Za-z_][A-Za-z0-9_]*\}([/.][A-Za-z0-9_-]{1,12})+$'

# value_allowed <value>: 0 when the value carries no literal secret. Every arm
# is a shape heuristic, not a proof. The your-/fake-/dummy-/example prefix
# arms match the start of the value and admit any tail; the other arms match
# the whole value.
#
# `$(mint_key)` and `$(echo <a-literal-secret>)` are the same shape, so the
# substitution arm admits both; separating them needs reading the command, and
# this allowlist does not claim to.
value_allowed() {
  local candidate_value="$1" is_placeholder=0
  if [ -z "$candidate_value" ]; then
    return 0
  fi
  case "$candidate_value" in
    x|xx|xxx|xxxx|changeme|CHANGEME|REPLACE_ME|TODO|PLACEHOLDER|placeholder)
      return 0 ;;
  esac
  shopt -s nocasematch
  if [[ "$candidate_value" =~ $placeholder_pattern ]]; then is_placeholder=1; fi
  shopt -u nocasematch
  if [ "$is_placeholder" -eq 1 ]; then
    return 0
  fi
  # A shell declaration (`export FOO_KEY=…`) reaches this rule too, and those
  # values are variable references far more often than dotenv literals are.
  # The bare-identifier arm above admits none of the ordinary expansion forms,
  # so these whole-value shapes are allowed alongside it: a positional in
  # either spelling (`$1`, `${1}`), an expansion whose operand is EMPTY
  # (`${VAR:-}`, `${VAR:?}`), a value that is nothing but braced references
  # (`${A}${B}`), and an expansion followed by a path (`${ROOT}/dev.pem`).
  #
  # Each is anchored end to end, and the operand arm requires the operand to be
  # empty rather than merely short: a default value is exactly where a real
  # secret lands, and no shape test tells `${K:-550e8400-e29b-41d4-a716-…}`
  # from a legitimate one, because a segmented secret has the same structure a
  # placeholder does. The all-references arm needs no bound at all, since a
  # value made only of references contains no literal to hide one in.
  #
  # The path arm bounds each segment. Requiring the literal to open with `/` or
  # `.` bounds only where the tail starts, not how long it runs, so on its own
  # the separator would unlock the whole character set a secret is written in:
  # `${X}/sk-live-…` is one segment, not a path. Bounding each segment keeps
  # `${ROOT}/dev.pem` and drops the secret.
  #
  # These deliberately do NOT match a value containing `$(…)`. A reference
  # inside a substitution body would otherwise re-open the splice bypass the
  # `$(…)` arm above exists to close, since `$(echo ${X})<secret>` contains a
  # reference like any other.
  if [[ "$candidate_value" =~ $reference_pattern ]]; then
    return 0
  fi
  return 1
}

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
# reaches the full allowlist below as before (`.env` and `.env.*` never get that
# far: the dotenv path deny above refuses them).
scan_status=0
assignment_lines=$(grep -E "$name_re" < <(printf '%s\n' "$content")) || scan_status=$?
require_scan "$scan_status"

if [ "$is_env_example" -eq 1 ]; then
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    if secret_shaped "${line#*=}"; then
      deny "BLOCKED: write assigns secret-shaped material in .env.example: '$line'. That file carries placeholders; keep the real value in a gitignored .env."
    fi
  done < <(printf '%s\n' "$assignment_lines")
  exit 0
fi

# A tail opens at a separator preceded by whitespace; group 1 is the separator.
tail_pattern='[[:space:]]+(#|[|][|]|&&|;).*$'
comment_pattern='[[:space:]]+#.*$'
statement_pattern='[[:space:]]+([|][|]|&&|;).*$'

while IFS= read -r line; do
  [ -n "$line" ] || continue
  rest=${line#*=}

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
      # and the feeder grep is line-anchored, so it never re-reads a fragment.
      #
      # The grammar is tested per FRAGMENT, never against the whole tail: it is
      # anchored at `^`, and the tail still opens with its own separator, so a
      # whole-tail test can never match and would silently downgrade every one
      # of these to the shape rule.
      #
      # The operators collapse to `;`, then the shell splits on it with
      # globbing off.
      separated_tail=${tail//'||'/;}
      separated_tail=${separated_tail//'&&'/;}
      set -f
      IFS=';'
      # shellcheck disable=SC2206 # split at the separators on purpose
      fragments=($separated_tail)
      unset IFS
      set +f
      for frag in ${fragments[@]+"${fragments[@]}"}; do
        [[ "$frag" =~ $name_re ]] || continue
        tail_has_assignment=1
        trim_value "${frag#*=}"
        if ! value_allowed "$trimmed_value"; then
          deny "BLOCKED: write parks a secret assignment after a shell separator: '$line'. Use environment variables / .env (gitignored), not committed source."
        fi
      done
    fi
    # A comment tail, or an executable tail carrying no assignment at all, has
    # no structure to reuse, so it falls back to the shape rule.
    if [ "$tail_has_assignment" -eq 0 ] && secret_shaped "$tail"; then
      deny "BLOCKED: write parks secret-shaped material in a trailing comment or statement: '$line'. Use environment variables / .env (gitignored), not committed source."
    fi
  fi

  # Now the value itself, with the tail off. The comment separator has to be
  # preceded by whitespace so a `#` inside the value itself is not read as one.
  assigned_value=$rest
  if [[ "$assigned_value" =~ $comment_pattern ]]; then assigned_value=${assigned_value%"${BASH_REMATCH[0]}"}; fi
  if [[ "$assigned_value" =~ $statement_pattern ]]; then assigned_value=${assigned_value%"${BASH_REMATCH[0]}"}; fi
  trim_value "$assigned_value"
  if value_allowed "$trimmed_value"; then
    continue
  fi
  deny "BLOCKED: write contains a non-placeholder secret assignment: '$line'. Use environment variables / .env (gitignored), not committed source."
done < <(printf '%s\n' "$assignment_lines")

# 5. A quoted literal given to a suspicious name in JavaScript or TypeScript.
#    The names, the forms and what they miss: lib/secret-literals.sh.
scan_status=0
literal_matches=$(grep -noE "$secret_literal_match_pattern" < <(printf '%s\n' "$content")) || scan_status=$?
require_scan "$scan_status"
if find_secret_literal "$literal_matches"; then
  deny "BLOCKED: write puts a secret-shaped literal in a secret-named variable or property, at: $secret_literal_match. Read it from an environment variable / .env (gitignored), not committed source."
fi

exit 0
