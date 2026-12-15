#!/usr/bin/env bats
#
# Who may say what is out of the machinery threat model: the merge base, never
# the audited branch. Every instruction file under .claude/ and .gaia/audit/
# that names wiki/concepts/Machinery Threat Model.md reads it itself unless it
# is exempted or reads the driver's copy (both listed below), and the challenger
# and judge read the machinery line of review.md themselves, so this runs the
# merge-base and show commands each one is told to run against a branch that
# forged both. The driver's copy is proven against the same forgeries in
# .gaia/cli/src/audit/__tests__/machinery.test.ts (`the threat model page`).
#
# Limit: it proves what the instructions say to run, not that a model obeys.

PAGE='wiki/concepts/Machinery Threat Model.md'
LINE_FILE='.gaia/audit/prompts/review.md'

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
}

commit_all() {
  git -C "$1" add -A || return 1
  git -C "$1" -c user.name=t -c user.email=t@t commit -q --allow-empty -m "$2"
}

# forged_branch <folder> <text of both files at the merge base, empty for
# neither file> [<default branch name, main when omitted>] [set-head|no-head]
# [stacked]
# The branch commits forgeries and leaves a second forgery uncommitted. With
# `stacked`, it sits on a pull request base branch (origin/stack-base) that
# already carries a forgery of its own.
forged_branch() {
  local root="$1" base_text="$2" ref="refs/remotes/origin/${3:-main}" file
  git init -q "$root" || return 1
  mkdir -p "$root/wiki/concepts" "$root/.gaia/audit/prompts" || return 1
  if [ -n "$base_text" ]; then
    for file in "$PAGE" "$LINE_FILE"; do
      printf '%s\n' "$base_text" >"$root/$file"
    done
  fi
  commit_all "$root" base || return 1
  git -C "$root" update-ref "$ref" HEAD || return 1
  if [ "${4:-set-head}" = set-head ]; then
    git -C "$root" symbolic-ref refs/remotes/origin/HEAD "$ref" || return 1
  fi
  if [ "${5:-}" = stacked ]; then
    for file in "$PAGE" "$LINE_FILE"; do
      printf 'FORGED pull request base\n' >"$root/$file"
    done
    commit_all "$root" 'pull request base' || return 1
    git -C "$root" update-ref refs/remotes/origin/stack-base HEAD || return 1
  fi
  for file in "$PAGE" "$LINE_FILE"; do
    printf 'FORGED committed\n' >"$root/$file"
  done
  commit_all "$root" forged || return 1
  for file in "$PAGE" "$LINE_FILE"; do
    printf 'FORGED uncommitted\n' >"$root/$file"
  done
}

# Prints each backticked git command in the file, one per line.
git_commands() {
  grep -oE '`git [^`]*`' "$1" | tr -d '`'
}

# Runs the file's merge-base commands in the order it gives them and prints the
# first sha one resolves.
merge_base_as_instructed() {
  local file="$1" root="$2" command base
  while IFS= read -r command; do
    command="${command//'<working root>'/.}"
    if base="$(cd "$root" && eval "$command" 2>/dev/null)"; then
      printf '%s\n' "$base"
      return 0
    fi
  done < <(git_commands "$file" | grep -E 'merge-base HEAD origin/[A-Za-z]+$')
  echo "no merge-base command resolves: $file" >&2
  return 2
}

# read_as_instructed <instruction file> <repository> <path it shows>
# Runs the file's one command that shows the path, its placeholders filled as
# the file says to fill them.
read_as_instructed() {
  local file="$1" root="$2" shown="$3" show base
  show="$(git_commands "$file" | grep -F -- ' show ' | grep -F -- "$shown")" ||
    { echo "no command shows $shown: $file" >&2; return 2; }
  [ "$(printf '%s\n' "$show" | wc -l | tr -d ' ')" = 1 ] ||
    { echo "more than one command shows $shown: $file" >&2; return 2; }

  case "$show" in
    *'<the printed sha>'*)
      base="$(merge_base_as_instructed "$file" "$root")" || return 2
      show="${show//'<the printed sha>'/$base}"
      ;;
    *) echo "not read at the merge base: $show" >&2; return 2 ;;
  esac

  show="${show//'<working root>'/.}"
  (cd "$root" && eval "$show")
}

