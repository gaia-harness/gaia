#!/usr/bin/env bash
# Drift check for the generated per-package Claude settings. A session launched in a member directory
# reads that member's `.claude/settings.json` and never the root file, so a hook or deny the root gains and the generated
# file lacks is a guard that silently does not run there.
#
# Usage: check-settings-drift.sh [--staged] [repo_root]
#
# The checks read the files on disk. `--staged`, which the pre-commit hook
# passes, also fails on a generated file, or a file it is generated from, whose
# staged version differs from the one on disk, or that is untracked, ignored
# ones included: the commit would hold a generated file and a source that do
# not match. A package's descriptor is compared on `stack` and
# `generatedSettings`, the fields generation reads from it.
#
# A member that is not web-stack and has not opted in carries a warning stub
# instead of the generated file. A missing or edited stub prints one warning naming the member and
# leaves the exit status alone; a current stub and a hand-written file are
# silent. A full generated file left there fails check 1 when it has the marker.
#
# Two checks per registered web-stack or opted-in package whose path is not `.`:
#   1. `gaia packages sync-settings --check`: the generated file, and the
#      package's copy of the GAIA mod, equal what the generator would write now
#      (catches an overlay, root or mod edit not synced). It also fails on a copy
#      in any other package, where there must be none.
#   2. A presence assertion with jq, independent of the generator: every root
#      PreToolUse handler appears as the same (command, if) pair, every root permissions.deny and
#      sandbox.filesystem.denyRead entry appears in its re-anchored form, and
#      additionalDirectories reaches the repo root. This is what catches a
#      generator that drops an entry while still agreeing with itself. The
#      handler comparison covers PreToolUse only, where every guard lives.
#
# Exit 0 clean, 1 drift, a missing entry or, with `--staged`, an unstaged
# generated file or source (the file and entry are named),
# 2 when the check cannot run (no jq, no CLI bundle, unreadable registry).
#
# Bash 3.2 compatible; BSD and GNU tools.
set -u

check_staged=0
if [ "${1:-}" = --staged ]; then
  check_staged=1
  shift
fi
script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="${1:-$(cd "$script_directory/../.." && pwd)}"

fail_unrunnable() {
  printf 'check-settings-drift: %s\n' "$1" >&2
  exit 2
}

command -v jq >/dev/null 2>&1 || fail_unrunnable 'jq is not on PATH. Next step: install jq.'
cli="$root/.gaia/cli/gaia"
[ -x "$cli" ] || fail_unrunnable "$cli is missing or not executable. Next step: restore it from git or run /update-gaia."
packages_lib="$root/.claude/hooks/lib/gaia-packages.sh"
[ -f "$packages_lib" ] || fail_unrunnable "$packages_lib is missing. Next step: restore it from git or run /update-gaia."
root_settings="$root/.claude/settings.json"
[ -f "$root_settings" ] || fail_unrunnable "$root_settings is missing. Next step: restore it from git."

# shellcheck source=../../.claude/hooks/lib/gaia-packages.sh
. "$packages_lib"
load_status=0
gaia_packages_load "$root" || load_status=$?
if [ "$load_status" -ne 0 ]; then
  fail_unrunnable "$GAIA_PACKAGES_ERROR"
fi

status=0

generator_status=0
generator_errors_file="$(mktemp "${TMPDIR:-/tmp}/settings-drift.XXXXXX")" || fail_unrunnable 'cannot create a temporary file.'
unstaged_files="$generator_errors_file.unstaged"
trap 'rm -f "$generator_errors_file" "$unstaged_files"' EXIT
generator_stdout="$("$cli" packages sync-settings --check --repo-root "$root" 2>"$generator_errors_file")" || generator_status=$?
generator_output="$(cat "$generator_errors_file")"

