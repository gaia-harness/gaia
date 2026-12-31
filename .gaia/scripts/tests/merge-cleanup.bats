#!/usr/bin/env bats
# Behavior of .gaia/scripts/merge-cleanup.sh, the local cleanup after a merge.
#
# Each case runs the script against a throwaway fixture: a bare origin, a main
# checkout behind it, a feature branch, and a squash merge made on
# the remote, so the local branch is unmerged by ancestry exactly as after a
# real squash. `gh` and `pnpm` are stubs on PATH: gh answers the pull request
# read from GH_ANSWER, and pnpm logs how it was called and can be told to fail.
#
# The fixture main checkout carries a copy of the script and what it calls, so
# nothing here can reach the real repository.
#
# Every check is a function that returns non-zero on a broken outcome. A test
# is a case table that names the failing case. Building a fixture costs more
# than copying one, so each distinct fixture is built once per file and copied
# per case.
#
# Assertion style: .claude/rules/bats-assertions.md.

# Git environment that keeps fixture repositories independent of the host's.
fixture_git_environment() {
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX
  export GIT_CONFIG_GLOBAL=/dev/null
  export GIT_CONFIG_NOSYSTEM=1
  export GIT_AUTHOR_NAME="Fixture" GIT_AUTHOR_EMAIL="fixture@example.invalid"
  export GIT_COMMITTER_NAME="Fixture" GIT_COMMITTER_EMAIL="fixture@example.invalid"
}

setup() {
  REPO_ROOT="$(cd "${BATS_TEST_DIRNAME}/../../.." && pwd)"
  fixture_git_environment

  # The fixture's default branch, and whether origin/HEAD is recorded for it.
  # A fixture made with `git init` plus `remote add` has no origin/HEAD, which
  # is the shape a locally created and then pushed repository has.
  FIXTURE_DEFAULT=main
  FIXTURE_ORIGIN_HEAD=""

  # pnpm logs "<physical cwd>|<arguments>".
  export PNPM_LOG="$BATS_TEST_TMPDIR/pnpm.log"
  export GH_ANSWER="$BATS_TEST_TMPDIR/gh-answer"
  mkdir -p "$BATS_TEST_TMPDIR/stub-bin"
  cat >"$BATS_TEST_TMPDIR/stub-bin/pnpm" <<'STUB'
#!/usr/bin/env bash
# Node cannot start in a directory that no longer exists.
/bin/pwd -P >/dev/null 2>&1 || { echo "uv_cwd: ENOENT" >&2; exit 7; }
printf '%s|%s\n' "$(/bin/pwd -P)" "$*" >>"$PNPM_LOG"
exit "${PNPM_STUB_EXIT:-0}"
STUB
  cat >"$BATS_TEST_TMPDIR/stub-bin/gh" <<'STUB'
#!/usr/bin/env bash
[ "$1 $2 $3" = "pr view 7" ] || { echo "unexpected gh call: $*" >&2; exit 1; }
[ -f "$GH_ANSWER" ] || { echo "gh: cannot connect" >&2; exit 1; }
cat "$GH_ANSWER"
STUB
  chmod +x "$BATS_TEST_TMPDIR/stub-bin/pnpm" "$BATS_TEST_TMPDIR/stub-bin/gh"
  export PATH="$BATS_TEST_TMPDIR/stub-bin:$PATH"
}

gh_answers() { # <state> <head branch> <head commit> [from a fork: true|false]
  printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "${4:-false}" >"$GH_ANSWER"
}

commit_file() { # repo name
  printf '%s\n' "$2" >"$1/$2" || return 1
  git -C "$1" add "$2" || return 1
  git -C "$1" commit -q -m "add $2" || return 1
}

# build_fixture_template <dir> <branch> <lock|nolock>: builds the fixture in
# <dir> and sets ORIGIN, MAIN. The main checkout is left on FIXTURE_DEFAULT,
# behind the remote and not yet fetched, and origin/HEAD is recorded only when
# FIXTURE_ORIGIN_HEAD is set; <branch> exists locally and its remote-tracking
# ref exists, while the remote has dropped it. With `lock` the squash commit
# also changes `pnpm-lock.yaml`.
build_fixture_template() {
  local dir=$1 branch=$2 other
  mkdir -p "$dir" || return 1
  ORIGIN="$dir/origin.git"
  MAIN="$dir/main-checkout"
  other="$dir/other"
  git init -q --bare -b "$FIXTURE_DEFAULT" "$ORIGIN" || return 1
  git init -q -b "$FIXTURE_DEFAULT" "$MAIN" || return 1
  git -C "$MAIN" remote add origin "$ORIGIN" || return 1
  commit_file "$MAIN" base || return 1
  git -C "$MAIN" push -q -u origin "$FIXTURE_DEFAULT" 2>/dev/null || return 1
  if [ -n "$FIXTURE_ORIGIN_HEAD" ]; then
    git -C "$MAIN" remote set-head origin "$FIXTURE_DEFAULT" >/dev/null || return 1
  fi
  git -C "$MAIN" checkout -q -b "$branch" || return 1
  commit_file "$MAIN" feature || return 1
  git -C "$MAIN" push -q -u origin "$branch" 2>/dev/null || return 1
  git -C "$MAIN" checkout -q "$FIXTURE_DEFAULT" || return 1
  # The squash merge: the default branch on origin gains a commit that is not an ancestor of
  # the feature branch, and the remote drops the feature branch.
  git clone -q "$ORIGIN" "$other" 2>/dev/null || return 1
  commit_file "$other" squashed || return 1
  if [ "$3" = lock ]; then
    commit_file "$other" pnpm-lock.yaml || return 1
  fi
  git -C "$other" push -q origin "$FIXTURE_DEFAULT" 2>/dev/null || return 1
  git -C "$other" push -q origin --delete "$branch" 2>/dev/null || return 1
  rm -rf "$other" || return 1
  install_scripts || return 1
}

# make_fixture <dir> <branch> [lock]: sets ORIGIN, MAIN,
# OLD_SHA and BRANCH, and has gh answer that the branch merged. Copies the
# template for this default branch, origin/HEAD, branch and lockfile shape,
# building it on first use, and points the copy's origin at the copied bare
# repository.
make_fixture() {
  local dir=$1 branch=$2 lock=${3:-nolock} template
  template="$BATS_FILE_TMPDIR/templates/$FIXTURE_DEFAULT-${FIXTURE_ORIGIN_HEAD:-nohead}-$branch-$lock"
  if [ ! -d "$template" ]; then
    mkdir -p "$BATS_FILE_TMPDIR/templates" || return 1
    build_fixture_template "$template.building.$$" "$branch" "$lock" || return 1
    mv "$template.building.$$" "$template" || return 1
  fi
  mkdir -p "$dir" || return 1
  cp -R "$template/." "$dir/" || return 1
  ORIGIN="$dir/origin.git"
  MAIN="$dir/main-checkout"
  git -C "$MAIN" remote set-url origin "$ORIGIN" || return 1
  OLD_SHA=$(git -C "$MAIN" rev-parse "$FIXTURE_DEFAULT") || return 1
  BRANCH=$branch
  TREE=""
  rm -f "$PNPM_LOG"
  gh_answers MERGED "$branch" "$(git -C "$MAIN" rev-parse "refs/heads/$branch")"
}

