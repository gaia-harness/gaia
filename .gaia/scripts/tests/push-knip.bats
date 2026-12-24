#!/usr/bin/env bats
#
# Tests for .gaia/scripts/push-knip.sh over a scratch repository with a bare
# origin. A stub pnpm on PATH logs the directory each knip ran in. Each line
# of a package's control files is one finding, an unused export named by the
# line, `<issue type> <parent> <name>` for a member, or `cycles <file> <file>...`
# for a circular dependency: `knip-findings` is ignored, and the merge-base worktree's link to it is skipped, so it models a
# finding only the branch has; `knip-tracked-findings` is committed, so the
# merge-base worktree carries it too. With any line the stub
# prints them as knip's output, writes them as knip's JSON report, and exits 1;
# a `knip-crash` file makes it exit 2 with no report.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/push-knip.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd -P)"
  SCRIPT="$REPO_ROOT/.gaia/scripts/push-knip.sh"
  WORK="$BATS_TEST_TMPDIR/work"
  KNIP_LOG="$BATS_TEST_TMPDIR/knip.log"
  KNIP_FLAG_LOG="$BATS_TEST_TMPDIR/knip-flags.log"
  export KNIP_LOG KNIP_FLAG_LOG
  : >"$KNIP_LOG"
  : >"$KNIP_FLAG_LOG"

  mkdir -p "$BATS_TEST_TMPDIR/bin"
  cat >"$BATS_TEST_TMPDIR/bin/pnpm" <<'EOF'
#!/usr/bin/env bash
case "$1" in --config.*) printf '%s %s\n' "$1" "$3" >>"$KNIP_FLAG_LOG"; shift ;; esac
[ "$1" = -C ] && [ "$3" = knip ] || exit 64
printf '%s\n' "$2" >>"$KNIP_LOG"
if [ -e "$2/knip-crash" ]; then
  printf 'knip: configuration error\n'
  exit 2
fi
if [ -e "$2/knip-reject" ]; then
  printf 'knip: unknown option\n'
  exit 1
fi
report=/dev/null
for argument in "$@"; do
  case "$argument" in json=*) report="${argument#json=}" ;; esac
done
if [ -e "$2/knip-oldflag" ] && [ -n "${report#/dev/null}" ]; then
  printf "Unknown option '--output-file'\n"
  exit 1
fi
if [ -e "$2/knip-plain-crash" ]; then
  printf 'knip: configuration error\n'
  exit 2
fi
control_files=("$2/knip-tracked-findings")
[ -L "$2/knip-findings" ] || control_files+=("$2/knip-findings")
findings="$(cat "${control_files[@]}" 2>/dev/null | sed '/^$/d')"
if [ -z "$findings" ]; then
  printf '{"issues":[]}\n' >"$report"
  exit 0
fi
printf '%s\n' "$findings"
printf '%s\n' "$findings" | jq -R -s -c \
  '{issues: [split("\n") | map(select(length > 0)) | .[] | split(" ")
    | if .[0] == "cycles" then {file: "index.ts", cycles: [.[1:]]}
      elif length == 3 then {file: "index.ts", (.[0]): [{namespace: .[1], name: .[2], line: 1}]}
      else {file: "index.ts", exports: [{name: .[0], line: 1}]} end]}' >"$report"
if [ -e "$2/knip-owners" ] && [ ! -L "$2/knip-owners" ]; then
  jq -c '.issues |= map(.owners = [{name: "@team"}])' "$report" >"$report.owned" && mv "$report.owned" "$report"
fi
exit 1
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/pnpm"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH"

  git init --quiet --initial-branch=main "$WORK"
  git -C "$WORK" config user.email test@example.com
  git -C "$WORK" config user.name Test
  git -C "$WORK" config commit.gpgsign false
  local directory
  for directory in apps/web .gaia/cli; do
    mkdir -p "$WORK/$directory/node_modules/.bin"
    printf '#!/bin/sh\n' >"$WORK/$directory/node_modules/.bin/knip"
    chmod +x "$WORK/$directory/node_modules/.bin/knip"
    printf 'node_modules/\nknip-findings\n' >"$WORK/$directory/.gitignore"
    printf 'export const used = 1;\n' >"$WORK/$directory/index.ts"
  done
  printf 'readme\n' >"$WORK/README.md"
  git -C "$WORK" add -A
  git -C "$WORK" commit --quiet -m main
  git init --quiet --bare --initial-branch=main "$BATS_TEST_TMPDIR/origin.git"
  git -C "$WORK" remote add origin "$BATS_TEST_TMPDIR/origin.git"
  git -C "$WORK" push --quiet origin main
  git -C "$WORK" fetch --quiet origin
  git -C "$WORK" checkout --quiet -b feature
}

