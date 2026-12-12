#!/usr/bin/env bash
# audit-scope.sh: the shell reader of the audit's one path-class definition,
# .gaia/audit/path-classes.json. Sourced, never executed; does no work at source
# time. audit_scope_init reads and compiles a definition once per copy a run
# classifies by; the predicates below then classify a path list in process,
# never a process per path.
#
# Each changed path gets one label, or none:
#   (none)    out of audit scope: the path matches `outOfScope` and no
#             `audited`/`maintainerAudited` glob, or it is an armed
#             release-bookkeeping path
#   app       an application path (`app`) no audited glob claims
#   audited   everything else, including any path no class names: an unknown
#             path is reviewed, never skipped
#
# Two `audited` sets are read from their own owners, never copied into the
# definition: each `root` glob of the protected set
# (.gaia/autonomy-protected-paths.json; its `package` globs are not read, so a
# package path keeps the `app` label) and each entry of ENFORCEMENT_PATHS
# (.gaia/scripts/audit-fix-verify-state-lib.sh, parsed as text, never sourced).
# An owner file that is absent adds nothing; one that is present but cannot be
# read fails the init, like an unreadable definition.
#
# A third `audited` set is derived at init, never stored: each tracked
# `wiki/**/*.md` page whose repo-relative path occurs, as a fixed string, in a
# file an `instruction` glob matches. Claude executes such a page as an
# instruction, so it is audited although `wiki/**` is out of scope. In
# working-tree mode, a caller that names a page base adds that base's pages,
# so a named page the branch deleted still counts.
#
# Consumers: the dispatch resolver (resolve-audit-members.sh) prints the label
# set, the merge gate's bypasses read an empty set (out of scope) or exactly
# `app` (a chore(deps) bump), the light router sends any `audited` label to the
# full audit, and the PR review's fix routing names the label. They read one
# definition, so a widening moves them all at once. The merge gate's
# out-of-scope bypass alone reads it, and both owners, from the merge base, so
# a branch that edits its own copy or shortens an owner cannot clear itself;
# where that disagrees with the resolver, the audit record decides.
#
# `maintainerAudited` and `maintainerSpecialist` exist only in GAIA's own
# repository: the release scrub strips them, so an adopter's copy classifies
# without them.
#
# Release-change skip: on a branch that changes .gaia/VERSION, a file GAIA
# ships (manifest class `owned`) is not claimed by an `audited` glob that is
# also in `releaseSkip`, nor by an owner-read glob, once a consumer arms the context with
# audit_scope_release_context after its init; it falls through to the other
# classes. The signal, and why every failure over-reviews:
# audit-scope-release.sh's header. A copy of this file without that sibling
# never arms.
#
# Glob semantics (matched against repo-relative POSIX paths); every other
# character, `?` included, is literal:
#   **/ -> (.*/)?  (any depth, INCLUDING zero segments, spanning /)
#   **  -> .*
#   *   -> [^/]*   (any run within one path segment, never crossing /)
#
# Bash 3.2 compatible (macOS default): no associative arrays, no `mapfile`,
# no `${var^^}`. Never `cd`.

# Located by parameter expansion, not dirname, so sourcing spawns no process.
case "${BASH_SOURCE[0]}" in
  */*) _audit_scope_release_library="${BASH_SOURCE[0]%/*}/audit-scope-release.sh" ;;
  *) _audit_scope_release_library="audit-scope-release.sh" ;;
esac
# shellcheck source=/dev/null
if [ ! -f "$_audit_scope_release_library" ] || ! . "$_audit_scope_release_library" 2>/dev/null; then
  _audit_scope_release_reset() { _AUDIT_SCOPE_RELEASE_ARMED=0; _AUDIT_SCOPE_RELEASE_SKIP_ENABLED=0; }
  audit_scope_release_context() { return 0; }
  _audit_scope_release_bookkeeping_path() { return 1; }
  _audit_scope_release_path_owned() { return 1; }
fi
unset _audit_scope_release_library

# The glob compiler every matcher here shares, so a class glob, a
# lightHardFull glob and a floor glob can never disagree on the dialect.
_AUDIT_SCOPE_GLOB_AWK='
    function glob_to_regex(glob,   g) {
      g = glob
      gsub(/\\/, "\\\\", g)
      gsub(/\./, "\\.", g)
      gsub(/\+/, "\\+", g)
      gsub(/\?/, "\\?", g)
      gsub(/\^/, "\\^", g)
      gsub(/\$/, "\\$", g)
      gsub(/\(/, "\\(", g)
      gsub(/\)/, "\\)", g)
      gsub(/\[/, "\\[", g)
      gsub(/\]/, "\\]", g)
      gsub(/\{/, "\\{", g)
      gsub(/\}/, "\\}", g)
      gsub(/\|/, "\\|", g)
      gsub(/\*\*\//, "@@DIRSTAR@@", g)
      gsub(/\*\*/,   "@@STAR@@", g)
      gsub(/\*/,     "[^/]*", g)
      gsub(/@@STAR@@/,   ".*", g)
      gsub(/@@DIRSTAR@@/, "(.*/)?", g)
      return "^" g "$"
    }