# install_scripts: copies the script, what it calls and the committed registry
# into the fixture main checkout, which the script finds from its own location.
install_scripts() {
  local file
  mkdir -p "$MAIN/.gaia/scripts" "$MAIN/.gaia/local" || return 1
  for file in merge-cleanup.sh main-only-lib.sh worktree-removal-check.sh kept-worktrees.sh state-cleanup.sh stash-reap-lib.sh state-reaper-classes.sh state-reaper-lib.sh main-root-lib.sh state-registry-lib.sh branch-name-lib.sh audit-key-lib.sh audit-loop-state-lib.sh exclusive-lock-lib.sh branch-authorship-lib.sh; do
    cp "$REPO_ROOT/.gaia/scripts/$file" "$MAIN/.gaia/scripts/$file" || return 1
  done
  cp "$REPO_ROOT/.gaia/state-registry.json" "$MAIN/.gaia/state-registry.json" || return 1
}

# branch_state_paths <branch>: sets BRANCH_STATE_PATHS to a run folder and a
# PR-cache file keyed to the branch by the real key functions.
branch_state_paths() {
  local slug normalized
  slug=$(bash -c '. "$1/.gaia/scripts/audit-key-lib.sh"; gaia_key_slug "$2"' _ "$REPO_ROOT" "$1") || return 1
  normalized=$(bash -c '. "$1/.gaia/scripts/branch-name-lib.sh"; gaia_branch_normalize "$2"' _ "$REPO_ROOT" "$1") || return 1
  BRANCH_STATE_PATHS="runs/$normalized/STATE.md cache/gh-artifact-pr.$slug.json"
}

# plant_branch_state <branch>: creates each of the branch's state paths.
plant_branch_state() {
  local relative
  branch_state_paths "$1" || return 1
  for relative in $BRANCH_STATE_PATHS; do
    mkdir -p "$(dirname "$MAIN/.gaia/local/$relative")" || return 1
    : >"$MAIN/.gaia/local/$relative" || return 1
  done
}

# state_remaining <branch>: prints how many of the branch's planted paths exist.
state_remaining() {
  local relative remaining=0
  branch_state_paths "$1" || return 1
  for relative in $BRANCH_STATE_PATHS; do
    [ -e "$MAIN/.gaia/local/$relative" ] && remaining=$((remaining + 1))
  done
  printf '%s\n' "$remaining"
}

# clean_up [cwd] [arguments]: runs the main checkout's copy of the script for
# pull request 7. Sets OUT (stdout and stderr) and STATUS.
clean_up() {
  local directory=${1:-$MAIN}
  shift || true
  STATUS=0
  OUT=$(cd "$directory" && bash "$MAIN/.gaia/scripts/merge-cleanup.sh" --pr 7 "$@" 2>&1) || STATUS=$?
}

# clean_up_by <path|name>: the calls work-lifecycle.md gives a worktree. By
# name, the check runs inside the tree and a forced removal stands in for
# ExitWorktree, which only the runtime can call.
clean_up_by() {
  if [ "$1" = name ]; then
    clean_up "$TREE" --check "$TREE"
    [ "$STATUS" -eq 0 ] || return 0
    git -C "$MAIN" worktree remove --force "$TREE" || return 1
  fi
  clean_up
}

says() { printf '%s\n' "$OUT" | grep -Fq -- "$1" || { printf 'FAIL: the output lacks "%s": %s\n' "$1" "$OUT"; return 1; }; }

no_diffstat_printed() {
  printf '%s\n' "$OUT" | grep -Eq '^Updating |files? changed' && { echo "FAIL: the pull printed its diffstat: $OUT"; return 1; }
  true
}

no_removal_claimed() {
  printf '%s\n' "$OUT" | grep -Fq 'Removed the worktree' && { echo "FAIL: the output claims a removal: $OUT"; return 1; }
  true
}

succeeded() { [ "$STATUS" -eq 0 ] || { echo "FAIL: exit $STATUS: $OUT"; return 1; }; }

ref_exists() { git -C "$MAIN" show-ref --verify --quiet "$1"; }

main_is_pulled() {
  [ "$(git -C "$MAIN" rev-parse --abbrev-ref HEAD)" = "$FIXTURE_DEFAULT" ] || { echo "FAIL: HEAD is not $FIXTURE_DEFAULT"; return 1; }
  [ "$(git -C "$MAIN" rev-parse HEAD)" != "$OLD_SHA" ] || { echo "FAIL: $FIXTURE_DEFAULT did not move"; return 1; }
  [ "$(git -C "$MAIN" rev-parse HEAD)" = "$(git -C "$MAIN" rev-parse "origin/$FIXTURE_DEFAULT")" ] || { echo "FAIL: $FIXTURE_DEFAULT is not at origin/$FIXTURE_DEFAULT"; return 1; }
}

# branch_removed: the tree, the local branch and its remote-tracking ref are gone.
branch_removed() {
  [ -n "$TREE" ] && [ -e "$TREE" ] && { echo "FAIL: the worktree directory survives"; return 1; }
  ref_exists "refs/heads/$BRANCH" && { echo "FAIL: the local branch survives"; return 1; }
  ref_exists "refs/remotes/origin/$BRANCH" && { echo "FAIL: the remote-tracking ref survives"; return 1; }
  return 0
}

# snapshot: everything a stop must leave alone, as text.
snapshot() {
  git -C "$MAIN" for-each-ref
  git -C "$MAIN" symbolic-ref HEAD
  git -C "$MAIN" status --porcelain
  git -C "$MAIN" worktree list --porcelain
  [ -z "$TREE" ] || { ls -A "$TREE"; git -C "$TREE" status --porcelain; }
  [ ! -s "$PNPM_LOG" ] || cat "$PNPM_LOG"
}

