#!/usr/bin/env bash
# The one arming decision every verb-armed hook asks: does this Bash tool call
# carry an invocation of the verb the caller cares about? Sourced
# unconditionally by each consumer, off the consumer's own on-disk location.
# Does no work at source time.
#
#   gaia_verb_armed <verb_fragment> <words_spec> <text>   # 0 armed, 1 not
#
# <verb_fragment> is an ERE fragment matching the verb AND its trailing
# boundary group, plus any further capture groups the caller wants. It is
# composed, byte for byte, into this pattern pair:
#
#   start_regex = '^[[:space:](]*'                      + <verb_fragment>
#   separator_regex   = '(' + <openers> + '|' + <command starts> + ')'
#              + '[[:space:](]*' + <verb_fragment>
#
# The openers are the substitutions whose contents the shell runs: `$(` and a
# backtick, live in double quotes too, and `<(` and `>(`, dead in double quotes
# but armed there too (fail-closed). The command starts are the list and pipe
# operators, a newline, any `)` (for a case pattern; others over-arm), a brace
# group, `!` and the reserved words a command follows; a subshell `(` may follow.
#
# Composition is literal concatenation in that order, which is what preserves
# capture-group numbering: under `start` the fragment's own groups begin at 1,
# under `sep` group 1 is the separator and the fragment's begin at 2. The one
# consumer that reads a captured flag tail back out of the match depends on
# that numbering, so nothing here may introduce a group of its own.
#
# <words_spec> is the tokenizer arm's word-tuple set, `;`-separated. Each tuple
# is space-separated words compared as a PREFIX against the first command's
# words; the single-character token `*` matches exactly one word at that
# position. An empty spec turns the tokenizer arm off.
#
# <text> is the command as written: a verb continued over lines with a backslash
# arms like its one-line form, so no caller joins the lines first.
#
# FOUR PASSES, in this order, because the order is what makes the cost
# affordable:
#
#   1. The raw match, which is what every consumer paid before there was a
#      shared decision. Most tool calls miss it and go straight to pass 3, so
#      they never pay for the walk. The exception is a text carrying `gh` and
#      a repository flag: it loads the walker first, to build the mask the
#      match runs against (the flag blanked, same length).
#   2. The data proof, only on a raw hit. The walker builds a same-length view
#      with every heredoc body it can prove is data masked out, and the same
#      two patterns run again against that. A hit there arms; a miss falls
#      through. A hit whose separator is a substitution opener arms only if a
#      second view, the walker file's liveness scan, which masks every opener
#      the shell never runs, still carries a live one; otherwise a list
#      operator later in the data view can still arm.
#   3. The first-command tokenizer, behind a cheap leading-character
#      pre-filter. Never subject to the data proof: it reads the invocation
#      itself, so there is no data span for it to be confused by.
#   4. Passes 1 and 2 again over the text with its continued lines joined
#      (gaia_verb_arm_unwrap), only when a backslash continues a line.
#
# WHAT EVERY CALL SETS, armed or not:
#
#   GAIA_VERB_ARM_KIND         start | sep | first-command | ""
#   GAIA_VERB_ARM_MATCH        array copy of BASH_REMATCH from the deciding
#                              match, against VIEW with gh's repository flag
#                              blanked and, in pass 4, its lines joined (same
#                              length, so offsets agree); empty for
#                              first-command and for not armed
#   GAIA_VERB_ARM_VIEW         the text the deciding match ran against, before
#                              that flag is blanked (a consumer that reads the
#                              flag still sees it) and before continued lines
#                              are joined; the identity whenever
#                              nothing was suppressed
#   GAIA_VERB_ARM_SUPPRESSED   1 when the view differs from <text>, else 0
#
# CALL IT IN A CONDITION CONTEXT, always:
#
#   if gaia_verb_armed "$frag" "$words" "$cmd"; then … fi
#
# never as a bare statement and never inside `$( )`. Consumers run under three
# different option sets, and several of them trap ERR; some of those also set
# errexit and one does not. In a condition context bash suppresses both errexit
# and the ERR trap for the whole function body, which is what stops a routine
# `return 1` from silently exiting a hook that traps ERR to `exit 0`. This
# library never mutates the caller's options and never installs a trap.
#
# FAIL DIRECTIONS. If the walker cannot be sourced, the raw match stands and
# the view is the identity, which is precisely the answer every consumer gave
# before this decision was shared: a missing walker degrades to the old
# behaviour rather than to silence. If the join cannot be sourced, continued
# lines stay apart. If THIS file cannot be sourced, the answer
# is the consumer's to give, and it differs by consumer: a deny-capable
# consumer denies, naming the missing file, unless its own published contract
# is fail-open, in which case it exits 0.
#
# WHAT THIS DOES NOT CLOSE. Quoted prose carrying a command start before the
# verb still over-arms, fail-closed, and there is no safe
# narrowing. So does an opener the liveness scan abstains on or does not
# model; its own header names both, and the nested-interpreter case it
# under-arms. A verb whose characters are quoted
# still under-arms outside the first command, because pass 3 reads the first
# command only. Dollar-quoted words are unmodelled and the walk abstains on
# one rather than approximating it. Pass 3's bounded prefix can create an arm
# no data proof removes, because truncation at the bound can leave a word
# reading as the verb; that direction costs a decision nobody asked for rather
# than a merge nobody audited.