'

# A key outside this list fails the read: a misspelled class would drop its
# globs silently. A `$comment` or `_`-prefixed key is an adopter's note. The
# driver's TypeScript reader keeps a verified copy of this list.
_AUDIT_SCOPE_CLASS_KEYS=(app audited instruction lightHardFull maintainerAudited maintainerSpecialist outOfScope releaseSkip schema specialist)

# The jq program that flattens the definition into `<class>\t<glob>` records.
# A schema other than 1, or a class that is not an array of non-empty strings
# (an empty glob matches every path), fails the read: a definition this reader does not understand is unanswerable, never
# empty. `skip` marks an `audited` glob the release skip may drop.
# shellcheck disable=SC2016 # jq variables, not shell expansions
_AUDIT_SCOPE_CLASSES_JQ='
  if .schema != 1 then error("schema") else . end
  | ([keys_unsorted[] | select(. != "$comment" and (startswith("_") | not))] - ($known | split(" ") | map(select(. != "")))) as $unknown
  | if ($unknown | length) > 0 then error("unknown key " + ($unknown | map(if . == "" then "\"\"" else . end) | join(", "))) else . end
  | . as $root
  | ["outOfScope", "audited", "maintainerAudited", "releaseSkip", "app", "lightHardFull", "instruction"] as $keys
  | ($keys[] | . as $key | ($root[$key] // []) as $value
      | if ($value | type) != "array" or ($value | all(type == "string" and length > 0) | not) then error($key) else . end
      | $value[] | [$key, .]),
    (($root.releaseSkip // []) as $skip | ($root.audited // [])[] | select(. as $glob | $skip | index([$glob])) | ["skip", .])
  | @tsv
'

# _audit_scope_owner_records <protected-file> <enforcement-file>
#
# Prints an `audited` and a `skip` record for each protected `root` glob and
# each ENFORCEMENT_PATHS entry. An absent file adds nothing. Returns 1 when a
# present file does not parse: a protected set whose `root` is not an array of
# non-empty strings, or an ENFORCEMENT_PATHS array that is missing, unclosed, empty, or
# holds a line that is not a comment or one single-quoted path.
# shellcheck disable=SC2016 # jq variables, not shell expansions
_audit_scope_owner_records() {
  if [ -f "$1" ]; then
    jq -r '.root as $root
      | if ($root | type) != "array" or ($root | all(type == "string" and length > 0) | not) then error("root") else . end
      | $root[] | (["audited", .], ["skip", .]) | @tsv' "$1" 2>/dev/null || return 1
  fi
  if [ -f "$2" ]; then
    awk '
      BEGIN { quote = sprintf("%c", 39) }
      /^ENFORCEMENT_PATHS=\(/ { inside = 1; next }
      inside && /^\)/ { closed = 1; exit }
      inside {
        line = $0
        sub(/^[ \t]+/, "", line)
        if (line == "" || substr(line, 1, 1) == "#") next
        rest = substr(line, 2)
        end = index(rest, quote)
        if (substr(line, 1, 1) != quote || end < 2) { bad = 1; exit }
        print "audited\t" substr(rest, 1, end - 1)
        print "skip\t" substr(rest, 1, end - 1)
        count++
      }
      END { if (bad || !closed || count == 0) exit 1 }
    ' "$2" || return 1
  fi
}

# _audit_scope_wiki_records <root> <instruction-globs> [tree-ish] [page-base]
#
# Prints an `audited` record for each wiki page an instruction file names: the
# working tree's tracked files, or the named tree-ish's. One `git grep` for
# every page at once, matching fixed strings because page names hold spaces.
# Any matched text that is not a listed page name is left out. In working-tree
# mode, <page-base>'s pages are candidates too, so a named page the branch
# deleted or renamed away is still audited.
# Prints nothing outside a git repository or with no instruction glob; returns
# 1 when git cannot list the pages or search the instruction files, or the
# match step fails.
_audit_scope_wiki_records() {
  local root="$1" globs="$2" treeish="${3:-}" page_base="${4:-}" pages_file listing glob status=0
  local -a pathspecs=()

  [ -n "$globs" ] || return 0
  git -C "$root" rev-parse --git-dir >/dev/null 2>&1 || return 0

  pages_file="$(mktemp)" || return 1
  if [ -n "$treeish" ]; then
    git -C "$root" ls-tree -r -z --full-tree --name-only "$treeish" -- wiki/ > "$pages_file" || status=1
  else
    git -C "$root" ls-files -z -- ':(top)wiki/' > "$pages_file" || status=1
    if [ -n "$page_base" ]; then
      git -C "$root" ls-tree -r -z --full-tree --name-only "$page_base" -- wiki/ >> "$pages_file" || status=1
    fi
  fi
  # -z leaves every name unquoted, non-ASCII included; a name holding a newline
  # splits here, which can only widen the answer.
  if [ "$status" -ne 0 ] || ! listing="$(tr '\0' '\n' < "$pages_file")"; then
    rm -f "$pages_file"
    return 1
  fi
  printf '%s\n' "$listing" | awk '/^wiki\/.*\.md$/' > "$pages_file"
  if [ ! -s "$pages_file" ]; then
    rm -f "$pages_file"
    return 0
  fi

  while IFS= read -r glob; do
    [ -n "$glob" ] && pathspecs+=(":(top,glob)${glob}")
  done <<EOF
$globs
EOF
  [ "${#pathspecs[@]}" -gt 0 ] || { rm -f "$pages_file"; return 0; }

  # Exit 1 is "no match"; anything above it is a search that did not run.
  # The -c pair overrides a user's grep.lineNumber or grep.column, which would
  # prefix every match with a number that no page name equals.
  local matches records
  local -a grep_command=(git -c grep.lineNumber=false -c grep.column=false -C "$root" grep --no-color -ohF -f "$pages_file")
  if [ -n "$treeish" ]; then
    matches="$("${grep_command[@]}" "$treeish" -- ${pathspecs[@]+"${pathspecs[@]}"})" || status=$?
  else
    matches="$("${grep_command[@]}" -- ${pathspecs[@]+"${pathspecs[@]}"})" || status=$?
  fi
  if [ "$status" -gt 1 ] \
    || ! records="$(printf '%s\n' "$matches" | awk 'NR == FNR { page[$0] = 1; next } ($0 in page) && !seen[$0]++ { print "audited\t" $0 }' "$pages_file" -)"; then
    rm -f "$pages_file"
    return 1
  fi
  rm -f "$pages_file"
  [ -z "$records" ] || printf '%s\n' "$records"
}

# --- audit_scope_init <root> [classes-file] [protected-file] [enforcement-file] [wiki-tree-ish] [page-base]
#
# Reads <root>/.gaia/audit/path-classes.json (or the named file) and compiles
# every class, plus the owner-read `audited` globs from
# <root>/.gaia/autonomy-protected-paths.json and
# <root>/.gaia/scripts/audit-fix-verify-state-lib.sh (or the named files; a
# caller classifying by another copy of the definition names that copy's
# owners too), and the wiki pages instruction files name, read from the working
# tree or from <wiki-tree-ish> (the merge base, for a caller classifying by the
# merge base's copies). <page-base> adds its wiki pages to the working tree's
# candidates (the diff base, for a caller that classifies a branch's changes in
# its working tree). Safe to call more than once: each call resets. Returns 1, with
# one stderr line, when the definition is absent, a file does not parse or
# holds a key that is not a class, jq is missing, or git cannot list the wiki
# pages or search the instruction files: there is no fallback definition, and a caller
# reads that as "cannot answer", never as "nothing is in scope".

audit_scope_init() {
  local root="$1" classes_file="${2:-}" records class regex owner_records wiki_records
  local protected_file="${3:-${root}/.gaia/autonomy-protected-paths.json}"
  local enforcement_file="${4:-${root}/.gaia/scripts/audit-fix-verify-state-lib.sh}"

  [ -n "$classes_file" ] || classes_file="${root}/.gaia/audit/path-classes.json"

  _AUDIT_SCOPE_OUT_COUNT=0
  _AUDIT_SCOPE_OUT_REGEX=()
  _AUDIT_SCOPE_AUDITED_COUNT=0
  _AUDIT_SCOPE_AUDITED_REGEX=()
  _AUDIT_SCOPE_AUDITED_SKIPPABLE=()
  _AUDIT_SCOPE_APP_COUNT=0
  _AUDIT_SCOPE_APP_REGEX=()
  _AUDIT_SCOPE_LIGHT_HARD_FULL=""
  _AUDIT_SCOPE_READY=0

  # A valid file may name no glob at all (every path audited), so success is
  # jq's exit status, never a non-empty answer.
  # The keys are joined with an explicit space, the separator the jq program
  # splits on: "${array[*]}" joins on the caller's IFS. jq's stderr never joins
  # the records; on failure a second run reads it for the message.
  local readable=0 unknown_keys="" known_keys
  records=""
  known_keys="$(printf '%s ' ${_AUDIT_SCOPE_CLASS_KEYS[@]+"${_AUDIT_SCOPE_CLASS_KEYS[@]}"})"
  if [ -f "$classes_file" ] && command -v jq >/dev/null 2>&1; then
    records="$(jq -r --arg known "$known_keys" "$_AUDIT_SCOPE_CLASSES_JQ" "$classes_file" 2>/dev/null)" && readable=1
    [ "$readable" -eq 1 ] || unknown_keys="$(jq -r --arg known "$known_keys" "$_AUDIT_SCOPE_CLASSES_JQ" "$classes_file" 2>&1 >/dev/null | sed -n 's/.*unknown key //p' | head -n 1)"
  fi
  if [ "$readable" -ne 1 ]; then
    _audit_scope_release_reset 0
    if [ -n "$unknown_keys" ]; then
      printf 'audit-scope: the path classes in %s hold a key that is not a class (%s); rename each to a class, or prefix it with _ to keep it as a note\n' "$classes_file" "$unknown_keys" >&2
    else
      printf 'audit-scope: cannot read the path classes in %s; restore it from the copy GAIA ships (jq is required)\n' "$classes_file" >&2
    fi
    return 1
  fi
  if ! owner_records="$(_audit_scope_owner_records "$protected_file" "$enforcement_file")"; then
    _audit_scope_release_reset 0
    printf 'audit-scope: cannot read the protected set in %s or ENFORCEMENT_PATHS in %s; restore them from the copy GAIA ships\n' "$protected_file" "$enforcement_file" >&2
    return 1
  fi
  [ -z "$owner_records" ] || records="${records}"$'\n'"${owner_records}"

  local skip_globs="" any_skippable=0 instruction_globs=""
  while IFS="$(printf '\t')" read -r class regex; do
    case "$class" in
      skip) skip_globs="${skip_globs}${regex}"$'\n' ;;
      lightHardFull) _AUDIT_SCOPE_LIGHT_HARD_FULL="${_AUDIT_SCOPE_LIGHT_HARD_FULL}${regex}"$'\n' ;;
      instruction) instruction_globs="${instruction_globs}${regex}"$'\n' ;;
    esac
  done <<EOF
$records
EOF

  if ! wiki_records="$(_audit_scope_wiki_records "$root" "$instruction_globs" "${5:-}" "${6:-}")"; then
    _audit_scope_release_reset 0
    printf 'audit-scope: cannot list the wiki pages or search the instruction files in %s\n' "$root" >&2
    return 1
  fi
  [ -z "$wiki_records" ] || records="${records}"$'\n'"${wiki_records}"

  # One awk run compiles every glob; the skip set was read from the raw glob
  # above because skippability is decided on the glob's own spelling.
  local compiled glob
  compiled="$(printf '%s\n' "$records" | awk -F'\t' "$_AUDIT_SCOPE_GLOB_AWK"'
    $1 == "outOfScope" || $1 == "audited" || $1 == "maintainerAudited" || $1 == "app" {
      print $1 "\t" $2 "\t" glob_to_regex($2)
    }')" || compiled=""

  while IFS="$(printf '\t')" read -r class glob regex; do
    case "$class" in
      outOfScope)
        _AUDIT_SCOPE_OUT_REGEX[_AUDIT_SCOPE_OUT_COUNT]="$regex"
        _AUDIT_SCOPE_OUT_COUNT=$((_AUDIT_SCOPE_OUT_COUNT + 1))
        ;;
      audited | maintainerAudited)
        _AUDIT_SCOPE_AUDITED_REGEX[_AUDIT_SCOPE_AUDITED_COUNT]="$regex"
        _AUDIT_SCOPE_AUDITED_SKIPPABLE[_AUDIT_SCOPE_AUDITED_COUNT]=0
        if [ "$class" = audited ]; then
          case $'\n'"$skip_globs" in
            *$'\n'"$glob"$'\n'*)
              _AUDIT_SCOPE_AUDITED_SKIPPABLE[_AUDIT_SCOPE_AUDITED_COUNT]=1
              any_skippable=1
              ;;
          esac
        fi
        _AUDIT_SCOPE_AUDITED_COUNT=$((_AUDIT_SCOPE_AUDITED_COUNT + 1))
        ;;
      app)
        _AUDIT_SCOPE_APP_REGEX[_AUDIT_SCOPE_APP_COUNT]="$regex"
        _AUDIT_SCOPE_APP_COUNT=$((_AUDIT_SCOPE_APP_COUNT + 1))
        ;;
    esac
  done <<EOF