# change <path>: append a line to <path> and commit it.
change() {
  mkdir -p "$(dirname "$WORK/$1")"
  printf 'export const added = 2;\n' >>"$WORK/$1"
  git -C "$WORK" add -A
  git -C "$WORK" commit --quiet -m "change $1"
}

push_head() {
  run bash "$SCRIPT" "$WORK" "$(git -C "$WORK" rev-parse HEAD)"
}

# commit_on_main <path> <line>: commit <line> to <path> on main and the
# origin, then bring feature up to it, so the merge base carries it.
commit_on_main() {
  git -C "$WORK" checkout --quiet main
  printf '%s\n' "$2" >>"$WORK/$1"
  git -C "$WORK" add -A
  git -C "$WORK" commit --quiet -m "main: $1"
  git -C "$WORK" push --quiet origin main
  git -C "$WORK" checkout --quiet feature
  git -C "$WORK" merge --quiet --ff-only main
}

# bats test_tags=protected
@test "a branch that changes apps/web runs knip there, and a knip finding fails with knip's own output" {
  change apps/web/index.ts
  push_head
  [ "$status" -eq 0 ]
  [ "$(cat "$KNIP_LOG")" = "$WORK/apps/web" ]
  grep -qF -- "PASS  knip apps/web" <<<"$output"

  : >"$KNIP_LOG"
  printf 'Unused exports (1)\nadded  apps/web/index.ts\n' >"$WORK/apps/web/knip-findings"
  push_head
  [ "$status" -eq 1 ]
  grep -qF -- "Unused exports (1)" <<<"$output"
  grep -qF -- "FAIL  knip apps/web: fix the findings above, commit, and push again; a finding this branch did not cause means a stale install or base (run pnpm install, then merge the default branch)" <<<"$output"
}

@test "a branch that changes .gaia/cli runs knip there and not in apps/web" {
  change .gaia/cli/index.ts
  push_head
  [ "$status" -eq 0 ]
  [ "$(cat "$KNIP_LOG")" = "$WORK/.gaia/cli" ]
}

@test "a branch that changes neither package runs no knip, even after a docs-only commit" {
  change README.md
  push_head
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  [ -z "$output" ]
}

@test "a docs commit on a branch that already changed apps/web still runs knip there" {
  change apps/web/index.ts
  change README.md
  push_head
  [ "$status" -eq 0 ]
  [ "$(cat "$KNIP_LOG")" = "$WORK/apps/web" ]
}

@test "a pushed commit that is not HEAD, or a modified tracked file, skips knip and names CI" {
  change apps/web/index.ts
  local older_sha
  older_sha="$(git -C "$WORK" rev-parse HEAD)"
  change apps/web/other.ts
  run bash "$SCRIPT" "$WORK" "$older_sha"
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  grep -qF -- "SKIP  knip apps/web @${older_sha:0:9}: knip reads the working tree, and that commit is not a clean HEAD; CI runs knip" <<<"$output"

  printf 'more\n' >>"$WORK/apps/web/index.ts"
  push_head
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  grep -qF -- "SKIP  knip apps/web @" <<<"$output"
}

@test "a package whose knip is not installed is skipped with the install step" {
  change apps/web/index.ts
  rm "$WORK/apps/web/node_modules/.bin/knip"
  push_head
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  grep -qF -- "SKIP  knip apps/web: knip is not installed (run pnpm install); CI runs knip" <<<"$output"
}

@test "an untracked file under a package skips its knip and names CI" {
  change apps/web/index.ts
  printf 'export const scratch = 1;\n' >"$WORK/apps/web/scratch.ts"
  push_head
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  grep -qF -- "SKIP  knip apps/web: an untracked file under it is not in the push, and knip would read it; CI runs knip" <<<"$output"
}

@test "with no pnpm on PATH knip is skipped naming pnpm, not the install step" {
  change apps/web/index.ts
  rm "$BATS_TEST_TMPDIR/bin/pnpm"
  local bin_without_pnpm="$BATS_TEST_TMPDIR/bare-bin" tool
  mkdir -p "$bin_without_pnpm"
  for tool in git bash dirname tr cat env; do ln -s "$(command -v "$tool")" "$bin_without_pnpm/$tool"; done
  PATH="$bin_without_pnpm" run bash "$SCRIPT" "$WORK" "$(git -C "$WORK" rev-parse HEAD)"
  [ "$status" -eq 0 ]
  # Only apps/web changed, so a .gaia/cli line means the merge base was not computed.
  grep -qF -- 'SKIP  knip .gaia/cli' <<<"$output" && return 1
  grep -qF -- "SKIP  knip apps/web: pnpm is not on PATH; CI runs knip" <<<"$output"
}

