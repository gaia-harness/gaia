#!/usr/bin/env bats
# The prose-neighbours script: the Markdown lines and code comments outside a
# change that name one of its literals. Each fixture repo is built in
# $BATS_TEST_TMPDIR with a base commit and a change commit.
#
# Assertion style per .claude/rules/bats-assertions.md.

setup() {
  bats_require_minimum_version 1.5.0
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  SCRIPT="$REPO_ROOT/.gaia/scripts/prose-neighbours.mjs"
  REPO="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO"
  git -C "$REPO" init -q
  git -C "$REPO" config user.email test@example.com
  git -C "$REPO" config user.name test
}

# write_file <path> <line>...: writes the lines to the path in $REPO.
write_file() {
  local file="$1"
  shift
  mkdir -p "$REPO/$(dirname "$file")"
  printf '%s\n' "$@" >"$REPO/$file"
}

commit() {
  git -C "$REPO" add -A
  git -C "$REPO" commit -q -m "$1"
}

neighbours() {
  run node "$SCRIPT" --root "$REPO" --range HEAD~1..HEAD "$@"
  [ "$status" -eq 0 ]
}

listed() {
  jq -e --arg file "$1" --argjson line "$2" \
    'any(.neighbours[]; .file == $file and .line == $line)' <<<"$output" >/dev/null
}

@test "a code rename lists the wiki line and the comment still naming the old name" {
  write_file src/limits.ts 'export const readTimeoutSeconds = 30;'
  write_file wiki/Limits.md '# Limits' '' 'The `readTimeoutSeconds` bound is 30 seconds.'
  write_file src/caller.ts '// readTimeoutSeconds bounds the read.' 'const unrelated = readTimeoutSeconds;'
  commit base
  write_file src/limits.ts 'export const readDeadlineSeconds = 30;'
  commit rename

  neighbours
  listed wiki/Limits.md 3
  listed src/caller.ts 1
  # The code line names it too, but it is not prose.
  listed src/caller.ts 2 && return 1
  true
}

@test "a new comment lists the wiki sentence it may contradict" {
  write_file wiki/Gate.md '# Gate' '' 'The `--max-rounds` flag defaults to 3.'
  write_file src/gate.ts 'export const rounds = 3;'
  commit base
  write_file src/gate.ts '// --max-rounds defaults to 2 here.' 'export const rounds = 2;'
  commit comment

  neighbours
  listed wiki/Gate.md 3
}

@test "the change's own lines are not neighbours" {
  write_file wiki/A.md '# A'
  commit base
  write_file wiki/A.md '# A' '' 'Run `scripts/deploy-the-site.sh` first.'
  commit add

  neighbours
  [ "$(jq '.neighbours | length' <<<"$output")" -eq 0 ]
}

@test "a literal in more files than --max-df is not counted" {
  write_file src/a.ts 'export const sharedSetting = 1;'
  write_file wiki/One.md 'Uses `sharedSetting`.'
  write_file wiki/Two.md 'Also `sharedSetting`.'
  write_file wiki/Three.md 'And `sharedSetting`.'
  commit base
  write_file src/a.ts 'export const sharedSetting = 2;'
  commit change

  neighbours --max-df 2
  [ "$(jq '[.literals[] | select(.text == "sharedSetting")][0].counted' <<<"$output")" = false ]
  [ "$(jq '.neighbours | length' <<<"$output")" -eq 0 ]

  neighbours --max-df 3
  listed wiki/One.md 1
}

@test "a common literal matching more text than a buffer holds still lists the rare neighbour" {
  local index
  for index in 1 2 3 4 5 6 7 8 9; do
    write_file "wiki/common-$index.md" 'It waits 4096 times.'
  done
  # 270 MB of matching lines, past the 256 MB one git call may buffer. One long
  # line per file: git grep slows quadratically on many matches in one file.
  awk 'BEGIN { filler = "x"; for (i = 0; i < 20; i++) filler = filler filler; print "4096 " filler }' >"$REPO/wiki/huge-1.md"
  for ((index = 2; index <= 270; index++)); do
    cp "$REPO/wiki/huge-1.md" "$REPO/wiki/huge-$index.md"
  done
  write_file wiki/rare.md 'Uses `readTimeoutSeconds`.'
  write_file src/a.ts 'export const readTimeoutSeconds = 4096;'
  commit base
  write_file src/a.ts 'export const readDeadlineSeconds = 4096;'
  commit rename

  neighbours
  listed wiki/rare.md 1
  [ "$(jq '[.literals[] | select(.text == "4096")][0].counted' <<<"$output")" = false ]
}

@test "a changed page with a space or non-ASCII name still yields its literals and hides its own lines" {
  write_file 'wiki/Merge Flow.md' '# Flow' '' 'Run `old-gate-name` first.'
  write_file 'wiki/Café.md' '# Café' '' 'Then `cafe-bar-open` runs.'
  write_file wiki/Other.md 'Uses `old-gate-name` and `cafe-bar-open`.'
  commit base
  write_file 'wiki/Merge Flow.md' '# Flow' '' 'Run `new-gate-name` first.'
  write_file 'wiki/Café.md' '# Café' '' 'Then `cafe-bar-close` runs, not `cafe-bar-open`.'
  commit rename

  neighbours
  listed wiki/Other.md 1
  listed 'wiki/Merge Flow.md' 3 && return 1
  listed 'wiki/Café.md' 3 && return 1
  true
}