# stops_untouched <exit> <words of the reason> [clean_up arguments]: the script
# stops with that exit and reason, and changes nothing.
stops_untouched() {
  local wanted_status=$1 reason=$2 before
  shift 2
  before=$(snapshot)
  clean_up "$MAIN" "$@"
  [ "$STATUS" -eq "$wanted_status" ] || { echo "FAIL: exit $STATUS, not $wanted_status: $OUT"; return 1; }
  says "$reason" && no_removal_claimed || return 1
  [ "$(snapshot)" = "$before" ] || { printf 'FAIL: the stop changed something.\nbefore:\n%s\nafter:\n%s\n' "$before" "$(snapshot)"; return 1; }
}

# prepare_tree <dir> <lock|nolock> <state>: a fixture whose branch is checked
# out in a linked worktree at TREE, a directory not named for the branch.
prepare_tree() {
  make_fixture "$1" feat-merged "$2" || return 1
  TREE="$1/a tree"
  git -C "$MAIN" worktree add -q "$TREE" "$BRANCH" || return 1
  case "$3" in
    clean) ;;
    untracked)
      printf 'notes\n' >"$TREE/stray-notes.txt" || return 1
      ;;
    backup-only)
      mkdir -p "$TREE/.gaia-backup" || return 1
      printf 'pre-image\n' >"$TREE/.gaia-backup/old.txt" || return 1
      printf '.gaia-backup/\n' >>"$MAIN/.git/info/exclude" || return 1
      ;;
    dirty)
      printf 'unsaved edit\n' >>"$TREE/feature" || return 1
      ;;
    ignored)
      printf 'node_modules/\n' >>"$MAIN/.git/info/exclude" || return 1
      mkdir -p "$TREE/node_modules" || return 1
      printf 'x\n' >"$TREE/node_modules/pkg.js" || return 1
      ;;
    unpushed)
      commit_file "$TREE" local-only || return 1
      ;;
    tracks-default)
      # Every commit of the branch is ahead of this upstream, merged or not.
      git -C "$TREE" branch -q --set-upstream-to "origin/$FIXTURE_DEFAULT" || return 1
      ;;
    tracks-default-and-unmerged)
      git -C "$TREE" branch -q --set-upstream-to "origin/$FIXTURE_DEFAULT" || return 1
      commit_file "$TREE" local-only || return 1
      ;;
    untracked-hidden)
      printf 'notes\n' >"$TREE/stray-notes.txt" || return 1
      git -C "$MAIN" config status.showUntrackedFiles no || return 1
      ;;
    unpushed-and-pruned)
      # The upstream ref is gone, so only the merged head can show the commit.
      commit_file "$TREE" local-only || return 1
      git -C "$MAIN" fetch -q --prune origin || return 1
      ;;
    *)
      echo "unknown state $3"
      return 1
      ;;
  esac
}

# install_scripts_in_tree: gives the tree its own ignored copy of the scripts,
# as a branch that carries them has.
install_scripts_in_tree() {
  printf '.gaia/\n' >>"$MAIN/.git/info/exclude" || return 1
  cp -R "$MAIN/.gaia" "$TREE/.gaia"
}

# Checks. Each takes a fresh case directory first.

check_feature_branch() { # <dir> <merged|default: the branch the main checkout is on>
  make_fixture "$1" feat-merged || return 1
  if [ "$2" = merged ]; then git -C "$MAIN" checkout -q "$BRANCH" || return 1; fi
  clean_up
  succeeded && branch_removed && main_is_pulled && no_diffstat_printed && says "was pulled to origin/$FIXTURE_DEFAULT"
}

check_worktree() { # <dir> <path|name> <state>
  local tree_path
  prepare_tree "$1" nolock "$3" || return 1
  tree_path=$(cd "$TREE" && pwd -P) || return 1
  if [ "$2" = name ]; then
    clean_up "$TREE" --check "$TREE"
    says "Nothing blocks removing the worktree at $tree_path." || return 1
  fi
  clean_up_by "$2" || return 1
  succeeded && branch_removed && main_is_pulled || return 1
  if [ "$2" = name ]; then no_removal_claimed; else says "Removed the worktree at $tree_path."; fi
}

check_peer_branch_left_alone() { # <dir> <feature|path|name>
  if [ "$2" = feature ]; then make_fixture "$1" feat-merged lock || return 1; else prepare_tree "$1" lock clean || return 1; fi
  git -C "$MAIN" checkout -q -b peer "$OLD_SHA" || return 1
  if [ "$2" = feature ]; then clean_up; else clean_up_by "$2" || return 1; fi
  succeeded && branch_removed || return 1
  [ "$(git -C "$MAIN" symbolic-ref --short HEAD)" = peer ] || { echo "FAIL: HEAD left the peer branch"; return 1; }
  [ "$(git -C "$MAIN" rev-parse HEAD)" = "$OLD_SHA" ] || { echo "FAIL: the peer branch moved: a pull ran"; return 1; }
  [ ! -s "$PNPM_LOG" ] || { echo "FAIL: pnpm was called: $(cat "$PNPM_LOG")"; return 1; }
  says "is on peer, which is not $FIXTURE_DEFAULT" && says "merge --ff-only refs/remotes/origin/$FIXTURE_DEFAULT" && says "install --frozen-lockfile" || return 1
  says "only once the main checkout is back on $FIXTURE_DEFAULT"
}

check_detached_main_left_alone() { # <dir>
  make_fixture "$1" feat-merged || return 1
  git -C "$MAIN" checkout -q --detach "$OLD_SHA" || return 1
  clean_up
  succeeded && branch_removed || return 1
  [ "$(git -C "$MAIN" rev-parse HEAD)" = "$OLD_SHA" ] || { echo "FAIL: the detached HEAD moved: a pull ran"; return 1; }
  says "has a detached HEAD" && says "only once the main checkout is back on $FIXTURE_DEFAULT"
}

# A git whose tracked-only status fails and prints nothing, as a read error does.
check_stop_when_main_status_fails() { # <dir>
  local real_git
  make_fixture "$1" feat-merged || return 1
  git -C "$MAIN" checkout -q "$BRANCH" || return 1
  printf 'unsaved edit\n' >>"$MAIN/base" || return 1
  real_git=$(command -v git) || return 1
  mkdir -p "$1/failing-git" || return 1
  printf '#!/usr/bin/env bash\ncase "$*" in *"status --porcelain --untracked-files=no"*) exit 128 ;; esac\nexec %q "$@"\n' \
    "$real_git" >"$1/failing-git/git" || return 1
  chmod +x "$1/failing-git/git" || return 1
  PATH="$1/failing-git:$PATH"
  stops_untouched 2 "git status failed in the main checkout"
}

