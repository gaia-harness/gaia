#!/usr/bin/env bash
# The first-command word scan, and the gh pr merge scan built on it.
# Sourced only by repo-scope.sh, whose header states the contract every
# consumer relies on; defines functions and globals and does no other work at
# source time.

# shellcheck disable=SC2034  # the scan's globals are read by repo-scope.sh and its consumers

# ---------------------------------------------------------------------------
# First-command scan, shared by every consumer that acts on the home repo.
#
# Split the command into shell-like words. This is a real scan rather than a
# set of patterns over the raw text, and the difference is the whole point: a
# quote character opens a span in which whitespace, separators and the other
# quote character are all ordinary text, and a backslash escapes the
# character after it. Pattern-matching the raw text got this wrong once per
# spelling, always in the direction of reading part of one value, or part of
# a following command, as the pull-request reference or as the repository.
#
# The scan reads the FIRST command in the tool call and hands back its words.
# Whatever sits ahead of a command decides how that command should be read,
# and reading it needs the shell's own semantics: a comment hides a command,
# a heredoc body is not a quoted span so its lines read as commands, `cd` and
# `(cd` and `pushd` decide which repository the command lands in, and each of
# those is a construct rather than a spelling, so every rule naming one left
# the next one open. Requiring the command to come first closes the whole
# class at once: there is no prefix left to misread, and every word a caller
# sees comes from the invocation itself.
#
# The words that come out are unquoted, so nothing downstream needs to know
# quotes exist, and a `;` inside a squash subject stays text.
#
# Sets GAIA_FIRST_COMMAND_WORDS to the first command's words. Returns 0 when
# it read at least one word, 1 when the string held no command at all.
#
# An optional second argument is the byte offset to start reading at, and
# GAIA_FIRST_COMMAND_END is set to the byte offset just past the character that
# closed the command (the string's length when nothing did), so a caller can
# walk every command in a tool call by scanning again from there. The character
# before that offset is the `#` when a comment closed it, whose text runs to the
# end of its line and is the caller's to skip.
#
# Also sets GAIA_FIRST_COMMAND_CLOSED: 0 when no separator and no comment closed
# the first command, 1 when one did with something after it. A caller asking
# whether a second command was spelled with a separator cannot ask that of the
# text, because the spellings that matter break any literal scan of it
# (`gh pr "merge" <n>`, a line continuation inside the verb, a subshell, a brace
# group). This scan tokenizes the way the shell does, so it answers that
# question exactly, and publishing the answer costs one assignment rather than
# a second parser.
#
# What it does NOT report is EXPANSION. A command substitution, a backtick and
# a process substitution are ordinary word text to a scan that models words, so
# a string carrying one reaches the end with this flag still 0 while the shell
# runs the payload. A caller that needs "nothing else runs at all" has to rule
# that class out itself; this flag is one half of that question, not the whole
# of it.
GAIA_FIRST_COMMAND_WORDS=()
GAIA_FIRST_COMMAND_CLOSED=0
GAIA_FIRST_COMMAND_END=0

