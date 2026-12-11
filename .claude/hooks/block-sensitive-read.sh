#!/usr/bin/env bash
# PreToolUse Read + Grep + Bash + Monitor hook: the read-side guard for dotenv files and
# for key, certificate, and credential paths, in one process. Two guards used to
# do this, registered on the same three matchers, and every Read, Grep and Bash
# call paid for both. The write-side counterpart is block-secrets-write.sh,
# which judges write CONTENT and the dotenv write PATH; this hook judges read
# PATHS.
#
# TWO CLASSES, TWO REASONS, ONE ORDER. Each path class keeps its own deny
# message. An input that matches both classes (`secrets/.env`) is judged dotenv
# first and the dotenv reason is the one emitted. Across a whole Bash command
# the order holds too: the environment-dump arm and the dotenv class rule on
# every segment before the secret-path class rules on any, so a command naming
# both a key path and a dotenv path gets the dotenv reason whichever came first
# in the text.
#
# This hook is the WHOLE read-side guard for both classes. It carries no
# settings.json backstop behind it, and that is deliberate: a Read() deny rule
# in permissions.deny arms Claude Code's deniedPathInsideDirectory circuit
# breaker, which is bypass-immune and forces a manual approval prompt for every
# grep, rg, diff, git, cp and mv whose target directory could contain a denied
# path -- which, for a rule written with a `**` glob, is every directory in the
# tree. The prompt is unconditional and cannot be waived by an allow rule, so
# the cost is paid on every recursive search forever. A guard nobody can afford
# to leave on is not protection. Moving the whole obligation here buys that
# back. What it costs is stated honestly below.
#
# What this guard covers:
#   - the Read tool against .env and any variant (.env.local, .env.production,
#     .env.<anything>), excluding the committed .env.example placeholder, and
#     against secret paths: a basename ending .key or .pem, a basename
#     containing "credential" (case-insensitive) unless it is a TypeScript
#     file, and any path under a directory named secrets;
#   - the Grep tool's `path` and `glob`, which in content mode return file
#     contents and so read a path exactly as Read does;
#   - Bash and Monitor readers against the same sets: cat, head, tail, sed, xxd, od,
#     hexdump, strings, nl, less, more, diff, cut, tac, paste, awk, perl, and
#     the grep family (grep, egrep, fgrep, rgrep, rg);
#   - sourcing (source / .), and redirection from a dotenv path (< / $(<...));
#   - bare process-environment dumps (env, printenv) that read the shell
#     environment rather than a file, so no file-permission rule ever governed
#     them.
#
# The secret-path class differs from the four Read() globs it replaced
# (Read(**/*.key), Read(**/*.pem), Read(**/*credential*), Read(**/secrets/*))
# in three ways. Two widen it: the credential match is case-insensitive where
# the glob was case-sensitive, and any path under a secrets directory matches
# where the glob reached only a file directly inside it. One narrows it: a
# TypeScript file whose name mentions credentials is readable, because the bare
# substring denied ordinary source and tests (a login spec named
# for invalid credentials) while no credential store uses that extension. A
# Markdown file stays denied: a hand-written credentials note is plausible.
#
# The grep family needs argument grammar rather than a token sweep, because
# `grep PATTERN FILE` puts a non-path in first position and `grep '.env'
# .gitignore` must stay allowed. That grammar lives in lib/reader-operands.sh.
#
# HONEST LIMITS. This is heuristic defense-in-depth, not a sandbox: it
# pattern-matches command text and can be evaded by determined obfuscation. It
# does not reach MCP-mediated shell execution (an MCP server's own shell
# tool), a subprocess that opens the file itself (a Node or
# Python script reading it directly), or a deliberately obfuscated reader.
#
# ONE MORE SPELLING IS OPEN AND IS NONE OF THOSE. The operand walk splits a
# segment on whitespace before quotes are stripped, so a quoted path CONTAINING
# A SPACE arrives as two fragments and neither one strips to the real path:
# `cat "my .env.local"` and `cat "my file.key"` are allowed where
# `cat my\ .env.local` and `cat my\ file.key` are denied. Coalescing the
# fragments is tokenizer work rather than a table entry, and a half-done
# tokenizer is how the flag tables went wrong, so it is named here instead of
# guessed at. Treat this list as the spellings known to be open, never as a
# closed set.
#
# A search filter is judged as a glob by the path predicates, the same
# best-effort reading the Grep tool arm gives its `glob`. It catches the literal
# shapes (`rg -g '.env*'`, `--include=.env.local`, `rg -g '*.key'`,
# `--include='*.pem'`) and passes any glob that only expands onto a protected
# file: `--include='*'`, a brace glob such as `{.env,x}` or `*.{key,pem}`, a
# bracket such as `.[e]nv`, an `--iglob` in another case. A filter element
# starting `!` or `^` is never judged, since ripgrep and ugrep read those as
# exclusions, so GNU or BSD grep given `--include='!.env'` or
# `--include='!x.key'` for a file really named that way also passes. File
# selection spelled as a type rather than a glob is not read at all:
# `rg --type-add e:.env* -te`, `rg --type-add k:*.key -tk`, and ugrep's
# extension filters.
#
# THE GUARD ALSO DENIES ONE THING IT SHOULD NOT, which the list above cannot
# express because every entry there is a read that gets through. The Bash arm
# splits command text on its character set with no regard for shell quoting, so
# a bare `env` sitting inside a quoted regex becomes a segment whose only word
# is `env`. check_dump_tokens reads that as a bare process dump carrying no
# command operand and denies the whole tool call: an ordinary search such as a
# grep whose alternation happens to contain the word is refused. The dotenv
# reader arm has the same defect: a line of a multi-line quoted string, or of a
# heredoc body not proven data, that starts with a reader and names a dotenv
# path is denied as a read, as in a body handed to `python3 -` or piped into
# gh. The direction is fail-closed and no secret escapes, so both deny reasons
# say it is a text match and name an allowed spelling rather than the guard
# being repaired here; the repair is a split that does not start a segment from
# inside a quoted string, or a word that must sit in a real command position
# before it is ruled on. Both are the same tokenizer work the spelling above
# defers.
#
# Some cases need no tokenizer and are repaired: a heredoc body that is plain
# data for cat or tee, the file named literally or through a plain `$NAME` or
# `${NAME}`, and a quoted heredoc that is the message of a git commit or a gh
# pr or issue create, edit or comment, inside `"$(cat ...)"` or on the stdin of
# its `-F -` flag, are masked before the split, so none of that text is judged
# as commands. lib/verb-arming-walk.sh and lib/message-heredoc.sh own which
# heredocs qualify, and lib/reader-operands.sh states the limit on a script
# such a heredoc writes.
#
# THE PERMISSION RULES SHARED ALL OF THOSE LIMITS AT THE TOOL TIER, and they had
# one this hook cannot have. A Read() deny merges into the OS sandbox boundary,
# so the old rules also denied a subprocess spawned by sandboxed Bash, including
# the app's own tooling when Claude ran it. A hook sees tool-call text and never
# a subprocess open(), so deleting the rules would have dropped that tier in
# silence for every adopter who enabled the sandbox. It is declared directly
# instead: `sandbox.filesystem.denyRead` in .claude/settings.json carries .env
# and its variants and the four secret classes. That key is not a permission
# rule, so it does not arm the breaker, and it is inert until a machine enables
# the sandbox, which is the owner-recommends / machine-resolves split
# `wiki/concepts/OS Sandbox.md` sets out. At the tool tier, which is this
# hook's tier, the exchange costs no coverage that was real.
set -euo pipefail

