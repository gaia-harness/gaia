#!/usr/bin/env bash
# audit-branch-patch-records.sh: computes the branch-own identity record of each
# path in one patch, and the paths whose record differs between two sets.
# audit-branch-patch.sh, whose header defines the identity, sources it from its
# own directory; it is never used on its own and does no work at source time.
# Every git call goes through that file's _audit_branch_patch_git. Bash 3.2
# compatible (macOS default), BWK-awk safe. Never `cd`.

# _audit_branch_patch_sha256_command: the sha256 tool on PATH, or non-zero.
_audit_branch_patch_sha256_command() {
  if command -v sha256sum >/dev/null 2>&1; then
    printf 'sha256sum\n'
  elif command -v shasum >/dev/null 2>&1; then
    printf 'shasum\n'
  else
    return 1
  fi
}

# _audit_branch_patch_header_half <path>: sets _audit_branch_patch_header to
# the text after `diff --git ` that git prints for <path>, using git's C-style
# quoting under core.quotepath=false: bytes at or above 0x80 stay verbatim;
# control bytes, DEL, `"` and `\` are escaped. A variable rather than stdout,
# so the per-path call forks nothing.
_audit_branch_patch_header_half() {
  local path="$1" quoted="" character code index=0 length=${#1}
  case "$path" in
    *[[:cntrl:]]* | *\"* | *\\*) ;;
    *)
      _audit_branch_patch_header="a/$path b/$path"
      return 0
      ;;
  esac
  while [ "$index" -lt "$length" ]; do
    character="${path:$index:1}"
    case "$character" in
      '"') quoted="$quoted\\\"" ;;
      \\) quoted="$quoted\\\\" ;;
      $'\a') quoted="$quoted\\a" ;;
      $'\b') quoted="$quoted\\b" ;;
      $'\t') quoted="$quoted\\t" ;;
      $'\n') quoted="$quoted\\n" ;;
      $'\v') quoted="$quoted\\v" ;;
      $'\f') quoted="$quoted\\f" ;;
      $'\r') quoted="$quoted\\r" ;;
      [[:cntrl:]])
        printf -v code '%03o' "'$character"
        quoted="$quoted\\$code"
        ;;
      *) quoted="$quoted$character" ;;
    esac
    index=$((index + 1))
  done
  _audit_branch_patch_header="\"a/$quoted\" \"b/$quoted\""
}

