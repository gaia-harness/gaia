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
#     containing "credential" unless it is a TypeScript file, and any path under
#     a directory named secrets. Both classes match in any letter case, except
#     in program or search text (a sed script, a less pattern), where only a
#     credential file's name does;
#   - the Grep tool's `path` and `glob`, which in content mode return file
#     contents and so read a path exactly as Read does;
#   - Bash and Monitor readers against the same sets: cat, head, tail, sed, xxd, od,
#     hexdump, strings, nl, less, more, diff, cut, tac, paste, awk, perl, and
#     the grep family (grep, egrep, fgrep, rgrep, rg);
#   - sourcing (source / .), and redirection from a dotenv path (< / <> / $(<...));
#   - bare process-environment dumps (env, printenv) that read the shell
#     environment rather than a file, so no file-permission rule ever governed
#     them.
#
# The secret-path class differs from the four Read() globs it replaced
# (Read(**/*.key), Read(**/*.pem), Read(**/*credential*), Read(**/secrets/*))
# in three ways. Two widen it: the match ignores letter case where the globs
# did not, and any path under a secrets directory matches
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
# HONEST LIMITS (wiki/concepts/Machinery Threat Model.md). This is heuristic
# defense-in-depth, not a sandbox: it pattern-matches command text and can be
# evaded by determined obfuscation. It does not reach MCP-mediated shell
# execution (an MCP server's own shell tool), a subprocess that opens the file
# itself (a Node or Python script reading it directly), or a deliberately
# obfuscated reader. It never resolves a shell variable's value: a read through
# a variable is judged on the reference's text alone.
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
# A command wrapped over lines with a backslash is judged joined, up to a comment.
# The search for that comment follows quotes only within the wrapped lines and no
# nested expansion, so a `#` in the tail of a multi-line string or inside `${...}`
# or `"$(...)"` can pass for a comment, and a read wrapped after it is allowed.
# A comment straight after a `)` or a backtick passes for part of a word, so when
# it ends in a backslash, a read wrapped on the lines after it is allowed too.
# A heredoc body whose last line ends in a backslash takes in its closing line
# when joined, so under a wrapped opener it can be judged as commands, and a
# later heredoc can hide a wrapped read between the two.
#
# A search filter is judged as a glob by the path predicates, the same
# best-effort reading the Grep tool arm gives its `glob`. It catches the literal
# shapes (`rg -g '.env*'`, `--include=.env.local`, `rg -g '*.key'`,
# `--include='*.pem'`) and passes any glob that only expands onto a protected
# file: `--include='*'`, a brace glob such as `{.env,x}` or `*.{key,pem}`, a
# bracket such as `.[e]nv`. A filter element
# starting `!` or `^` is never judged, since ripgrep and ugrep read those as
# exclusions, so GNU or BSD grep given `--include='!.env'` or
# `--include='!x.key'` for a file really named that way also passes. File
# selection spelled as a type rather than a glob is not read at all:
# `rg --type-add e:.env* -te`, `rg --type-add k:*.key -tk`, and ugrep's
# extension filters.
#
# THE GUARD ALSO DENIES SOME THINGS IT SHOULD NOT, which the list above cannot
# express because every entry there is a read that gets through. A sed, awk, perl,
# less, more or diff pattern that reads as a protected path in lowercase, such as
# `/secrets/` or awk's `/.env/`, is refused as a path. And the Bash arm
# splits command text on its character set with no regard for shell quoting, so
# a bare `env` sitting inside a quoted regex becomes a segment whose only word
# is `env`. check_dump_tokens reads that as a bare process dump carrying no
# command operand and denies the whole tool call: an ordinary search such as a
# grep whose alternation happens to contain the word is refused. The dotenv
# reader arm has the same defect: a line of a multi-line quoted string, or of a
# heredoc body not proven data, that starts with a reader and names a dotenv
# path is denied as a read, as in a body handed to `python3 -` or piped into
# gh. Both deny reasons say it is a text match and name an allowed spelling
# rather than the guard being repaired here. The same split also lets a read
# through: a quoted pattern holding one of those characters cuts the reader from
# its file, so `grep 'a|b' .env` is allowed. The repair is a split that does not
# start a segment from inside a quoted string, or a word that must sit in a real
# command position before it is ruled on. Both are the same tokenizer work the
# spelling above defers.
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
# shellcheck source=lib/reader-programs.sh
[ -n "$_library_directory" ] && [ -f "$_library_directory/reader-programs.sh" ] && . "$_library_directory/reader-programs.sh" 2>/dev/null
# shellcheck source=lib/sensitive-paths.sh
[ -n "$_library_directory" ] && [ -f "$_library_directory/sensitive-paths.sh" ] && . "$_library_directory/sensitive-paths.sh" 2>/dev/null
set -e
if ! type gaia_reader_operands >/dev/null 2>&1 \
  || ! type gaia_reader_leave_segment >/dev/null 2>&1 \
  || ! type gaia_reader_may_open >/dev/null 2>&1 \
  || ! type gaia_reader_read_tokens >/dev/null 2>&1 \
  || ! type gaia_reader_strip_quotes >/dev/null 2>&1 \
  || ! type gaia_reader_drop_data_heredoc_bodies >/dev/null 2>&1 \
  || ! type is_dotenv_path >/dev/null 2>&1 \
  || ! type is_secret_path >/dev/null 2>&1 \
  || ! type is_dotenv_text >/dev/null 2>&1 \
  || ! type is_secret_text >/dev/null 2>&1 \
  || ! type gaia_names_sensitive_word >/dev/null 2>&1; then
  # A guard that cannot load its own grammar must not report clean, and only
  # exit 2 or a structured deny achieves that. Under this hook's registration any
  # other non-zero exit is NON-BLOCKING (`wiki/concepts/Claude Hooks.md`): the tool
  # call proceeds and the status is advisory, so an `exit 1` here would leave
  # every dotenv and secret read allowed with a stderr line as the only trace.
  # The deny is emitted with a heredoc rather than through deny() below, because
  # deny() shells out to jq and this arm must hold even when the environment is
  # the reason the load failed. Denying every Read, Grep and Bash call is the
  # intended cost: a missing or unparseable library means this hook is not
  # guarding anything, and a loud stop is preferable to a silent one on a broken
  # install.
  printf 'block-sensitive-read.sh: cannot load lib/reader-operands.sh, lib/reader-programs.sh or lib/sensitive-paths.sh\n' >&2
  # Spelled in jq's own output shape, spaces included, because that is the
  # form every other deny in this tree emits and the form the suites' shared
  # assertion matches on. A compact spelling is equally valid JSON and would
  # deny correctly while reading as an allow to the harness.
  cat <<'DENY_JSON'
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "deny",
    "permissionDecisionReason": "BLOCKED: block-sensitive-read.sh could not load lib/reader-operands.sh, lib/reader-programs.sh or lib/sensitive-paths.sh, so the read-side dotenv and secret-path guard is not running. This denial is fail-closed by design. Restore these files in .claude/hooks/lib/ to clear it."
  }
}
DENY_JSON
  exit 0