@test "a changed number lists the prose still stating the old one" {
  write_file src/cap.sh 'QUICK_LINE_CAP=40'
  write_file wiki/Cap.md 'A change over 40 lines audits in full.' 'It waits 72h.'
  write_file src/wait.sh 'wait_for 72h'
  commit base
  write_file src/cap.sh 'QUICK_LINE_CAP=30'
  write_file src/wait.sh 'wait_for 24h'
  commit lower

  neighbours
  listed wiki/Cap.md 1
  listed wiki/Cap.md 2
}

@test "a renamed flag lists the help text still printing the old one" {
  write_file src/run.sh 'case "$1" in --first-dispatch) ;; esac'
  write_file src/help.sh 'print_usage() {' "  cat <<'EOF'" '  --first-dispatch  route' 'EOF' '}' 'echo --first-dispatch'
  write_file src/help.ts 'export const HELP_TEXT = `' '  --first-dispatch  route' '`;'
  commit base
  write_file src/run.sh 'case "$1" in --route) ;; esac'
  commit rename

  neighbours
  listed src/help.sh 3
  listed src/help.ts 2
  # An ordinary string is not help text.
  listed src/help.sh 6 && return 1
  true
}

@test "help text under a suffixed name, a heredoc value or a concatenation is read" {
  write_file src/run.sh 'case "$1" in --first-dispatch) ;; esac'
  write_file src/exit.sh 'print_usage_and_exit() {' "  echo '--first-dispatch'" '}'
  write_file src/value.sh "USAGE=\$(cat <<'EOF'" '  --first-dispatch  route' 'EOF' ')'
  write_file src/delimiter.sh 'cat <<USAGE_EOF' '  --first-dispatch  route' 'USAGE_EOF'
  write_file src/screen.ts 'const showHelpScreen = () => {' "  print('--first-dispatch');" '};'
  write_file src/join.ts "const usage = 'Usage: run\\n' +" "  '  --first-dispatch  route\\n';"
  commit base
  write_file src/run.sh 'case "$1" in --route) ;; esac'
  commit rename

  neighbours
  listed src/exit.sh 2
  listed src/value.sh 2
  listed src/delimiter.sh 2
  listed src/screen.ts 2
  listed src/join.ts 2
}

@test "ordinary code after a help-named value or a usage annotation is not help text" {
  write_file src/run.sh 'case "$1" in --first-dispatch) ;; esac'
  write_file src/help.sh 'local show_help=false' 'echo --first-dispatch'
  write_file src/help.ts 'const usage = () => {' '  return 1;' '};' 'run("--first-dispatch");' \
    'function helpFor(x) {' '  run("--first-dispatch");' '}' 'type A = {' '  usage: number;' '  x: "--first-dispatch";' '};'
  commit base
  write_file src/run.sh 'case "$1" in --route) ;; esac'
  commit rename

  neighbours
  [ "$(jq '.neighbours | length' <<<"$output")" -eq 0 ]
}

@test "a changed page whose name git quotes yields its literals and hides its own lines" {
  write_file 'docs/say "hi".md' 'Run `old-gate-name` first.' 'Keep `old-gate-name`.'
  write_file wiki/Other.md 'Uses `old-gate-name`.'
  commit base
  write_file 'docs/say "hi".md' 'Run `new-gate-name` first.' 'Keep `old-gate-name`.'
  commit rename

  neighbours
  listed wiki/Other.md 1
  listed 'docs/say "hi".md' 2
  listed 'docs/say "hi".md' 1 && return 1
  true
}

@test "git settings that reshape diff and grep output leave the list unchanged" {
  write_file src/limits.ts 'export const readTimeoutSeconds = 30;'
  write_file wiki/Limits.md 'The `readTimeoutSeconds` bound.'
  commit base
  write_file src/limits.ts 'export const readDeadlineSeconds = 30;'
  commit rename
  git -C "$REPO" config diff.noprefix true
  git -C "$REPO" config grep.column true

  neighbours
  listed wiki/Limits.md 1
}

@test "diff attributes the tree sets neither convert nor hide the changed lines" {
  write_file .gitattributes '*.ts diff=strip' '*.sh -diff'
  write_file src/limits.ts 'export const readTimeoutSeconds = 30;'
  write_file src/cap.sh 'QUICK_LINE_CAP=40'
  write_file wiki/Limits.md 'The `readTimeoutSeconds` bound.' 'The `QUICK_LINE_CAP` cap.'
  commit base
  write_file src/limits.ts 'export const readDeadlineSeconds = 30;'
  write_file src/cap.sh 'SLOW_LINE_CAP=40'
  commit rename
  git -C "$REPO" config diff.strip.textconv 'sed s/Seconds//g'

  neighbours
  listed wiki/Limits.md 1
  listed wiki/Limits.md 2
}

@test "a range git cannot read exits 3 with nothing on stdout" {
  write_file a.md 'x'
  commit base

  run --separate-stderr node "$SCRIPT" --root "$REPO" --range no-such-ref..HEAD
  [ "$status" -eq 3 ]
  [ -z "$output" ]
}
