#!/usr/bin/env bash
# audit-light-route.sh: the audit driver's route question. Decides whether a
# branch's whole own delta is small and quick-shaped enough for the light
# route (`light`) or needs the specialist audit (`full`), from the path classes
# (.gaia/audit/path-classes.json) and git state alone.
#
#   audit-light-route.sh --root <abs-checkout-root> --first-dispatch [--base <sha>]
#
# The audit driver (`gaia audit run`) runs it and reads the line below. The delta is
# measured from the merge base: --base <sha> names the base the audit reviews
# from, and without it the shared local base reference is resolved. A sha that
# is not an ancestor of HEAD routes full anchor-unresolved. Only an `app`
# labeled delta can route light, since those are the paths the quick
# classifier judges. Nothing is persisted.
#
# stdout is exactly one line, `<route>\t<reason>`, and the exit is 0 whenever a
# line was printed. Exit 2 is a usage error. Every consumer reads any non-zero
# exit, and any line whose first field is not `light`, as Full.
#
# Reasons, in decision order (the first rule that fires wins):
#   degraded             a dependency or a library is unavailable
#   dirty-tree           tracked changes in the checkout
#   anchor-unresolved    the base, the merge base or the branch's changed paths
#                        could not be established
#   unclassifiable-path  raw and numstat rows disagree, a path holds a newline,
#                        the classifiers misalign, or the branch's change cannot
#                        be replayed onto HEAD's merge base (all before
#                        special-file); the glob matcher or a classifier stage
#                        errors (after it)
#   git-too-old          that replay failed because this git lacks merge-tree's
#                        --merge-base (.gaia/toolchain-floors.tsv holds the floor)
#   special-file         binary, mode change, symlink or submodule row
#   machinery            a gate-machinery path changed
#   audited-path         a path labeled `audited` changed
#   hard-full            a floor glob or a `lightHardFull` glob, less the
#                        own-story carve-out
#   no-delta             no selected path changed
#   quick-*              the classifier's path stage, then (after over-cap) its
#                        line stage; the header of audit-quick-classify-lib.sh
#                        owns these reasons
#   over-cap             added plus deleted lines over QUICK_LINE_CAP
#   quick-eligible       every rule above passed: the only `light` line
#
# Every reason is computed over the branch's own change since the merge base:
# a catch-up merge of the base moves HEAD without changing that change, so
# content the base brought in neither forces Full nor counts toward the cap.
#
# Fail direction: everything this script cannot establish routes Full. A wrong
# `light` skips the specialist audit, so there is no flag and no environment
# variable that can force or prefer Light.
#
# Bash 3.2 compatible, BWK awk safe. `cd` only inside a command substitution
# that resolves a physical path.
set -uo pipefail

TAB="$(printf '\t')"
# The quick cap: a light route clears a branch no specialist read, so it stays
# small enough for the light review to read whole.
QUICK_LINE_CAP=40
# Globs the own-story carve-out waives, by exact string. An adopter-added
# lightHardFull glob is never in this list, so it still fires.
QUICK_STORY_EXEMPT_GLOBS='**/tests/**
**/*.stories.*
apps/web/app/**/tests/**
apps/web/app/**/*.stories.tsx'

_light_route_usage() {
  printf 'usage: audit-light-route.sh --root <abs-checkout-root> --first-dispatch [--base <sha>]\n' >&2
}

# The libraries load from this file's own location, never cwd and never
# --root, so the rules that route a checkout are the ones shipped beside this
# script.
_light_route_load_libraries() {
  local library_directory library
  library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.claude/hooks/lib" 2>/dev/null && pwd)" || return 1
  for library in audit-scope.sh audit-scope-wiki.sh audit-scope-owners.sh audit-machinery.sh audit-branch-patch.sh audit-branch-patch-records.sh audit-base-provenance.sh \
    audit-light-route-lib.sh audit-quick-classify-lib.sh; do
    [ -f "$library_directory/$library" ] || return 1
    # shellcheck source=/dev/null
    . "$library_directory/$library" 2>/dev/null
  done
  for library in audit_scope_init audit_labels_for_paths audit_scope_light_hard_full \
    audit_glob_matches audit_machinery_flags audit_scope_release_context \
    audit_branch_patch_changed_paths audit_branch_patch_rebased_anchor_tree \
    audit_local_base_reference light_route_main_reference \
    light_route_read_delta light_route_replay_failure_reason light_route_hard_full_rule \
    light_route_hard_full_rule_except \
    quick_load_registry quick_classify_paths quick_classify_lines quick_story_component quick_path_class; do
    command -v "$library" >/dev/null 2>&1 || return 1
  done
}