fi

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
  printf 'BLOCKED: block-sensitive-read.sh cannot load lib/jq-availability.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_require_jq 'the dotenv and secret-path read guard' "$payload" tool_input ${GAIA_SENSITIVE_WORDS[@]+"${GAIA_SENSITIVE_WORDS[@]}"}
# `env` subsumes both `.env` and `printenv`. A word matches as a bare substring
# of the payload text gaia_require_jq keeps, so this arm also refuses calls the
# path predicates allow. It misses a word split by quotes or a line continuation.

set +e
# shellcheck source=lib/hook-payload.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/hook-payload.sh" ] && . "$_jq_library_directory/hook-payload.sh" 2>/dev/null
set -e
if ! type gaia_hook_payload_read >/dev/null 2>&1; then
  printf 'BLOCKED: block-sensitive-read.sh cannot load lib/hook-payload.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
gaia_hook_payload_read_or_refuse "$payload" block-sensitive-read.sh

set +e
# shellcheck source=lib/safe-read.sh
[ -n "$_jq_library_directory" ] && [ -f "$_jq_library_directory/safe-read.sh" ] && . "$_jq_library_directory/safe-read.sh" 2>/dev/null
set -e
if ! type gaia_safe_read_words >/dev/null 2>&1 || ! type gaia_safe_read_fields >/dev/null 2>&1 || ! type gaia_safe_strip_quote_bytes_or_refuse >/dev/null 2>&1 || ! type gaia_safe_join_wrapped_lines >/dev/null 2>&1; then
  printf 'BLOCKED: block-sensitive-read.sh cannot load lib/safe-read.sh, so this call cannot be checked. Fail-loud, not fail-open -- restore the library.\n' >&2
  exit 2