# A session that started in the tree would lose its directory. The printed
# command has to finish the cleanup from the main checkout.
check_stop_from_inside_the_tree() { # <dir> <main|tree: whose copy of the script> <subdirectory of the tree>
  local before command script
  prepare_tree "$1" nolock ignored || return 1
  install_scripts_in_tree || return 1
  script="$MAIN/.gaia/scripts/merge-cleanup.sh"
  [ "$2" = main ] || script="$TREE/.gaia/scripts/merge-cleanup.sh"
  before=$(snapshot)
  STATUS=0
  OUT=$(cd "$TREE/$3" && bash "$script" --pr 7 2>&1) || STATUS=$?
  [ "$STATUS" -eq 1 ] || { echo "FAIL: exit $STATUS: $OUT"; return 1; }
  says "runs from inside the worktree it would remove" && no_removal_claimed || return 1
  says 'ExitWorktree({action: "keep"})' && says "with no cd in front of it" || return 1
  [ "$(snapshot)" = "$before" ] || { echo "FAIL: the stop changed something"; return 1; }
  command=$(printf '%s\n' "$OUT" | sed -n 's/^Next step:.*now: \(bash .*\)$/\1/p')
  [ -n "$command" ] || { echo "FAIL: no command: $OUT"; return 1; }
  (cd "$MAIN" && bash -c "$command") || { echo "FAIL: does not run: $command"; return 1; }
  branch_removed && main_is_pulled
}

# git_with_a_second_fetcher <dir>: puts a git on PATH that writes FETCH_HEAD
# around every fetch and pull of the default branch, as a fetch by another
# session does: a pull finds the branch listed twice, and what follows a fetch
# finds another ref.
git_with_a_second_fetcher() {
  local real_git
  real_git=$(command -v git) || return 1
  git -C "$MAIN" push -q origin "$OLD_SHA:refs/pull/9/head" 2>/dev/null || return 1
  mkdir -p "$1/second-fetcher" || return 1
  printf '#!/usr/bin/env bash\nreal_git=%q\n' "$real_git" >"$1/second-fetcher/git" || return 1
  cat >>"$1/second-fetcher/git" <<'STUB' || return 1
case "$3" in
  pull)
    "$real_git" -C "$2" fetch -q origin "${!#}"
    exec "$real_git" -C "$2" pull --append "${@:4}"
    ;;
  fetch)
    "$real_git" "$@" || exit
    exec "$real_git" -C "$2" fetch -q origin refs/pull/9/head
    ;;
esac
exec "$real_git" "$@"
STUB
  chmod +x "$1/second-fetcher/git"
}

check_pull_beside_a_second_fetcher() { # <dir>
  make_fixture "$1" feat-merged || return 1
  git_with_a_second_fetcher "$1" || return 1
  PATH="$1/second-fetcher:$PATH" clean_up
  succeeded && branch_removed && main_is_pulled
}

# origin/<default> is already ahead of the local branch, so a fast-forward to
# it would look like a finished pull.
check_failed_fetch_moves_nothing() { # <dir>
  make_fixture "$1" feat-merged || return 1
  git -C "$MAIN" fetch -q origin || return 1
  git -C "$MAIN" remote set-url origin "$1/missing.git" || return 1
  clean_up
  [ "$STATUS" -eq 1 ] || { echo "FAIL: a failed fetch exited $STATUS: $OUT"; return 1; }
  says "The pull failed" || return 1
  [ "$(git -C "$MAIN" rev-parse HEAD)" = "$OLD_SHA" ] || { echo "FAIL: $FIXTURE_DEFAULT moved to a stale ref"; return 1; }
}

# The tree's own copy of the script is deleted with the tree, so the main
# checkout's copy has to finish the work.
check_run_from_the_trees_own_copy() { # <dir>
  prepare_tree "$1" nolock clean || return 1
  install_scripts_in_tree || return 1
  plant_branch_state "$BRANCH" || return 1
  STATUS=0
  OUT=$(cd "$MAIN" && bash "$TREE/.gaia/scripts/merge-cleanup.sh" --pr 7 2>&1) || STATUS=$?
  succeeded && branch_removed && main_is_pulled || return 1
  [ "$(state_remaining "$BRANCH")" = 0 ] || { echo "FAIL: the merged branch keeps its state: $OUT"; return 1; }
}

check_trees_own_copy_without_one_in_main() { # <dir>
  local before
  prepare_tree "$1" nolock clean || return 1
  install_scripts_in_tree || return 1
  rm "$MAIN/.gaia/scripts/merge-cleanup.sh" || return 1
  before=$(snapshot)
  STATUS=0
  OUT=$(cd "$MAIN" && bash "$TREE/.gaia/scripts/merge-cleanup.sh" --pr 7 2>&1) || STATUS=$?
  [ "$STATUS" -eq 1 ] || { echo "FAIL: exit $STATUS: $OUT"; return 1; }
  says "the main checkout has no merge-cleanup.sh yet" || return 1
  says "merge --ff-only refs/remotes/origin/$FIXTURE_DEFAULT" || return 1
  [ "$(snapshot)" = "$before" ] || { echo "FAIL: the stop changed something"; return 1; }
  # From inside the tree too, the pull comes before the command that names the
  # missing script, and that command has to run outside the tree.
  STATUS=0
  OUT=$(cd "$TREE" && bash "$TREE/.gaia/scripts/merge-cleanup.sh" --pr 7 2>&1) || STATUS=$?
  [ "$STATUS" -eq 1 ] || { echo "FAIL: exit $STATUS: $OUT"; return 1; }
  says "the main checkout has no merge-cleanup.sh yet" || return 1
  says "merge --ff-only refs/remotes/origin/$FIXTURE_DEFAULT" || return 1
  says "then, from the main checkout, bash " || return 1
  [[ $OUT == *"merge-cleanup.sh --pr 7" ]] || { echo "FAIL: the printed command does not end at the number: $OUT"; return 1; }
  [ "$(snapshot)" = "$before" ] || { echo "FAIL: the stop changed something"; return 1; }
  # On a peer's branch a pull would move that branch, so none is printed.
  git -C "$MAIN" checkout -q -b peer || return 1
  STATUS=0
  OUT=$(cd "$MAIN" && bash "$TREE/.gaia/scripts/merge-cleanup.sh" --pr 7 2>&1) || STATUS=$?
  [ "$STATUS" -eq 1 ] || { echo "FAIL: exit $STATUS: $OUT"; return 1; }
  says "delete nothing" || return 1
  printf '%s\n' "$OUT" | grep -Fq 'merge --ff-only' && { echo "FAIL: a pull is printed for a peer's branch: $OUT"; return 1; }
  true
}