$compiled
EOF

  _audit_scope_release_reset "$any_skippable"
  _AUDIT_SCOPE_READY=1
}

# audit_scope_light_hard_full: prints the definition's lightHardFull globs, one
# per line, raw (for audit_glob_matches). Requires audit_scope_init.

audit_scope_light_hard_full() {
  printf '%s' "${_AUDIT_SCOPE_LIGHT_HARD_FULL:-}"
}

# audit_glob_matches <glob> <path>
#
# Exit 0 when <path> matches <glob> in the class glob dialect, 1 when it does
# not, 2 on a missing or empty argument or an awk failure; prints nothing.
# Both values travel through the environment: `awk -v` would process backslash
# escapes in them, and interpolating them into the program text would let a
# path carry code.

audit_glob_matches() {
  [ "$#" -ge 2 ] && [ -n "$1" ] && [ -n "$2" ] || return 2

  local status=0
  AUDIT_GLOB_ARG="$1" AUDIT_PATH_ARG="$2" awk "$_AUDIT_SCOPE_GLOB_AWK"'
    BEGIN {
      if (ENVIRON["AUDIT_PATH_ARG"] ~ glob_to_regex(ENVIRON["AUDIT_GLOB_ARG"])) exit 0
      exit 1
    }
  ' || status=$?
  case "$status" in
    0|1) return "$status" ;;
    *) return 2 ;;
  esac
}

