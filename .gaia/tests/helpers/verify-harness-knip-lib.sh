# shellcheck shell=bash
# File-wide: the globals set here are read by verify-harness-lib.sh, the
# constants' readers are there too, and the single-quoted text is shell text
# printed for a person, not expanded.
# shellcheck disable=SC2034,SC2016
#
# The two knip steps of .gaia/tests/verify-harness.sh. Sourced by that runner
# and by nothing else. Defines constants and functions only.
#
# A knip finding the merge base also reports is pre-existing, like any other
# check's. Every doubt keeps it a new failure: a run that broke or reported no
# finding is never compared, and neither is a branch that changes a dependency
# manifest, because the base re-run uses the branch's linked dependencies.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

# CI's two Knip steps, copied verbatim: the CLI's (the `cli-tests` workflow)
# and the web app's (the `tests` workflow). CI runs each only when its own
# `code` path filter matches; each takes seconds, so this runs both on every
# change rather than keep a second copy of either filter.
verify_cli_knip_command='pnpm -C .gaia/cli knip'
verify_web_knip_command='pnpm knip'
# CI runs the web Knip step after its Typecheck step, whose
# `react-router typegen` writes the route type files under apps/web/.react-router.
# Without them knip reports every `./+types/<route>` import as unresolved, so a
# worktree whose typegen is stale or never ran would fail a branch CI passes.
verify_web_typegen_command='pnpm -C apps/web exec react-router typegen'

# verify_knip_items <output-file>: one "<heading>: <row>" line per row knip's
# default reporter prints under a "<Title> (<count>)" heading, sorted. Any
# title counts, so an issue type a knip upgrade adds still reads as a finding.
# Column padding and line numbers are dropped, since both move between the HEAD
# and merge-base runs. Empty means the output holds no knip finding.
verify_knip_items() {
  sed $'s/\033\\[[0-9;]*m//g' "$1" | awk '
    /^[A-Z][^()]* \([0-9]+\)$/ { title = $0; sub(/ \([0-9]+\)$/, "", title); next }
    title == "" || /^[[:space:]]*$/ || /ELIFECYCLE|ERR_PNPM_/ { next }
    {
      gsub(/[[:space:]]+/, " ")
      sub(/^ /, "")
      sub(/ $/, "")
      sub(/:[0-9]+(:[0-9]+)?$/, "")
      print title ": " $0
    }
  ' | LC_ALL=C sort -u
}

# verify_execute_knip <cli-knip|web-knip> <tree> <output-file>: run the step in
# the tree. On a failure that is not a knip finding, verify_knip_failure_reason
# says why; it is empty when knip reported findings. verify_knip_install_hint is
# 0 when a stale install is not the likely cause.
verify_execute_knip() {
  local kind="$1" tree="$2" output_file="$3" knip_command="$verify_cli_knip_command" knip_status
  : >"$output_file"
  verify_knip_failure_reason=""
  verify_knip_install_hint=1
  # pnpm_config_verify_deps_before_run=false: pnpm's pre-run check would
  # otherwise install into this checkout when node_modules looks stale.
  if [ "$kind" = web-knip ]; then
    knip_command="$verify_web_knip_command"
    # shellcheck disable=SC2086
    if ! (cd "$tree" && env pnpm_config_verify_deps_before_run=false $verify_web_typegen_command) >>"$output_file" 2>&1 </dev/null; then
      verify_knip_failure_reason="react-router typegen failed, so knip did not run"
      verify_knip_install_hint=0
      return 1
    fi
  fi
  # shellcheck disable=SC2086
  (cd "$tree" && env pnpm_config_verify_deps_before_run=false $knip_command) >>"$output_file" 2>&1 </dev/null
  knip_status=$?
  # knip exits 1 for findings; anything higher is a run that broke. pnpm exits 1
  # too when it fails before knip starts, which leaves no issue heading.
  if [ "$knip_status" -gt 1 ]; then
    verify_knip_failure_reason="knip did not finish: exit $knip_status"
  elif [ "$knip_status" -eq 1 ] && [ -z "$(verify_knip_items "$output_file")" ]; then
    verify_knip_failure_reason="exit 1 with no knip finding in the output, so pnpm may have failed before knip ran"
  fi
  return "$knip_status"
}

# verify_knip_base_veto <tree> <merge-base>: print why this failure must not be
# compared with the merge base; print nothing when it may be. Reads the HEAD
# run's verify_knip_failure_reason, so call it before any base re-run.
verify_knip_base_veto() {
  if [ -n "$verify_knip_failure_reason" ]; then
    printf '%s' "$verify_knip_failure_reason"
  elif [ -n "$2" ] && verify_dependency_manifests_differ "$1" "$2"; then
    printf 'a dependency manifest differs from the merge base, so a re-run there cannot show main is red'
  fi
}