# A member without full generated settings carries a warning stub. A missing or
# edited one is a warning only: the exit status stays as the full files decide.
while IFS="$(printf '\t')" read -r stub_kind stub_member stub_file; do
  [ "$stub_kind" = stub-stale ] || continue
  printf 'check-settings-drift: warning: member %s has no current guards stub at %s, so a session launched there runs without GAIA guards. Next step: run ./.gaia/cli/gaia packages sync-settings.\n' "$stub_member" "$stub_file" >&2
done <<STUB_LINES
$generator_stdout
STUB_LINES

if [ "$generator_status" -eq 2 ]; then
  printf '%s\n' "$generator_output" >&2
  fail_unrunnable 'settings generation failed. Next step: fix the error above, then run ./.gaia/cli/gaia packages sync-settings.'
elif [ "$generator_status" -ne 0 ]; then
  printf '%s\n' "$generator_output" >&2
  printf 'check-settings-drift: generated files are out of date. Next step: run ./.gaia/cli/gaia packages sync-settings and stage the result.\n' >&2
  status=1
fi

# The re-anchor rule, restated in jq on purpose: it is the independent oracle
# for the generator's TypeScript copy of it.
# shellcheck disable=SC2016 # a jq program, not shell
reanchor_program='
def spec_anchor($p):
  if test("^(\\*\\*/|//|~/)") then . else $p + sub("^(\\./|/)"; "") end;
def rule_anchor($p):
  if test("^(Edit|MultiEdit|NotebookEdit|Read|Write)\\(.*\\)$")
  then capture("^(?<tool>[A-Za-z]+)\\((?<spec>.*)\\)$")
       | "\(.tool)(\(.spec | spec_anchor($p)))"
  else . end;
'

report_missing() {
  printf 'check-settings-drift: %s is missing %s\n' "$1" "$2" >&2
  status=1
}

# report_unstaged <problem> <pathspec>...: names each file under the paths that
# the commit would not hold as it is on disk. A deleted file counts.
report_unstaged() {
  local problem="$1" file
  shift
  {
    git -C "$root" diff --name-only -z -- "$@" &&
      git -C "$root" ls-files --others --exclude-standard -z -- "$@"
  } >"$unstaged_files" || fail_unrunnable 'git cannot list the unstaged files.'
  while IFS= read -r -d '' file; do
    printf 'check-settings-drift: %s %s. Next step: stage it with git add.\n' "$file" "$problem" >&2
    status=1
  done <"$unstaged_files"
  git -C "$root" ls-files --others --ignored --exclude-standard -z -- "$@" >"$unstaged_files" ||
    fail_unrunnable 'git cannot list the ignored files.'
  while IFS= read -r -d '' file; do
    # The generator leaves Finder's file out of the mod, so no commit owes it.
    [ "${file##*/}" = .DS_Store ] && continue
    printf 'check-settings-drift: %s is ignored by git, so the commit does not hold it. Next step: stage it with git add -f.\n' "$file" >&2
    status=1
  done <"$unstaged_files"
}

generated_problem='is current on disk, but the commit does not hold that version'
source_problem='differs from the index, so the generated files in the commit may not match it'

# settings_choice_differs <descriptor>: whether the fields that decide which
# generated file a member owes differ between the index and the disk. A
# descriptor the index does not hold differs.
settings_choice_differs() {
  local program='[.stack, .generatedSettings]' staged
  staged="$(git -C "$root" show ":$1" 2>/dev/null | jq -c "$program" 2>/dev/null)"
  [ "$staged" != "$(jq -c "$program" "$root/$1")" ]
}