# A fork's branch name can match an older local branch that is not its work.
check_stop_on_a_fork_branch_behind_the_head() { # <dir>
  local ahead
  prepare_tree "$1" lock clean || return 1
  git clone -q "$ORIGIN" "$1/other" 2>/dev/null || return 1
  git -C "$1/other" fetch -q "$MAIN" "$BRANCH" || return 1
  git -C "$1/other" checkout -q --detach FETCH_HEAD || return 1
  commit_file "$1/other" added-in-the-fork || return 1
  ahead=$(git -C "$1/other" rev-parse HEAD)
  git -C "$1/other" push -q origin "$ahead:refs/pull/7/head" 2>/dev/null || return 1
  gh_answers MERGED "$BRANCH" "$ahead" true
  stops_untouched 1 "comes from a fork"
}

check_fork_branch_at_the_head() { # <dir>
  prepare_tree "$1" nolock clean || return 1
  gh_answers MERGED "$BRANCH" "$(git -C "$MAIN" rev-parse "refs/heads/$BRANCH")" true
  clean_up
  succeeded && branch_removed && main_is_pulled
}

# The printed commands have to run as printed when a path holds a space.
check_printed_commands_run_with_a_spaced_path() { # <dir>
  local command
  prepare_tree "$1/my projects" nolock clean || return 1
  git -C "$TREE" checkout -q --detach || return 1
  commit_file "$MAIN" local-only || return 1
  clean_up
  [ "$STATUS" -eq 1 ] || { echo "FAIL: a failed pull exited $STATUS: $OUT"; return 1; }
  command=$(printf '%s\n' "$OUT" | sed -n 's/^Left in place:.*run `\(bash [^`]*\)`.*/\1/p')
  [ "$(cd "$MAIN" && bash -c "$command" 2>&1)" = CLEAR ] || { echo "FAIL: the printed check is not CLEAR: $command"; return 1; }
  command=$(printf '%s\n' "$OUT" | sed -n 's/^Left in place:.*`\(git worktree remove [^`]*\)`\.$/\1/p')
  [ -n "$command" ] || { echo "FAIL: no removal command: $OUT"; return 1; }
  (cd "$MAIN" && bash -c "$command") || { echo "FAIL: does not run: $command"; return 1; }
  [ ! -e "$TREE" ] || { echo "FAIL: the worktree survives: $command"; return 1; }
  command=$(printf '%s\n' "$OUT" | sed -n 's/.*finish by hand: \(git -C .*\), then (cd .*/\1/p')
  [ -n "$command" ] || { echo "FAIL: no pull command: $OUT"; return 1; }
  git -C "$MAIN" reset -q --hard "$OLD_SHA" || return 1
  bash -c "$command" >/dev/null 2>&1 || { echo "FAIL: does not run: $command"; return 1; }
  main_is_pulled
}

check_feature_branch_install() { # <dir>
  make_fixture "$1" feat-merged lock || return 1
  git -C "$MAIN" checkout -q "$BRANCH" || return 1
  clean_up
  succeeded && branch_removed && main_is_pulled || return 1
  [ "$(cat "$PNPM_LOG" 2>/dev/null)" = "$(cd "$MAIN" && pwd -P)|install --frozen-lockfile" ] \
    || { echo "FAIL: pnpm was not called once in the main checkout: $(cat "$PNPM_LOG" 2>/dev/null)"; return 1; }
}

# The merged head can be ahead of the local branch, when a commit was added on
# GitHub. The script fetches it from the pull request's own ref.
check_merged_head_ahead_of_the_local_branch() { # <dir>
  local ahead
  prepare_tree "$1" nolock clean || return 1
  git clone -q "$ORIGIN" "$1/other" 2>/dev/null || return 1
  git -C "$1/other" fetch -q "$MAIN" "$BRANCH" || return 1
  git -C "$1/other" checkout -q --detach FETCH_HEAD || return 1
  commit_file "$1/other" added-on-github || return 1
  ahead=$(git -C "$1/other" rev-parse HEAD)
  git -C "$1/other" push -q origin "$ahead:refs/pull/7/head" 2>/dev/null || return 1
  gh_answers MERGED "$BRANCH" "$ahead"
  clean_up
  succeeded && branch_removed && main_is_pulled
}

check_tree_directory_already_deleted() { # <dir>
  prepare_tree "$1" nolock clean || return 1
  rm -rf "$TREE" || return 1
  clean_up
  succeeded && branch_removed && main_is_pulled
}

check_second_run_after_a_full_one() { # <dir>
  prepare_tree "$1" lock clean || return 1
  clean_up
  succeeded || return 1
  clean_up
  succeeded && branch_removed && main_is_pulled || return 1
  says "No local branch or worktree for $BRANCH was found" || return 1
  [ "$(wc -l <"$PNPM_LOG" | tr -d ' ')" -eq 1 ] || { echo "FAIL: the second run installed again"; return 1; }
}

check_second_run_after_a_failed_pull() { # <dir>
  prepare_tree "$1" nolock clean || return 1
  commit_file "$MAIN" local-only || return 1
  clean_up
  [ "$STATUS" -eq 1 ] || { echo "FAIL: a failed pull exited $STATUS: $OUT"; return 1; }
  git -C "$MAIN" reset -q --hard "$OLD_SHA" || return 1
  clean_up
  succeeded && branch_removed && main_is_pulled
}

check_stop_on_tree_state() { # <dir> <state> <exit> <reason> [check]
  prepare_tree "$1" lock "$2" || return 1
  if [ "${5:-}" = check ]; then stops_untouched "$3" "$4" --check "$TREE"; else stops_untouched "$3" "$4"; fi
}

check_dirty_stop_prints_the_way_on() { # <dir>
  prepare_tree "$1" lock dirty || return 1
  stops_untouched 1 " M feature" || return 1
  says "Next step:" && says "git worktree remove --force $(printf '%q' "$(cd "$TREE" && pwd -P)")" && says "git branch -D $BRANCH" || return 1
  grep -F "$(cd "$TREE" && pwd -P)"$'\t'"$BRANCH"$'\t' "$MAIN/.gaia/local/kept-worktrees.tsv" | grep -qE $'\t7$' \
    || { echo "FAIL: the dirty tree is not in the ledger with its pull request"; return 1; }
}

# The printed way to keep the work has to clear the stop, and lose nothing.
check_printed_rename_clears_the_stop() { # <dir> <state> <file the tree holds>
  local command
  prepare_tree "$1" nolock "$2" || return 1
  clean_up
  [ "$STATUS" -eq 1 ] || { echo "FAIL: exit $STATUS: $OUT"; return 1; }
  command=$(printf '%s\n' "$OUT" | sed -n 's/^Next step:.*`\(git branch -m [^`]*\) <new name>`.*/\1/p')
  [ -n "$command" ] || { echo "FAIL: no rename command: $OUT"; return 1; }
  (cd "$MAIN" && bash -c "$command kept-work") || { echo "FAIL: does not run: $command"; return 1; }
  clean_up
  succeeded && main_is_pulled || return 1
  ref_exists "refs/heads/$BRANCH" && { echo "FAIL: the merged branch survives"; return 1; }
  [ "$(git -C "$TREE" symbolic-ref --short HEAD)" = kept-work ] || { echo "FAIL: the tree is not on the new branch"; return 1; }
  [ "$2" != dirty ] || grep -Fq 'unsaved edit' "$TREE/$3" || { echo "FAIL: the edit is gone"; return 1; }
  [ -e "$TREE/$3" ] || { echo "FAIL: $3 is gone"; return 1; }
}