# Inputs longer than this get the identity view and the raw match stands. It
# covers the observed population: in a corpus of 33,498 real Bash tool calls no
# call that armed ran longer, and two ran past 8,192. The walker defaults the
# same value so it stays sourceable on its own under `set -u`.
# shellcheck disable=SC2034 # read by the walker, which defaults it when sourced alone
GAIA_VERB_ARM_MAXIMUM_CHARACTERS=16384
# How much of the text pass 3 reads. CHARACTERS, not bytes. The scanner it
# calls walks a character at a time, so its cost grows faster than the input,
# and this bound sits far past the twenty-odd characters a real invocation
# needs for its first three words.
GAIA_VERB_ARM_SCAN_PREFIX=2048

# The four result variables. Every reader is a consumer hook or its suite, so
# no use of them is visible from inside this file.
# shellcheck disable=SC2034
GAIA_VERB_ARM_KIND=""
# shellcheck disable=SC2034
GAIA_VERB_ARM_MATCH=()
GAIA_VERB_ARM_VIEW=""
# shellcheck disable=SC2034
GAIA_VERB_ARM_SUPPRESSED=0
# The liveness view, internal: written by the walker file's scan.
GAIA_VERB_ARM_LIVE=""
# The match text.
GAIA_VERB_ARM_MASKED=""
# The joined text, written by gaia_verb_arm_unwrap.
GAIA_VERB_ARM_UNWRAPPED=""

# 0 not tried, 1 loaded, 2 unavailable.
_gaia_va_walk=0
# Pre-filter cache, keyed on the words spec it was derived from.
_gaia_va_lead_key=""
_gaia_va_lead_regex=""

# Derive pass 3's pre-filter from the distinct first words of <words_spec>.
#
# The filter reads the LEADING CHARACTERS rather than searching for the verb,
# and soundness is why: a word the shell assembles need not appear in the text
# as a run of bytes at all, so a search for one drops exactly the spellings
# this pass exists to catch. Two characters, not one, because the second is
# what tells `gh` from `git`; a first word that can reach `gh` begins with
# `gh`, or with `g` followed by a quote or backslash spelling the `h`, or with
# a quote or backslash outright.
#
# Be exact about what it does not buy. It reads the first word, never the
# subcommand, so every invocation of that command pays the source and the scan
# whatever it goes on to do, and so does any text opening with a quote or a
# backslash. What it removes is every text whose first word cannot reach the
# verb's command at all, which is most Bash tool calls.
#
# A leading character that is not alphanumeric is left to the scan: a filter
# built around one would have to know how the character behaves inside a
# bracket expression, and getting that wrong drops an arm silently.
_gaia_va_build_lead_regex() {
  local spec="$1"
  local rest tuple word first_character second_character alternatives seen
  [ "$_gaia_va_lead_key" = "$spec" ] && return 0
  _gaia_va_lead_key="$spec"
  _gaia_va_lead_regex=""
  alternatives=""
  seen=" "
  rest="$spec"
  while [ -n "$rest" ]; do
    case "$rest" in
      *';'*) tuple="${rest%%;*}"; rest="${rest#*;}" ;;
      *) tuple="$rest"; rest="" ;;
    esac
    case "$tuple" in
      *' '*) word="${tuple%% *}" ;;
      *) word="$tuple" ;;
    esac
    [ -n "$word" ] || continue
    case "$seen" in *" $word "*) continue ;; esac
    seen="$seen$word "
    first_character="${word:0:1}"
    second_character="${word:1:1}"
    case "$first_character" in [A-Za-z0-9]) ;; *) return 0 ;; esac
    if [ -n "$second_character" ]; then
      case "$second_character" in [A-Za-z0-9]) ;; *) return 0 ;; esac
      alternatives="${alternatives}[$first_character][\"'\\$second_character]|"
    else
      alternatives="${alternatives}[$first_character]|"
    fi
  done
  [ -n "$alternatives" ] || return 0
  _gaia_va_lead_regex="^[[:space:]]*(${alternatives}[\"'\\])"
  return 0
}

