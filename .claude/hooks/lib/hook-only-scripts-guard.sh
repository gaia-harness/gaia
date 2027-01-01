#!/usr/bin/env bash
# shellcheck shell=bash
# shellcheck disable=SC2034 # the deny reasons and SCRIPT_KIND are read by the sourcing guard
#
# The hook-only script classes of block-audit-loop-write.sh: the audit accept
# recorder and the local-state reaper scripts, which Claude may not run
# directly, and the effort and rate-limit writers, which only GAIA's hooks and
# usage mod call.
# Holds the matchers that name them, which the walker in
# audit-loop-write-scan.sh calls by name, and the deny reasons of the first two;
# the writers' are their folders', in gate-input-paths-guard.sh and
# rate-limits-guard.sh. Sourced by that guard; it is not a hook
# and carries no registration.
#
# Bash 3.2 compatible.

DENY_QUOTED_SEPARATOR_LIMIT=", except that a quoted |, ;, &, (, ), backtick or newline in an argument reads as a command separator and can get such a command denied; to search a file, use the Read tool, or grep with one -e <pattern> per alternative, none holding those characters."

DENY_RECORDER_MESSAGE="BLOCKED: block-audit-loop-write.sh: audit-loop-grant.sh runs only as a hook. Claude never executes it from Bash or Monitor, because a piped payload would forge an audit accept. Naming the file (git add, git diff, git grep -l, shellcheck, cat, bash -n) is allowed$DENY_QUOTED_SEPARATOR_LIMIT"
DENY_REAPER_MESSAGE="BLOCKED: block-audit-loop-write.sh: the local-state reaper scripts (state-reaper.sh, state-reaper-lib.sh, state-reaper-classes.sh and state-reaper-session-start.sh) are not Claude's to run directly. The reaper prunes <main>/.gaia/local/protected/, which Claude never writes or deletes, so Claude never executes them from Bash or Monitor. Naming the files (git add, git diff, git grep -l, shellcheck, cat, bash -n) and running a bats suite for them is allowed$DENY_QUOTED_SEPARATOR_LIMIT A line inside a heredoc body that begins with a reaper script name reads as running it, unless the heredoc is a cat or tee into a file (quote its delimiter): to write text that names the scripts, use the Write tool, or a one-line printf with a quoted string (newlines as \\n)."

# guarded_script_kind <word>: rc 0 when the word's file name is the recorder
# or a reaper script; sets SCRIPT_KIND to the deny
# class (recorder or reaper). The default matcher of words_run_guarded_script.
# shellcheck disable=SC2329
guarded_script_kind() {
  case "$1" in
    audit-loop-grant.sh | */audit-loop-grant.sh)
      SCRIPT_KIND=recorder
      return 0
      ;;
    state-reaper.sh | */state-reaper.sh | state-reaper-lib.sh | */state-reaper-lib.sh | state-reaper-classes.sh | */state-reaper-classes.sh | state-reaper-session-start.sh | */state-reaper-session-start.sh)
      SCRIPT_KIND=reaper
      return 0
      ;;
  esac
  return 1
}

# effort_writer_source_matcher <word>: rc 0 when `source` or `.` loads the
# effort library or usage.sh, which loads it. A run of usage.sh is a command of
# its own, so it is told apart by `base`, the walker's word for the command.
# Paired by the caller with a whole-word writer name, since loading either to
# read a level is allowed.
# shellcheck disable=SC2329
effort_writer_source_matcher() {
  case "${base-}" in
    source | .) ;;
    *) return 1 ;;
  esac
  case "$1" in
    effort-lib.sh | */effort-lib.sh | usage.sh | */usage.sh) return 0 ;;
  esac
  return 1
}

# names_effort_writer <command>: rc 0 when the command names gaia_effort_write
# or gaia_effort_remove as a whole word.
names_effort_writer() {
  [[ "$1" =~ (^|[^A-Za-z0-9_])(gaia_effort_write|gaia_effort_remove)([^A-Za-z0-9_]|$) ]]
}

# rate_limits_writer_source_matcher <word>: the same reading of `source` and `.`
# for the rate-limit library. Paired by the caller with a whole-word writer
# name, since loading it to read a window is allowed.
# shellcheck disable=SC2329
rate_limits_writer_source_matcher() {
  case "${base-}" in
    source | .) ;;
    *) return 1 ;;
  esac
  case "$1" in
    rate-limits-lib.sh | */rate-limits-lib.sh) return 0 ;;
  esac
  return 1
}

# names_rate_limits_writer <command>: rc 0 when the command names
# gaia_rate_limits_write as a whole word.
names_rate_limits_writer() {
  [[ "$1" =~ (^|[^A-Za-z0-9_])gaia_rate_limits_write([^A-Za-z0-9_]|$) ]]
}