_light_route_finish() {
  printf '%s\t%s\n' "$1" "$2"
  exit 0
}

_light_route_degraded() {
  _light_route_finish full degraded
}

# _light_route_story_carve_out <path>: 0 when <path> is a component's own story in the selected
# set; the classifier library answers the pairing and the class, so the router holds no list.
_light_route_story_carve_out() {
  local component candidate
  component="$(quick_story_component "$1" 2>/dev/null)" || return 1
  [ -n "$component" ] || return 1
  [ "$(quick_path_class "$component" 2>/dev/null)" = "component" ] || return 1
  for candidate in ${selected_path[@]+"${selected_path[@]}"}; do
    [ "$candidate" = "$component" ] && return 0
  done
  return 1
}

# _light_route_quick_stage <stage> <paths-file>: run one classifier stage and
# finish on its answer. A `deep` line finishes full with the classifier's
# reason; anything but `quick` or a well-formed deep line, or a non-zero exit,
# is unclassifiable-path.
_light_route_quick_stage() {
  local stage="$1" paths_file="$2" result stage_status=0 tag reason signal_path signal_line
  result="$("$stage" "$root" "$rebased_tree" "$head_sha" "$paths_file" 2>/dev/null)" || stage_status=$?
  [ "$stage_status" -eq 0 ] || _light_route_finish full unclassifiable-path
  [ "$result" != "quick" ] || return 0
  # Tab is IFS whitespace, so read would collapse an empty field; the four
  # non-empty checks turn a collapsed field into a refusal to classify.
  IFS="$TAB" read -r tag reason signal_path signal_line <<<"$result"
  [ "$tag" = "deep" ] && [ -n "$signal_path" ] && [ -n "$signal_line" ] || _light_route_finish full unclassifiable-path
  case "$reason" in quick-*) ;; *) _light_route_finish full unclassifiable-path ;; esac
  _light_route_finish full "$reason"
}