# Compare the first command's words against <words_spec>. A tuple longer than
# the scanned word list never matches.
_gaia_va_words_match() {
  local spec="$1"
  local rest tuple remaining_words word i word_count ok
  word_count="${#GAIA_FIRST_COMMAND_WORDS[@]}"
  rest="$spec"
  while [ -n "$rest" ]; do
    case "$rest" in
      *';'*) tuple="${rest%%;*}"; rest="${rest#*;}" ;;
      *) tuple="$rest"; rest="" ;;
    esac
    [ -n "$tuple" ] || continue
    remaining_words="$tuple"
    i=0
    ok=1
    while [ -n "$remaining_words" ]; do
      case "$remaining_words" in
        *' '*) word="${remaining_words%% *}"; remaining_words="${remaining_words#* }" ;;
        *) word="$remaining_words"; remaining_words="" ;;
      esac
      [ -n "$word" ] || continue
      if [ "$i" -ge "$word_count" ]; then ok=0; break; fi
      if [ "$word" != '*' ] && [ "$word" != "${GAIA_FIRST_COMMAND_WORDS[$i]}" ]; then ok=0; break; fi
      i=$(( i + 1 ))
    done
    if [ "$ok" = 1 ] && [ "$i" -gt 0 ]; then return 0; fi
  done
  return 1
}

# Sources <file> from this library's OWN on-disk location, never cwd: the suites
# run the hooks by absolute path from a sandbox cwd that has no .claude/, so a
# cwd-relative source would leave a pass silently dead exactly where the tests
# believe they are exercising it. The caller type-checks what it needed, which
# is what degrades when the file is absent or unparseable.
#
# Errexit is suspended across the load, then WHAT WAS THERE is restored. Under
# errexit an unparseable copy abandons the shell before the caller's type check
# can degrade, from a condition context too (measured on 3.2.57), and in the
# errexit consumers that exit is 2, the deny code; no consumer can guard it from
# outside, because `bash -n` does not recurse into what a file sources. The
# restore is conditional rather than a bare `set -e` because several consumers
# deliberately run WITHOUT errexit, and several are PreToolUse deny gates where a
# stray non-zero exit is a verdict. Nothing returns between the suspend and the
# restore, so no path leaks it.
_gaia_va_source() {
  local directory errexit_was=0
  directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" 2>/dev/null && pwd)"
  [ -n "$directory" ] && [ -f "$directory/$1" ] || return 0
  case $- in *e*) errexit_was=1 ;; esac
  set +e
  # shellcheck source=/dev/null
  . "$directory/$1" 2>/dev/null
  if [ "$errexit_was" = 1 ]; then set -e; fi
  return 0
}

# Pass 3. It asks the shared scanner for WORDS rather than for a modelled
# invocation, and the difference is load-bearing: a function that abstains on
# an unmodelled flag shape is right for a relaxation deciding whether to permit
# and wrong here, because arming must be strictly broader than clearing.
_gaia_va_first_command() {
  local words_spec="$1" text="$2"
  [ -n "$words_spec" ] || return 1
  _gaia_va_build_lead_regex "$words_spec"
  if [ -n "$_gaia_va_lead_regex" ]; then
    [[ "$text" =~ $_gaia_va_lead_regex ]] || return 1
  fi
  if ! type gaia_scan_first_command >/dev/null 2>&1; then
    _gaia_va_source repo-scope.sh
    type gaia_scan_first_command >/dev/null 2>&1 || return 1
  fi
  gaia_scan_first_command "${text:0:$GAIA_VERB_ARM_SCAN_PREFIX}" || return 1
  _gaia_va_words_match "$words_spec"
}