# _audit_branch_patch_records <root> <merge-base> <target-tree-ish> <work
# directory> <output file>: writes the sorted NUL-terminated
# `<identity>\t<path>` records. Callers run it inside their own subshell with
# LC_ALL=C and pipefail set.
_audit_branch_patch_records() {
  local root="$1" merge_base="$2" target="$3" work="$4" output="$5"
  local raw="$work/raw" metadata="$work/metadata" patch="$work/patch" frames="$work/frames"
  local hashes="$work/hashes" unsorted="$work/unsorted" sha256_command
  local meta path old_mode new_mode old_blob new_blob status kind record_count=0
  local hex frame_file index
  local -a record_path record_hash

  sha256_command="$(_audit_branch_patch_sha256_command)" || return 1
  rm -rf "$frames" && mkdir "$frames" || return 1

  _audit_branch_patch_git "$root" diff-tree -r --raw -z --no-abbrev --no-renames \
    --ignore-submodules=none --no-ext-diff --no-textconv \
    "$merge_base" "$target" >"$raw" 2>/dev/null || return 1

  : >"$metadata" || return 1
  while IFS= read -r -d '' meta && IFS= read -r -d '' path; do
    meta="${meta#:}"
    old_mode="${meta%% *}"; meta="${meta#* }"
    new_mode="${meta%% *}"; meta="${meta#* }"
    old_blob="${meta%% *}"; meta="${meta#* }"
    new_blob="${meta%% *}"; status="${meta#* }"
    case "$status" in M | A | D | T) ;; *) return 1 ;; esac
    kind=text
    case "$old_mode:$new_mode:$status" in
      120000:* | 160000:* | *:120000:* | *:160000:* | *:T) kind=blob ;;
    esac
    record_count=$((record_count + 1))
    record_path[record_count]="$path"
    _audit_branch_patch_header_half "$path"
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$kind" "$old_mode" "$new_mode" "$old_blob" \
      "$new_blob" "$status" "$_audit_branch_patch_header" >>"$metadata" || return 1
  done <"$raw"

  : >"$output" || return 1
  [ "$record_count" -gt 0 ] || return 0

  # shellcheck disable=SC2046 # one flag per line, none with whitespace
  _audit_branch_patch_git "$root" diff-tree -r -p $(_audit_branch_patch_diff_flags) \
    "$merge_base" "$target" >"$patch" 2>/dev/null || return 1

  # The patch's sections arrive in the raw listing's order, one per record and
  # two for a typechange; each section's header must equal the record's
  # expected header, so a misaligned or unparseable patch fails closed rather
  # than framing one path's hunks under another's name. Every frame file is
  # closed before the next opens, so the descriptor count stays fixed.
  awk -v metadata_file="$metadata" -v frames="$frames" '
    BEGIN { FS = "\t"; record_count = 0; current = 0; in_hunk = 0; failed = 0 }
    FILENAME == metadata_file {
      record_count++
      kind[record_count] = $1; old_mode[record_count] = $2; new_mode[record_count] = $3
      old_blob[record_count] = $4; new_blob[record_count] = $5; status[record_count] = $6
      header[record_count] = $7
      next
    }
    function finish_record() {
      if (current == 0) return
      if (kind[current] != "text" || binary) print "blob " old_blob[current] " " new_blob[current] > frame_file   # frame: blobs
      close(frame_file)
    }
    substr($0, 1, 11) == "diff --git " {
      section_header = substr($0, 12)
      in_hunk = 0
      if (current > 0 && section_header == header[current] && status[current] == "T") next
      finish_record()
      current++
      if (current > record_count || section_header != header[current]) { failed = 1; exit }
      frame_file = frames "/" sprintf("%09d", current)
      binary = 0
      print "path " header[current] > frame_file   # frame: path
      print "mode " old_mode[current] " " new_mode[current] > frame_file   # frame: modes
      next
    }
    current == 0 { failed = 1; exit }
    in_hunk == 0 && substr($0, 1, 13) == "Binary files " { binary = 1; next }
    substr($0, 1, 3) == "@@ " { in_hunk = 1; if (kind[current] == "text") print "@@" > frame_file; next }   # frame: hunks
    in_hunk == 1 { if (kind[current] == "text") print $0 > frame_file; next }   # frame: hunks
    { next }
    END {
      if (failed) exit 1
      finish_record()
      if (current != record_count) exit 1
    }
  ' "$metadata" "$patch" || return 1

  # One sha256 process for the whole batch (find splits only past ARG_MAX).
  if [ "$sha256_command" = shasum ]; then
    find "$frames" -type f -exec shasum -a 256 {} + >"$hashes" 2>/dev/null || return 1
  else
    find "$frames" -type f -exec sha256sum {} + >"$hashes" 2>/dev/null || return 1
  fi

  while IFS= read -r hex; do
    frame_file="${hex##*/}"
    hex="${hex%% *}"
    case "$frame_file" in *[!0-9]* | "") return 1 ;; esac
    index=$((10#$frame_file))
    [ "$index" -ge 1 ] && [ "$index" -le "$record_count" ] || return 1
    case "$hex" in *[!0-9a-f]* | "") return 1 ;; esac
    [ "${#hex}" -eq 64 ] || return 1
    [ -z "${record_hash[index]:-}" ] || return 1
    record_hash[index]="$hex"
  done <"$hashes"

  : >"$unsorted" || return 1
  index=1
  while [ "$index" -le "$record_count" ]; do
    [ -n "${record_hash[index]:-}" ] || return 1
    printf '%s\t%s\0' "${record_hash[index]}" "${record_path[index]}" >>"$unsorted" || return 1
    index=$((index + 1))
  done
  sort -z -t $'\t' -k2 "$unsorted" >"$output" || return 1
}

# _audit_branch_patch_changed_between <first records> <second records>
# <output>: NUL-terminated, sorted, unique paths whose record differs between
# the two record files or that appear in only one. A record present in both
# files sorts next to its twin; every unpaired record names a changed path.
_audit_branch_patch_changed_between() {
  local first="$1" second="$2" output="$3" record previous="" have_previous=0 unpaired="$3.unpaired"
  : >"$unpaired" || return 1
  while IFS= read -r -d '' record; do
    if [ "$have_previous" = 1 ] && [ "$record" = "$previous" ]; then
      have_previous=0
      continue
    fi
    if [ "$have_previous" = 1 ]; then
      printf '%s\0' "${previous:65}" >>"$unpaired" || return 1
    fi
    previous="$record"
    have_previous=1
  done < <(cat "$first" "$second" | sort -z)
  if [ "$have_previous" = 1 ]; then
    printf '%s\0' "${previous:65}" >>"$unpaired" || return 1
  fi
  sort -z -u "$unpaired" >"$output"
}
