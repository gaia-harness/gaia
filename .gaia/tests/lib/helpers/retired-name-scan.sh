# shellcheck shell=bash
# Repo-wide retired-name scan shared by the suites that check no tracked file
# outside an allowed set still names something GAIA retired. Source it; it
# defines functions only. The sourcing suite sets SCAN_ROOT (the repository to
# scan) and RETIRED_NAMES (the fixed strings to look for), and defines
# is_allowed_path (exit 0 for a tracked path exempt from the check).

# Fail when the scan covers nothing, so a broken discovery cannot pass.
assert_scan_non_empty() {
  local tracked_path
  while IFS= read -r -d '' tracked_path; do
    is_allowed_path "$tracked_path" || return 0
  # gaia-lint-ignore whole-tree-mark-guard: every test that scans the real tracked tree through this listing
  # carries the per-test mark
  done < <(git -C "$SCAN_ROOT" ls-files -z)
  return 1
}

# Print every covered tracked path whose text names a retired name. Returns 2
# when git grep itself fails, since an empty hit list would otherwise pass.
offending_paths() {
  local retired_name hit_path grep_status=0
  local hit_list="$BATS_TEST_TMPDIR/retired-name-hits"
  local -a pattern_arguments=()
  for retired_name in "${RETIRED_NAMES[@]}"; do
    pattern_arguments+=(-e "$retired_name")
  done
  # gaia-lint-ignore whole-tree-mark-guard: every test that scans the real tracked tree through this search
  # carries the per-test mark
  git -C "$SCAN_ROOT" grep -lzIF "${pattern_arguments[@]}" > "$hit_list" || grep_status=$?
  [ "$grep_status" -le 1 ] || return 2
  while IFS= read -r -d '' hit_path; do
    is_allowed_path "$hit_path" || printf '%s\n' "$hit_path"
  done < "$hit_list"
}

# The whole check over SCAN_ROOT: a non-empty scan and no offender.
run_check() {
  assert_scan_non_empty || return 2
  local offenders
  offenders="$(offending_paths)" || return 2
  if [ -n "$offenders" ]; then
    printf '%s\n' "$offenders"
    return 1
  fi
  return 0
}