# Loads the walker at most once per process, from this library's own
# directory. Both views below fall back to the identity when it cannot.
_gaia_va_load_walk() {
  if [ "$_gaia_va_walk" = 0 ]; then
    _gaia_va_walk=2
    _gaia_va_source verb-arming-walk.sh
    if type gaia_verb_arm_view >/dev/null 2>&1; then _gaia_va_walk=1; fi
  fi
}

# Pass 2's front door.
_gaia_va_view() {
  _gaia_va_load_walk
  if [ "$_gaia_va_walk" = 1 ]; then
    gaia_verb_arm_view "$1"
  else
    GAIA_VERB_ARM_VIEW="$1"
  fi
}

# gaia_verb_arm_unwrap <text>: sets GAIA_VERB_ARM_UNWRAPPED to <text> with each
# line a backslash continues joined to the next, the backslash and the newline
# each a space, so the length and every offset hold. A line whose comment ends in
# a backslash stays apart, as in bash. A consumer that reads a number or a flag
# with a regex reads this text; one that checks a title, a body or a commit
# message reads the original, whose line breaks are the author's. The identity
# without a continuation, without `gh` or `git` in the text, or when the join
# cannot load. Known limit: a verb split in the middle of a word.
gaia_verb_arm_unwrap() {
  local joined
  GAIA_VERB_ARM_UNWRAPPED="$1"
  case "$1" in *$'\\\n'*) ;; *) return 0 ;; esac
  case "$1" in *gh* | *git*) ;; *) return 0 ;; esac
  type gaia_safe_join_wrapped_lines >/dev/null 2>&1 || _gaia_va_source safe-read.sh
  type gaia_safe_join_wrapped_lines >/dev/null 2>&1 || return 0
  # The final character keeps a trailing newline through the substitution.
  joined="$(gaia_safe_join_wrapped_lines "$1." '  ')" || return 0
  [ "${#joined}" -eq "$((${#1} + 1))" ] || return 0
  GAIA_VERB_ARM_UNWRAPPED="${joined%.}"
}

# gaia_verb_arm_mask <text>: sets GAIA_VERB_ARM_MASKED to <text> unwrapped, with
# gh's repository flag ahead of the subcommand blanked (the walker file's mask),
# so `gh -R o/r pr merge` arms like `gh pr merge -R o/r`. Same length as <text>.
# <text> and GAIA_VERB_ARM_VIEW keep the flag for a consumer that must read it.
gaia_verb_arm_mask() {
  gaia_verb_arm_unwrap "$1"
  _gaia_va_blank_repository_flag "$GAIA_VERB_ARM_UNWRAPPED"
}

# The blanking alone. The glob keeps the walker unloaded for every text that
# cannot hold a flag; the identity stands when the walker cannot load.
_gaia_va_blank_repository_flag() {
  GAIA_VERB_ARM_MASKED="$1"
  case "$1" in *gh[[:space:]]*-R* | *gh[[:space:]]*--repo*) ;; *) return 0 ;; esac
  _gaia_va_load_walk
  if [ "$_gaia_va_walk" = 1 ] && type gaia_verb_arm_mask_repository_flag >/dev/null 2>&1; then
    gaia_verb_arm_mask_repository_flag "$1"
  fi
}

# The liveness view, identity when the walker file or its scan is unavailable,
# which leaves every opener live: the answer this library gave before the scan
# existed.
_gaia_va_live() {
  _gaia_va_load_walk
  GAIA_VERB_ARM_LIVE="$1"
  if [ "$_gaia_va_walk" = 1 ] && type gaia_verb_arm_live_view >/dev/null 2>&1; then
    gaia_verb_arm_live_view "$1"
  fi
}

