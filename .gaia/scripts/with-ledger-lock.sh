#!/usr/bin/env bash
# with-ledger-lock.sh: The shared mutex helper for read-modify-write critical
# sections. It serializes over any lock directory it is given: the notebook
# library's catalog lock and the Usage Ledger mutex. Sourced
# (not executed) by the notebook library and the Usage Ledger scripts so the
# locking logic is defined exactly once and cannot drift between copies.
#
# Public function:
#   with_ledger_lock <lock_directory> <command> [args...]
#
# <lock_directory> is an already-existing directory (callers mkdir -p it before
# calling). <command> [args...] runs inside the held mutex; its exit code
# passes through unchanged.
#
# Lock primitive selection, in order:
#   1. GAIA_LEDGER_LOCK_FORCE_FALLBACK=1 → the lock-directory fallback (test knob).
#   2. flock present → flock on <lock_directory>/specs.lock (kernel releases the fd
#      on process death; no stale handling needed).
#   3. else → <lock_directory>/specs.lock.d taken through gaia_exclusive_lock_take
#      (exclusive-lock-lib.sh, whose header says why mkdir alone is not a
#      lock). macOS has no util-linux flock, so this is the load-bearing path
#      there.
# The `specs.lock` name stays: a checkout still running an older copy of this
# file takes the lock by that name, and a renamed lock would give the two
# separate mutexes over one ledger.
#
# Deadlock prevention (fallback path): an EXIT arm removes the lock dir iff this
# process took it, and separate INT and TERM arms exit into it so an
# interrupt still releases the lock AND still terminates; a stale lock dir older
# than GAIA_LEDGER_LOCK_STALE_SECONDS is reclaimed and the mkdir retried once.
#
# Env knobs (all optional, read at call time):
#   GAIA_LEDGER_LOCK_TIMEOUT_SECONDS    acquisition timeout       (default 10)
#   GAIA_LEDGER_LOCK_STALE_SECONDS      stale-lock age threshold  (default 30)
#   GAIA_LEDGER_LOCK_POLL_SECONDS       inter-attempt sleep       (default 0.2)
#   GAIA_LEDGER_LOCK_FORCE_FALLBACK  =1 forces the fallback    (unset)
#
# Diagnostics go to stderr only; the helper writes nothing to stdout itself.
# On acquisition timeout it returns 75 (EX_TEMPFAIL); callers map this onto
# their own write-failure exit code.
#
# This file is sourced, not run: it only defines the function and reads no env
# until the function is called.

if ! declare -f with_ledger_lock >/dev/null 2>&1; then

_with_ledger_lock_library_directory="${BASH_SOURCE[0]%/*}"
[ "$_with_ledger_lock_library_directory" = "${BASH_SOURCE[0]}" ] && _with_ledger_lock_library_directory="."
# shellcheck source=exclusive-lock-lib.sh
. "$_with_ledger_lock_library_directory/exclusive-lock-lib.sh"

with_ledger_lock() {
  local lock_directory="$1"
  shift

  local acquisition_timeout_seconds="${GAIA_LEDGER_LOCK_TIMEOUT_SECONDS:-10}"
  local stale_threshold_seconds="${GAIA_LEDGER_LOCK_STALE_SECONDS:-30}"
  local poll_interval_seconds="${GAIA_LEDGER_LOCK_POLL_SECONDS:-0.2}"
  local force_fallback="${GAIA_LEDGER_LOCK_FORCE_FALLBACK:-}"

  # ---- flock path: kernel-backed, releases the fd on subshell exit ----------
  if [ "$force_fallback" != "1" ] && command -v flock >/dev/null 2>&1; then
    local lock_file="${lock_directory%/}/specs.lock"
    local exit_status=0
    # The subshell holds fd 9 on the lock file; flock blocks (with a timeout)
    # until it owns the lock, then runs the command. The fd, and therefore the
    # lock, releases when the subshell exits, even if the command fails or the
    # process is killed.
    (
      if ! flock -w "$acquisition_timeout_seconds" 9; then
        echo "with-ledger-lock: timed out acquiring $lock_directory lock" >&2
        exit 75
      fi
      "$@"
    ) 9>"$lock_file"
    exit_status=$?
    return "$exit_status"
  fi

  # ---- portable lock-directory fallback ------------------------------------
  local fallback_lock_directory="${lock_directory%/}/specs.lock.d"
  local owned=0
  local saved_exit saved_int saved_term

  # Snapshot any pre-existing traps so we can restore them on return and not
  # clobber a caller's handlers beyond the critical section.
  saved_exit="$(trap -p EXIT)"
  saved_int="$(trap -p INT)"
  saved_term="$(trap -p TERM)"

  _with_ledger_lock_release() {
    if [ "$owned" -eq 1 ]; then
      gaia_exclusive_lock_release "$fallback_lock_directory"
      owned=0
    fi
  }

  _with_ledger_lock_restore_traps() {
    if [ -n "$saved_exit" ]; then eval "$saved_exit"; else trap - EXIT; fi
    if [ -n "$saved_int" ]; then eval "$saved_int"; else trap - INT; fi
    if [ -n "$saved_term" ]; then eval "$saved_term"; else trap - TERM; fi
  }

  # Portable lock-dir age in seconds, or empty if it cannot be determined.
  _with_ledger_lock_age_seconds() {
    local now mtime
    now="$(date +%s)"
    if mtime="$(stat -f %m "$fallback_lock_directory" 2>/dev/null)"; then
      :
    elif mtime="$(stat -c %Y "$fallback_lock_directory" 2>/dev/null)"; then
      :
    else
      return 1
    fi
    echo "$((now - mtime))"
  }

  # One arm per disposition, never one arm shared between EXIT and a signal. A
  # shared handler that only releases and RETURNS leaves bash resuming at the
  # point of interruption, so during the acquisition poll below a Ctrl-C was
  # swallowed for the whole GAIA_LEDGER_LOCK_TIMEOUT_SECONDS window. The signal arms
  # exit instead, which runs the EXIT arm, which owns the release.
  trap '_with_ledger_lock_release' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  local start_epoch_seconds now_epoch_seconds elapsed age
  start_epoch_seconds="$(date +%s)"

  while true; do
    if gaia_exclusive_lock_take "$fallback_lock_directory"; then
      owned=1
      local exit_status=0
      "$@" || exit_status=$?
      _with_ledger_lock_release
      _with_ledger_lock_restore_traps
      return "$exit_status"
    fi

    # Lock held by someone else; reclaim if stale, then retry once.
    if age="$(_with_ledger_lock_age_seconds)" && [ -n "$age" ] \
      && [ "$age" -gt "$stale_threshold_seconds" ]; then
      rm -rf "$fallback_lock_directory" 2>/dev/null || true
      if gaia_exclusive_lock_take "$fallback_lock_directory"; then
        owned=1
        local exit_status=0
        "$@" || exit_status=$?
        _with_ledger_lock_release
        _with_ledger_lock_restore_traps
        return "$exit_status"
      fi
    fi

    now_epoch_seconds="$(date +%s)"
    elapsed=$((now_epoch_seconds - start_epoch_seconds))
    if [ "$elapsed" -ge "$acquisition_timeout_seconds" ]; then
      _with_ledger_lock_restore_traps
      echo "with-ledger-lock: timed out acquiring $lock_directory lock" >&2
      return 75
    fi

    sleep "$poll_interval_seconds"
  done
}

fi
