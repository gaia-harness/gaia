#!/usr/bin/env bash
# gaia-version.sh: reads and normalizes .gaia/VERSION for the release
# workflow's tag-equality gate. Sourced, never executed; does no work at source
# time.
#
# The normalization is one function rather than one idiom: two copies that
# drift apart give one version file two readings, and neither reports an error.
#
# The absent-file policy belongs to the caller, so a missing, unreadable, or
# blank file all yield the empty string and exit 0.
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
    # result independent of whether the caller set `pipefail`.
    version=$(awk '{ gsub(/\r/, "") } NF { print; exit }' "$file" 2>/dev/null) || version=""
    version="${version#"${version%%[![:space:]]*}"}"
    version="${version%"${version##*[![:space:]]}"}"
  fi

  printf '%s' "$version"
}