# Passes 1 and 2 over one form of the text. <form> is the function that writes
# the match text: _gaia_va_blank_repository_flag for the text as written,
# gaia_verb_arm_mask for it unwrapped. The views always come from the text as
# written. Reads gaia_verb_armed's locals.
_gaia_va_match() {
  local form="$1" raw matched_text matched_view
  "$form" "$text"
  matched_text="$GAIA_VERB_ARM_MASKED"
  raw=0
  if [[ "$matched_text" =~ $start_regex ]]; then
    raw=1
  elif [[ "$matched_text" =~ $separator_regex ]]; then
    raw=1
  fi

  if [ "$raw" = 1 ]; then
    _gaia_va_view "$text"
    # shellcheck disable=SC2034
    [ "$GAIA_VERB_ARM_VIEW" = "$text" ] || GAIA_VERB_ARM_SUPPRESSED=1
    "$form" "$GAIA_VERB_ARM_VIEW"
    matched_view="$GAIA_VERB_ARM_MASKED"
    if [[ "$matched_view" =~ $start_regex ]]; then
      GAIA_VERB_ARM_KIND=start
      GAIA_VERB_ARM_MATCH=(${BASH_REMATCH[@]+"${BASH_REMATCH[@]}"})
      return 0
    fi
    if [[ "$matched_view" =~ $separator_regex ]]; then
      # A leftmost command start is the leftmost list match too, so only an
      # opener needs the liveness view, which arms where it still carries a
      # live one. The two views are asked separately rather than composed, so
      # an opener live in each but at different places arms: that direction
      # over-arms and never under-arms.
      case "${BASH_REMATCH[1]}" in
        "\$(" | $'\140' | '<(' | '>(')
          _gaia_va_live "$text"
          "$form" "$GAIA_VERB_ARM_LIVE"
          if [[ "$GAIA_VERB_ARM_MASKED" =~ $opener_regex ]]; then
            GAIA_VERB_ARM_KIND=sep
            GAIA_VERB_ARM_MATCH=(${BASH_REMATCH[@]+"${BASH_REMATCH[@]}"})
            GAIA_VERB_ARM_VIEW="$GAIA_VERB_ARM_LIVE"
            GAIA_VERB_ARM_SUPPRESSED=0
            # shellcheck disable=SC2034
            [ "$GAIA_VERB_ARM_VIEW" = "$text" ] || GAIA_VERB_ARM_SUPPRESSED=1
            return 0
          fi
          ;;
      esac
      if [[ "$matched_view" =~ $list_regex ]]; then
        GAIA_VERB_ARM_KIND=sep
        GAIA_VERB_ARM_MATCH=(${BASH_REMATCH[@]+"${BASH_REMATCH[@]}"})
        return 0
      fi
    fi
  fi
  return 1
}

gaia_verb_armed() {
  local verb_pattern="$1" words_spec="$2" text="$3"
  local start_regex separator_regex list_regex opener_regex command_starts keyword_starts

  GAIA_VERB_ARM_KIND=""
  GAIA_VERB_ARM_MATCH=()
  GAIA_VERB_ARM_VIEW="$text"
  GAIA_VERB_ARM_SUPPRESSED=0

  start_regex='^[[:space:](]*'"$verb_pattern"
  # The substitution openers ride the separator group rather than a pass of
  # their own: the shell runs what follows each one, and group 1 stays the one
  # group this pattern adds, which is what keeps the fragment's own numbering.
  # The backtick is an octal escape for the reason the walker gives for its own.
  # The walker's condition 7 carries the command-substitution openers as glob
  # needles, and its liveness scan carries every opener's first character; an
  # opener added here needs both there too.
  # The starts may add no group, so a reserved word is spelled per boundary.
  printf -v keyword_starts '|^%s[[:space:]]|[[:space:];&|(]%s[[:space:]]' 'if' 'if' 'then' 'then' 'do' 'do' 'else' 'else' 'elif' 'elif' 'while' 'while' 'until' 'until' 'time' 'time' 'coproc' 'coproc'
  command_starts=$'\\&\\&|;|\\|\\||\\||\n''|&|\)|\{[[:space:]]|![[:space:]]'"$keyword_starts"
  separator_regex=$'(\\$\\(|\140|<\\(|>\\(|'"${command_starts})[[:space:](]*${verb_pattern}"
  # The same group split in two for the view stage, each keeping group 1 as its
  # separator so numbering is the same whichever decides.
  list_regex="(${command_starts})[[:space:](]*${verb_pattern}"
  opener_regex=$'(\\$\\(|\140|<\\(|>\\()[[:space:](]*'"$verb_pattern"

  _gaia_va_match _gaia_va_blank_repository_flag && return 0

  _gaia_va_blank_repository_flag "$text"
  if _gaia_va_first_command "$words_spec" "$GAIA_VERB_ARM_MASKED"; then
    # shellcheck disable=SC2034
    GAIA_VERB_ARM_KIND=first-command
    # shellcheck disable=SC2034
    GAIA_VERB_ARM_MATCH=()
    return 0
  fi

  # Last, so a call that arms as written keeps its KIND, MATCH and VIEW.
  gaia_verb_arm_unwrap "$text"
  [ "$GAIA_VERB_ARM_UNWRAPPED" != "$text" ] || return 1
  _gaia_va_match gaia_verb_arm_mask
}
