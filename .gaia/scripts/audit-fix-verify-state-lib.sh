# shellcheck shell=bash
#
# Repository-state helpers for audit-fix-verify.sh: the ENFORCEMENT_PATHS
# list, the pin digest and its check, the snapshot of HEAD, index, dirty map
# and untracked list, and the delta of a snapshot from a baseline. Sourced by audit-fix-verify.sh
# from its own directory, so a pinned copy sources the pinned library; the
# baseline shape these helpers read lives in that script's header.
#
# Reads the caller's ROOT, TEMPORARY_DIRECTORY and _here.

# shellcheck disable=SC2154  # _here is set by the script that sources this file

# Paths a fixer may touch only when the dispositions file lists them in
# enforcement_paths_allowed (and a fix entry names them): the code that bounds
# the loop must not be editable by the actor the loop bounds. That holds for
# this verifier through its pinned copy (see the header of audit-fix-verify.sh):
# the working-tree file is protected here, and the copy that judges the round is
# out of the tree.
# shellcheck disable=SC2034 # read by audit-fix-verify-check-lib.sh
ENFORCEMENT_PATHS=(
  '.claude/hooks/audit-loop-grant.sh'         # records the human's park-accept line
  '.claude/hooks/lib/audit-park-accept.sh'    # that hook's park-accept writer: the accept file can clear a merge
  '.claude/hooks/block-scheduled-audit-line.sh' # denies the park-accept line in a prompt Claude schedules or sends
  '.claude/hooks/block-audit-loop-write.sh'   # keeps Claude off the branch state files
  '.claude/hooks/lib/audit-loop-write-scan.sh'   # that hook's path and command scan
  '.claude/hooks/lib/gate-input-paths-guard.sh'  # that hook's protected-folder and effort reading classes
  '.claude/hooks/lib/hook-only-scripts-guard.sh' # that hook's recorder, reaper, effort writer and rate-limit writer classes
  '.claude/hooks/lib/rate-limits-guard.sh'    # that hook's per-session rate-limit reading arm
  '.claude/skills/gaia-mod/hooks/audit-card.js' # the GAIA mod's audit row; the usage pause shares its module
  '.claude/skills/gaia-mod/hooks/audit-progress.js' # reads what that row shows
  '.claude/skills/gaia-mod/hooks/register.js' # the GAIA mod: writes the usage reading the pauses trust
  '.claude/skills/gaia-mod/hooks/usage-message.js' # the usage message and its answers
  '.claude/skills/gaia-mod/hooks/usage-pause.js' # the pause before the limit
  '.claude/skills/gaia-mod/hooks/usage-prompt.js' # what a prompt does to a pause that stands
  '.claude/skills/gaia-mod/hooks/usage-windows.js' # the windows and percentages the other usage files read
  '.claude/skills/gaia-mod/hooks/hooks.json'  # names that mod's module
  '.claude/skills/gaia-mod/.claude-plugin/plugin.json' # without it Claude Code does not load the mod
  'apps/web/.claude/skills/gaia-mod/hooks/audit-card.js' # the web app's generated copy of that row
  'apps/web/.claude/skills/gaia-mod/hooks/audit-progress.js' # that copy's reader
  'apps/web/.claude/skills/gaia-mod/hooks/register.js' # the web app's generated copy of the mod
  'apps/web/.claude/skills/gaia-mod/hooks/usage-message.js' # that copy's usage message
  'apps/web/.claude/skills/gaia-mod/hooks/usage-pause.js' # that copy's pause
  'apps/web/.claude/skills/gaia-mod/hooks/usage-prompt.js' # that copy's prompt handling
  'apps/web/.claude/skills/gaia-mod/hooks/usage-windows.js' # that copy's windows
  'apps/web/.claude/skills/gaia-mod/hooks/hooks.json'  # names that copy's module
  'apps/web/.claude/skills/gaia-mod/.claude-plugin/plugin.json' # that copy's manifest
  '.claude/hooks/lib/jq-availability.sh'      # every hook's fail-closed jq check
  '.claude/hooks/lib/hook-payload.sh'         # the hooks' one-jq payload reader
  '.gaia/scripts/audit-loop-state-lib.sh'     # locking and line parsing
  '.gaia/scripts/audit-fix-verify.sh'         # this verifier
  '.gaia/scripts/branch-name-lib.sh'          # branch key every state path derives from
  '.gaia/scripts/main-root-lib.sh'            # main-checkout resolution for the grant hook, its write guard and the merge gate
  '.gaia/scripts/main-only-lib.sh'            # the default branch whose settings the merge gate's approval step reads
  '.gaia/scripts/exclusive-lock-lib.sh'       # the state file's lock
  '.claude/settings.json'                     # hook registrations and env knobs
  '.claude/settings.local.json'               # machine-local overrides of the same
  'apps/web/.claude/settings.json'            # the same registrations, for a session launched in the web app
  '.claude/hooks/autonomy-gate.sh'            # parks a human-only question and denies a protected edit while the switch is live
  '.claude/hooks/autonomy-sweep.sh'           # restores an unexplained protected change and holds the run until it parks
  '.claude/hooks/lib/payload-agent.sh'        # which agent made the call: whether the sweep refuses a park, and what a refusal tells its caller
  '.claude/hooks/lib/simple-commands.sh'      # the reading of a command by which the sweep refuses a sub-agent's park
  '.gaia/scripts/session-id-lib.sh'           # the session id check the per-session readings share
  '.gaia/scripts/effort-lib.sh'               # the effort reading the usage records trust
  '.gaia/scripts/rate-limits.sh'              # stores and reads the usage reading the pauses trust, and the percentages
  '.gaia/scripts/rate-limits-lib.sh'          # that reading's shape and reader
  '.gaia/scripts/rate-limits-programs-lib.sh' # the jq programs that decide what is stored
  '.gaia/scripts/branch-authorship-lib.sh'    # the authorship predicate the audit and filer share
  '.gaia/scripts/pr-body-sections-lib.sh'     # the PR-body headings the audit writers and the review bundle share
  '.gaia/scripts/pr-review-record.sh'         # writes the PR review record
  '.gaia/scripts/pr-review-record-lib.sh'     # the PR review record writer's helpers
  '.gaia/scripts/pr-review-gate.sh'           # whether a reviewed PR may merge or a wiki chain finish queues auto-merge, through the driver's record
  '.gaia/scripts/autonomy-lib.sh'             # whether the switch is live
  '.gaia/scripts/audit-triage-lib.sh'         # the requirement-quote check this verifier's check subcommand runs
  '.gaia/scripts/audit-fix-verify-state-lib.sh' # this list, and this verifier's snapshot, delta and pin helpers
  '.gaia/scripts/audit-fix-verify-check-lib.sh' # this verifier's check subcommand
  '.gaia/scripts/audit-fix-verify-tests-lib.sh' # this verifier's lost-test check
  '.gaia/audit/path-classes.json'             # the path classes that decide the merge gate's bypasses and the audit's routing
  '.claude/hooks/lib/audit-scope.sh'          # the path classifier the merge gate and label resolution load
  '.claude/hooks/lib/audit-scope-release.sh'  # the path classifier's release-change skip, loaded from the tree
  '.claude/hooks/lib/audit-scope-wiki.sh'     # the path classifier's derived wiki set, loaded from the tree
  '.claude/hooks/lib/audit-scope-owners.sh'   # the path classifier's owner-read globs, loaded from the tree
  '.claude/hooks/lib/audit-machinery.sh'      # the machinery path list the light route and base resolution load
  '.claude/hooks/lib/audit-branch-patch.sh'   # the branch's own patch the light route reads
  '.claude/hooks/lib/audit-branch-patch-records.sh' # that patch's per-path identity records
  '.claude/hooks/lib/audit-base-provenance.sh' # the base and provenance resolution the merge gate and label resolution load
  '.claude/hooks/lib/pr-review-verdict.sh'    # whether the PR review record is complete, for the recorder and the merge gate's bypasses
  '.claude/hooks/pr-merge-audit-check.sh'     # the merge gate, run from the acting tree
  '.claude/hooks/pr-merge-audit-check-approval.sh'   # the person's approval the merge gate asks for
  '.claude/hooks/pr-merge-audit-check-binding.sh'    # the merge gate's audit record check
  '.claude/hooks/pr-merge-audit-check-bypass.sh'     # the merge gate's bypasses and their stamp
  '.claude/hooks/pr-merge-audit-check-github.sh'     # the merge gate's bounded gh calls
  '.claude/hooks/pr-merge-audit-check-review.sh'     # the PR review a bypassed merge owes
  '.claude/hooks/pr-merge-audit-check-unattended.sh' # the merge gate's unattended arm
  '.claude/hooks/lib/cross-repo-refusal.sh'   # the fork refusal the audit and the merge gate apply
  '.claude/hooks/lib/verb-arming.sh'          # whether the merge gate arms on a tool call
  '.claude/hooks/lib/verb-arming-walk.sh'     # that decision's data-proof walk and liveness scan
  '.claude/hooks/lib/verb-arming-view.sh'     # that walk's heredoc view
  '.claude/hooks/lib/verb-arming-live-helpers.sh' # the liveness scan's helpers
  '.claude/hooks/lib/verb-arming-live-view.sh'    # the liveness scan's entry point
  '.claude/hooks/lib/repo-scope.sh'           # whether the merge gate's command targets another repository
  '.claude/hooks/lib/repo-scope-segment.sh'   # that check's per-command classifier
  '.claude/hooks/lib/repo-scope-scan.sh'      # the merge scan the gate binds the head and --auto with
  '.claude/hooks/lib/repo-scope-home.sh'      # sourced with repo-scope.sh into the merge gate
  '.claude/hooks/lib/audit-bypass-stamp.sh'   # the merge gate's bypass stamp
  '.claude/hooks/lib/audit-exempt.sh'         # whether a merge owes no audit, no review and no worthiness verdict
  '.claude/hooks/lib/pr-review-waiver.sh'     # whether a release owes the merge gate no PR review record
  '.gaia/scripts/pr-wait-merge.sh'            # the CI check the merge gate runs for a bypass
  '.gaia/scripts/pr-wait-merge-green-lib.sh'  # that check's reading of the required checks
  '.gaia/scripts/pr-wait-merge-workflows-lib.sh' # that check's reading of required workflows, and its failure texts
  '.gaia/scripts/required-ci-checks.sh'       # the CI jobs that check waits for where GitHub offers no required checks
  '.gaia/scripts/chore-deps-skip.sh'          # the dependency-update bypass the merge gate runs
  '.gaia/scripts/resolve-audit-members.sh'    # the label set the merge gate's out-of-scope and chore(deps) bypasses test
  '.claude/hooks/lib/gaia-packages.sh'        # the package list the autonomy gate's protected globs expand over
  '.claude/hooks/lib/bash-write-target.sh'    # finds the files a Bash command writes, for the settings and manifest write guards
  '.claude/hooks/lib/safe-read.sh'           # the splits the write checks and the merge gate's repository check read through
  '.claude/hooks/lib/write-programs.sh'      # the program names the write checks read as writes
  '.gaia/scripts/audit-key-lib.sh'            # the key branch state and artifacts are named under
)

