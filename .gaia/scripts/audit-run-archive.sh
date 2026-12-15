#!/usr/bin/env bash
# shellcheck shell=bash
#
# audit-run-archive.sh: saves a branch's `gaia audit run` folders before the
# state reaper deletes its run folder. They are the only raw review,
# challenger and fixer outputs, which the audit's reliability floor is built
# from.
#
#   bash .gaia/scripts/audit-run-archive.sh <local-root> <run-entry>
#
# <local-root> is the main checkout's .gaia/local; <run-entry> is a path under
# it in the `runs` registry row, such as runs/feat/audit-floor. The backstop
# reaper can hand over a prefix folder (runs/feat) when no live branch sits
# under it, so every run folder at or below the entry is archived: each folder
# holding an `audit/` folder with a run stamp in it or a pull request review
# record (pr-review.json, which the tier plan reads), under its own <key>, its
# path below runs/.
#
# Each run stamp folder in a run folder's `audit/` goes to
# protected/audit-runs/<key>/<stamp>.tar.gz, and again to
# <stamp>.<time>.<pid>.tar.gz beside it whenever anything in the stamp changed
# after its latest archive began, so a repeated call adds only new or changed
# runs and never replaces an archive. The files beside the stamps go to
# audit-files.<newest stamp>.tar.gz and the review record to
# pr-review-<pull request number>.tar.gz (a record with no number is named by
# its checksum), so a repeated call overwrites them until a newer stamp,
# another pull request number or a changed unnumbered record names a new
# archive, and a later pull request on a reused branch name writes new
# archives beside the earlier ones. Stamp folders are never descended into:
# each holds a copy of the machinery with an `audit` folder of its own, already
# inside the stamp's tarball.
#
# Exit 0 when everything is archived or there is nothing to archive; 1 when
# any write fails or the walk cannot read a folder, so the caller keeps the run
# folder for a later pass; 2 on a usage error.

set -u

local_root="${1-}"
entry="${2-}"
if [ "$#" -ne 2 ] || [ -z "$local_root" ] || [ -z "$entry" ]; then
  printf 'usage: audit-run-archive.sh <local-root> <run-entry>\n' >&2
  exit 2
fi
local_root="${local_root%/}"
entry="${entry%/}"
case "$entry" in
  runs/?*) ;;
  *)
    printf 'audit-run-archive: %s is not under runs/\n' "$entry" >&2
    exit 2
    ;;
esac

source_root="$local_root/$entry"
archive_root="$local_root/protected/audit-runs"
[ -d "$source_root" ] && [ ! -L "$source_root" ] || exit 0

# The archives are kept forever and hold a run's raw prompts and outputs, so
# only their owner may read them.
umask 077

# The partial being written and a stamp archive's start marker, removed on any
# exit so a killed write leaves no stray file in the keep-forever archive
# folder.
partial=""
started=""
trap '[ -z "$partial" ] || rm -f -- "$partial"; [ -z "$started" ] || rm -f -- "$started"' EXIT
trap 'exit 1' HUP INT TERM

# archive_into <destination> <directory> <name>...: writes the tarball beside
# its destination first, so an interrupted write never leaves a partial file
# under the final name. The driver's child settings files (isolation.ts) can
# carry the developer's provider credentials and outlive a killed run, so
# they are never archived.
archive_into() {
  local destination="$1" directory="$2"
  shift 2
  mkdir -p -- "${destination%/*}" || return 1
  partial="$destination.partial.$$"
  if tar -czf "$partial" --exclude=write-settings.json --exclude=read-only-settings.json -C "$directory" -- "$@" 2>/dev/null && mv -f -- "$partial" "$destination"; then
    partial=""
    return 0
  fi
  rm -f -- "$partial"
  partial=""
  return 1
}

shopt -s nullglob dotglob

# A stamp folder's name: the run's ISO start time with `:` written `-`. Any
# other folder in `audit/` belongs to a branch with an `audit` path component,
# walked as its own run folder.
stamp_glob='[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'

