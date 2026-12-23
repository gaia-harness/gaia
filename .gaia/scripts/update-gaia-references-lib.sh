#!/usr/bin/env bash
# The `references` subcommand of update-gaia-report.sh: decides whether a file
# the update removes is still referenced. Sourced by that script, which supplies
# NL, TAB, the parsed flags, die, require_set, manifest_keys and
# kept_design_paths.
#
# Bash 3.2 and BSD tools safe.

# Every file path a mention can name: tracked, or new in the latest release (the
# walk adds those untracked).
known_paths() {
  local tracked from_latest=''
  tracked="$(set -o pipefail; git -C "$TREE" ls-files -z | LC_ALL=C tr '\0' '\n')" || return 1
  if [ -n "$LATEST_DIR" ]; then
    from_latest="$(manifest_keys "$LATEST_DIR")" || return 1
  fi
  printf '%s\n%s\n' "$tracked" "$from_latest"
}

# Where to look for $PATH_ARG by name, one `folder<TAB>end of the path` per line,
# from the known paths on stdin. First the whole tree, for the shortest end no
# other file has: `old-tool.md` for a name used once,
# `naming-conventions/SKILL.md` for a shared one, the whole path when every
# shorter end is shared. Then each shorter end, only in the folder it is relative
# to: a file in `references/` calls its neighbor `publish.md`.
searches() {
  wanted="$PATH_ARG" awk '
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
      if (depth > count) depth = count
      print ".\t" end_of(depth)
      for (size = depth - 1; size >= 1; size--)
        print substr(wanted, 1, length(wanted) - length(end_of(size)) - 1) "\t" end_of(size)
    }
  '
}

# From the known paths on stdin, the longer paths that end in the whole
# $PATH_ARG, one per line, each also as a relative link writes it: `../web/a.md`
# for `apps/web/a.md`. A mention of one of them holds $PATH_ARG too.
longer_paths() {
  wanted="/$PATH_ARG" awk '
    BEGIN { wanted = ENVIRON["wanted"]; size = length(wanted) }
    length($0) > size && substr($0, length($0) - size + 1) == wanted {
      print
      rest = $0
      while (length(rest) > size) {
        print "./" rest
        print "../" rest
        rest = substr(rest, index(rest, "/") + 1)
      }
    }
  '
}

# Prints <file> without the mentions of a longer path. Compares text and builds
# no pattern from the paths, since a monorepo can hold thousands of them. That
# many do not fit in an environment variable either, and the macOS awk cuts a
# line at a NUL byte.
without_longer_paths() {
  wanted="/$PATH_ARG" LC_ALL=C awk '
    BEGIN { wanted = ENVIRON["wanted"] }
    NR == FNR {
      is_longer[$0] = 1
      if (!seen[length($0)]++) size[++sizes] = length($0)
      next
    }
    {
      gsub(/%20/, " ")
      done = ""
      while ((at = index($0, wanted)) > 0) {
        done = done substr($0, 1, at + length(wanted) - 1)
        $0 = substr($0, at + length(wanted))
        for (k = 1; k <= sizes; k++) {
          start = length(done) - size[k]
          if (start >= 0 && (substr(done, start + 1) in is_longer) && substr(done, 1, start) ~ /(^|[^A-Za-z0-9_.-])_*$/) {
            done = substr(done, 1, start)
            break
          }
        }
      }
      print done $0
    }
  ' <(printf '%s\n' "$LONGER_PATHS") <(LC_ALL=C tr '\0' '\n' <"$1")
}