fi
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
  }'
  exit 0
}

# A plain read redirect, with or without its descriptor number and its file.
read_redirect_pattern='^[0-9]*<(.*)$'

# `env` is a dump with no command operand (bare `env`, option flags only,
# `env -0`, a redirect). With a command operand it is a runner rather than a
# dump, so this arm only has to decide the dump question.
check_env_tokens() {
  local tokens=("$@")
  local token opened_before setting_seen=0 value_runs_on=0

  _gaia_ro_redirect_pending='' _gaia_ro_open_quote=''
  for token in ${tokens[@]+"${tokens[@]}"}; do
    opened_before=$_gaia_ro_open_quote
    _gaia_ro_track_quotes "$token"
    # A word inside a quoted value that is no setting: the value runs on. Before
    # any setting, a flag can be `env`'s own, so it does not count.
    case "$token" in
      [A-Za-z_]*=*) setting_seen=1 ;;
      -*) [ -z "$opened_before" ] || value_runs_on=$((value_runs_on | setting_seen)) ;;
      *) [ -z "$opened_before" ] || value_runs_on=1 ;;
    esac
    # A redirect says where the dump goes, never what to run.
    if _gaia_ro_take_redirect "$token"; then continue; fi
    if [[ "$token" =~ $read_redirect_pattern ]]; then
      [ -n "${BASH_REMATCH[1]}" ] || _gaia_ro_redirect_pending='read'
      continue
    fi
    case "$token" in
      '#'*) [ -n "$opened_before" ] || break ;;
      -* | [A-Za-z_]*=*) ;;
      *) return 0 ;;
    esac
  done
  # The split cut this redirect from its target (`2>&1`, `<&3`), and a program may
  # follow it. The Bash arm judges the segment again with the redirect rewritten
  # or dropped. A process substitution (`<(...)`) is never rewritten: `env` runs its
  # path as a program.
  [ -z "$_gaia_ro_redirect_pending" ] || return 0
  # The split cut a quoted value, so a program can follow in a later segment.
  if [ "$value_runs_on" -eq 1 ] && [ -n "$_gaia_ro_open_quote" ]; then return 0; fi
  deny "$DENY_DUMP"
}