# archive_stamp <destination-folder> <audit-folder> <stamp>: archives a stamp
# again when anything in it changed after its latest archive began. The test
# is each entry's inode change time, which a write, a deletion and a restore
# that backdates modification times all set to now. Every archive is written
# under a name only this call uses and a first one is then linked to
# <stamp>.tar.gz, which fails rather than replaces when another call got there
# first, so no archive ever replaces another. Each archive takes the time its
# tar started, so a change made while tar ran reads as newer on the next call.
# rc 1 when the write fails.
archive_stamp() {
  local destination_folder="$1" audit_folder="$2" name="$3" archived latest="" unique
  for archived in "$destination_folder/$name.tar.gz" "$destination_folder/$name".[0-9]*.tar.gz; do
    [ -e "$archived" ] || continue
    if [ -z "$latest" ] || [ "$archived" -nt "$latest" ]; then
      latest="$archived"
    fi
  done
  if [ -n "$latest" ] &&
    [ -z "$(find -P "$audit_folder/$name" -cnewer "$latest" -print -quit 2>/dev/null)" ]; then
    return 0
  fi
  unique="$destination_folder/$name.$(date -u +%Y%m%dT%H%M%SZ).$$.tar.gz"
  mkdir -p -- "$destination_folder" || return 1
  started="$destination_folder/.started.$$"
  : >"$started" || return 1
  if ! { archive_into "$unique" "$audit_folder" "$name" && touch -r "$started" -- "$unique"; }; then
    rm -f -- "$started" "$unique"
    started=""
    return 1
  fi
  rm -f -- "$started"
  started=""
  if [ -z "$latest" ] && ln -- "$unique" "$destination_folder/$name.tar.gz" 2>/dev/null; then
    rm -f -- "$unique"
  fi
  return 0
}

# archive_run_folder <run-folder> <key>: rc 1 when any write fails.
archive_run_folder() {
  local run_folder="$1" key="$2" destination_folder audit_folder review_record pull_request item name newest="" failed=0
  local -a loose=()
  destination_folder="$archive_root/$key"
  audit_folder="$run_folder/audit"
  review_record="$run_folder/pr-review.json"
  if [ -f "$review_record" ]; then
    pull_request="$(jq -r '.pr | numbers' "$review_record" 2>/dev/null)"
    [ -n "$pull_request" ] || pull_request="unnumbered-$(cksum <"$review_record" | cut -d' ' -f1)"
    archive_into "$destination_folder/pr-review-$pull_request.tar.gz" "$run_folder" pr-review.json || failed=1
  fi
  if [ -d "$audit_folder" ] && [ ! -L "$audit_folder" ]; then
    for item in "$audit_folder"/*; do
      name="${item##*/}"
      if [ -d "$item" ] && [ ! -L "$item" ]; then
        # shellcheck disable=SC2254 # stamp_glob is a pattern, matched unquoted on purpose.
        case "$name" in $stamp_glob) ;; *) continue ;; esac
        newest="$name"
        archive_stamp "$destination_folder" "$audit_folder" "$name" || failed=1
      else
        loose+=("$name")
      fi
    done
    # With no stamp, `audit/` may be the run folder of a branch named
    # `<folder>/audit`, so its files are not this folder's to archive.
    if [ -n "$newest" ] && [ "${#loose[@]}" -gt 0 ]; then
      archive_into "$destination_folder/audit-files.$newest.tar.gz" "$audit_folder" ${loose[@]+"${loose[@]}"} || failed=1
    fi
  fi
  return "$failed"
}

# is_run_folder <folder>: holds a review record, or an `audit/` folder with a
# run stamp in it. An `audit/` with no stamp may be the run folder of a branch
# named `<folder>/audit`, which the walk reaches on its own.
is_run_folder() {
  local audit_folder="$1/audit" stamps
  [ -f "$1/pr-review.json" ] && return 0
  [ -d "$audit_folder" ] && [ ! -L "$audit_folder" ] || return 1
  # shellcheck disable=SC2206 # stamp_glob is a pattern, expanded on purpose.
  stamps=("$audit_folder"/$stamp_glob)
  [ "${#stamps[@]}" -gt 0 ]
}

failed=0
# Only stamp folders are pruned, so a branch with an `audit` path component is
# still walked. A find that fails partway prints an empty record, which no path
# can be, so a folder it could not read fails the archive.
while IFS= read -r -d '' folder; do
  if [ -z "$folder" ]; then
    failed=1
  elif is_run_folder "$folder"; then
    archive_run_folder "$folder" "${folder#"$local_root"/runs/}" || failed=1
  fi
done < <(
  find -P "$source_root" -type d -path "*/audit/$stamp_glob" -prune -o -type d -print0 2>/dev/null ||
    printf '\0'
)

exit "$failed"
