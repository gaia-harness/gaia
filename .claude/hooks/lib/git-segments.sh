#!/usr/bin/env bash
# Segment helpers the git deny guards share, block-no-verify.sh and
# block-main-destructive-git.sh; block-pattern-kill.sh and
# block-sensitive-read.sh read their command word through
# gaia_segment_command_word_set too, and block-rm-rf.sh,
# block-fork-pr-checkout.sh, block-pattern-kill.sh and
# block-pr-reviewer-audit-read.sh strip bytes through gaia_delete_matches_set.
# Sourced, never executed; defines functions and does no work at source time.
# Bash 3.2 compatible.
#
# It owns the two derivations a widening must reach in both guards at once, so
# a gap closed in one cannot stay open in the other. The per-segment loop, the
# segment split, the walk-reset marker, the cd tracking and every deny
# stay in each guard.

[ -n "${GAIA_GIT_SEGMENTS_SH:-}" ] && return 0
GAIA_GIT_SEGMENTS_SH=1

# gaia_delete_matches_set <text> <pattern>: set GAIA_DELETE_RESULT to
# ${text//pattern/}, for a pattern that is one byte or a backslash and the byte
# after it. Used instead of that expansion, whose cost in bash 3.2 grows with
# matches times length: a hook past its timeout does not block. A chunk's
# trailing backslash is carried into the next chunk only when the chunk ends in
# an odd run of them, so a pair is not split and an escaped pair is not lent a
# byte. That matches the expansion exactly for the escaped-pair pattern, and for
# a backslash-newline once escaped pairs are gone: with them still in, a
# `\\<newline>` keeps its newline at a chunk boundary and loses it elsewhere.
gaia_delete_matches_set() {
  local text=$1 pattern=$2 carry='' block chunk piece offset chunk_offset length=${#1} trailing_run
  GAIA_DELETE_RESULT=''
  for ((offset = 0; offset < length; offset += 4096)); do
    block=${text:offset:4096}
    piece=''
    for ((chunk_offset = 0; chunk_offset < ${#block}; chunk_offset += 256)); do
      chunk=$carry${block:chunk_offset:256}
      carry=''
      case $chunk in
        *\\)
          # One expansion over at most 257 bytes, not a loop per backslash.
          trailing_run=${chunk##*[!\\]}
          if [ $((${#trailing_run} % 2)) -eq 1 ]; then carry=\\ chunk=${chunk%?}; fi
          ;;
      esac
      piece+=${chunk//$pattern/}
    done
    GAIA_DELETE_RESULT+=$piece
  done
  GAIA_DELETE_RESULT+=${carry//$pattern/}
}

# gaia_collapsed_substitutions <text>: print the command once more with every
# `$( … )` span replaced by a single placeholder word, and print nothing when
# the text carries none or the collapse changes nothing. Cutting at every `(`
# and `)` is what lets the walk read a command INSIDE a substitution, and is
# also what splits a substitution standing in git's OWN arguments away from the
# command word: `git -C "$(pwd)" commit --no-verify` leaves no segment carrying
# both `git` and `commit`, and `git commit -m "$(cat f)" -n` orphans the `-n`.
# This line is read IN ADDITION to the command's own, so the body still reaches
# the walk as its own segment and only the outer invocation is rejoined. The
# placeholder is a bare `_` so a subcommand, a flag or a refspec written inside
# the span cannot arm the rejoined segment with something it never spelled.
#
# Innermost first, so a nested span collapses over successive passes; the bound
# is a backstop. A span crossing a newline is left alone, since sed reads a
# line at a time: that leaves the segment cut where it already was, which is
# the direction that hides nothing the walk reads today. Backtick spans are not
# collapsed; they pass through unchanged. A `sed` that fails returns 1, and a
# guard refuses the call.
gaia_collapsed_substitutions() {
  local text="$1" previous_text pass=0
  # shellcheck disable=SC2016 # a literal opener matched in the text, not an expansion
  case "$text" in *'$('*) ;; *) return 0 ;; esac
  while [ "$pass" -lt 8 ]; do
    previous_text="$text"
    text=$(printf '%s' "$text" | sed -E 's/\$\([^()]*\)/_/g') || return 1
    [ "$text" = "$previous_text" ] && break
    pass=$((pass + 1))
  done
  [ "$text" = "$1" ] || printf '%s\n' "$text"
  return 0
}

# gaia_segment_command_word <segment>: print the segment with its leading
# whitespace, env-var assignment prefix, shell reserved word, and redirection
# stripped, so the command word is the first token. What the shell accepts in
# that run, each of which hid the whole invocation from a narrower reading:
# `NAME+=value` is a command prefix exactly as `NAME=value` is (`bash -c 'zz+=1
# env'` prints `zz=1`); an assignment's value may be quoted and carry
# whitespace (`GIT_AUTHOR_DATE="2024-01-01 12:00" git commit`), so a value read
# as an unquoted run stops at the opening quote; a reserved word or grouping
# token stands in command position with no `| & ; ( )` ahead of the command
# word for the walk to cut at, with `time` taking an optional `-p` or `--` of
# its own; and a redirection may lead a simple command (`bash -c '>/tmp/x echo
# hi'` writes the file), so one standing ahead of the invocation occupies the
# slot the command word is read from. The strip runs in bash rather than `sed`:
# a failed `sed` would print nothing, which a guard reads as no command.
#
# gaia_segment_command_word_set <segment> leaves the result in
# GAIA_SEGMENT_COMMAND_WORD and forks nothing; a guard uses it, since a command
# substitution that cannot fork is one more way to read nothing.
# gaia_segment_command_word prints the same.
#
# Honest limit: a command WRAPPER (`env`, `command`, `exec`, `nohup`,
# `timeout`, `xargs`) also stands where the command word is read and is NOT
# stripped, so it still hides the invocation. Each carries its own option
# grammar, and a blind strip would misread `env -i git …` and `timeout 5 git
# …`, so closing them needs a per-wrapper option table rather than this list.
#
# Second honest limit, of a different kind: a redirection whose target is
# another descriptor (`2>&1`, `>&2`) never reaches this strip at all, because
# the walk cuts segments at `&` and the invocation lands in a segment
# beginning with the descriptor number. Closing it means not cutting at an `&`
# that belongs to a redirection, which a separator split cannot tell from `&&`
# without reading the command the way the shell does.
# One match over the whole prefix run, then one slice: a loop that re-slices
# the remainder per prefix grows with the square of the input, and a hook past
# its timeout does not block.
_gaia_segment_prefix_pattern='^[[:space:]]*(([A-Za-z_][A-Za-z0-9_]*\+?=([^[:space:]"'"'"']+|"[^"]*"|'"'"'[^'"'"']*'"'"')*|[0-9]*[<>][^[:space:]]*|[{!]|coproc|elif|else|while|until|then|time([[:space:]]+(-p|--))?|do|if)[[:space:]]+)*'

gaia_segment_command_word_set() {
  local rest=$1
  if [[ "$rest" =~ $_gaia_segment_prefix_pattern ]]; then
    rest=${rest:${#BASH_REMATCH[0]}}
  fi
  GAIA_SEGMENT_COMMAND_WORD=$rest
}

gaia_segment_command_word() {
  gaia_segment_command_word_set "$1"
  printf '%s' "$GAIA_SEGMENT_COMMAND_WORD"
}