_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _library_directory=''
# Bracketed against an unparseable target, not merely a missing one: under
# errexit a library carrying a syntax error aborts the hook mid-source, and a
# hook that dies before reading its payload denies nothing while looking like it
# ran. The load is allowed to fail quietly so the capability probe below is the
# single place that decides.
set +e
# shellcheck source=lib/reader-operands.sh
[ -n "$_library_directory" ] && [ -f "$_library_directory/reader-operands.sh" ] && . "$_library_directory/reader-operands.sh" 2>/dev/null
set -e
if ! type gaia_reader_operands_collect >/dev/null 2>&1 \
  || ! type gaia_reader_strip_env_prefix_set >/dev/null 2>&1 \
  || ! type gaia_reader_strip_quotes_set >/dev/null 2>&1 \
  || ! type gaia_reader_drop_data_heredoc_bodies_set >/dev/null 2>&1; then
  # A guard that cannot load its own grammar must not report clean, and only a
  # structured deny achieves that. A non-zero exit other than 2 is a NON-BLOCKING
  # error in the PreToolUse contract (`wiki/concepts/Claude Hooks.md`): the tool
  # call proceeds and the status is advisory, so an `exit 1` here would leave
  # every dotenv and secret read allowed with a stderr line as the only trace.
  # The deny is emitted with printf rather than through deny() below, because
  # deny() shells out to jq and this arm must hold even when the environment is
  # the reason the load failed. Denying every Read, Grep and Bash call is the
  # intended cost: a missing or unparseable library means this hook is not
  # guarding anything, and a loud stop is preferable to a silent one on a broken
  # install.
  printf 'block-sensitive-read.sh: cannot load lib/reader-operands.sh\n' >&2
  # Spelled in jq's own output shape, spaces included, because that is the
  # form every other deny in this tree emits and the form the suites' shared
  # assertion matches on. A compact spelling is equally valid JSON and would
  # deny correctly while reading as an allow to the harness.
  cat <<'DENY_JSON'
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": "BLOCKED: block-sensitive-read.sh could not load lib/reader-operands.sh, so the read-side dotenv and secret-path guard is not running. This denial is fail-closed by design. Restore .claude/hooks/lib/reader-operands.sh to clear it."
  }
}
DENY_JSON
  exit 0