_git() { env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR -u GIT_INDEX_FILE git -C "$ROOT" "$@"; }

# Prints the sha256 of stdin. `shasum` is on macOS and most Linux, `sha256sum`
# is the coreutils fallback.
_sha256() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 | cut -d' ' -f1
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum | cut -d' ' -f1
  else
    return 1
  fi
}

# Prints the pin digest of the named files in directory $1: the sha256 of one
# `<file sha256>  <name>` line per file, in the order given.
_pin_digest() {
  local directory="$1" file_name file_digest
  shift
  for file_name in "$@"; do
    file_digest="$(_sha256 <"$directory/$file_name")" || return 1
    printf '%s  %s\n' "$file_digest" "$file_name"
  done | _sha256
}

# Succeeds when the files beside this script hash to the digest the baseline
# file $1 recorded. Fails closed on a baseline with no pin record or a pinned
# name that is not a plain file name.
_verify_pin() {
  local baseline_file="$1" want got file_name files=()
  want="$(jq -r '.verifier_digest // empty' "$baseline_file" 2>/dev/null)" || return 1
  [ -n "$want" ] || return 1
  while IFS= read -r file_name; do
    case "$file_name" in
      '' | */* | .*) return 1 ;;
    esac
    files+=("$file_name")
  done < <(jq -r '(.verifier_files // [])[]' "$baseline_file" 2>/dev/null)
  [ "${#files[@]}" -gt 0 ] || return 1
  got="$(_pin_digest "$_here" "${files[@]}")" || return 1
  [ "$got" = "$want" ]
}

# Atomic write: stdin to a temp file beside the destination, then mv.
_atomic_write() {
  local destination="$1" temporary_file
  mkdir -p "$(dirname "$destination")" || return 1
  temporary_file="$(mktemp "$destination.XXXXXX")" || return 1
  if cat >"$temporary_file" && mv "$temporary_file" "$destination"; then
    return 0
  fi
  rm -f "$temporary_file"
  return 1
}

_is_uint() {
  case "$1" in
    '' | *[!0-9]*) return 1 ;;
  esac
  return 0
}

# Prints the tree id of the root's working content (tracked files as they are
# on disk plus untracked, unignored ones), built in a throwaway index so the
# real index is untouched.
_working_tree_id() {
  local index_file="$TEMPORARY_DIRECTORY/wt-index"
  rm -f "$index_file"
  env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR GIT_INDEX_FILE="$index_file" git -C "$ROOT" read-tree HEAD >/dev/null 2>&1 || return 1
  env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR GIT_INDEX_FILE="$index_file" git -C "$ROOT" add -A >/dev/null 2>&1 || return 1
  env -u GIT_DIR -u GIT_WORK_TREE -u GIT_COMMON_DIR GIT_INDEX_FILE="$index_file" git -C "$ROOT" write-tree 2>/dev/null
}

# Snapshot the current repo state into directory $1: head, index digest, a
# dirty map (path to working-content blob hash, or "deleted") and the
# untracked list.
snapshot_state() {
  local snapshot_directory="$1" file_path content_hash
  mkdir -p "$snapshot_directory" || return 1
  _git rev-parse HEAD >"$snapshot_directory/head" 2>/dev/null || return 1
  _git ls-files -s -z >"$snapshot_directory/index.raw" 2>/dev/null || return 1
  _sha256 <"$snapshot_directory/index.raw" >"$snapshot_directory/index_digest" || return 1
  # --no-renames: a rename would otherwise list only the new name and hide
  # the deleted old path.
  _git diff --no-ext-diff --no-renames --name-only -z HEAD -- >"$snapshot_directory/dirty.raw" 2>/dev/null || return 1
  : >"$snapshot_directory/dirty.tsv"
  while IFS= read -r -d '' file_path; do
    case "$file_path" in
      *$'\n'*) return 1 ;;
    esac
    if [ -e "$ROOT/$file_path" ] || [ -L "$ROOT/$file_path" ]; then
      content_hash="$(_git hash-object -- "$file_path" 2>/dev/null)" || content_hash='unreadable'
    else
      content_hash='deleted'
    fi
    printf '%s\t%s\n' "$content_hash" "$file_path" >>"$snapshot_directory/dirty.tsv"
  done <"$snapshot_directory/dirty.raw"
  jq -Rn '[inputs | capture("^(?<content_hash>[^\t]*)\t(?<file_path>.*)$")] | map({key: .file_path, value: .content_hash}) | from_entries' \
    <"$snapshot_directory/dirty.tsv" >"$snapshot_directory/dirty.json" || return 1
  _git ls-files --others --exclude-standard -z >"$snapshot_directory/untracked.raw" 2>/dev/null || return 1
  : >"$snapshot_directory/untracked.txt"
  while IFS= read -r -d '' file_path; do
    case "$file_path" in
      *$'\n'*) return 1 ;;
    esac
    printf '%s\n' "$file_path" >>"$snapshot_directory/untracked.txt"
  done <"$snapshot_directory/untracked.raw"
  LC_ALL=C sort -u "$snapshot_directory/untracked.txt" -o "$snapshot_directory/untracked.txt"
  return 0
}

# Delta of the current snapshot ($2) from a baseline file ($1), as sorted path
# lists in $2/d_mod (content differs from the baseline value), $2/d_rev (a
# baseline-dirty path now equal to HEAD) and $2/d_unt (an untracked path added
# or removed).
compute_delta() {
  local baseline_file="$1" current_directory="$2"
  jq -r --slurpfile current_dirty "$current_directory/dirty.json" \
    '.dirty as $baseline_dirty | $current_dirty[0] | to_entries[] | select($baseline_dirty[.key] != .value) | .key' "$baseline_file" |
    LC_ALL=C sort -u >"$current_directory/d_mod" || return 1
  jq -r --slurpfile current_dirty "$current_directory/dirty.json" \
    '.dirty | keys[] as $dirty_path | select(($current_dirty[0] | has($dirty_path)) | not) | $dirty_path' "$baseline_file" |
    LC_ALL=C sort -u >"$current_directory/d_rev" || return 1
  jq -r '.untracked[]' "$baseline_file" | LC_ALL=C sort -u >"$current_directory/base_untracked.txt" || return 1
  {
    LC_ALL=C comm -13 "$current_directory/base_untracked.txt" "$current_directory/untracked.txt"
    LC_ALL=C comm -23 "$current_directory/base_untracked.txt" "$current_directory/untracked.txt"
  } | LC_ALL=C sort -u >"$current_directory/d_unt"
  return 0
}