# index_registry_owes_settings: whether the registry the commit would hold has a
# non-root member with full generated settings. An index with no registry holds
# the built-in one. A registry that cannot be parsed counts as owing.
index_registry_owes_settings() {
  local registry member_paths member_path
  registry="$(git -C "$root" show :.gaia/packages.json 2>/dev/null)" ||
    registry="$(_gaia_packages_builtin_registry)"
  member_paths="$(printf '%s' "$registry" | jq -r '.[] | .path | select(. != ".")' 2>/dev/null)" || return 0
  while IFS= read -r member_path; do
    [ -n "$member_path" ] || continue
    git -C "$root" show ":$member_path/gaia.package.json" 2>/dev/null |
      jq -e '.stack == "web" or .generatedSettings == true' >/dev/null 2>&1 && return 0
  done <<MEMBER_PATHS
$member_paths
MEMBER_PATHS
  return 1
}

# staged_is_marked_full <file>: the marker test `gaia packages sync-settings`
# makes, on the staged file. One that does not parse, such as one holding merge
# conflict markers, is tested as text.
staged_is_marked_full() {
  local staged
  staged="$(git -C "$root" show ":$1" 2>/dev/null)"
  if printf '%s' "$staged" | jq empty >/dev/null 2>&1; then
    # Slurped, because jq 1.6 exits 0 on no input, which would read as marked.
    printf '%s' "$staged" |
      jq -es 'length == 1 and (.[0]."$comment" | type == "string" and startswith("gaia-generated-settings:"))' >/dev/null 2>&1
  else
    # shellcheck disable=SC2016 # `$comment` is the literal JSON key
    grep -q '^[[:space:]]*"\$comment": "gaia-generated-settings:' <<<"$staged"
  fi
}

# The root files are sources only when some package owes full generated settings,
# in the registry on disk or, with `--staged`, in the index's.
owes_generated_files=0
while IFS="$(printf '\t')" read -r package_name package_path; do
  [ -n "$package_name" ] && [ "$package_path" != . ] || continue
  gaia_package_wants_settings "$package_name" && owes_generated_files=1
done <<PACKAGE_LIST
$(gaia_packages_list)
PACKAGE_LIST

if [ "$check_staged" -eq 1 ] && [ "$generator_status" -eq 0 ] &&
  { [ "$owes_generated_files" -eq 1 ] || index_registry_owes_settings; }; then
  report_unstaged "$source_problem" .claude/settings.json .claude/skills/gaia-mod .gaia/packages.json
fi

