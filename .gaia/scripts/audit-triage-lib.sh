# shellcheck shell=bash
#
# The repo-relative path shape and the requirement-quote test the fix verifier
# (audit-fix-verify.sh, which pins this file, through
# audit-fix-verify-check-lib.sh) checks a fixer's disputed result against.
# Sourced, never executed; defines variables and functions and runs nothing at
# source time. Bash 3.2 compatible.

# A path spelled the way git reports a changed file: non-empty, no leading /
# or ./, and no `.`, `..` or empty segment.
_GAIA_REPO_RELATIVE_PATH_JQ='def repo_relative_path: type == "string" and . != "" and (test("^/|//|/$|(^|/)\\.\\.?(/|$)") | not);'

# gaia_requirement_quote_failure <content-file> <line> <quote>: rc 0 when
# <line> is a positive integer naming a line of <content-file> and <quote> is
# an exact substring of that line that, trimmed, holds at least
# _GAIA_REQUIREMENT_QUOTE_MINIMUM_CHARACTERS characters and
# _GAIA_REQUIREMENT_QUOTE_MINIMUM_WORDS whitespace-separated words. Otherwise
# prints what failed on one line and returns 1. A requirement line ends at its
# newline; a final line without one still counts.
# The minimum keeps a fragment that occurs in almost any line ("the", "is
# required") from verifying a dispute: the quote has
# to carry the requirement's own words.
_GAIA_REQUIREMENT_QUOTE_MINIMUM_CHARACTERS=20
_GAIA_REQUIREMENT_QUOTE_MINIMUM_WORDS=3
gaia_requirement_quote_failure() {
  local content_file="$1" line="$2" quote="$3" line_count line_text trimmed_quote
  local -a quote_words=()
  [[ "$line" =~ ^[1-9][0-9]{0,8}$ ]] || { printf 'line %s is not a positive integer\n' "$line"; return 1; }
  trimmed_quote="${quote#"${quote%%[![:space:]]*}"}"
  trimmed_quote="${trimmed_quote%"${trimmed_quote##*[![:space:]]}"}"
  read -r -a quote_words <<<"$trimmed_quote" || true
  if [ "${#trimmed_quote}" -lt "$_GAIA_REQUIREMENT_QUOTE_MINIMUM_CHARACTERS" ] || [ "${#quote_words[@]}" -lt "$_GAIA_REQUIREMENT_QUOTE_MINIMUM_WORDS" ]; then
    printf 'the quote is shorter than the minimum of %s characters and %s words\n' \
      "$_GAIA_REQUIREMENT_QUOTE_MINIMUM_CHARACTERS" "$_GAIA_REQUIREMENT_QUOTE_MINIMUM_WORDS"
    return 1
  fi
  [ -f "$content_file" ] && [ -r "$content_file" ] || { printf 'the file is missing or unreadable\n'; return 1; }
  line_count="$(awk 'END { print NR }' "$content_file")" || { printf 'the file is unreadable\n'; return 1; }
  [ "$line" -le "$line_count" ] || { printf 'line %s is past the end of the file (%s lines)\n' "$line" "$line_count"; return 1; }
  line_text="$(awk -v wanted="$line" 'NR == wanted { print; exit }' "$content_file")" || { printf 'the file is unreadable\n'; return 1; }
  case "$line_text" in
    *"$quote"*) return 0 ;;
  esac
  printf 'the quote is not on line %s\n' "$line"
  return 1
}