fi

# The reserved words and redirections that can stand ahead of a command word.
set +e
# shellcheck source=lib/git-segments.sh
[ -n "$_library_directory" ] && [ -f "$_library_directory/git-segments.sh" ] && . "$_library_directory/git-segments.sh" 2>/dev/null
set -e
if ! type gaia_segment_command_word_set >/dev/null 2>&1; then
  printf 'BLOCKED: block-sensitive-read.sh cannot load lib/git-segments.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi

# Read with the builtin: a `$(cat)` that cannot be created exits non-blocking or
# reads as empty, and both allow. `read` returns 1 at end of input, which is the
# normal case here.
payload=''
IFS= read -r -d '' payload || :
# jq-availability arm: refuse loudly rather than fail open when the interpreter
# this hook reads its payload with is absent. What that buys, and the contract
# the literals below satisfy, live in .claude/hooks/lib/jq-availability.sh.
_jq_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/lib" 2>/dev/null && pwd)" || _jq_library_directory=''
set +e
# shellcheck source=lib/jq-availability.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/jq-availability.sh" ] && . "$_jq_library_directory/jq-availability.sh" 2>/dev/null
set -e
if ! type gaia_require_jq >/dev/null 2>&1; then
  printf 'BLOCKED: block-sensitive-read.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the dotenv and secret-path read guard' "$payload" tool_input 'env' '.key' '.pem' 'credential' 'secrets'
# `env` subsumes both `.env` and `printenv`. Matching is case-insensitive where
# is_secret_path below is case-sensitive for the extensions, so this arm is the
# wider of the two and refuses a superset of what the parsed path predicates
# deny.

set +e
# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
set -e
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: block-sensitive-read.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read_or_refuse "$payload" block-sensitive-read.sh
tool_name="$GAIA_HOOK_TOOL_NAME"