@test "a finding also on the merge base passes as pre-existing, and the base worktree is removed" {
  commit_on_main apps/web/knip-tracked-findings staleOnMain
  change apps/web/index.ts
  push_head
  [ "$status" -eq 0 ]
  grep -qF -- "staleOnMain" <<<"$output"
  grep -qF -- "PRE-EXISTING  knip apps/web: every finding above is also on merge base $(git -C "$WORK" rev-parse --short=9 main), so this branch did not cause it" <<<"$output"
  grep -qF -- 'FAIL  knip' <<<"$output" && return 1
  # knip ran in the checkout, then in the merge-base worktree.
  [ "$(wc -l <"$KNIP_LOG" | tr -d ' ')" -eq 2 ]
  [ "$(git -C "$WORK" worktree list | wc -l | tr -d ' ')" -eq 1 ]
}

@test "a finding absent on the merge base fails and is named, beside a pre-existing one" {
  commit_on_main apps/web/knip-tracked-findings staleOnMain
  change apps/web/index.ts
  printf 'addedOnBranch\n' >"$WORK/apps/web/knip-findings"
  push_head
  [ "$status" -eq 1 ]
  grep -qF -- "  absent on merge base $(git -C "$WORK" rev-parse --short=9 main):" <<<"$output"
  grep -qF -- "    index.ts	exports	addedOnBranch" <<<"$output"
  grep -qF -- "    index.ts	exports	staleOnMain" <<<"$output" && return 1
  grep -qF -- "FAIL  knip apps/web: fix the findings above" <<<"$output"
  [ "$(git -C "$WORK" worktree list | wc -l | tr -d ' ')" -eq 1 ]
}

@test "a member named like one on the merge base but under another parent is new, not pre-existing" {
  commit_on_main apps/web/knip-tracked-findings 'enumMembers Status None'
  change apps/web/index.ts
  printf 'enumMembers Mode None\n' >"$WORK/apps/web/knip-findings"
  push_head
  [ "$status" -eq 1 ]
  grep -qF -- "    index.ts	enumMembers	Mode None" <<<"$output"
  grep -qF -- "PRE-EXISTING" <<<"$output" && return 1
  true
}

@test "a new cycle through the same file as a pre-existing cycle is new, not pre-existing" {
  commit_on_main apps/web/knip-tracked-findings 'cycles a.ts b.ts'
  change apps/web/index.ts
  printf 'cycles a.ts c.ts\n' >"$WORK/apps/web/knip-findings"
  push_head
  [ "$status" -eq 1 ]
  grep -qF -- "    index.ts	cycles	a.ts,c.ts" <<<"$output"
  grep -qF -- "PRE-EXISTING" <<<"$output" && return 1
  true
}

@test "when the merge-base worktree cannot be made, every target with findings names why it was not compared" {
  local real_git
  real_git="$(command -v git)"
  change apps/web/index.ts
  change .gaia/cli/index.ts
  printf 'webOnly\n' >"$WORK/apps/web/knip-findings"
  printf 'cliOnly\n' >"$WORK/.gaia/cli/knip-findings"
  printf '#!/usr/bin/env bash\ncase " $* " in *" worktree add "*) exit 128 ;; esac\nexec %q "$@"\n' "$real_git" >"$BATS_TEST_TMPDIR/bin/git"
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
  push_head
  [ "$status" -eq 1 ]
  [ "$(grep -cF -- "  not compared with the merge base (the merge-base worktree could not be created), so every finding counts" <<<"$output")" -eq 2 ]
}

@test "a finding's code owners are not findings, so an owned pre-existing finding still passes" {
  commit_on_main apps/web/.gitignore 'knip-owners'
  commit_on_main apps/web/knip-tracked-findings 'shared'
  change apps/web/index.ts
  : >"$WORK/apps/web/knip-owners"
  push_head
  [ "$status" -eq 0 ]
  grep -qF -- "PRE-EXISTING  knip apps/web" <<<"$output"
}

