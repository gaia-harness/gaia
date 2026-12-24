#!/usr/bin/env bash
# rm-command-text.sh: how block-rm-rf.sh reads the text of a command: which
# separators end an `rm` segment, and the patterns for the `rm` command word and
# its destructive flags. block-rm-rf.sh sources it from its own directory; it is
# never run on its own and does no work at source time beyond the assignments.
#
# Bash 3.2 compatible (macOS default).

# The patterns are read by block-rm-rf.sh.
# shellcheck disable=SC2034

# The `rm` command word, matched the way bash RESOLVES it rather than the way it
# is spelled. Bash removes quote and backslash bytes from a word before resolving
# it, so `r""m`, `"r"m`, `r"m"`, and `r\m` are all the command `rm`; and macOS
# ships a case-insensitive volume by default, so `/bin/RM` really is `/bin/rm` and
# `RM -rf ~` really deletes home.
#
# The target half of this guard already normalizes exactly this way (it strips
# quotes and backslashes per token, below). The command half has to agree, or a
# spelling of the WORD carries every protected target out through the matching
# sites in one move, before a single deny arm is reachable. The flag half was
# already case-tolerant (`[rRfF]`), which is what made the command half's
# case-sensitivity an oversight rather than a decision.
#
# The class is the three bytes bash's quote removal drops: backslash, double
# quote, single quote. The backslash leads it deliberately. A POSIX bracket
# expression takes a backslash literally, so the set is the same either way, but a
# TRAILING one would sit against the closing `]` and read as an escape of it to
# anything that does not implement that rule, leaving the bracket unterminated.
# Leading, the worst case is that a stricter engine reads `\"` as an escaped quote
# and the set quietly loses the backslash: the pattern stays well-formed and only
# `r\m` degrades to today's verdict.
#
# All THREE `rm`-matching sites share this rule: the two greps below, which take
# it as an ERE, and the walk gate immediately below, which needs the glob spelling
# of it. Anything that widens one has to widen the others in step, so the greps
# take it from one definition and the gate's comment states the tie explicitly.
rm_word="[Rr][\\\"']*[Mm][\\\"']*"
rm_anchor="(^|[^[:alnum:]_-])${rm_word}[[:space:]]+"

# The destructive flag, shared by the short-circuit probe and the segment
# extraction below so the two cannot drift. They have to agree: the probe decides
# whether to look at the command at all, and the extraction decides which segments
# get judged. When only the probe carried this clause, a flag anywhere in the
# command licensed judging every `rm` segment in it, including segments that were
# not removals at all.
#
# A flag is its own shell WORD, and requiring that is what separates `-rf` from a
# hyphenated path component. `-[a-zA-Z]*[rRfF]` alone matches the `-matcher` inside
# `c-text-matcher-guards`, so a flagless `rm /path/to/c-text-matcher-guards/x`
# read as a destructive `rm -r` on the strength of a directory NAME. That is not a
# hypothetical shape: `-matcher`, `-perf`, `-refactor`, and `-user` are all
# ordinary branch and directory names, and an agent that cannot delete its own
# scratch routes around the guard entirely.
#
# The boundary is a separate piece from the flag because it has to sit INSIDE the
# segment's own `[^;&|]*` run rather than in front of it. The anchor above already
# consumes the whitespace after the command word, so a boundary byte demanded
# ahead of the flag would have nothing left to match in `rm -rf /`.
#
# Quote and backslash bytes count as boundaries alongside whitespace. Bash drops
# them during quote removal, so `rm "-rf" /` is a genuine flag and has to stay
# denied; this is the same three-byte class the command word above matches through,
# and it is a boundary here for the same reason.
rm_flag_boundary="([^;&|]*[\\\"'[:space:]])?"
rm_flag="(-[a-zA-Z]*[rRfF]|--recursive|--force|--no-preserve-root)"

# Neutralize `;`, `&`, and `|` INSIDE quoted spans, rewriting each to a space.
#
# Both the short-circuit grep and the segment extraction below stop a segment at
# the first `;&|` byte, on the assumption that those bytes always terminate a
# command. Inside quotes they do not: they are ordinary characters in an operand.
# `rm -rf ";" $HOME` hands bash the argv [-rf] [;] [$HOME] and deletes home, while
# the unrepaired guard extracts only `rm -rf "`, never tokenizes `$HOME`, and
# allows it. This has to run before the short-circuit, not just before extraction:
# `rm ";" -rf $HOME` puts the quoted separator between `rm` and its flags, so the
# short-circuit misses too and the deny logic below never runs at all.
#
# A space is the right rewrite, not deletion and not a sentinel byte. The guard is
# already quote-blind at the token level (it strips quotes, then word-splits), so
# an extra token boundary inside a quoted string costs nothing, while any other
# filler would glue onto the token and break the anchored arms below: `rm -rf
# "$HOME;"` must still reach the $HOME arm, and with a space it does.
#
# Substituting rather than DELETING is also what lets the gate below skip this walk
# for any command whose raw text holds no `rm`. That skip is provably a no-op only
# because the walk writes each character back in its own position and the only byte
# it ever writes is a space, so it cannot close a gap and manufacture an `rm` the
# raw text did not already contain. A deletion could: a quoted `r;m` would close up
# into `rm`. That particular one is a phantom (bash reads `"r;m"` as a command
# literally named `r;m`, never as `rm`), so the divergence would surface as a false
# deny rather than a bypass, but the gate's justification is an equivalence proof
# and a deletion falsifies it. Do not switch this to a deletion without re-deriving
# that proof, or dropping the gate with it. The proof is asserted directly, on this
# function, by the position-preserving test cases covering it:
# a deletion fails them even though it changes no end-to-end verdict.
#
# This only ever WIDENS what gets inspected, so it can add denials and never
# remove one.
#
# It deliberately does NOT skip an `rm` that is itself inside quotes, which looks
# like the matching fix for this guard's false denies on prose that merely mentions
# a command (`git commit -m "fix: stop rm -rf $HOME from bypassing the guard"` is
# denied today, and that is annoying). Do not "fix" it: the same change allows
# `bash -c "rm -rf /"`, `ssh host "rm -rf /"`, and `eval "rm -rf /"`, which are real
# shapes this guard catches today. A text matcher cannot tell a quoted command from
# a quoted string, and of the two failure directions the false deny is the safe one.
# Work around it by delivering the text via `--body-file` / `-F`, or via a variable.
#
# Escaped quotes inside a quoted span are not tracked. The guard is a heuristic
# matcher; mis-tracking there misplaces a space, which fails safe.
neutralize_quoted_separators() {
  local text=$1 neutralized_text='' quote='' character i length=${#1}
  for ((i = 0; i < length; i++)); do
    character=${text:i:1}
    if [[ -n "$quote" ]]; then
      if [[ "$character" == "$quote" ]]; then
        quote=''
      else
        # sanctioned copy of .claude/hooks/lib/verb-arming-live-view.sh#GAIA_VERB_ARM_COMMAND_SEPARATORS
        case "$character" in ';'|'&'|'|') character=' ' ;; esac
      fi
    else
      case "$character" in '"'|"'") quote=$character ;; esac
    fi
    neutralized_text+=$character
  done
  printf '%s' "$neutralized_text"
}