# True when <file> matches <pattern> outside the mentions of a longer path. When
# awk fails, those mentions count too, and so does a file that cannot be read.
mentions() {
  local file="$1" pattern="$2"
  [ -r "$file" ] || return 0
  if [ -z "$LONGER_PATHS" ]; then
    LC_ALL=C grep -qE -e "$pattern" "$file"
  else
    LC_ALL=C grep -qE -e "$pattern" < <(without_longer_paths "$file" 2>/dev/null || cat "$file")
  fi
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
# the latest release's copy, if any, has no mention that <pattern> matches: the
# old copy is no reason to keep a file.
outdated_copy() {
  local file="$1" pattern="$2"
  [ -n "$BASELINE_DIR" ] || return 1
  cmp -s "$TREE/$file" "$BASELINE_DIR/$file" || return 1
  grep -qxF -e "$file" < <(kept_design_paths) && return 1
  [ -f "$LATEST_DIR/$file" ] || return 0
  ! mentions "$LATEST_DIR/$file" "$pattern"
}

# survives_update <path>: true when the project has <path> after the update,
# which may remove a file only the previous release ships, adds one only the latest
# release ships, and does not bring back one the user deleted.
survives_update() {
  local from_baseline from_latest
  if [ -z "$BASELINE_DIR" ]; then
    [ -f "$TREE/$1" ]
    return
  fi
  from_baseline="$(manifest_keys "$BASELINE_DIR")" || die 1 "cannot list the files of $BASELINE_DIR"
  from_latest="$(manifest_keys "$LATEST_DIR")" || die 1 "cannot list the files of $LATEST_DIR"
  if grep -qxF -e "$1" < <(printf '%s\n' "$from_baseline"); then
    [ -f "$TREE/$1" ] && grep -qxF -e "$1" < <(printf '%s\n' "$from_latest")
  else
    [ -f "$TREE/$1" ] || grep -qxF -e "$1" < <(printf '%s\n' "$from_latest")
  fi
}

# A link's URL writes a space as `%20`.
escape_ere() {
  printf '%s' "$1" | sed -e 's/[][\\.*^$+?(){}|]/\\&/g' -e 's/ /( |%20)/g'
}

# relative_import <folder> <file> <name>: an ERE for a quoted import in <file>,
# which sits in <folder> or below it, that leads to <name> in <folder>.
relative_import() {
  local below="$2" steps='([.]/)+' quote="['\"\`]"
  [ "$1" = . ] || below="${below#"$1"/}"
  if [ "$below" != "${below#*/}" ]; then
    steps='([.]/)*'
    while [ "$below" != "${below#*/}" ]; do
      steps="${steps}[.][.]/([.]/)*"
      below="${below#*/}"
    done
  fi
  printf '%s' "$quote$steps$3$quote"
}

# find_mention <folder> <pattern> <ignored paths> [<module>]: sets MENTION to the
# first file under <folder> that matches and counts as a reference, or to
# nothing. Left out of the search: the project's manifest, which is still the old
# release's here and lists every shipped path; the update's own decision log,
# which names each removal the user put off; and the migration notes, which
# describe past updates and use no file they name. Every search runs in the C
# locale, where a character outside ASCII is no letter: Japanese or Chinese text
# may touch a name with no space. With <module>, an ERE for a name in <folder>,
# a file counts only when it imports that module by a relative path.
find_mention() {
  local folder="$1" pattern="$2" ignored="$3" module="${4:-}" hits status hit
  MENTION=''
  hits="$(set -o pipefail; LC_ALL=C git -C "$TREE" grep -lzE -e "$pattern" -- ":(literal)$folder" \
    ':(exclude).gaia/manifest.json' ':(exclude).gaia/update-decisions.json' ':(exclude).gaia/migrations' 2>/dev/null | LC_ALL=C tr '\0' '\n')"
  status=$?
  [ "$status" -le 1 ] || die 1 "git grep failed in $TREE"
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    [ -z "$module" ] || pattern="$(relative_import "$folder" "$hit" "$module")"
    [ -z "$LONGER_PATHS$module" ] || mentions "$TREE/$hit" "$pattern" || continue
    outdated_copy "$hit" "$pattern" && continue
    MENTION="$hit"
    return 0
  done < <(printf '%s\n' "$hits" | grep -vxF -e "$ignored")
}

# A wikilink names a wiki page, and an import names a module, without the
# extension; a TypeScript module may be imported as `.js` or `.jsx`. An import is
# searched by folder and name, by `~/name` for a file directly in `app/`, and, in
# the file's own folder and those below it, by a quoted relative path. A module of
# the same folder and name elsewhere counts too, and so does a page of the same
# name in another folder, which errs on the side of keeping the file.
find_extensionless_mention() {
  local ignored="$1" stem="${PATH_ARG%.*}" folder=. parent name ends
  local before='(^|[^[:alnum:]_.-])_*'
  # No folder separator and no other `.ext` may follow: `date/format` and
  # `date.css` are other files.
  local after='[_-]*($|[^[:alnum:]_./-]|[.]($|[^[:alnum:]_]))'
  name="$(escape_ere "${stem##*/}")"
  case "$PATH_ARG" in
    wiki/*.md | */wiki/*.md) find_mention . "\[\[([^]|#]*/)?$name(]]|[#|\\])" "$ignored" ;;
    *.ts | *.tsx | *.js | *.jsx | *.mjs)
      case "$PATH_ARG" in
        *.ts | *.tsx) name="$name([.]jsx?)?" ;;
      esac
      if [ "$stem" != "${stem##*/}" ]; then
        folder="${stem%/*}"
        parent="${folder##*/}"
        ends="$(escape_ere "$parent")/$name"
        [ "$parent" != app ] || ends="$ends|~/$name"
        find_mention . "$before($ends)$after" "$ignored"
      fi
      [ -n "$MENTION" ] || find_mention "$folder" "[.]/$name" "$ignored" "$name"
      ;;
  esac
}