@test "a knip that exits without a findings report fails as a crash, not as findings" {
  printf 'knip-crash\n' >>"$WORK/apps/web/.gitignore"
  change apps/web/index.ts
  : >"$WORK/apps/web/knip-crash"
  push_head
  [ "$status" -eq 1 ]
  grep -qF -- "FAIL  knip apps/web: knip exited 2 without a findings report, so it crashed or its configuration is wrong (its output is above); fix that and push again" <<<"$output"
  grep -qF -- 'fix the findings above' <<<"$output" && return 1
  # No comparison ran: knip ran once.
  [ "$(wc -l <"$KNIP_LOG" | tr -d ' ')" -eq 1 ]
}

@test "a knip that exits 1 without writing a report fails as a crash, not as findings" {
  printf 'knip-reject\n' >>"$WORK/apps/web/.gitignore"
  change apps/web/index.ts
  : >"$WORK/apps/web/knip-reject"
  push_head
  [ "$status" -eq 1 ]
  grep -qF -- "FAIL  knip apps/web: knip exited 1 without a findings report, so it crashed or its configuration is wrong" <<<"$output"
  grep -qF -- 'fix the findings above' <<<"$output" && return 1
  [ "$(wc -l <"$KNIP_LOG" | tr -d ' ')" -eq 1 ]
}

@test "a knip that does not know --output-file runs plain and fails on findings without a comparison" {
  printf 'knip-oldflag\nknip-findings\n' >>"$WORK/apps/web/.gitignore"
  change apps/web/index.ts
  : >"$WORK/apps/web/knip-oldflag"
  printf 'oldFlagFinding\n' >"$WORK/apps/web/knip-findings"
  push_head
  [ "$status" -eq 1 ]
  grep -qF -- "this knip does not know --output-file" <<<"$output"
  grep -qF -- "FAIL  knip apps/web: fix the findings above" <<<"$output"
  grep -qF -- "so it crashed" <<<"$output" && return 1
  [ "$(wc -l <"$KNIP_LOG" | tr -d ' ')" -eq 2 ]
}

@test "a knip that does not know --output-file and then crashes fails as a crash, not as findings" {
  printf 'knip-oldflag\nknip-plain-crash\n' >>"$WORK/apps/web/.gitignore"
  change apps/web/index.ts
  : >"$WORK/apps/web/knip-oldflag"
  : >"$WORK/apps/web/knip-plain-crash"
  push_head
  [ "$status" -eq 1 ]
  grep -qF -- "FAIL  knip apps/web: knip exited 2, so it crashed or its configuration is wrong" <<<"$output"
  grep -qF -- 'fix the findings above' <<<"$output" && return 1
  true
}

@test "a failed untracked-file listing skips knip naming git, rather than reading as no untracked file" {
  change apps/web/index.ts
  local real_git
  real_git="$(command -v git)"
  cat >"$BATS_TEST_TMPDIR/bin/git" <<EOF
#!/usr/bin/env bash
case " \$* " in
  *" ls-files --others --exclude-standard -z "*) exit 128 ;;
esac
exec "$real_git" "\$@"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
  push_head
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  grep -qF -- "SKIP  knip apps/web: git could not list the untracked files under it; CI runs knip" <<<"$output"
}

@test "a malformed sha or a missing argument is a usage error" {
  run bash "$SCRIPT" "$WORK" not-a-sha
  [ "$status" -eq 2 ]
  run bash "$SCRIPT" "$WORK"
  [ "$status" -eq 2 ]
}

@test "the merge-base knip runs with pnpm's pre-run install turned off" {
  commit_on_main apps/web/knip-tracked-findings 'shared'
  change apps/web/index.ts
  push_head
  [ "$status" -eq 0 ]
  grep -qF -- "PRE-EXISTING  knip apps/web" <<<"$output"
  # Only the merge-base run carries a --config flag, and it names the base tree.
  [ "$(wc -l <"$KNIP_FLAG_LOG" | tr -d ' ')" -eq 1 ]
  grep -qE -- '^--config\.verify-deps-before-run=false .*/base/apps/web$' "$KNIP_FLAG_LOG"
}

@test "a merge-base knip that fails shows the end of its output" {
  commit_on_main apps/web/knip-crash ''
  git -C "$WORK" rm --quiet apps/web/knip-crash
  git -C "$WORK" commit --quiet -m "drop the crash marker"
  change apps/web/index.ts
  printf 'branchFinding\n' >"$WORK/apps/web/knip-findings"
  push_head
  [ "$status" -eq 1 ]
  grep -qE -- '^  knip on merge base [0-9a-f]{9} exited 2; the end of its output:$' <<<"$output"
  grep -qxF -- "    knip: configuration error" <<<"$output"
  grep -qF -- "not compared with the merge base (knip could not run on merge base" <<<"$output"
}