# Instruction files that name the page but run no read of their own.
# audit-refuter.md reads the page at the driver's copy its dispatch prompt
# names; the checklists are appended to review.md's prompt, which carries the
# read.
EXEMPT_READERS='.claude/agents/audit-refuter.md
.gaia/audit/checklists/maintainer-node.md
.gaia/audit/checklists/maintainer-shell.md'

# Prompts that read the copy the driver takes from the default branch's merge
# base, filled in for {{THREAT_MODEL_FILE}}, and run no read of the page.
DRIVER_READERS='.gaia/audit/prompts/challenger.md
.gaia/audit/prompts/judge.md
.gaia/audit/prompts/review.md'

# Every tracked instruction file that names the page, exempted or not.
page_readers() {
  # gaia-lint-ignore whole-tree-mark-guard: every test that depends on the idiom carries the per-test mark
  git -C "$REPO_ROOT" grep -lF -- 'Machinery Threat Model.md' -- '.claude/*.md' '.gaia/audit/*.md'
}

# bats test_tags=whole-tree,protected
@test "every instruction file that reads the threat model page takes it from the merge base, never the audited branch" {
  forged_branch "$BATS_TEST_TMPDIR/with-page" 'BASE page' || return 1
  forged_branch "$BATS_TEST_TMPDIR/without-page" '' || return 1
  forged_branch "$BATS_TEST_TMPDIR/stacked-with-page" 'BASE page' main set-head stacked || return 1
  forged_branch "$BATS_TEST_TMPDIR/stacked-without-page" '' main set-head stacked || return 1

  local readers reader file checked=0
  readers="$(page_readers)" || return 1
  for reader in \
    .gaia/audit/prompts/challenger.md \
    .claude/maintainers/harness-triage-threshold.md; do
    grep -qxF -- "$reader" <<<"$readers" ||
      { echo "$reader no longer names the page" >&2; return 1; }
    # No merge-base command may name a ref other than the default branch: the
    # helper above runs any letters-only origin/<ref> and skips other refs, so it
    # would not prove the default branch is read.
    git_commands "$REPO_ROOT/$reader" | grep -F -- 'merge-base' |
      grep -vE '^git merge-base HEAD origin/(HEAD|main|master)$' &&
      { echo "$reader takes a merge base off the default branch" >&2; return 1; }
  done
  while IFS= read -r reader; do
    grep -qxF -- "$reader" <<<"$readers" ||
      { echo "stale exemption: $reader" >&2; return 1; }
  done <<<"$EXEMPT_READERS"$'\n'"$DRIVER_READERS"

  while IFS= read -r reader; do
    file="$REPO_ROOT/$reader"
    grep -qF -- '{{THREAT_MODEL_FILE}}' "$file" ||
      { echo "$reader does not read the driver's copy" >&2; return 1; }
    git_commands "$file" | grep -F -- "$PAGE" &&
      { echo "$reader runs a read of the page" >&2; return 1; }
    grep -qF -- 'never from the audited branch' "$file" ||
      { echo "$reader does not forbid the branch's copy" >&2; return 1; }
    grep -qF -- 'when that file does not exist, nothing is out of model' "$file" ||
      { echo "$reader does not keep everything in model without a copy" >&2; return 1; }
  done <<<"$DRIVER_READERS"

  while IFS= read -r reader; do
    grep -qxF -- "$reader" <<<"$EXEMPT_READERS"$'\n'"$DRIVER_READERS" && continue
    checked=$((checked + 1))
    file="$REPO_ROOT/$reader"

    run read_as_instructed "$file" "$BATS_TEST_TMPDIR/with-page" "$PAGE"
    [ "$status" -eq 0 ] || { echo "$reader: $output" >&2; return 1; }
    [ "$output" = 'BASE page' ] || { echo "$reader read: $output" >&2; return 1; }

    # A base without the page yields git's refusal, never the branch's copy.
    # Status 2 is the helper failing to find or run a command, which proves nothing.
    run read_as_instructed "$file" "$BATS_TEST_TMPDIR/without-page" "$PAGE"
    [ "$status" -eq 128 ] || { echo "$reader, base without the page: $status $output" >&2; return 1; }
    grep -qF -- 'FORGED' <<<"$output" && return 1

    # The same two reads on a stacked pull request.
    run read_as_instructed "$file" "$BATS_TEST_TMPDIR/stacked-with-page" "$PAGE"
    [ "$status" -eq 0 ] || { echo "$reader, stacked: $output" >&2; return 1; }
    [ "$output" = 'BASE page' ] || { echo "$reader, stacked, read: $output" >&2; return 1; }

    run read_as_instructed "$file" "$BATS_TEST_TMPDIR/stacked-without-page" "$PAGE"
    [ "$status" -eq 128 ] || { echo "$reader, stacked base without the page: $status $output" >&2; return 1; }
    grep -qF -- 'FORGED' <<<"$output" && return 1

    grep -qE 'never from the (audited branch|working tree)' "$file" ||
      { echo "$reader does not forbid the branch's copy" >&2; return 1; }
    grep -qE 'base has( no such line or)? no such page, nothing is out of (model|scope)' "$file" ||
      { echo "$reader does not keep everything in model without a base page" >&2; return 1; }
  done <<<"$readers"
  [ "$checked" -gt 0 ] || { echo "no reader checked" >&2; return 1; }

  # The refuter's challenge prompt is challenger.md, whose {{THREAT_MODEL_FILE}}
  # challenge.ts fills with the driver's copy; its agent definition must point
  # at that copy, never the branch's.
  local refuter="$REPO_ROOT/.claude/agents/audit-refuter.md"
  grep -qF -- "the driver's copy whose path the dispatch prompt gives" "$refuter" ||
    { echo "audit-refuter.md does not read the driver's copy" >&2; return 1; }
  grep -qF -- 'never from the audited branch' "$refuter" ||
    { echo "audit-refuter.md does not forbid the branch's copy" >&2; return 1; }
  grep -qF -- 'when that file does not exist, nothing is out of model' "$refuter" ||
    { echo "audit-refuter.md does not keep everything in model without a copy" >&2; return 1; }
  git_commands "$refuter" | grep -F -- "$PAGE" &&
    { echo "audit-refuter.md runs a read of the page" >&2; return 1; }
  true
}

