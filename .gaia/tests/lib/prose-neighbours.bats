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

@test "PascalCase names, two-part kebab names and extensionless paths are literals" {
  # Neither path holds a part that is a literal on its own.
  write_file src/a.ts 'export class FixAbandoned {}' '// update-gaia runs .githooks/precommit and scripts/lib/runner'
  write_file wiki/A.md 'FixAbandoned is thrown.' 'Run update-gaia.' 'See .githooks/precommit.' 'See scripts/lib/runner.'
  commit base
  write_file src/a.ts 'export class FixDropped {}'
  commit rename

  neighbours
  listed wiki/A.md 1
  listed wiki/A.md 2
  listed wiki/A.md 3
  listed wiki/A.md 4
}

@test "only the Unreleased section of CHANGELOG.md is searched" {
  write_file src/a.ts 'export const readTimeoutSeconds = 1;'
  write_file CHANGELOG.md '# Changelog' '' '## [Unreleased]' '' '- Adds `readTimeoutSeconds`.' '' '## [1.0.0]' '' '- Had `readTimeoutSeconds`.'
  commit base
  write_file src/a.ts 'export const readDeadlineSeconds = 1;'
  commit rename

  neighbours
  listed CHANGELOG.md 5
  listed CHANGELOG.md 9 && return 1
  true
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

# fake_grep <script>: puts a `git` first on PATH that sources <script> in place
# of `git grep` and passes every other command to the real git, `git diff` after
# sourcing $BATS_TEST_TMPDIR/diff.sh when a test wrote one.
fake_grep() {
  local real_git
  real_git="$(command -v git)"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  printf '%s\n' "$1" >"$BATS_TEST_TMPDIR/grep.sh"
  cat >"$BATS_TEST_TMPDIR/bin/git" <<SHIM
#!/usr/bin/env bash
case " \$* " in
  *" grep "*) . "$BATS_TEST_TMPDIR/grep.sh"; exit 0 ;;
  *" diff "*) [ ! -f "$BATS_TEST_TMPDIR/diff.sh" ] || . "$BATS_TEST_TMPDIR/diff.sh" ;;
esac
exec "$real_git" "\$@"
SHIM
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH"
}

# A repo whose one change renames a name, for a faked grep to answer over.
renamed_repo() {
  write_file src/a.ts 'export const readTimeoutSeconds = 4096;'
  mkdir -p "$REPO/sub"
  commit base
  write_file src/a.ts 'export const readDeadlineSeconds = 4096;'
  commit rename
}

# pcre_shim <refusal>: puts a `git` first on PATH that logs each grep's mode
# and pattern count to $BATS_TEST_TMPDIR/grep.log, and answers a `-P` grep by
# sourcing <refusal> first, with $patterns the pattern file's line count: the
# refusal exits to refuse, else the real git runs.
pcre_shim() {
  local real_git
  real_git="$(command -v git)"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  printf '%s\n' "$1" >"$BATS_TEST_TMPDIR/refusal.sh"
  cat >"$BATS_TEST_TMPDIR/bin/git" <<SHIM
#!/usr/bin/env bash
case " \$* " in
  *" grep "*)
    mode=F
    patterns=0
    previous=""
    for argument in "\$@"; do
      [ "\$argument" != -P ] || mode=P
      [ "\$previous" != -f ] || patterns="\$(wc -l <"\$argument" | tr -d ' ')"
      previous="\$argument"
    done
    printf '%s %s\n' "\$mode" "\$patterns" >>"$BATS_TEST_TMPDIR/grep.log"
    [ "\$mode" != P ] || . "$BATS_TEST_TMPDIR/refusal.sh"
    ;;
esac
exec "$real_git" "\$@"
SHIM
  chmod +x "$BATS_TEST_TMPDIR/bin/git"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH"
}

# Skips a test that lets the real git run `-P` where that git was built without
# PCRE, whose refusal would add a fixed-string search to the log. On a CI runner
# it fails the test instead.
require_git_pcre() {
  local status=0
  git -C "$REPO" grep -q -P 'x' -- . >/dev/null 2>&1 || status=$?
  [ "$status" -gt 1 ] || return 0
  if [ "${GITHUB_ACTIONS:-}" = true ]; then
    echo "git has no PCRE on a CI runner; the PCRE search would go untested." >&2
    return 1
  fi
  skip "git was built without PCRE"
}

# A rename with a wiki line naming the old name, for the shim tests.
named_rename_repo() {
  write_file src/a.ts 'export const readTimeoutSeconds = 4096;'
  write_file wiki/Limits.md '# Limits' '' 'The `readTimeoutSeconds` bound.'
  commit base
  write_file src/a.ts 'export const readDeadlineSeconds = 4096;'
  commit rename
}

@test "a git built without PCRE falls back to the fixed-string search with the same list" {
  named_rename_repo
  pcre_shim "echo 'fatal: cannot use Perl-compatible regexes when not compiled with USE_LIBPCRE' >&2; exit 128"

  neighbours
  listed wiki/Limits.md 3
  # One refused PCRE try, then the fixed strings.
  [ "$(cut -d' ' -f1 "$BATS_TEST_TMPDIR/grep.log" | tr -d '\n')" = PF ]
}

@test "a pattern git refuses as too large is split in two and searched again" {
  named_rename_repo
  require_git_pcre
  pcre_shim '[ "$patterns" -gt 1 ] || { echo "fatal: pattern too large" >&2; exit 128; }'

  neighbours
  listed wiki/Limits.md 3
  [ "$(tr '\n' , <"$BATS_TEST_TMPDIR/grep.log")" = 'P 1,P 2,' ]
}

