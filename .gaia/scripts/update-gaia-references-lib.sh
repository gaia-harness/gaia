#!/usr/bin/env bash
# The `references` subcommand of update-gaia-report.sh: decides whether a file
# the update removes is still referenced. Sourced by that script, which supplies
# NL, TAB, the parsed flags, die, require_set, manifest_keys and
# kept_design_paths.
#
# Bash 3.2 and BSD tools safe.

# Where to look for $PATH_ARG by name, one `folder<TAB>end of the path` per line.
# A third `capped` field says another file's path ends in this whole path, so a
# mention with a folder name in front is that file. First the whole tree, for the shortest end no other file has, tracked or new in
# the latest release (the walk adds those untracked): `old-tool.md` for a name
# used once, `naming-conventions/SKILL.md` for a shared one, the whole path when
# every shorter end is shared. Then each shorter end, only in the folder it is
# relative to: a file in `references/` calls its neighbor `publish.md`.
searches() {
  local tracked from_latest=''
  tracked="$(set -o pipefail; git -C "$TREE" ls-files -z | tr '\0' '\n')" || return 1
  if [ -n "$LATEST_DIR" ]; then
    from_latest="$(manifest_keys "$LATEST_DIR")" || return 1
  fi
  printf '%s\n%s\n' "$tracked" "$from_latest" | wanted="$PATH_ARG" awk '
    function end_of(size,   k, text) {
      text = part[count]
      for (k = 1; k < size; k++) text = part[count - k] "/" text
      return text
    }
    BEGIN { wanted = ENVIRON["wanted"]; count = split(wanted, part, "/"); depth = 1 }
    $0 != "" && $0 != wanted {
      other_count = split($0, other, "/")
      shared = 0
      while (shared < count && shared < other_count && part[count - shared] == other[other_count - shared]) shared++
      if (shared + 1 > depth) depth = shared + 1
    }
    END {
      capped = ""
      if (depth > count) { depth = count; capped = "\tcapped" }
      print ".\t" end_of(depth) capped
      for (size = depth - 1; size >= 1; size--)
        print substr(wanted, 1, length(wanted) - length(end_of(size)) - 1) "\t" end_of(size)
    }
  '
}

# The files the update removes: in the baseline manifest and not in the latest.
removed_upstream() {
  local from_baseline from_latest
  from_baseline="$(manifest_keys "$BASELINE_DIR")" || return 1
  from_latest="$(manifest_keys "$LATEST_DIR")" || return 1
  LC_ALL=C comm -23 <(printf '%s\n' "$from_baseline" | LC_ALL=C sort) <(printf '%s\n' "$from_latest" | LC_ALL=C sort)
}

# The settings files GAIA generates for registered packages, from the root
# settings and the package's overlay. Both sources are searched themselves, and
# Step 7e writes the files again after this check. A hand-written settings file
# is not listed. A registry that does not load lists none, so their mentions
# count.
generated_settings() {
  local library name package_path
  library="$(dirname -- "${BASH_SOURCE[0]}")/../../.claude/hooks/lib/gaia-packages.sh"
  [ -f "$library" ] || return 0
  # shellcheck source=../../.claude/hooks/lib/gaia-packages.sh
  . "$library"
  gaia_packages_load "$TREE" || return 0
  while IFS="$TAB" read -r name package_path; do
    if [ "$package_path" != . ] && gaia_package_wants_settings "$name"; then
      printf '%s/.claude/settings.json\n' "$package_path"
    fi
  done < <(gaia_packages_list)
}

# True when the user never edited <file>, the update replaces or removes it, and
# the latest release's copy, if any, has no match for <pattern>: the old copy is
# no reason to keep a file.
outdated_copy() {
  local file="$1" pattern="$2"
  [ -n "$BASELINE_DIR" ] || return 1
  cmp -s "$TREE/$file" "$BASELINE_DIR/$file" || return 1
  grep -qxF -e "$file" < <(kept_design_paths) && return 1
  [ -f "$LATEST_DIR/$file" ] || return 0
  ! LC_ALL=C grep -qE -e "$pattern" "$LATEST_DIR/$file"
}

escape_ere() {
  printf '%s' "$1" | sed 's/[][\\.*^$+?(){}|]/\\&/g'
}

