#!/usr/bin/env bash
# gaia-version.sh: the one .gaia/VERSION read-and-normalize point for the gates
# that compare its literal. Sourced, never executed; does no work at source
# time. The GAIA-Audit version equality is the demanding consumer and the reason
# the normalization has to be a function rather than an idiom; the release
# workflow's tag-equality gate calls it as well, because "what version does this
# file declare" has one answer regardless of what the caller compares it to.
#
# The normalization is one function rather than one idiom: two copies that
# drift apart give one version file two readings, and neither reports an error.
#
# The absent-file policy belongs to the CALLER, deliberately. The call sites
# disagree on what a missing file means -- some treat it as empty and let a
# later guard decide, one declines outright, one falls back to a ref -- and
# answering for them here would flatten three live policies into one. So a
# missing, unreadable, or blank file all yield the empty string and exit 0.
#
# Bash 3.2 compatible (macOS default). Never `cd`.

# gaia_read_version <version-file> -> the normalized version literal on stdout,
# with no trailing newline, or the empty string when the file is absent,
# unreadable, or holds no non-blank line. Always exits 0.
gaia_read_version() {
  local file="${1:-}"
  local version=""

  if [ -n "$file" ] && [ -f "$file" ]; then
    # Strip CR, take the first non-blank line, trim surrounding whitespace.
    #
    # The gsub runs in its own pattern-less block so it fires BEFORE the NF
    # test, which is what makes this one process equivalent to piping `tr -d
    # '\r'` into `awk 'NF{print; exit}'`. Testing NF first instead would change
    # the answer on a line holding only a CR: awk's default field separator is
    # blank and newline, and CR is neither, so such a line has NF of 1, gets
    # selected, and prints empty, turning a readable version file into a
    # missing one. Doing it in one process rather than a pipe also keeps the
    # result independent of whether the caller set `pipefail`, which the call
    # sites disagree on.
    version=$(awk '{ gsub(/\r/, "") } NF { print; exit }' "$file" 2>/dev/null) || version=""
    version="${version#"${version%%[![:space:]]*}"}"
    version="${version%"${version##*[![:space:]]}"}"
  fi

  printf '%s' "$version"
}