# The two directories are optional because the merge replaces the scripts while
# the agent still follows the previous release's instructions, which pass
# neither. Without them, a mention in a file the update removes, or in an old
# copy the update replaces, counts, and a skill the update removes still answers
# to its slash name.
cmd_references() {
  require_set TREE PATH_ARG
  local ignored="$PATH_ARG" known search_list folder name
  # A longer file or folder name around the one searched for is another file. A
  # dot may follow, since a sentence can end there, and underscores may stand on
  # both sides, since Markdown italics do.
  local before='(^|[^[:alnum:]_.-])_*' after='[_-]*($|[^[:alnum:]_-])'
  # In its own folder a short name may follow `./`, `../` or a folder held in a
  # variable or placeholder, but not a folder name: that path is another file.
  local before_relative='(^|[^[:alnum:]_./-]|(^|[^[:alnum:]_.-])/|[.]/|[$%][[:alnum:]_]+/)_*'
  ignored="$ignored$NL$(generated_settings)"
  if [ -n "$BASELINE_DIR$LATEST_DIR" ]; then
    require_set BASELINE_DIR LATEST_DIR
  fi
  known="$(known_paths)" || die 1 "cannot list the files of $TREE"
  search_list="$(printf '%s\n' "$known" | searches)" || die 1 "cannot search the files of $TREE"
  LONGER_PATHS="$(printf '%s\n' "$known" | longer_paths)"
  while IFS="$TAB" read -r folder name; do
    [ "$folder" = . ] || before="$before_relative"
    find_mention "$folder" "$before$(escape_ere "$name")$after" "$ignored"
    [ -z "$MENTION" ] || break
  done <<EOF_SEARCHES
$search_list
EOF_SEARCHES
  [ -n "$MENTION" ] || find_extensionless_mention "$ignored"
  # An agent is dispatched by its bare name or `@agent-<name>`, prose and
  # `skills:` frontmatter name a skill by its bare name, and a command is run as
  # `/name`, unless a skill of that name still answers to it after the update.
  name="${PATH_ARG##*/}"
  name="$(escape_ere "${name%.md}")"
  local bare_before='(^|[^[:alnum:]_.-]|@agent-)_*' bare_after='[_-]*($|[^[:alnum:]_-])'
  case "$PATH_ARG" in
    .claude/agents/*.md | */.claude/agents/*.md)
      [ -n "$MENTION" ] || find_mention . "$bare_before$name$bare_after" "$ignored"
      ;;
    .claude/skills/*/SKILL.md | */.claude/skills/*/SKILL.md)
      folder="${PATH_ARG%/SKILL.md}"
      [ -n "$MENTION" ] || find_mention . "$bare_before$(escape_ere "${folder##*/}")$bare_after" "$ignored"
      ;;
    .claude/commands/*.md | */.claude/commands/*.md)
      folder="${PATH_ARG%/commands/*}/skills/$(basename -- "$PATH_ARG" .md)/SKILL.md"
      [ -n "$MENTION" ] || survives_update "$folder" \
        || find_mention . "(^|[^[:alnum:]_./-])_*/${name}[_-]*($|[^[:alnum:]_/-])" "$ignored"
      ;;
  esac
  # An import, a workflow step or a slash command names these by their folder.
  case "$PATH_ARG" in
    */index.test.* | */index.spec.* | */index.stories.*) ;;
    */index.* | */action.yml | */action.yaml | */SKILL.md)
      folder="${PATH_ARG%/*}"
      # A slash may end the mention; a name after it is another file.
      [ -n "$MENTION" ] || find_mention . "/$(escape_ere "${folder##*/}")[_-]*($|[^[:alnum:]_/-]|/[._-]*($|[^[:alnum:]_./-]))" "$ignored"
      ;;
  esac
  if [ -n "$MENTION" ]; then
    printf 'REFERENCED %s\n' "$MENTION"
  else
    printf 'UNREFERENCED\n'
  fi
}