# find_mention <folder> <pattern> <ignored paths>: sets MENTION to the first
# file under <folder> that matches and counts as a reference, or to nothing.
# Left out of the search: the project's manifest, which is still the old
# release's here and lists every shipped path; the update's own decision log,
# which names each removal the user put off; and the migration notes, which
# describe past updates and use no file they name. Both searches run in the C
# locale, where a character outside ASCII is no letter: Japanese or Chinese text
# may touch a name with no space.
find_mention() {
  local folder="$1" pattern="$2" ignored="$3" hits status hit
  MENTION=''
  hits="$(LC_ALL=C git -C "$TREE" -c core.quotePath=false grep -lE -e "$pattern" -- ":(literal)$folder" \
    ':(exclude).gaia/manifest.json' ':(exclude).gaia/update-decisions.json' ':(exclude).gaia/migrations' 2>/dev/null)"
  status=$?
  [ "$status" -le 1 ] || die 1 "git grep failed in $TREE"
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    outdated_copy "$hit" "$pattern" && continue
    MENTION="$hit"
    return 0
  done < <(printf '%s\n' "$hits" | grep -vxF -e "$ignored")
}

# A wikilink names a wiki page, and an import names a module, without the
# extension. An import is searched by folder and name, by `~/name` for a file
# directly in `app/`, and, in the file's own folder and those below it, by a
# quoted relative path. A module of the same folder and name elsewhere counts
# too, which errs on the side of keeping the file.
find_extensionless_mention() {
  local ignored="$1" stem="${PATH_ARG%.*}" folder=. parent name ends
  local before='(^|[^[:alnum:]_.-])_*'
  # No `.ext` may follow: `date.css` is another file.
  local after='[_-]*($|[^[:alnum:]_.-]|[.]($|[^[:alnum:]_]))'
  local quote="['\"\`]"
  name="$(escape_ere "${stem##*/}")"
  case "$PATH_ARG" in
    wiki/*.md | */wiki/*.md) find_mention . "\[\[$name(]]|[#|\\])" "$ignored" ;;
    *.ts | *.tsx | *.js | *.jsx | *.mjs)
      if [ "$stem" != "${stem##*/}" ]; then
        folder="${stem%/*}"
        parent="${folder##*/}"
        ends="$(escape_ere "$parent")/$name"
        [ "$parent" != app ] || ends="$ends|~/$name"
        find_mention . "$before($ends)$after" "$ignored"
      fi
      [ -n "$MENTION" ] || find_mention "$folder" "$quote([.][.]?/)+$name$quote" "$ignored"
      ;;
  esac
}

# The two directories are optional because the merge replaces the scripts while
# the agent still follows the previous release's instructions, which pass
# neither. Without them, a mention in a file the update removes, or in an old
# copy the update replaces, counts.
cmd_references() {
  require_set TREE PATH_ARG
  local ignored="$PATH_ARG" removed search_list folder name capped
  # A longer file or folder name around the one searched for is another file. A
  # dot may follow, since a sentence can end there, and underscores may stand on
  # both sides, since Markdown italics do.
  local before='(^|[^[:alnum:]_.-])_*' after='[_-]*($|[^[:alnum:]_-])'
  # A short name in its own folder, and a `capped` whole path anywhere, may follow
  # `./`, `../` or a folder held in a variable or placeholder, but not a folder
  # name: that path is another file.
  local before_relative='(^|[^[:alnum:]_./-]|(^|[^[:alnum:]_.-])/|[.]/|[$%][[:alnum:]_]+/)_*'
  ignored="$ignored$NL$(generated_settings)"
  if [ -n "$BASELINE_DIR$LATEST_DIR" ]; then
    require_set BASELINE_DIR LATEST_DIR
    removed="$(removed_upstream)" || exit 1
    ignored="$ignored$NL$removed"
  fi
  search_list="$(searches)" || die 1 "cannot list the files of $TREE"
  while IFS="$TAB" read -r folder name capped; do
    [ "$folder" = . ] && [ -z "$capped" ] || before="$before_relative"
    find_mention "$folder" "$before$(escape_ere "$name")$after" "$ignored"
    [ -z "$MENTION" ] || break
  done <<EOF_SEARCHES
$search_list
EOF_SEARCHES
  [ -n "$MENTION" ] || find_extensionless_mention "$ignored"
  # An import, a workflow step or a slash command names these by their folder.
  case "$PATH_ARG" in
    */index.test.* | */index.spec.* | */index.stories.*) ;;
    */index.* | */action.yml | */action.yaml | */SKILL.md)
      folder="${PATH_ARG%/*}"
      # A slash may end the mention; a name after it is another file.
      [ -n "$MENTION" ] || find_mention . "/$(escape_ere "${folder##*/}")[_-]*($|[^[:alnum:]_/-]|/($|[^[:alnum:]_./-]))" "$ignored"
      ;;
  esac
  if [ -n "$MENTION" ]; then
    printf 'REFERENCED %s\n' "$MENTION"
  else
    printf 'UNREFERENCED\n'
  fi
}