DENY_DOTENV_TOOL="BLOCKED: reading '.env' / '.env.*' files is denied to protect local secrets. Only '.env.example' is readable. Next step: refer to the variable by its name, never its value; read '.env.example' for the list of keys; and ask the user for any value that is not secret. Never copy, grep or re-encode the file to get around this guard. This guard is heuristic defense-in-depth, not a sandbox."
# Shared by DENY_DUMP and DENY_DOTENV_READER so the two reasons cannot drift.
# The clause is not a complete list: only a quoted delimiter with nothing after
# it on its line is skipped (lib/message-heredoc.sh), and the guard fails closed.
DENY_HEREDOC_CLAUSE="a message heredoc may still trip it, for instance with an unquoted delimiter, text after the delimiter on its line, the glued -F- spelling, a second << in the command, an -e, --edit or --editor flag on the git or gh command, or an expansion, backslash, comment, redirect, parenthesis or brace in the text before the <<."
DENY_HEREDOC_FALLBACK="A message heredoc that still trips this always works from a file: write it with the Write tool and pass the file to the message flag (-F <file> or --body-file <file>)."
DENY_DUMP="BLOCKED: a segment of this command begins with env or printenv and names no command to run, which reads as an environment dump that would print exported secrets into the transcript. Segments are split on | & ; ( ) and newlines without regard for quotes, so the word inside a quoted pattern, or inside a heredoc body, trips this too; a heredoc in one of the spellings below does not, though ${DENY_HEREDOC_CLAUSE} Next step: to write text containing the word, use the Write tool or cat with a quoted heredoc delimiter (cat > notes.md <<'EOF'); for a commit, PR or issue message, pass it on stdin with git commit -F - <<'EOF' or gh pr create --body-file - <<'EOF' (the same flag works on gh pr or issue create, edit and comment); to search for it, give each word as its own -e operand instead of an (a|b) alternation; to set a variable for a command, use 'env NAME=value <cmd>'. ${DENY_HEREDOC_FALLBACK} Heuristic defense-in-depth, not a sandbox."
DENY_DOTENV_READER="BLOCKED: a segment of this command begins with a reader (cat, head, grep and the like), source or ., or redirects from a path, and names a .env / .env.* file, which reads as reading it. Denied to protect local secrets; '.env.example' is exempt. Segments are split on | & ; ( ) and newlines without regard for quotes, so a line of a quoted string, or of a heredoc body, trips this too; a heredoc in one of the spellings below does not, though ${DENY_HEREDOC_CLAUSE} Next step: refer to the variable by its name, never its value; read '.env.example' for the list of keys; ask the user for any value that is not secret; and never copy, grep or re-encode the file to get around this guard. If the text only mentions the file, write it with the Write tool or cat > <file> <<'EOF'; for a commit, PR or issue message, pass it on stdin with git commit -F - <<'EOF' or gh pr or issue create, edit or comment --body-file - <<'EOF'. ${DENY_HEREDOC_FALLBACK} Heuristic defense-in-depth, not a sandbox."
DENY_SECRET_TOOL="BLOCKED: reading key, certificate, and credential files is denied to protect local secrets. This covers '*.key', '*.pem', any name containing 'credential' except a .ts, .tsx, .mts or .cts file, and anything under a 'secrets/' directory. Next step: if this file holds no secret, ask the user to read it or rename it; never copy, move or re-encode it to get around this guard. Heuristic defense-in-depth, not a sandbox."
DENY_SECRET_READER="BLOCKED: a command here reads a key, certificate, or credential path ('*.key', '*.pem', a name containing 'credential' other than a .ts, .tsx, .mts or .cts file, or anything under a 'secrets/' directory). Denied to protect local secrets. Next step: if this file holds no secret, ask the user to read it or rename it; never copy, move or re-encode it to get around this guard. Heuristic defense-in-depth, not a sandbox."

deny() {
  jq -n --arg reason "$1" '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: $reason
    }
  }' || { printf '%s\n' "$1" >&2; exit 2; }
  exit 0
}