check_stop_on_unmerged_pull_request() { # <dir> <OPEN|CLOSED> [check]
  prepare_tree "$1" lock clean || return 1
  gh_answers "$2" "$BRANCH" "$(git -C "$MAIN" rev-parse "refs/heads/$BRANCH")"
  if [ "${3:-}" = check ]; then stops_untouched 1 "is $2, not MERGED" --check "$TREE"; else stops_untouched 1 "is $2, not MERGED"; fi
}

check_stop_when_gh_cannot_answer() { # <dir>
  prepare_tree "$1" lock clean || return 1
  rm "$GH_ANSWER" || return 1
  stops_untouched 2 "cannot be read, so the merge cannot be confirmed"
}

check_stop_on_a_branch_named_as_the_default() { # <dir>
  make_fixture "$1" feat-merged || return 1
  gh_answers MERGED "$FIXTURE_DEFAULT" "$OLD_SHA"
  stops_untouched 1 "which is this repository's default branch"
}

check_stop_when_the_merged_head_is_unavailable() { # <dir>
  prepare_tree "$1" lock clean || return 1
  gh_answers MERGED "$BRANCH" 1111111111111111111111111111111111111111
  stops_untouched 1 "cannot be compared"
}

check_stop_when_the_checked_tree_is_another_one() { # <dir>
  prepare_tree "$1" lock clean || return 1
  git -C "$MAIN" worktree add -q -b another "$1/another-tree" "$OLD_SHA" || return 1
  stops_untouched 1 "does not have $BRANCH" --check "$1/another-tree"
}

check_stop_on_a_locked_tree() { # <dir>
  prepare_tree "$1" lock clean || return 1
  git -C "$MAIN" worktree lock --reason 'claude session' "$TREE" || return 1
  stops_untouched 1 "The branch was not deleted"
}

# A directory that cannot be written to makes git fail partway through the
# delete, as a process still writing into the tree does.
check_stop_on_a_partly_removed_tree() { # <dir>
  prepare_tree "$1" lock ignored || return 1
  chmod a-w "$TREE/node_modules" || return 1
  clean_up
  chmod u+w "$TREE/node_modules" || return 1
  [ "$STATUS" -eq 1 ] || { echo "FAIL: exit $STATUS: $OUT"; return 1; }
  [ -e "$TREE/node_modules/pkg.js" ] || { echo "FAIL: nothing was left on disk: $OUT"; return 1; }
  ref_exists "refs/heads/$BRANCH" || { echo "FAIL: the branch was deleted"; return 1; }
  says "git no longer lists the worktree at $(cd "$TREE" && pwd -P)" && says "delete it by hand" && no_removal_claimed
}

check_feature_stop_when_a_linked_tree_holds_the_default() { # <dir>
  make_fixture "$1" feat-merged || return 1
  git -C "$MAIN" checkout -q "$BRANCH" || return 1
  git -C "$MAIN" worktree add -q "$1/linked-main" "$FIXTURE_DEFAULT" || return 1
  stops_untouched 1 "linked worktree holds $FIXTURE_DEFAULT"
}

check_feature_stop_on_uncommitted_edit() { # <dir>
  make_fixture "$1" feat-merged || return 1
  git -C "$MAIN" checkout -q "$BRANCH" || return 1
  printf 'unsaved edit\n' >>"$MAIN/base" || return 1
  stops_untouched 1 "with uncommitted changes"
}

check_feature_stop_on_unmerged_commit() { # <dir>
  make_fixture "$1" feat-merged || return 1
  git -C "$MAIN" checkout -q "$BRANCH" || return 1
  commit_file "$MAIN" local-only || return 1
  stops_untouched 1 "add local-only" || return 1
  says "holds work that was not merged"
}

check_install() { # <dir> <path|name> <lock|nolock>
  local expected
  prepare_tree "$1" "$3" clean || return 1
  clean_up_by "$2" || return 1
  succeeded && branch_removed || return 1
  if [ "$3" = nolock ]; then
    [ ! -s "$PNPM_LOG" ] || { echo "FAIL: pnpm was called without a lockfile change: $(cat "$PNPM_LOG")"; return 1; }
    return 0
  fi
  expected="$(cd "$MAIN" && pwd -P)|install --frozen-lockfile"
  [ "$(wc -l <"$PNPM_LOG" | tr -d ' ')" -eq 1 ] || { echo "FAIL: pnpm was not called once: $(cat "$PNPM_LOG")"; return 1; }
  grep -Fq -- "$expected" "$PNPM_LOG" || { echo "FAIL: pnpm was not called as '$expected': $(cat "$PNPM_LOG")"; return 1; }
}

check_failed_install_is_reported() { # <dir>
  export PNPM_STUB_EXIT=1
  prepare_tree "$1" lock clean || return 1
  clean_up
  [ "$STATUS" -eq 1 ] || { echo "FAIL: a failed install exited $STATUS: $OUT"; return 1; }
  says "The install failed" && says "install --frozen-lockfile" && branch_removed && main_is_pulled
}

# The second run pulls nothing, so only the installed state can show that the
# first run's install is still owed.
check_second_run_after_a_failed_install() { # <dir>
  export PNPM_STUB_EXIT=1
  prepare_tree "$1" lock clean || return 1
  mkdir "$MAIN/node_modules" || return 1
  printf 'node_modules/\n' >>"$MAIN/.git/info/exclude" || return 1
  clean_up
  [ "$STATUS" -eq 1 ] || { echo "FAIL: a failed install exited $STATUS: $OUT"; return 1; }
  export PNPM_STUB_EXIT=0
  clean_up
  succeeded || return 1
  [ "$(wc -l <"$PNPM_LOG" | tr -d ' ')" -eq 2 ] || { echo "FAIL: the second run did not install: $OUT"; return 1; }
  touch -t 203801010000 "$MAIN/node_modules/.modules.yaml" || return 1
  clean_up
  succeeded || return 1
  [ "$(wc -l <"$PNPM_LOG" | tr -d ' ')" -eq 2 ] || { echo "FAIL: an up-to-date checkout was installed again"; return 1; }
}