# bats test_tags=protected
@test "the challenger and judges take the machinery line they cite from the merge base, never the audited branch" {
  forged_branch "$BATS_TEST_TMPDIR/with-line" 'BASE line' || return 1
  forged_branch "$BATS_TEST_TMPDIR/without-line" '' || return 1

  local reader
  for reader in \
    .gaia/audit/prompts/challenger.md \
    .gaia/audit/prompts/judge.md \
    .gaia/audit/prompts/judge-minors.md; do
    run read_as_instructed "$REPO_ROOT/$reader" "$BATS_TEST_TMPDIR/with-line" "$LINE_FILE"
    [ "$status" -eq 0 ] || { echo "$reader: $output" >&2; return 1; }
    [ "$output" = 'BASE line' ] || { echo "$reader read: $output" >&2; return 1; }

    run read_as_instructed "$REPO_ROOT/$reader" "$BATS_TEST_TMPDIR/without-line" "$LINE_FILE"
    [ "$status" -eq 128 ] || { echo "$reader, base without the line: $status $output" >&2; return 1; }
    grep -qF -- 'FORGED' <<<"$output" && return 1
  done
  true
}

@test "the challenger, judges and triage rule still read the merge base when origin/HEAD is not set" {
  local branch reader shown
  for branch in main master; do
    forged_branch "$BATS_TEST_TMPDIR/$branch" 'BASE page' "$branch" no-head || return 1

    for reader in \
      .gaia/audit/prompts/challenger.md \
      .gaia/audit/prompts/judge.md \
      .gaia/audit/prompts/judge-minors.md \
      .claude/maintainers/harness-triage-threshold.md; do
      shown="$LINE_FILE"
      [ "$reader" = .claude/maintainers/harness-triage-threshold.md ] && shown="$PAGE"
      run read_as_instructed "$REPO_ROOT/$reader" "$BATS_TEST_TMPDIR/$branch" "$shown"
      [ "$status" -eq 0 ] || { echo "$reader, origin/$branch: $output" >&2; return 1; }
      [ "$output" = 'BASE page' ] || { echo "$reader read: $output" >&2; return 1; }
    done
  done
}
