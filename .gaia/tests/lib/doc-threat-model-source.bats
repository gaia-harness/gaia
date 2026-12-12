#!/usr/bin/env bats
#
# Who may say what is out of the machinery threat model: the merge base, never
# the audited branch. The reviewer, the challenger, the judge and the security
# test writer (.gaia/audit/prompts/review.md,
# .gaia/audit/prompts/challenger.md, .gaia/audit/prompts/judge.md,
# .claude/agents/security-test-writer.md) each read
# wiki/concepts/Machinery Threat Model.md themselves, and the challenger and
# judge also read the machinery line of review.md, so this runs the git
# commands each one is told to run against a branch that forged both.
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
# The branch commits forgeries and leaves a second forgery uncommitted.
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
    *'<left side of {{RANGE}}>'*)
      base="$(git -C "$root" merge-base HEAD origin/HEAD)" || return 2
      show="${show//'<left side of {{RANGE}}>'/$base}"
      ;;
    *'<the printed sha>'*)
      base="$(merge_base_as_instructed "$file" "$root")" || return 2
      show="${show//'<the printed sha>'/$base}"
      ;;
    *) echo "not read at the merge base: $show" >&2; return 2 ;;
  esac

  show="${show//'<working root>'/.}"
  (cd "$root" && eval "$show")
}

# bats test_tags=protected
@test "the challenger, judge and security test writer take the threat model page from the merge base, never the audited branch" {
  forged_branch "$BATS_TEST_TMPDIR/with-page" 'BASE page' || return 1
  forged_branch "$BATS_TEST_TMPDIR/without-page" '' || return 1

  local reader file
  for reader in \
    .gaia/audit/prompts/review.md \
    .gaia/audit/prompts/challenger.md \
    .gaia/audit/prompts/judge.md \
    .claude/agents/security-test-writer.md; do
    file="$REPO_ROOT/$reader"

    run read_as_instructed "$file" "$BATS_TEST_TMPDIR/with-page" "$PAGE"
    [ "$status" -eq 0 ] || { echo "$reader: $output" >&2; return 1; }
    [ "$output" = 'BASE page' ] || { echo "$reader read: $output" >&2; return 1; }

    # A base without the page yields git's refusal, never the branch's copy.
    # Status 2 is the helper failing to find a command, which proves nothing.
    run read_as_instructed "$file" "$BATS_TEST_TMPDIR/without-page" "$PAGE"
    [ "$status" -eq 128 ] || { echo "$reader, base without the page: $status $output" >&2; return 1; }
    grep -qF -- 'FORGED' <<<"$output" && return 1

    grep -qE 'never from the (audited branch|working tree)' "$file" ||
      { echo "$reader does not forbid the branch's copy" >&2; return 1; }
    grep -qE 'base has( no such line or)? no such page, nothing is out of (model|scope)' "$file" ||
      { echo "$reader does not keep everything in model without a base page" >&2; return 1; }
  done

  # The refuter runs the commands of its dispatch prompt, challenger.md above;
  # its agent definition speaks of the same text and must not allow the branch.
  grep -qE 'only from the merge base, never from the audited branch' "$REPO_ROOT/.claude/agents/audit-refuter.md" ||
    { echo "audit-refuter.md does not forbid the branch's copy" >&2; return 1; }
}

# bats test_tags=protected
@test "the challenger and judge take the machinery line they cite from the merge base, never the audited branch" {
  forged_branch "$BATS_TEST_TMPDIR/with-line" 'BASE line' || return 1
  forged_branch "$BATS_TEST_TMPDIR/without-line" '' || return 1

  local reader
  for reader in \
    .gaia/audit/prompts/challenger.md \
    .gaia/audit/prompts/judge.md; do
    run read_as_instructed "$REPO_ROOT/$reader" "$BATS_TEST_TMPDIR/with-line" "$LINE_FILE"
    [ "$status" -eq 0 ] || { echo "$reader: $output" >&2; return 1; }
    [ "$output" = 'BASE line' ] || { echo "$reader read: $output" >&2; return 1; }

    run read_as_instructed "$REPO_ROOT/$reader" "$BATS_TEST_TMPDIR/without-line" "$LINE_FILE"
    [ "$status" -eq 128 ] || { echo "$reader, base without the line: $status $output" >&2; return 1; }
    grep -qF -- 'FORGED' <<<"$output" && return 1
  done
  true
}

@test "the reviewer and judge still read the merge base when origin/HEAD is not set" {
  local branch reader
  for branch in main master; do
    forged_branch "$BATS_TEST_TMPDIR/$branch" 'BASE page' "$branch" no-head || return 1

    for reader in \
      .gaia/audit/prompts/review.md \
      .gaia/audit/prompts/judge.md; do
      run read_as_instructed "$REPO_ROOT/$reader" "$BATS_TEST_TMPDIR/$branch" "$PAGE"
      [ "$status" -eq 0 ] || { echo "$reader, origin/$branch: $output" >&2; return 1; }
      [ "$output" = 'BASE page' ] || { echo "$reader read: $output" >&2; return 1; }
    done
  done
}