gaia_scan_first_command() {
  local command_text="$1" start="${2:-0}"
  # Named once, above the loop: a `case` pattern cannot hold a `$'\n'`
  # literal, and a command substitution in one would run per scanned
  # character. The newline is the load-bearing member of the set below: a
  # caller's arming match counts one as a separator, so without it here the
  # scan would run past the end of a command that match already treats as
  # several. The scan also cuts at a lone `&`, which those arming matches do
  # not accept before their verb; that asymmetry costs a background-started
  # command its handling and never a wrong one, so it is the safe direction
  # to differ in.
  local NEWLINE=$'\n'
  local TAB=$'\t'
  local word="" chunk="" have_word=0 quote_character="" quote_stop_set="" escape_pending=0 piece_closed=0
  local _previous_lc_all _had_lc_all BLOCK command_length base block k block_length character rest run

  GAIA_FIRST_COMMAND_WORDS=()

  # `${command_text:$i:1}` costs O(i), so indexing the whole string per character makes
  # the scan quadratic, and the callers are hooks, so that cost is a
  # synchronous stall on every merge. The command is whatever the tool call
  # carried, and a block that writes a multi-kilobyte pull-request body before
  # merging is ordinary, so the input is not small. Two things keep it cheap
  # and neither changes what the state machine reads: bytes instead of
  # characters, since every character this scan looks for is ASCII and a
  # multibyte character's bytes are all non-ASCII, so they land in the current
  # word intact; and one slice per block rather than per character, which
  # leaves only a small quadratic term. macOS still ships bash 3.2, where both
  # constants are several times CI's.
  #
  # A third: a word accumulates into `chunk` and reaches `word` once per
  # block, not one character at a time. `word="$word$character"` costs O(word), and
  # nothing bounds how long one word gets, since inside a quoted span
  # whitespace, separators and newlines are all ordinary text, so a quoted
  # `--body` is one word however long the prose is. Appending per character
  # made the scan quadratic in that body's size: seconds of synchronous stall
  # on a deny-capable gate at a size an ordinary pull-request body reaches.
  # Flushing per block bounds the per-character append by BLOCK and pays the
  # O(word) append BLOCK times less often. The cost of that is that every read
  # of the word has to spell `$word$chunk`, which is why the pushes below do.
  _previous_lc_all="${LC_ALL-}"
  _had_lc_all="${LC_ALL+set}"
  LC_ALL=C
  BLOCK=256
  command_length=${#command_text}
  base="$start"
  GAIA_FIRST_COMMAND_END="$command_length"
  while [ "$base" -lt "$command_length" ]; do
    block="${command_text:$base:$BLOCK}"
    base=$((base + BLOCK))
    k=0
    block_length=${#block}
    while [ "$k" -lt "$block_length" ]; do
      character="${block:$k:1}"
      k=$((k + 1))
      # A backslash-newline is a line CONTINUATION: the shell drops both
      # characters rather than making the newline text. Appending it would put
      # a lone newline in the word stream, and a caller reading the first
      # non-flag word as its reference would resolve a newline instead of a
      # command written across two lines.
      if [ "$escape_pending" = 1 ]; then
        escape_pending=0
        [ "$character" = "$NEWLINE" ] && continue
        chunk="$chunk$character"; have_word=1; continue
      fi
      # Inside single quotes a backslash is literal, as in the shell itself.
      # `have_word` is deliberately NOT set here: at the backslash it is not
      # yet known whether a word follows it or a line continuation does, and
      # marking one either way puts an empty word into the stream on the
      # continuation. The escaped-character branch above marks it once a
      # character survives.
      if [ "$character" = "\\" ] && [ "$quote_character" != "'" ]; then
        escape_pending=1; continue
      fi
      if [ -n "$quote_character" ]; then
        if [ "$character" = "$quote_character" ]; then
          quote_character=""; quote_stop_set=""
        else
          chunk="$chunk$character"
          # `character` was ordinary text inside the span, so the run after it is
          # ordinary until the next character that means anything here: the
          # closing quote, and in a double-quoted span a backslash. Take that
          # whole run in one operation instead of a character at a time, which
          # is what makes a long quoted body cost about what reading it costs.
          # `rest` is a tail of the BLOCK-sized slice, never of the whole
          # command, so this pattern match is bounded too; matching over the
          # full string would trade the quadratic append for a superlinear
          # match and buy much less.
          rest="${block:$k}"
          # shellcheck disable=SC2295 # $quote_stop_set is a PATTERN here, not a literal
          run="${rest%%$quote_stop_set*}"
          if [ -n "$run" ]; then chunk="$chunk$run"; k=$((k + ${#run})); fi
        fi
        have_word=1
        continue
      fi
      case "$character" in
        '"'|"'")
          quote_character="$character"; have_word=1
          # The stop set the bulk run above cuts at, built once per span
          # rather than per character. A backslash is literal inside single
          # quotes, which is the same rule the escape branch above already
          # applies, so it is not a stop there.
          if [ "$character" = "'" ]; then quote_stop_set="[']"; else quote_stop_set='[\\"]'; fi
          ;;
        ' '|"$TAB")
          [ "$have_word" = 1 ] && GAIA_FIRST_COMMAND_WORDS+=("$word$chunk")
          word=""; chunk=""; have_word=0
          ;;
        '&'|'|'|';'|"$NEWLINE")
          [ "$have_word" = 1 ] && GAIA_FIRST_COMMAND_WORDS+=("$word$chunk")
          word=""; chunk=""; have_word=0
          # An empty piece is no command at all: leading whitespace or a
          # newline, or the second character of `&&` / `||`. Keep scanning so
          # the FIRST real command is still the one that gets handed back.
          [ "${#GAIA_FIRST_COMMAND_WORDS[@]}" -eq 0 ] && continue
          piece_closed=1; GAIA_FIRST_COMMAND_END=$((base - BLOCK + k)); break 2
          ;;
        '#')
          # A word-initial unquoted `#` opens a COMMENT, so the shell drops it
          # and everything after it to the newline and the command never
          # receives any of it. Read as ordinary text those words reach a
          # caller's parser, and a `--repo` among them wins, because that
          # parser keeps the LAST one it sees. A foreign command whose
          # trailing comment names this repository would then resolve THIS
          # repository. Mid-word the character is ordinary text, which is the
          # shell's rule too and is what keeps `fix#<n>` intact.
          #
          # Stopping the scan is the same retreat the separators take, and it
          # is required rather than convenient: skipping ahead to the newline
          # would let a comment that HIDES a leading command promote the words
          # after it into the first command. The command a caller wants has to
          # be that first command anyway, so nothing beyond the comment was
          # readable.
          [ "$have_word" = 1 ] && { chunk="$chunk$character"; continue; }
          piece_closed=1; GAIA_FIRST_COMMAND_END=$((base - BLOCK + k)); break 2
          ;;
        *) chunk="$chunk$character"; have_word=1 ;;
      esac
    done
    word="$word$chunk"; chunk=""
  done
  if [ "$_had_lc_all" = set ]; then LC_ALL="$_previous_lc_all"; else unset LC_ALL; fi
  # shellcheck disable=SC2034 # read by the merge gate, never in this file
  GAIA_FIRST_COMMAND_CLOSED="$piece_closed"
  # The whole command was one piece, so its trailing word closes it.
  if [ "$piece_closed" = 0 ]; then
    [ "$have_word" = 1 ] && GAIA_FIRST_COMMAND_WORDS+=("$word$chunk")
  fi

  [ "${#GAIA_FIRST_COMMAND_WORDS[@]}" -gt 0 ] || return 1
  return 0
}