check_second_run_without_an_installed_folder() { # <dir>
  export PNPM_STUB_EXIT=1
  prepare_tree "$1" lock clean || return 1
  clean_up
  [ "$STATUS" -eq 1 ] || { echo "FAIL: a failed install exited $STATUS: $OUT"; return 1; }
  export PNPM_STUB_EXIT=0
  clean_up
  succeeded && says "Its dependencies are not installed" && says "install --frozen-lockfile"
}

# The printed check has to see a file that git's config hides, because the
# printed removal deletes it without a word.
check_unmatched_tree_is_reported() { # <dir> <detached|renamed>
  local command
  prepare_tree "$1" nolock untracked-hidden || return 1
  if [ "$2" = detached ]; then
    git -C "$TREE" checkout -q --detach || return 1
  else
    git -C "$TREE" branch -q -m another-name || return 1
  fi
  clean_up
  succeeded || return 1
  [ -e "$TREE/feature" ] || { echo "FAIL: the unmatched worktree was removed"; return 1; }
  says "Left in place: the worktree at $(cd "$TREE" && pwd -P)" || return 1
  says "worktree-removal-check.sh --tree $(printf '%q' "$(cd "$TREE" && pwd -P)")" || return 1
  command=$(printf '%s\n' "$OUT" | sed -n 's/^Left in place:.*run `\(bash [^`]*\)`.*/\1/p')
  [ -n "$command" ] || { echo "FAIL: no check command: $OUT"; return 1; }
  STATUS=0
  OUT=$(cd "$MAIN" && bash -c "$command" 2>&1) || STATUS=$?
  [ "$STATUS" -eq 1 ] || { echo "FAIL: the printed check exited $STATUS: $OUT"; return 1; }
  says "?? stray-notes.txt"
}

check_unmatched_tree_with_no_folder() { # <dir>
  local command tree_path
  prepare_tree "$1" nolock clean || return 1
  git -C "$TREE" checkout -q --detach || return 1
  tree_path=$(cd "$TREE" && pwd -P)
  rm -rf "$TREE"
  clean_up
  succeeded && says "its folder is gone" || return 1
  grep -qF 'worktree-removal-check.sh' <<<"$OUT" && { echo "FAIL: a check that cannot run is printed: $OUT"; return 1; }
  # shellcheck disable=SC2016 # the backticks are matched, not run
  command=$(printf '%s\n' "$OUT" | sed -n 's/^Left in place:.*`\(git worktree remove [^`]*\)`\.$/\1/p')
  [ -n "$command" ] || { echo "FAIL: no removal command: $OUT"; return 1; }
  (cd "$MAIN" && bash -c "$command") || { echo "FAIL: does not run: $command"; return 1; }
  git -C "$MAIN" worktree list --porcelain | grep -qxF "worktree $tree_path" && { echo "FAIL: the entry survives: $command"; return 1; }
  true
}

check_unmerged_stop_is_recorded() { # <dir>
  prepare_tree "$1" nolock unpushed || return 1
  clean_up
  [ "$STATUS" -eq 1 ] || { echo "FAIL: exit $STATUS: $OUT"; return 1; }
  grep -F "$(cd "$TREE" && pwd -P)"$'\t'"$BRANCH"$'\t' "$MAIN/.gaia/local/kept-worktrees.tsv" | grep -qE $'\t[0-9]+$' \
    || { echo "FAIL: the kept tree is not in the ledger with its pull request"; return 1; }
}

check_failed_pull_is_reported() { # <dir>
  prepare_tree "$1" lock clean || return 1
  commit_file "$MAIN" local-only || return 1
  clean_up
  [ "$STATUS" -eq 1 ] || { echo "FAIL: a failed pull exited $STATUS: $OUT"; return 1; }
  [ ! -s "$PNPM_LOG" ] || { echo "FAIL: pnpm was called after a failed pull: $(cat "$PNPM_LOG")"; return 1; }
  says "The pull failed" && says "no work was lost" && says "merge --ff-only refs/remotes/origin/$FIXTURE_DEFAULT" && says "install --frozen-lockfile" && branch_removed
}

# check_state_pruned <dir> <feature|path>: the merged branch's state is gone
# and an open branch's state is whole.
check_state_pruned() {
  local planted_count
  if [ "$2" = feature ]; then make_fixture "$1" feat-merged || return 1; else prepare_tree "$1" nolock clean || return 1; fi
  git -C "$MAIN" branch feat-open "$OLD_SHA" || return 1
  plant_branch_state feat-merged || return 1
  plant_branch_state feat-open || return 1
  clean_up
  succeeded || return 1
  [ "$(state_remaining feat-merged)" = 0 ] || { echo "FAIL: the merged branch keeps its state"; return 1; }
  branch_state_paths feat-open || return 1
  # shellcheck disable=SC2086 # one path per word, none with spaces
  planted_count=$(set -- $BRANCH_STATE_PATHS; printf '%s' "$#")
  [ "$planted_count" -gt 0 ] || return 1
  [ "$(state_remaining feat-open)" = "$planted_count" ] || { echo "FAIL: the open branch lost state"; return 1; }
}

# run_case <label> <default branch> <origin/HEAD recorded: 1 or empty> <check>
# [check arguments]: runs the check against a fresh fixture directory and fails
# naming the case.
run_case() {
  local label=$1 FIXTURE_DEFAULT=$2 FIXTURE_ORIGIN_HEAD=$3 check=$4
  shift 4
  CASE_NUMBER=$((${CASE_NUMBER:-0} + 1))
  run "$check" "$BATS_TEST_TMPDIR/case-$CASE_NUMBER" "$@"
  [ "$status" -eq 0 ] || { printf 'case failed: %s\n%s\n' "$label" "$output"; return 1; }
}

@test "a merged branch is removed and the default branch pulled, however the run arrives" {
  local arrival state
  run_case "feature branch, main checkout on it" main "" check_feature_branch merged || return 1
  run_case "feature branch, main checkout on the default branch" main "" check_feature_branch default || return 1
  for arrival in path name; do
    for state in clean ignored backup-only tracks-default; do
      run_case "worktree by $arrival, $state" main "" check_worktree "$arrival" "$state" || return 1
    done
  done
  run_case "the tree's own copy of the script" main "" check_run_from_the_trees_own_copy || return 1
  run_case "merged head ahead of the local branch" main "" check_merged_head_ahead_of_the_local_branch || return 1
  run_case "a fork's pull request, the branch at its head" main "" check_fork_branch_at_the_head
}