@test "with no temporary directory knip still runs, without the comparison" {
  change apps/web/index.ts
  printf 'branchFinding\n' >"$WORK/apps/web/knip-findings"
  TMPDIR="$BATS_TEST_TMPDIR/no-such-directory" push_head
  [ "$status" -eq 1 ]
  grep -qF -- "no temporary directory could be made, so knip runs without the merge-base comparison" <<<"$output"
  grep -qF -- "FAIL  knip apps/web: fix the findings above, commit, and push again (not compared with the merge base: make a temporary directory to compare)" <<<"$output"
  grep -qF -- "SKIP" <<<"$output" && return 1
  [ "$(wc -l <"$KNIP_LOG" | tr -d ' ')" -eq 1 ]
}

@test "without jq a knip that exits 1 without writing a report still fails as a crash" {
  . "$REPO_ROOT/.gaia/tests/helpers/path.sh"
  printf 'knip-reject\n' >>"$WORK/apps/web/.gitignore"
  change apps/web/index.ts
  : >"$WORK/apps/web/knip-reject"
  PATH="$(path_shim_without jq)" run bash "$SCRIPT" "$WORK" "$(git -C "$WORK" rev-parse HEAD)"
  [ "$status" -eq 1 ]
  grep -qF -- "FAIL  knip apps/web: knip exited 1 without a findings report, so it crashed or its configuration is wrong" <<<"$output"
  [[ "$output" != *'fix the findings above'* ]]
}

# check_working_tree: the check of the tree before it is committed.
check_working_tree() {
  run bash "$SCRIPT" --working-tree "$WORK"
}

@test "--working-tree fails on a finding in an uncommitted change, and leaves the branch and the index alone" {
  printf 'export const added = 2;\n' >>"$WORK/apps/web/index.ts"
  printf 'addedByEdit\n' >"$WORK/apps/web/knip-findings"
  local head_before status_before
  head_before="$(git -C "$WORK" rev-parse HEAD)"
  status_before="$(git -C "$WORK" status --porcelain)"
  check_working_tree
  [ "$status" -eq 1 ]
  grep -qF -- "    index.ts	exports	addedByEdit" <<<"$output"
  grep -qF -- "FAIL  knip apps/web: fix the findings above; a finding" <<<"$output"
  [ "$(git -C "$WORK" rev-parse HEAD)" = "$head_before" ]
  [ "$(git -C "$WORK" status --porcelain)" = "$status_before" ]
  [ "$(git -C "$WORK" worktree list | wc -l | tr -d ' ')" -eq 1 ]
}

@test "--working-tree runs knip for a change that is only a new, untracked file" {
  printf 'export const helper = 1;\n' >"$WORK/apps/web/helper.ts"
  check_working_tree
  [ "$status" -eq 0 ]
  [ "$(cat "$KNIP_LOG")" = "$(cd "$WORK" && pwd -P)/apps/web" ]
  grep -qF -- "PASS  knip apps/web" <<<"$output"
  [ "$(git -C "$WORK" status --porcelain)" = "?? apps/web/helper.ts" ]
}

@test "--working-tree passes a finding that is also on the merge base, given a relative root" {
  commit_on_main apps/web/knip-tracked-findings staleOnMain
  printf 'export const added = 2;\n' >>"$WORK/apps/web/index.ts"
  run bash -c 'cd "$1" && bash "$2" --working-tree .' check "$WORK" "$SCRIPT"
  [ "$status" -eq 0 ]
  grep -qF -- "PRE-EXISTING  knip apps/web" <<<"$output"
}

@test "--working-tree makes its snapshot with no git identity configured" {
  git -C "$WORK" config --unset user.email
  git -C "$WORK" config --unset user.name
  git -C "$WORK" config user.useConfigOnly true
  printf 'export const added = 2;\n' >>"$WORK/apps/web/index.ts"
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null check_working_tree
  [ "$status" -eq 0 ]
  grep -qF -- "PASS  knip apps/web" <<<"$output"
}

@test "--working-tree skips when git cannot snapshot the tree" {
  printf 'export const added = 2;\n' >>"$WORK/apps/web/index.ts"
  TMPDIR="$BATS_TEST_TMPDIR/no-such-directory" check_working_tree
  [ "$status" -eq 0 ]
  [ ! -s "$KNIP_LOG" ]
  grep -qF -- "SKIP  knip: git could not snapshot the working tree" <<<"$output"
}

@test "--working-tree takes one root and nothing else" {
  run bash "$SCRIPT" --working-tree
  [ "$status" -eq 2 ]
  run bash "$SCRIPT" --working-tree "$WORK" extra
  [ "$status" -eq 2 ]
}