# gaia_cut_in_redirection <text> <end>: 0 when the scan above, having ended at
# byte <end> of <text>, cut at the `&` of a redirection (`2>&1`, `<&3`,
# `&>file`), so the command goes on from there.
gaia_cut_in_redirection() {
  local LC_ALL=C
  [ "$2" -ge 2 ] && [ "$2" -lt "${#1}" ] || return 1
  case "${1:$(($2 - 2)):3}" in [\<\>]'&'* | ?'&>'*) return 0 ;; esac
  return 1
}

# gaia_walk_start <text>, then `while gaia_walk_next; do ... done`: read every
# top-level command of <text> in turn. Each gaia_walk_next runs the scan above
# at the next command, so the loop body reads GAIA_FIRST_COMMAND_WORDS (empty
# for a comment line), and sets GAIA_WALK_START and GAIA_WALK_END to the BYTE
# range the scan read. It returns 1 at the end of the text, or after 64
# commands, which bounds a pathological input.
#
# Offsets count bytes because the scan does. The byte locale is local to each
# call, so the loop body runs in the caller's own locale.
GAIA_WALK_START=0
GAIA_WALK_END=0
_gaia_walk_text=""
_gaia_walk_offset=0
_gaia_walk_count=0

gaia_walk_start() {
  _gaia_walk_text="$1"
  _gaia_walk_offset=0
  _gaia_walk_count=0
}