# Dotenv path definition, in any capitalization: the basename (after stripping
# surrounding quotes) matches .env or .env.<token>(.<token>)*, and is not
# .env.example.
#
# A GLOB SPELLING OF THE SAME READ COUNTS TOO. `cat .env*` and `cat .env.*` each
# dump every dotenv file in the directory, the exempt one included, so a glob
# metacharacter after the .env stem is denied on the same terms as the literal
# path. The secret predicate gets this for free because it matches with `case`
# globs; this one matches a regex, which no metacharacter satisfies, so it has
# to say so in a second arm.
# The predicates start no process, because a `basename` or `tr` that cannot
# start would leave an empty name, which matches nothing and allows the read.
#
# set_base_name <path>: the last component into base_name, trailing slashes off.
set_base_name() {
  local trimmed=${1%"${1##*[!/]}"}
  base_name=${trimmed##*/}
}

is_dotenv_path() {
  local candidate_path="$1" verdict=1
  gaia_reader_strip_quotes_set "$candidate_path"
  candidate_path=$GAIA_READER_UNQUOTED
  [[ -n "$candidate_path" ]] || return 1
  set_base_name "$candidate_path"
  # Any capitalization: the default macOS filesystem is case-insensitive.
  shopt -s nocasematch
  if [[ "$base_name" =~ ^\.env(\.[A-Za-z0-9_-]+)*$ ]]; then
    [[ "$base_name" == ".env.example" ]] || verdict=0
  else
    case "$base_name" in
      .env*[*?[]*) verdict=0 ;;
    esac
  fi
  shopt -u nocasematch
  return "$verdict"
}

is_secret_path() {
  local candidate_path="$1" is_credential=0
  gaia_reader_strip_quotes_set "$candidate_path"
  candidate_path=$GAIA_READER_UNQUOTED
  [[ -n "$candidate_path" ]] || return 1

  set_base_name "$candidate_path"
  case "$base_name" in
    *.key | *.pem) return 0 ;;
  esac

  # A TypeScript file whose name mentions credentials is source or tests about
  # them (a login test named for invalid credentials), not a credential store;
  # no tool writes a secret store under those extensions. Markdown is not
  # excepted: a hand-written credentials note would be one.
  # A secrets/ directory below still denies one.
  shopt -s nocasematch
  case "$base_name" in
    *.ts | *.tsx | *.mts | *.cts) ;;
    *credential*) is_credential=1 ;;
  esac
  shopt -u nocasematch
  [ "$is_credential" -eq 0 ] || return 0

  # A `secrets` directory anywhere on the path. The leading and trailing slashes
  # make the comparison segment-bounded, so `mysecrets/` and `secrets-old/` do
  # not match while `a/secrets/b/c` does.
  case "/$candidate_path/" in
    */secrets/*) return 0 ;;
  esac

  return 1
}

# `env` is a dump with no command operand (bare `env`, option flags only,
# `env -0`). With a command operand it is a runner rather than a dump, so this
# arm only has to decide the dump question.
check_env_tokens() {
  local tokens=("$@")
  local token_count=${#tokens[@]}
  local i=0

  while [ "$i" -lt "$token_count" ]; do
    case "${tokens[$i]}" in
      -*) i=$((i + 1)) ;;
      *) break ;;
    esac
  done

  while [ "$i" -lt "$token_count" ]; do
    case "${tokens[$i]}" in
      [A-Za-z_]*=*) i=$((i + 1)) ;;
      *) break ;;
    esac
  done

  if [ "$i" -ge "$token_count" ]; then
    deny "$DENY_DUMP"
  fi
  return 0
}

# Process-environment dumps only. File reads are the operand walk's job.
check_dump_tokens() {
  local tokens=("$@")
  local command_word="${tokens[0]:-}"
  gaia_reader_strip_quotes_set "$command_word"
  command_word=$GAIA_READER_UNQUOTED

  case "$command_word" in
    env)
      check_env_tokens "${tokens[@]:1}"
      ;;
    printenv)
      # printenv has no runner form; with or without a NAME it only ever
      # prints the environment, so any invocation is a dump.
      deny "$DENY_DUMP"
      ;;
  esac
  return 0
}

# Set by process_segment to the first secret-path reader operand seen, so the
# secret-class deny can wait until every segment has had its dotenv and dump
# ruling: the dotenv class outranks the secret class across a whole command.
secret_reader_hit=0

process_segment() {
  local segment="$1"
  local operand
  local tokens

  gaia_reader_strip_env_prefix_set "$segment"
  # Split in the shell: a here-string, a pipe or a process substitution that
  # cannot be created leaves the segment unjudged. Globbing is off since the
  # command arm turned it off.
  # shellcheck disable=SC2206 # split into words on purpose
  tokens=($GAIA_READER_STRIPPED)

  # An empty segment (e.g. between the two words of `true && cat .env.local`,
  # which the |&;() split turns into an empty run) yields an empty tokens array.
  # On bash 3.2 under `set -u`, a bare "${tokens[@]}" on an empty array aborts
  # with "unbound variable" before later segments are evaluated, so guard it.
  [ "${#tokens[@]}" -eq 0 ] || check_dump_tokens "${tokens[@]}"

  gaia_reader_operands_collect "$segment"
  for operand in ${GAIA_READER_OPERANDS[@]+"${GAIA_READER_OPERANDS[@]}"}; do
    if is_dotenv_path "$operand"; then
      deny "$DENY_DOTENV_READER"
    fi
    if [ "$secret_reader_hit" -eq 0 ] && is_secret_path "$operand"; then
      secret_reader_hit=1
    fi
  done
  return 0
}

case "$tool_name" in
  Read)
    file_path="$GAIA_HOOK_FILE_PATH"
    [[ -n "$file_path" ]] || exit 0
    is_dotenv_path "$file_path" && deny "$DENY_DOTENV_TOOL"
    is_secret_path "$file_path" && deny "$DENY_SECRET_TOOL"
    exit 0
    ;;

  Grep)
    # The Grep tool returns file CONTENT in content mode, so it reads a path the
    # same way Read does. `path` is the file or directory searched; `glob` is
    # the filter, and a filter naming a protected path selects exactly the files
    # this guard exists to keep out of the transcript. Both are judged by the
    # same predicates, dotenv before secret. The glob arm is best-effort by
    # construction: it reads a pattern with the path predicate, so it catches
    # the literal shapes (`.env`, `.env.local`, `*.key`, `secrets/**`) and not
    # every glob that could expand onto one. There is no dump arm here, because
    # the Grep tool reads files only.
    grep_path="$GAIA_HOOK_PATH"
    grep_glob="$GAIA_HOOK_GLOB"
    [[ -n "$grep_path" ]] && is_dotenv_path "$grep_path" && deny "$DENY_DOTENV_TOOL"
    [[ -n "$grep_glob" ]] && is_dotenv_path "$grep_glob" && deny "$DENY_DOTENV_TOOL"
    [[ -n "$grep_path" ]] && is_secret_path "$grep_path" && deny "$DENY_SECRET_TOOL"
    [[ -n "$grep_glob" ]] && is_secret_path "$grep_glob" && deny "$DENY_SECRET_TOOL"
    exit 0
    ;;

  *)
    gaia_hook_is_command_tool "$tool_name" || exit 0
    command_line="$GAIA_HOOK_COMMAND"
    [[ -n "$command_line" ]] || exit 0

    # Assigned rather than captured: a pipe that cannot be created reads as empty
    # and leaves no segments, which would allow. An empty view of a non-empty
    # command means something failed, so it denies too.
    gaia_reader_drop_data_heredoc_bodies_set "$command_line" || deny "$DENY_SECRET_READER"
    command_view=$GAIA_READER_DATA_VIEW
    [ -n "$command_view" ] || deny "$DENY_SECRET_READER"
    set -f
    IFS=$'|&;()\n'
    # shellcheck disable=SC2206 # split at the separators on purpose
    segments=($command_view)
    unset IFS
    for segment in ${segments[@]+"${segments[@]}"}; do
      process_segment "$segment"
    done

    [ "$secret_reader_hit" -eq 0 ] || deny "$DENY_SECRET_READER"
    exit 0
    ;;

esac