# Each query below reads a JSON-lines stream through a here-document, so the
# loop body runs in this shell and can set `status`.
while IFS="$(printf '\t')" read -r package_name package_path; do
  [ -n "$package_name" ] || continue
  [ "$package_path" = . ] && continue
  # A member's descriptor is a source only for the fields that decide which
  # generated file it owes.
  if [ "$check_staged" -eq 1 ] && [ "$generator_status" -eq 0 ] &&
    settings_choice_differs "$package_path/gaia.package.json"; then
    report_unstaged "$source_problem" "$package_path/gaia.package.json"
  fi
  # Before the filter below: a member that gave up full settings has its copy of
  # the mod removed, and the commit has to hold that.
  if [ "$check_staged" -eq 1 ] && [ "$generator_status" -eq 0 ]; then
    report_unstaged "$generated_problem" "$package_path/.claude/skills/gaia-mod"
    # The name the mod had before, whose copy the generator deletes.
    report_unstaged "$generated_problem" "$package_path/.claude/skills/gaia-usage"
  fi
  # Only a member with full generated settings owes the file and its entries.
  if ! gaia_package_wants_settings "$package_name"; then
    # Check 1 reads the disk, where the stub already replaced the old full file.
    if [ "$check_staged" -eq 1 ] && [ "$generator_status" -eq 0 ] &&
      staged_is_marked_full "$package_path/.claude/settings.json"; then
      report_unstaged "$generated_problem" "$package_path/.claude/settings.json"
    fi
    continue
  fi
  if [ "$check_staged" -eq 1 ] && [ "$generator_status" -eq 0 ]; then
    # Joined in two steps: the release check reads a `.claude/` literal as a
    # root path, and the root has no overlay to ship.
    member_settings="$package_path/.claude"
    report_unstaged "$source_problem" "$member_settings/settings.overlay.json"
    report_unstaged "$generated_problem" "$package_path/.claude/settings.json"
  fi
  generated_relative="$package_path/.claude/settings.json"
  generated="$root/$generated_relative"
  if [ ! -f "$generated" ]; then
    report_missing "$generated_relative" 'the file itself'
    continue
  fi
  if ! jq -e . "$generated" >/dev/null 2>&1; then
    report_missing "$generated_relative" 'valid JSON'
    continue
  fi

  prefix=''
  parent=''
  remaining="$package_path"
  while [ -n "$remaining" ]; do
    prefix="${prefix}../"
    if [ -z "$parent" ]; then parent='..'; else parent="../$parent"; fi
    case "$remaining" in
      */*) remaining="${remaining#*/}" ;;
      *) remaining='' ;;
    esac
  done

  # Every root PreToolUse handler as a (command, if) pair, verbatim; an absent
  # `if` is its own value (null), so a generated handler that gained or lost a
  # gate is a miss. Pairs travel as JSON so a command carrying a quote or a
  # newline compares exactly. `.["if"]` because bare `.if` is a syntax error in
  # older jq.
  #
  # Each query below is one jq run that prints only the root entries the
  # generated file lacks, rather than one jq run per entry. The presence test
  # sits in `try ... catch false` per entry, so a generated file whose shape
  # makes the test error reports that entry missing, as a failing per-entry
  # `jq -e` did.
  while IFS= read -r handler_json; do
    [ -n "$handler_json" ] || continue
    command_json="$(printf '%s' "$handler_json" | jq -c '.[0]')"
    if_json="$(printf '%s' "$handler_json" | jq -c '.[1]')"
    report_missing "$generated_relative" "the PreToolUse hook command $command_json with if $if_json"
  done <<HOOK_HANDLERS
$(jq -c --slurpfile generated "$generated" '
  .hooks.PreToolUse[]?.hooks[]? | [.command, .["if"]]
  | select(. as $h
      | (try ($generated[0] | [.hooks.PreToolUse[]?.hooks[]? | [.command, .["if"]]] | any(.[]; . == $h)) catch false)
      | not)' "$root_settings")
HOOK_HANDLERS

  # Every root deny rule and denyRead entry, in its re-anchored form.
  while IFS= read -r rule_json; do
    [ -n "$rule_json" ] || continue
    report_missing "$generated_relative" "the permissions.deny rule $rule_json"
  done <<DENY_RULES
$(jq -c --arg p "$prefix" --slurpfile generated "$generated" "$reanchor_program"'
  (.permissions.deny // [])[] | rule_anchor($p)
  | select(. as $r
      | (try (($generated[0] | (.permissions.deny // []) | index($r)) != null) catch false)
      | not)' "$root_settings")
DENY_RULES

  while IFS= read -r entry_json; do
    [ -n "$entry_json" ] || continue
    report_missing "$generated_relative" "the sandbox.filesystem.denyRead entry $entry_json"
  done <<DENY_READ_ENTRIES
$(jq -c --arg p "$prefix" --slurpfile generated "$generated" "$reanchor_program"'
  (.sandbox.filesystem.denyRead // [])[] | spec_anchor($p)
  | select(. as $r
      | (try (($generated[0] | (.sandbox.filesystem.denyRead // []) | index($r)) != null) catch false)
      | not)' "$root_settings")
DENY_READ_ENTRIES

  if ! jq -e --arg d "$parent" '(.permissions.additionalDirectories // []) | index($d) != null' \
    "$generated" >/dev/null; then
    report_missing "$generated_relative" "permissions.additionalDirectories entry \"$parent\""
  fi
done <<PACKAGE_LIST
$(gaia_packages_list)
PACKAGE_LIST

if [ "$status" -eq 0 ]; then
  printf 'check-settings-drift: clean\n' >&2
fi
exit "$status"