@test "a second run finishes a partial one or names the install still owed, and repeats nothing" {
  run_case "after a full run" main "" check_second_run_after_a_full_one || return 1
  run_case "after a failed pull" main "" check_second_run_after_a_failed_pull || return 1
  run_case "after a failed install" main "" check_second_run_after_a_failed_install || return 1
  run_case "after a failed install left no folder" main "" check_second_run_without_an_installed_folder || return 1
  run_case "after the tree's directory was deleted by hand" main "" check_tree_directory_already_deleted
}

@test "a worktree the cleanup keeps is named, and one with unmerged commits is recorded" {
  run_case "detached HEAD" main "" check_unmatched_tree_is_reported detached || return 1
  run_case "another branch name" main "" check_unmatched_tree_is_reported renamed || return 1
  run_case "detached HEAD, folder deleted by hand" main "" check_unmatched_tree_with_no_folder || return 1
  run_case "unmerged commit" main "" check_unmerged_stop_is_recorded
}

# bats test_tags=protected
@test "work that was not committed, pushed or merged stops the cleanup with nothing changed" {
  local mode
  for mode in run check; do
    run_case "$mode: untracked file" main "" check_stop_on_tree_state untracked 1 stray-notes.txt "$mode" || return 1
    run_case "$mode: untracked file, hidden by git's config" main "" check_stop_on_tree_state untracked-hidden 1 stray-notes.txt "$mode" || return 1
    run_case "$mode: unmerged commit, the upstream is the default branch" main "" check_stop_on_tree_state tracks-default-and-unmerged 1 "holds work that was not merged" "$mode" || return 1
    run_case "$mode: uncommitted edit" main "" check_stop_on_tree_state dirty 1 " M feature" "$mode" || return 1
    run_case "$mode: unpushed commit" main "" check_stop_on_tree_state unpushed 1 "holds work that was not merged" "$mode" || return 1
    run_case "$mode: unpushed commit, upstream pruned" main "" check_stop_on_tree_state unpushed-and-pruned 1 "holds work that was not merged" "$mode" || return 1
    run_case "$mode: queued merge" main "" check_stop_on_unmerged_pull_request OPEN "$mode" || return 1
    run_case "$mode: closed unmerged" main "" check_stop_on_unmerged_pull_request CLOSED "$mode" || return 1
  done
  run_case "the uncommitted stop prints the removal commands" main "" check_dirty_stop_prints_the_way_on || return 1
  run_case "the printed rename keeps an uncommitted edit" main "" check_printed_rename_clears_the_stop dirty feature || return 1
  run_case "the printed rename keeps an unmerged commit" main "" check_printed_rename_clears_the_stop unpushed local-only || return 1
  run_case "feature branch: uncommitted edit" main "" check_feature_stop_on_uncommitted_edit || return 1
  run_case "feature branch: git status fails" main "" check_stop_when_main_status_fails || return 1
  run_case "feature branch: unmerged commit" main "" check_feature_stop_on_unmerged_commit
}

@test "what the script cannot confirm or must not take stops it with nothing changed" {
  run_case "gh cannot answer" main "" check_stop_when_gh_cannot_answer || return 1
  run_case "the merged head cannot be fetched" main "" check_stop_when_the_merged_head_is_unavailable || return 1
  run_case "the pull request's branch has the default branch's name" main "" check_stop_on_a_branch_named_as_the_default || return 1
  run_case "--check names a tree on another branch" main "" check_stop_when_the_checked_tree_is_another_one || return 1
  run_case "a fork's pull request, a local branch behind its head" main "" check_stop_on_a_fork_branch_behind_the_head || return 1
  run_case "a locked tree" main "" check_stop_on_a_locked_tree || return 1
  run_case "the tree's own copy, with none in the main checkout" main "" check_trees_own_copy_without_one_in_main || return 1
  run_case "a linked worktree holds the default branch" main "" check_feature_stop_when_a_linked_tree_holds_the_default
}

@test "a run from inside the worktree keeps it and prints the command that finishes from the main checkout" {
  run_case "the main checkout's copy, at the tree's root" main "" check_stop_from_inside_the_tree main . || return 1
  run_case "the tree's own copy, in a subdirectory" main "" check_stop_from_inside_the_tree tree node_modules
}

@test "a tree git could only partly delete stops the cleanup and keeps the branch" {
  run_case "a tree git could only partly delete" main "" check_stop_on_a_partly_removed_tree
}

@test "a peer branch in the main checkout is neither moved nor pulled, and the skipped steps are printed" {
  local arrival
  for arrival in feature path name; do
    run_case "$arrival" main "" check_peer_branch_left_alone "$arrival" || return 1
  done
  run_case "detached HEAD" main "" check_detached_main_left_alone
}

@test "a pull that changed the lockfile installs once, and a failed pull or install is reported" {
  local arrival
  for arrival in path name; do
    run_case "$arrival: lockfile changed" main "" check_install "$arrival" lock || return 1
    run_case "$arrival: lockfile unchanged" main "" check_install "$arrival" nolock || return 1
  done
  run_case "feature branch: lockfile changed" main "" check_feature_branch_install || return 1
  run_case "failed install" main "" check_failed_install_is_reported || return 1
  run_case "failed pull" main "" check_failed_pull_is_reported || return 1
  run_case "failed fetch" main "" check_failed_fetch_moves_nothing || return 1
  run_case "another session fetches at the same moment" main "" check_pull_beside_a_second_fetcher || return 1
  run_case "printed commands, a path with a space" main "" check_printed_commands_run_with_a_spaced_path
}

@test "the default branch is resolved: master with no origin/HEAD, and origin/HEAD naming trunk" {
  run_case "master: feature branch" master "" check_feature_branch merged || return 1
  run_case "master: a linked worktree holds it" master "" check_feature_stop_when_a_linked_tree_holds_the_default || return 1
  run_case "master: worktree" master "" check_worktree path clean || return 1
  run_case "master: peer branch" master "" check_peer_branch_left_alone name || return 1
  run_case "trunk: feature branch" trunk 1 check_feature_branch merged || return 1
  run_case "trunk: worktree" trunk 1 check_worktree path clean
}

@test "the merged branch's local state is pruned and an open branch's kept" {
  run_case "feature branch" main "" check_state_pruned feature || return 1
  run_case "worktree" main "" check_state_pruned path
}

@test "a missing or malformed argument is a usage error" {
  local arguments
  make_fixture "$BATS_TEST_TMPDIR/usage" feat-merged || return 1
  for arguments in "" "--pr" "--pr seven" "--pr 7 --check" "--branch feat-merged"; do
    # shellcheck disable=SC2086 # one argument per word
    run bash "$MAIN/.gaia/scripts/merge-cleanup.sh" $arguments
    [ "$status" -eq 2 ] || { printf 'arguments "%s": exit %s\n' "$arguments" "$status"; return 1; }
  done
}
