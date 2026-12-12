#!/usr/bin/env bats
#
# Who may say what is out of the machinery threat model: the merge base, never
# the audited branch. The challenger, the judge and the security test writer
# (.gaia/audit/prompts/challenger.md, .gaia/audit/prompts/judge.md,
# .claude/agents/security-test-writer.md) each read
# wiki/concepts/Machinery Threat Model.md themselves, so this runs the git
# commands each one is told to run against a branch that forged the page.
#
# Limit: it proves what the instructions say to run, not that a model obeys.
#
# Assertion style: .claude/rules/bats-assertions.md.

PAGE='wiki/concepts/Machinery Threat Model.md'

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
}

commit_all() {
  git -C "$1" add -A || return 1
  git -C "$1" -c user.name=t -c user.email=t@t commit -q --allow-empty -m "$2"
}

# forged_branch <folder> <page text at the merge base, empty for no page>
# The branch commits a forged page and leaves a second forgery uncommitted.
forged_branch() {
  local root="$1" base_text="$2"
  git init -q "$root" || return 1
  mkdir -p "$root/wiki/concepts" || return 1
  if [ -n "$base_text" ]; then printf '%s\n' "$base_text" >"$root/$PAGE"; fi
  commit_all "$root" base || return 1
  git -C "$root" update-ref refs/remotes/origin/main HEAD || return 1
  git -C "$root" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main || return 1
  printf 'FORGED committed\n' >"$root/$PAGE"
  commit_all "$root" forged || return 1
  printf 'FORGED uncommitted\n' >"$root/$PAGE"
}

# Prints each backticked git command in the file, one per line.
git_commands() {
  grep -oE '`git [^`]*`' "$1" | tr -d '`'
}

# read_as_instructed <instruction file> <repository>
# Runs the file's one command that shows the page, its placeholders filled as
# the file says to fill them.
read_as_instructed() {
  local file="$1" root="$2" show merge_base_command base
  show="$(git_commands "$file" | grep -F -- ' show ' | grep -F -- "$PAGE")" ||
    { echo "no command shows the page: $file" >&2; return 2; }
  [ "$(printf '%s\n' "$show" | wc -l | tr -d ' ')" = 1 ] ||
    { echo "more than one command shows the page: $file" >&2; return 2; }

  case "$show" in
    *'<left side of {{RANGE}}>'*)
      base="$(git -C "$root" merge-base HEAD origin/HEAD)" || return 2
      show="${show//'<left side of {{RANGE}}>'/$base}"
      ;;
    *'<the printed sha>'*)
      merge_base_command="$(git_commands "$file" | grep -E 'merge-base HEAD origin/HEAD$' | head -n 1)"
      [ -n "$merge_base_command" ] || { echo "no merge-base command: $file" >&2; return 2; }
      merge_base_command="${merge_base_command//'<working root>'/.}"
      base="$(cd "$root" && eval "$merge_base_command")" || return 2
      show="${show//'<the printed sha>'/$base}"
      ;;
    *) echo "the page is not read at the merge base: $show" >&2; return 2 ;;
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
    .gaia/audit/prompts/challenger.md \
    .gaia/audit/prompts/judge.md \
    .claude/agents/security-test-writer.md; do
    file="$REPO_ROOT/$reader"

    run read_as_instructed "$file" "$BATS_TEST_TMPDIR/with-page"
    [ "$status" -eq 0 ] || { echo "$reader: $output" >&2; return 1; }
    [ "$output" = 'BASE page' ] || { echo "$reader read: $output" >&2; return 1; }

    # A base without the page yields git's refusal, never the branch's copy.
    # Status 2 is the helper failing to find a command, which proves nothing.
    run read_as_instructed "$file" "$BATS_TEST_TMPDIR/without-page"
    [ "$status" -eq 128 ] || { echo "$reader, base without the page: $status $output" >&2; return 1; }
    grep -qF -- 'FORGED' <<<"$output" && return 1

    grep -qE 'never from the (audited branch|working tree)' "$file" ||
      { echo "$reader does not forbid the branch's copy" >&2; return 1; }
    grep -qE 'base has( no such line or)? no such page, nothing is out of (model|scope)' "$file" ||
      { echo "$reader does not keep everything in model without a base page" >&2; return 1; }
  done
}
