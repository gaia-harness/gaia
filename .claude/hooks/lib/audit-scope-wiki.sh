#!/usr/bin/env bash
# The derived wiki set of the path classifier. Sourced by audit-scope.sh from
# its own directory, never on its own; does no work at source time. A copy of
# audit-scope.sh without this sibling refuses to init: the set it derives is
# audited, so classifying without it would under-review.
#
# Bash 3.2 compatible (macOS default). Never `cd`.

# Wiki pages that are never instructions, though an instruction file names them:
# it names a report under wiki/meta/ as the place to write to, and the index is
# a list of links that changes with every page added. An entry ending in `/` is
# a folder. The audit driver keeps a verified copy of this list.
_AUDIT_SCOPE_WIKI_NEVER_INSTRUCTION=(wiki/meta/ wiki/index.md)

# _audit_scope_wiki_records <root> <instruction-globs> [tree-ish] [page-base]
#
# Prints an `audited` record for each wiki page an instruction file names: the
# working tree's tracked files, or the named tree-ish's. The caller makes every
# such page skippable, as the owner records are. One `git grep` for
# every page at once, matching fixed strings because page names hold spaces.
# Any matched text that is not a listed page name is left out. So is every page
# _AUDIT_SCOPE_WIKI_NEVER_INSTRUCTION names. The candidates are the working
# tree's pages plus the tree-ish's or, in working-tree mode, <page-base>'s, so a
# named page the branch added, deleted or renamed away is still audited.
# Prints nothing outside a git repository or with no instruction glob; returns
# 1 when git cannot list the pages or search the instruction files, or the
# filter or match step fails.
_audit_scope_wiki_records() {
  local root="$1" globs="$2" treeish="${3:-}" page_base="${4:-}" pages_file listing glob status=0
  local -a pathspecs=()

  [ -n "$globs" ] || return 0
  git -C "$root" rev-parse --git-dir >/dev/null 2>&1 || return 0

  pages_file="$(mktemp "${TMPDIR:-/tmp}/audit-scope-wiki.XXXXXX")" || return 1
  local listed_commit="${treeish:-$page_base}"
  git -C "$root" ls-files -z -- ':(top)wiki/' > "$pages_file" || status=1
  if [ -n "$listed_commit" ]; then
    git -C "$root" ls-tree -r -z --full-tree --name-only "$listed_commit" -- wiki/ >> "$pages_file" || status=1
  fi
  # -z leaves every name unquoted, non-ASCII included; a name holding a newline
  # splits here, which can only widen the answer.
  if [ "$status" -ne 0 ] || ! listing="$(tr '\0' '\n' < "$pages_file")"; then
    rm -f "$pages_file"
    return 1
  fi
  if ! printf '%s\n' "$listing" | NEVER="$(printf '%s\n' ${_AUDIT_SCOPE_WIKI_NEVER_INSTRUCTION[@]+"${_AUDIT_SCOPE_WIKI_NEVER_INSTRUCTION[@]}"})" awk '
    BEGIN { count = split(ENVIRON["NEVER"], never, "\n") }
    /^wiki\/.*\.md$/ {
      for (i = 1; i <= count; i++) {
        if (never[i] ~ /\/$/ ? index($0, never[i]) == 1 : $0 == never[i]) next
      }
      print
    }
  ' > "$pages_file"; then
    rm -f "$pages_file"
    return 1
  fi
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
  matches="$(git -c grep.lineNumber=false -c grep.column=false -C "$root" grep --no-color -ohF -f "$pages_file" ${treeish:+"$treeish"} -- ${pathspecs[@]+"${pathspecs[@]}"})" || status=$?
  if [ "$status" -gt 1 ] \
    || ! records="$(printf '%s\n' "$matches" | awk 'NR == FNR { page[$0] = 1; next } ($0 in page) && !seen[$0]++ { print "audited\t" $0 }' "$pages_file" -)"; then
    rm -f "$pages_file"
    return 1
  fi
  rm -f "$pages_file"
  [ -z "$records" ] || printf '%s\n' "$records"
}