# --- Internal: label one path with no subshell and no stdout ----------------
#
# Sets _AUDIT_SCOPE_LABEL_RESULT (empty when out of scope).

_audit_scope_label_of() {
  local path="$1" i=0 release_owned=0

  _AUDIT_SCOPE_LABEL_RESULT=""
  ! _audit_scope_release_bookkeeping_path "$path" || return 0
  ! _audit_scope_release_path_owned "$path" || release_owned=1

  while [ "$i" -lt "$_AUDIT_SCOPE_AUDITED_COUNT" ]; do
    if [[ "$path" =~ ${_AUDIT_SCOPE_AUDITED_REGEX[$i]} ]] \
      && { [ "$release_owned" = 0 ] || [ "${_AUDIT_SCOPE_AUDITED_SKIPPABLE[$i]}" = 0 ]; }; then
      _AUDIT_SCOPE_LABEL_RESULT=audited
      return 0
    fi
    i=$((i + 1))
  done

  i=0
  while [ "$i" -lt "$_AUDIT_SCOPE_OUT_COUNT" ]; do
    [[ "$path" =~ ${_AUDIT_SCOPE_OUT_REGEX[$i]} ]] && return 0
    i=$((i + 1))
  done

  i=0
  while [ "$i" -lt "$_AUDIT_SCOPE_APP_COUNT" ]; do
    if [[ "$path" =~ ${_AUDIT_SCOPE_APP_REGEX[$i]} ]]; then
      _AUDIT_SCOPE_LABEL_RESULT=app
      return 0
    fi
    i=$((i + 1))
  done

  _AUDIT_SCOPE_LABEL_RESULT=audited
}

# --- audit_label_for_path <path> ---------------------------------------------
#
# Prints the path's label, or nothing when it is out of scope. Requires
# audit_scope_init; never spawns a process.

audit_label_for_path() {
  _audit_scope_label_of "$1"
  [ -n "$_AUDIT_SCOPE_LABEL_RESULT" ] && printf '%s\n' "$_AUDIT_SCOPE_LABEL_RESULT"
  return 0
}

# --- audit_labels_for_paths ---------------------------------------------------
#
# BATCH: reads paths on stdin, prints "<path>\t<label|->" per path on stdout,
# skipping empty lines. No command substitution in the loop, so a long list
# costs no forks.

audit_labels_for_paths() {
  local path

  while IFS= read -r path; do
    [ -n "$path" ] || continue
    _audit_scope_label_of "$path"
    printf '%s\t%s\n' "$path" "${_AUDIT_SCOPE_LABEL_RESULT:--}"
  done

  return 0
}