@test "a size refusal that quotes the missing-PCRE message still splits" {
  named_rename_repo
  require_git_pcre
  # git prints the pattern in a size refusal, so a changed literal can hold any
  # word of the missing-PCRE message.
  pcre_shim '[ "$patterns" -gt 1 ] || { echo "fatal: In '"'p'"' at 1, '"'(?:USE_LIBPCRE|cannot use Perl-compatible regexes when not compiled with USE_LIBPCRE)'"': too large" >&2; exit 128; }'

  neighbours
  listed wiki/Limits.md 3
  [ "$(tr '\n' , <"$BATS_TEST_TMPDIR/grep.log")" = 'P 1,P 2,' ]
}

@test "a pattern git refuses at every split falls back to the fixed-string search" {
  named_rename_repo
  pcre_shim 'echo "fatal: pattern too large" >&2; exit 128'

  neighbours
  listed wiki/Limits.md 3
  [ "$(tail -n 1 "$BATS_TEST_TMPDIR/grep.log" | cut -d' ' -f1)" = F ]
}

@test "a non-ASCII letter bounds a literal as a word, an ASCII one does not" {
  write_file src/a.ts 'export const readTimeoutSeconds = 1;'
  write_file wiki/Words.md 'éreadTimeoutSecondsé is bounded.' 'xreadTimeoutSeconds is not.' 'readTimeoutSeconds_2 is not.'
  commit base
  write_file src/a.ts 'export const readDeadlineSeconds = 1;'
  commit rename

  neighbours
  listed wiki/Words.md 1
  listed wiki/Words.md 2 && return 1
  listed wiki/Words.md 3 && return 1
  true
}

@test "a literal holding regex syntax compiles in one PCRE search" {
  write_file wiki/Rule.md 'Match `limit(a|b+[0-9]$` first.'
  write_file wiki/Paths.md 'See `limit(a|b+[0-9]$` too.'
  commit base
  write_file wiki/Rule.md 'Match `bound` first.'
  commit rename
  require_git_pcre
  pcre_shim ':'

  neighbours
  listed wiki/Paths.md 1
  # Unescaped, the literal's lone `(` would be refused and searched again.
  [ "$(tr '\n' , <"$BATS_TEST_TMPDIR/grep.log")" = 'P 1,' ]
}

@test "a very long literal is searched, not a crash" {
  write_file wiki/Limits.md 'The limit is 4096.'
  write_file src/a.ts 'export const limit = 4096;'
  commit base
  # More characters than a call stack holds frames, and still a size git takes.
  write_file src/a.ts "export const limit = $(printf '%020000d' 7);"
  commit change

  neighbours
  listed wiki/Limits.md 1
}

@test "thousands of literals that are prefixes of each other are searched, not a crash" {
  write_file wiki/Limits.md 'The limit is 4096.'
  # Removed, so the tree searched does not hold them: git is slow on those lines.
  awk 'BEGIN { print "limit = 4096;"; digits = "777"; for (count = 1; count <= 3000; count++) { digits = digits "7"; print digits } }' >"$REPO/a.txt"
  commit base
  write_file a.txt 'limit = 12345;'
  commit change

  neighbours
  listed wiki/Limits.md 1
}

@test "a common literal matching more text than a buffer holds still lists the rare neighbour" {
  renamed_repo
  # 270 MB of matching rows, past the 256 MB one buffered git call may hold,
  # streamed so no fixture of that size is written to disk.
  fake_grep "$(
    cat <<'GREP'
filler="$(head -c 1048576 /dev/zero | tr '\0' x)"
for ((index = 1; index <= 270; index++)); do
  printf 'wiki/huge-%s.md\x001\x004096 %s\n' "$index" "$filler"
done
printf 'wiki/rare.md\x001\x00Uses `readTimeoutSeconds`.\n'
GREP
  )"

  neighbours
  listed wiki/rare.md 1
  [ "$(jq '[.literals[] | select(.text == "4096")][0].counted' <<<"$output")" = false ]
}

@test "a file that cannot be read mid-stream exits 3 and leaves no pattern folder" {
  renamed_repo
  # `sub` is a directory, so reading it for help text fails while git still runs.
  fake_grep "printf 'sub\x001\x00text\n'; exec sleep 60"
  local scratch="$BATS_TEST_TMPDIR/scratch"
  mkdir -p "$scratch"
  local started="$SECONDS"

  TMPDIR="$scratch" run --separate-stderr node "$SCRIPT" --root "$REPO" --range HEAD~1..HEAD
  [ "$status" -eq 3 ]
  [[ "$stderr" == *"cannot read sub"* ]] || return 1
  [ -z "$(ls "$scratch")" ]
  # An unkilled git would hold the script until its sleep ends.
  [ "$((SECONDS - started))" -lt 30 ]
}

@test "a git grep that never ends is killed at the timeout and exits 3" {
  renamed_repo
  fake_grep 'exec sleep 30'

  run --separate-stderr node "$SCRIPT" --root "$REPO" --range HEAD~1..HEAD --timeout-seconds 5
  [ "$status" -eq 3 ]
  [[ "$stderr" == *"killed by SIGTERM"* ]] || return 1
}

@test "one deadline covers git diff and git grep together" {
  renamed_repo
  # Each call fits the bound alone; the two in a row do not.
  fake_grep 'exec sleep 4'
  printf 'sleep 2\n' >"$BATS_TEST_TMPDIR/diff.sh"

  run --separate-stderr node "$SCRIPT" --root "$REPO" --range HEAD~1..HEAD --timeout-seconds 5
  [ "$status" -eq 3 ]
  [[ "$stderr" == *"killed by SIGTERM"* ]] || return 1
}

@test "a timeout too large for Node's timer is a usage error" {
  run node "$SCRIPT" --root "$REPO" --range HEAD~1..HEAD --timeout-seconds 3000000
  [ "$status" -eq 2 ]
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