gaia_walk_next() {
  local LC_ALL=C newline=$'\n' rest
  GAIA_FIRST_COMMAND_WORDS=()
  [ "$_gaia_walk_count" -lt 64 ] && [ "$_gaia_walk_offset" -lt "${#_gaia_walk_text}" ] || return 1
  _gaia_walk_count=$((_gaia_walk_count + 1))
  # The scan returns 1 for a piece holding no words, which is not the end.
  gaia_scan_first_command "$_gaia_walk_text" "$_gaia_walk_offset" || true
  GAIA_WALK_START=$_gaia_walk_offset
  GAIA_WALK_END=$GAIA_FIRST_COMMAND_END
  _gaia_walk_offset=$GAIA_WALK_END
  # A comment closed the command: go on after the end of its line.
  if [ "$GAIA_WALK_END" -gt 0 ] && [ "${_gaia_walk_text:$((GAIA_WALK_END - 1)):1}" = '#' ]; then
    rest="${_gaia_walk_text:$GAIA_WALK_END}"
    rest="${rest%%"$newline"*}"
    _gaia_walk_offset=$((GAIA_WALK_END + ${#rest} + 1))
  fi
  return 0
}

# gaia_gh_subcommand_index: for a GAIA_FIRST_COMMAND_WORDS whose word 0 is
# `gh`, sets GAIA_GH_SUBCOMMAND_INDEX to the subcommand's index, past gh's
# repository flag spelled ahead of it (`gh -R owner/repo pr create`), and
# GAIA_GH_PREFIX_REPOSITORY_GIVEN / GAIA_GH_PREFIX_REPOSITORY to whether the
# flag appeared there or between it and its verb (`gh pr -R o/r create`) and
# its last value. The between run is removed from GAIA_FIRST_COMMAND_WORDS, so
# every consumer finds the verb right after the subcommand.
# Any other word ends a run. Returns 1 when a bare `-R` or `--repo` is last.
GAIA_GH_SUBCOMMAND_INDEX=1
GAIA_GH_PREFIX_REPOSITORY_GIVEN=0
GAIA_GH_PREFIX_REPOSITORY=""

gaia_gh_subcommand_index() {
  local index=1 word_count=${#GAIA_FIRST_COMMAND_WORDS[@]} token drop subcommand=0
  GAIA_GH_PREFIX_REPOSITORY_GIVEN=0
  GAIA_GH_PREFIX_REPOSITORY=""
  while [ "$index" -lt "$word_count" ]; do
    token="${GAIA_FIRST_COMMAND_WORDS[$index]}" drop=1
    case "$token" in
      -R | --repo)
        [ $((index + 1)) -lt "$word_count" ] || return 1
        token="${GAIA_FIRST_COMMAND_WORDS[$((index + 1))]}" drop=2
        ;;
      --repo=*) token="${token#*=}" ;;
      -R?*) token="${token#-R}" ;;
      *) [ "$subcommand" = 0 ] || break; subcommand=$index; index=$((index + 1)); continue ;;
    esac
    GAIA_GH_PREFIX_REPOSITORY="$token" GAIA_GH_PREFIX_REPOSITORY_GIVEN=1
    if [ "$subcommand" = 0 ]; then
      index=$((index + drop))
    else
      GAIA_FIRST_COMMAND_WORDS=("${GAIA_FIRST_COMMAND_WORDS[@]:0:index}" "${GAIA_FIRST_COMMAND_WORDS[@]:$((index + drop))}")
      word_count=${#GAIA_FIRST_COMMAND_WORDS[@]}
    fi
  done
  [ "$subcommand" = 0 ] && GAIA_GH_SUBCOMMAND_INDEX=$index || GAIA_GH_SUBCOMMAND_INDEX=$subcommand
}

# `gh pr merge` form of the scan above, for the two consumers that act on the
# home repo off a merge. Requires the FIRST command in the tool call to BE the
# merge, then reads that invocation's own flags.
#
# Sets GAIA_GH_MERGE_REFERENCE to the pull-request reference the merge names (empty
# when it names none, which is gh's current-branch default) and
# GAIA_GH_MERGE_REPO to its `-R`/`--repo` value (empty when it carries none,
# which means gh resolves from cwd), GAIA_GH_MERGE_AUTO to 1 when it carries
# `--auto` in any spelling (`--auto=<anything>` counts, the safe direction for a
# gate that binds auto-merge), GAIA_GH_MERGE_MATCH_HEAD to its last
# `--match-head-commit` value, and GAIA_GH_MERGE_ADMIN to 1 when it carries
# `--admin`, unless the last one given says false. All are read only from flag
# positions, so a lookalike word that is another flag's value
# (`-t --match-head-commit=<x>`) is never one of them. Returns 0 when it read the merge invocation
# completely, each variable at its default when the merge does not carry it,
# 1 when it abstains: the tool call's first command is not the merge, or the
# merge carries a flag shape this parser does not model.
#
# The cost of the first-command requirement is that `<something> && <merge>`
# in one tool call is not read. That shape is not how this repository merges
# (the merge workflow runs the merge as its own step), and the alternative is
# a prefix nobody can read exactly, whose misreads all land on a write to a
# repository the command never named.
GAIA_GH_MERGE_REFERENCE=""
GAIA_GH_MERGE_REPO=""
GAIA_GH_MERGE_AUTO=0
GAIA_GH_MERGE_MATCH_HEAD=""
GAIA_GH_MERGE_ADMIN=0

gaia_scan_gh_merge() {
  local command_text="$1"
  local i word_count token flag skip_next skip_flag value_flags

  GAIA_GH_MERGE_REFERENCE=""
  GAIA_GH_MERGE_REPO=""
  GAIA_GH_MERGE_AUTO=0
  GAIA_GH_MERGE_MATCH_HEAD=""
  GAIA_GH_MERGE_ADMIN=0

  gaia_scan_first_command "$command_text" || return 1
  # The first command has to BE the merge; a caller's arming match only proved
  # the phrase appears somewhere a command could start, which a comment, a
  # heredoc body line, and a quoted value all satisfy.
  [ "${GAIA_FIRST_COMMAND_WORDS[0]}" = "gh" ] || return 1
  gaia_gh_subcommand_index || return 1
  word_count=${#GAIA_FIRST_COMMAND_WORDS[@]}
  i=$GAIA_GH_SUBCOMMAND_INDEX
  GAIA_GH_MERGE_REPO="$GAIA_GH_PREFIX_REPOSITORY"
  [ $((i + 2)) -le "$word_count" ] || return 1
  [ "${GAIA_FIRST_COMMAND_WORDS[$i]}" = "pr" ] || return 1
  [ "${GAIA_FIRST_COMMAND_WORDS[$((i + 1))]}" = "merge" ] || return 1

  # Every value-taking flag, and only those. Checked against gh's own help
  # output rather than recalled: -m is --merge, a BOOLEAN, so listing it here
  # would make `-m 1498` skip the reference and resolve the current branch
  # instead. -A/--author-email and -F/--body-file do take values, so omitting
  # them would make the value itself the reference.
  value_flags=" -R --repo -A --author-email -b --body -F --body-file -t --subject --match-head-commit "
  skip_next=0
  skip_flag=""
  i=$((i + 2))
  while [ "$i" -lt "$word_count" ]; do
    token="${GAIA_FIRST_COMMAND_WORDS[$i]}"
    i=$((i + 1))
    if [ "$skip_next" = 1 ]; then
      skip_next=0
      case "$skip_flag" in
        repo) GAIA_GH_MERGE_REPO="$token" ;;
        match) GAIA_GH_MERGE_MATCH_HEAD="$token" ;;
      esac
      skip_flag=""
      continue
    fi
    case "$token" in
      # A single-dash CLUSTER, which gh's flag library accepts and this parser
      # does not model. pflag reads a one-dash token letter by letter, and the
      # first value-taking shorthand in it swallows the rest of the token or
      # the next word: `-sRother-org/other-repo` is a squash merge of another
      # repository, and `-st 1234 5` gives `1234` to the subject rather than
      # making it the reference. Read here as one unknown flag, the first
      # spelling leaves the repository check unarmed and the second makes a
      # subject the reference, and both end in a write onto something in THIS
      # repository the merge never named.
      #
      # Rejecting the whole shape rather than the letter `R` is deliberate:
      # matching R alone would close the spelling that was reported and leave
      # the one that was not, which is how the ten rounds before this went. A
      # token whose FIRST letter is value-taking is not a cluster (the rest is
      # that flag's value), so it falls through to the arms below.
      -[!-RAbFt]?*)
        return 1
        ;;
      -*=*)
        # `--flag=value` carries its value in the same word.
        flag="${token%%=*}"
        case "$flag" in
          --auto) GAIA_GH_MERGE_AUTO=1 ;;
          --admin)
            # gh takes the last one given, and these spellings of false.
            case "${token#*=}" in
              0 | f | F | false | False | FALSE) GAIA_GH_MERGE_ADMIN=0 ;;
              *) GAIA_GH_MERGE_ADMIN=1 ;;
            esac
            ;;
          --match-head-commit) GAIA_GH_MERGE_MATCH_HEAD="${token#*=}" ;;
        esac
        case "$value_flags" in
          *" $flag "*)
            case "$flag" in
              -R|--repo) GAIA_GH_MERGE_REPO="${token#*=}" ;;
            esac
            ;;
        esac
        ;;
      # A shorthand with its value attached: `-Rowner/repo` is the same
      # invocation as `-R owner/repo`. Only the repository shorthand is read
      # back; an attached value on another value-taking shorthand stays one
      # word and consumes nothing, which the arm below gets right by doing
      # nothing with it.
      -R?*)
        GAIA_GH_MERGE_REPO="${token#-R}"
        ;;
      -*)
        [ "$token" = --auto ] && GAIA_GH_MERGE_AUTO=1
        [ "$token" = --admin ] && GAIA_GH_MERGE_ADMIN=1
        case "$value_flags" in
          *" $token "*)
            skip_next=1
            case "$token" in
              -R|--repo) skip_flag=repo ;;
              --match-head-commit) skip_flag=match ;;
            esac
            ;;
        esac
        ;;
      *)
        # The first non-flag word is the reference, and the scan continues:
        # gh accepts flags in any position, so `merge 5 --repo other-org/gaia`
        # is an ordinary invocation and stopping here would leave the
        # repository read unarmed for every trailing spelling of the flag.
        [ -n "$GAIA_GH_MERGE_REFERENCE" ] || GAIA_GH_MERGE_REFERENCE="$token"
        ;;
    esac
  done
  return 0
}