light_route_main() {
  root=""
  local first_dispatch="false" root_seen=0 base_override=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --root | --base)
        [ "$#" -ge 2 ] && [ -n "$2" ] || { printf 'audit-light-route: %s requires a value\n' "$1" >&2; _light_route_usage; exit 2; }
        case "$1" in
          --root) root="$2"; root_seen=1 ;;
          *) base_override="$2" ;;
        esac
        shift 2
        ;;
      --first-dispatch) first_dispatch="true"; shift ;;
      *) printf 'audit-light-route: unknown argument: %s\n' "$1" >&2; _light_route_usage; exit 2 ;;
    esac
  done
  [ "$root_seen" -eq 1 ] && [ "$first_dispatch" = "true" ] || { _light_route_usage; exit 2; }
  case "$root" in /*) ;; *) printf 'audit-light-route: --root must be absolute\n' >&2; exit 2 ;; esac

  command -v git >/dev/null 2>&1 || _light_route_degraded
  local toplevel root_physical toplevel_physical
  toplevel="$(git -C "$root" rev-parse --show-toplevel 2>/dev/null)" || toplevel=""
  root_physical="$(cd "$root" 2>/dev/null && pwd -P)" || root_physical=""
  toplevel_physical="$(cd "$toplevel" 2>/dev/null && pwd -P)" || toplevel_physical=""
  if [ -z "$toplevel" ] || [ -z "$root_physical" ] || [ "$root_physical" != "$toplevel_physical" ]; then
    printf 'audit-light-route: --root is not a checkout root\n' >&2
    exit 2
  fi

  command -v jq >/dev/null 2>&1 || _light_route_degraded
  command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 || _light_route_degraded
  _light_route_load_libraries || _light_route_degraded

  head_sha="$(git -C "$root" rev-parse --verify --quiet HEAD 2>/dev/null)" || _light_route_degraded
  scratch_directory="$(mktemp -d "${TMPDIR:-/tmp}/audit-light-route.XXXXXX" 2>/dev/null)" || _light_route_degraded
  trap 'rm -rf "$scratch_directory"' EXIT
  rebased_tree=""
  selected_count=0

  if ! git -C "$root" diff --quiet HEAD -- 2>/dev/null || ! git -C "$root" diff --cached --quiet HEAD -- 2>/dev/null; then
    _light_route_finish full dirty-tree
  fi

  local main_reference merge_base
  if [ -n "$base_override" ]; then
    # The audit reviews from this sha, so this is the delta measured.
    main_reference="$base_override"
    git -C "$root" merge-base --is-ancestor "$base_override" HEAD 2>/dev/null || _light_route_finish full anchor-unresolved
    merge_base="$(git -C "$root" rev-parse --verify --quiet "${base_override}^{commit}" 2>/dev/null)" || _light_route_finish full anchor-unresolved
  else
    main_reference="$(light_route_main_reference "$root" 2>/dev/null)" || _light_route_finish full anchor-unresolved
    merge_base="$(git -C "$root" merge-base "$main_reference" HEAD 2>/dev/null)" || _light_route_finish full anchor-unresolved
  fi
  [ -n "$merge_base" ] || _light_route_finish full anchor-unresolved

  # The branch's own change since the merge base, as NUL-delimited paths.
  # Every check below reads this set.
  local changed_file="$scratch_directory/changed"
  audit_branch_patch_changed_paths "$root" "$main_reference" "$merge_base" HEAD >"$changed_file" 2>/dev/null \
    || _light_route_finish full anchor-unresolved
  # A newline byte can only sit inside a path, as the records end in NUL.
  [ "$(tr -cd '\n' <"$changed_file" | wc -c | tr -d ' ')" = "0" ] || _light_route_finish full unclassifiable-path

  # Line counts need the branch's change in HEAD's own line coordinates. A
  # replay that cannot be produced (or a git without the feature) leaves no
  # delta to measure, so it routes Full.
  if [ -s "$changed_file" ]; then
    rebased_tree="$(audit_branch_patch_rebased_anchor_tree "$root" "$main_reference" "$merge_base" HEAD 2>/dev/null)" \
      || rebased_tree=""
    [ -n "$rebased_tree" ] || _light_route_finish full "$(light_route_replay_failure_reason "$root")"
  fi

  light_route_read_delta "$root" "$rebased_tree" "$head_sha" "$scratch_directory" "$changed_file" || _light_route_finish full unclassifiable-path
  local index=0 paths_newline_separated="" labels=() machinery=() classified
  while [ "$index" -lt "$LIGHT_DELTA_COUNT" ]; do
    case "${LIGHT_DELTA_PATH[$index]}" in *$'\n'*) _light_route_finish full unclassifiable-path ;; esac
    paths_newline_separated="${paths_newline_separated}${LIGHT_DELTA_PATH[$index]}"$'\n'
    index=$((index + 1))
  done
  audit_scope_init "$root" "" "" "" "" "$merge_base" 2>/dev/null || _light_route_finish full unclassifiable-path
  audit_scope_release_context "$root" "$main_reference"
  local hard_full_globs
  hard_full_globs="$(audit_scope_light_hard_full)"
  if [ "$LIGHT_DELTA_COUNT" -gt 0 ]; then
    while IFS= read -r classified; do labels[${#labels[@]}]="$classified"; done \
      < <(printf '%s' "$paths_newline_separated" | audit_labels_for_paths)
    while IFS= read -r classified; do machinery[${#machinery[@]}]="$classified"; done \
      < <(printf '%s' "$paths_newline_separated" | audit_machinery_flags)
  fi
  [ "${#labels[@]}" -eq "$LIGHT_DELTA_COUNT" ] && [ "${#machinery[@]}" -eq "$LIGHT_DELTA_COUNT" ] \
    || _light_route_finish full unclassifiable-path

  # The selection: every labeled path and every machinery path, with the
  # special-row test on each selected row (either side of the mode pair).
  local label is_machinery source_mode target_mode selected_is_machinery=() selected_label=() special="false"
  selected_path=()
  selected_added=()
  selected_deleted=()
  index=0
  while [ "$index" -lt "$LIGHT_DELTA_COUNT" ]; do
    [ "${labels[$index]%"$TAB"*}" = "${LIGHT_DELTA_PATH[$index]}" ] \
      && [ "${machinery[$index]%"$TAB"*}" = "${LIGHT_DELTA_PATH[$index]}" ] \
      || _light_route_finish full unclassifiable-path
    label="${labels[$index]##*"$TAB"}"
    is_machinery="${machinery[$index]##*"$TAB"}"
    [ -n "$label" ] || _light_route_finish full unclassifiable-path
    if [ "$is_machinery" = "1" ] || [ "$label" != "-" ]; then
      selected_path[selected_count]="${LIGHT_DELTA_PATH[$index]}"
      selected_added[selected_count]="${LIGHT_DELTA_ADDED[$index]}"
      selected_deleted[selected_count]="${LIGHT_DELTA_DELETED[$index]}"
      selected_is_machinery[selected_count]="$is_machinery"
      selected_label[selected_count]="$label"
      source_mode="${LIGHT_DELTA_SOURCE_MODE[$index]}"
      target_mode="${LIGHT_DELTA_TARGET_MODE[$index]}"
      case "$source_mode $target_mode" in 120000* | 160000* | *120000 | *160000) special="true" ;; esac
      [ "$source_mode" != "000000" ] && [ "$target_mode" != "000000" ] && [ "$source_mode" != "$target_mode" ] && special="true"
      case "${LIGHT_DELTA_ADDED[$index]}${LIGHT_DELTA_DELETED[$index]}" in *[!0-9]* | '') special="true" ;; esac
      selected_count=$((selected_count + 1))
    fi
    index=$((index + 1))
  done
  [ "$special" = "false" ] || _light_route_finish full special-file
  quick_load_registry "$root" || _light_route_finish full unclassifiable-path

  # A machinery or audited-path hit outranks hard-full, so once one is seen the
  # per-glob matching (one awk run per glob) is skipped.
  local status machinery_hit="false" audited_hit="false" hard_full_hit="false" total_lines=0
  index=0
  while [ "$index" -lt "$selected_count" ]; do
    [ "${selected_is_machinery[$index]}" = "1" ] && machinery_hit="true"
    [ "${selected_label[$index]}" = "audited" ] && audited_hit="true"
    if [ "$hard_full_hit" = "false" ] && [ "$machinery_hit" = "false" ] && [ "$audited_hit" = "false" ]; then
      status=0
      if _light_route_story_carve_out "${selected_path[$index]}"; then
        light_route_hard_full_rule_except "${selected_path[$index]}" "$hard_full_globs" "$QUICK_STORY_EXEMPT_GLOBS" >/dev/null || status=$?
      else
        light_route_hard_full_rule "${selected_path[$index]}" "$hard_full_globs" >/dev/null || status=$?
      fi
      case "$status" in
        0) hard_full_hit="true" ;;
        1) ;;
        *) _light_route_finish full unclassifiable-path ;;
      esac
    fi
    total_lines=$((total_lines + ${selected_added[$index]} + ${selected_deleted[$index]}))
    index=$((index + 1))
  done
  [ "$machinery_hit" = "false" ] || _light_route_finish full machinery
  [ "$audited_hit" = "false" ] || _light_route_finish full audited-path
  [ "$hard_full_hit" = "false" ] || _light_route_finish full hard-full
  [ "$selected_count" -gt 0 ] || _light_route_finish full no-delta
  local quick_paths_file="$scratch_directory/quick-paths"
  index=0
  : >"$quick_paths_file"
  while [ "$index" -lt "$selected_count" ]; do
    printf '%s\n' "${selected_path[$index]}" >>"$quick_paths_file"
    index=$((index + 1))
  done
  _light_route_quick_stage quick_classify_paths "$quick_paths_file"
  [ "$total_lines" -le "$QUICK_LINE_CAP" ] || _light_route_finish full over-cap
  _light_route_quick_stage quick_classify_lines "$quick_paths_file"
  _light_route_finish light quick-eligible
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  light_route_main "$@"
fi