# Process-environment dumps only. File reads are the operand walk's job.
check_dump_tokens() {
  local tokens=("$@")

  gaia_reader_set_stripped "${tokens[0]:-}"
  case "$GAIA_READER_STRIPPED" in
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

# Whether `env` or `printenv` stands alone as a word, as it must to be the
# command word of a dump. Forks nothing, like gaia_reader_may_open.
dump_word_pattern='(^|[^[:alnum:]_./-])(print)?env([^[:alnum:]_./-]|$)'
may_dump() {
  local LC_ALL=C
  [[ "$1" =~ $dump_word_pattern ]]
}

process_segment() {
  local segment="$1"
  local operand

  # A segment that names no protected word, or holds nothing that could dump or
  # read, cannot change the ruling, and a long command has hundreds of them.
  # Quotes go before the first test, since one can split a word
  # (`server."key"`).
  gaia_safe_strip_quote_bytes_or_refuse "$segment"
  gaia_names_sensitive_word "$GAIA_SAFE_STRIPPED" || return 0
  may_dump "$segment" || gaia_reader_may_open "$segment" || return 0

  gaia_reader_read_tokens "$segment" || deny "$DENY_SECRET_READER"
  # A segment of assignments that ends in a blank leaves no tokens, and on bash
  # 3.2 under `set -u` a bare "${GAIA_READER_TOKENS[@]}" on an empty array aborts the hook.
  [ "${#GAIA_READER_TOKENS[@]}" -eq 0 ] || check_dump_tokens "${GAIA_READER_TOKENS[@]}"

  gaia_reader_operands "$segment" || deny "$DENY_SECRET_READER"
  for operand in ${GAIA_READER_OPERANDS[@]+"${GAIA_READER_OPERANDS[@]}"}; do
    if is_dotenv_path "$operand"; then
      deny "$DENY_DOTENV_READER"
    fi
    if [ "$secret_reader_hit" -eq 0 ] && is_secret_path "$operand"; then
      secret_reader_hit=1
    fi
  done
  for operand in ${GAIA_READER_TEXT_OPERANDS[@]+"${GAIA_READER_TEXT_OPERANDS[@]}"}; do
    if is_dotenv_text "$operand"; then
      deny "$DENY_DOTENV_READER"
    fi
    if [ "$secret_reader_hit" -eq 0 ] && is_secret_text "$operand"; then
      secret_reader_hit=1
    fi
  done
  return 0
}

# Judge each line of the split command text.
process_segments() {
  local segment
  gaia_reader_start_command
  while IFS= read -r segment; do
    process_segment "$segment"
    gaia_reader_leave_segment "$segment" || deny "$DENY_SECRET_READER"
  done < <(printf '%s\n' "$1")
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

    # Captured rather than piped from a process substitution, whose exit status
    # nothing reads: a failed drop would leave the loop no input and allow.
    command_view=$(gaia_reader_drop_data_heredoc_bodies "$command_line") || deny "$DENY_SECRET_READER"
    # A command wrapped with a backslash is judged joined as well as line by
    # line. The joined text is masked again, because a wrapped opener can hide its
    # heredoc from the first mask; that heredoc's lines are still judged as they
    # stand.
    case "$command_view" in
      *$'\\\n'* | *\\)
        joined_view=$(gaia_safe_join_wrapped_lines "$command_view") || deny "$DENY_SECRET_READER"
        joined_view=$(gaia_reader_drop_data_heredoc_bodies "$joined_view") || deny "$DENY_SECRET_READER"
        command_view="$command_view"$'\n'"$joined_view"
        ;;
    esac
    # Most commands name no protected word anywhere, so none of their segments does.
    gaia_safe_strip_quote_bytes_or_refuse "$command_view"
    gaia_names_sensitive_word "$GAIA_SAFE_STRIPPED" || exit 0

    segments=$(printf '%s\n' "$command_view" | tr '|&;()' '\n') || deny "$DENY_SECRET_READER"
    process_segments "$segments"

    # The split above cuts inside `>|`, `>&`, `>&|`, `<&`, `&>` and `&>>`, so a
    # command holding one is judged again with each rewritten to a plain redirect.
    # `<&` opens no file, so it is dropped; digits before it name a descriptor only
    # when they are a whole word.
    case "$command_view" in
      *'>|'* | *'>&'* | *'<&'* | *'&>'*)
        segments=$(printf '%s\n' "$command_view" | LC_ALL=C sed 's/&>/>/g; s/>&\{0,1\}|\{0,1\}/>/g; s/^[0-9]*<&/<\&/; s/\([[:blank:]|&;()]\)[0-9]*<&/\1<\&/g; s/<&[[:blank:]]*[^[:blank:]|&;()<>]*/ /g' | tr '|&;()' '\n') || deny "$DENY_SECRET_READER"
        process_segments "$segments"
        ;;
    esac

    [ "$secret_reader_hit" -eq 0 ] || deny "$DENY_SECRET_READER"
    exit 0
    ;;

esac
