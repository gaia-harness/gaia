#!/usr/bin/env bats

# Tests for .claude/hooks/block-sensitive-read.sh.
#
# One read-side guard for two path classes. The dotenv class covers the Read
# tool and the Bash readers (including the grep family) against .env and every
# variant (.env.local, .env.*, not .env.example), sourcing, redirection, and
# bare environment dumps (env/printenv). The secret-path class covers the paths
# four Read() deny globs used to hold: *.key, *.pem, any name containing
# "credential" except a TypeScript file, and anything under a
# secrets/ directory. When an input matches
# both classes the dotenv reason is the one emitted.
#
# The guard is heuristic defense-in-depth, not a sandbox: it always exits 0,
# carrying the allow/deny decision in stdout JSON.
#
# The settings.json assertions pin the absence of every Read() deny rule. That
# absence is load-bearing rather than incidental: a single Read() rule re-arms
# Claude Code's bypass-immune deniedPathInsideDirectory circuit breaker, which
# forces a manual approval prompt on every recursive search or copy in the tree.

setup() {
  . "$BATS_TEST_DIRNAME/helpers/read-guard.sh"
  SETTINGS_ABSOLUTE_PATH="${HOOKS_SOURCE_DIRECTORY%/hooks}/settings.json"
}

# Run the hook with lib/reader-operands.sh absent, to exercise the grammar-load
# failure arm.
#
# The hook is COPIED into this test's own temporary directory and driven from
# there, with no library beside it. It must never be exercised by hiding the
# real one: every other suite and the live session's own Read, Grep and Bash calls
# run through the real hook at the identical absolute path, and would see the
# fail-closed deny for the width of the window the library was hidden.
#
# The hook resolves its library as `dirname "${BASH_SOURCE[0]}"/lib`, so a copy
# in a directory with an empty lib/ beside it reaches for a file that is not
# there, which is the missing-library arm exactly. The directory is created and
# left empty rather than omitted so the arm under test is the absent FILE rather
# than an unresolvable lib dir; both deny, and pinning the narrower one is what
# makes this a test of the probe instead of a test of `cd`.
run_hook_without_library() {
  local json directory command_line="${1:-cat README.md}"
  directory="$BATS_TEST_TMPDIR/nolib"
  mkdir -p "$directory/lib"
  cp "$HOOK_ABSOLUTE_PATH" "$directory/"
  json=$(jq -n --arg command "$command_line" '{tool_name: "Bash", tool_input: {command: $command}}')
  invoke_hook "$json" "$directory/$(basename "$HOOK_ABSOLUTE_PATH")"
}

# run_settings_row <label> <jq expression>: the expression holds over settings.json.
run_settings_row() {
  run jq -e "$2" "$SETTINGS_ABSOLUTE_PATH"
  [ "$status" -eq 0 ] || { echo "case $1: settings.json fails: $2"; return 1; }
}

# --- Read-tool denies ---

# bats test_tags=protected
@test "Read a nested packages/api/.env.production is denied" {
  run_hook_read "packages/api/.env.production"
  assert_denied_by_json
}

# --- Bash denies: readers, residual read paths and shell forms ---
#
# The segment walk splits on each of `|`, `&`, `;`, `(` and `)`, so it covers
# &&, ; and || and reaches into `$(...)`. `.env*`, `.env.*` and `.env?` each expand
# to dotenv files in the directory, so they read the same bytes the literal path
# does; the predicate once matched only the literal spellings with a regex no
# metacharacter satisfies, so the globs were allowed while `cat .env` was denied.
# The single-quoted rows are deliberate: the payload must reach the hook
# verbatim so it classifies the literal command text.
@test "a dotenv read through a reader command or a shell form is denied" {
  local row
  # shellcheck disable=SC2016
  for row in \
    "Bash|deny|cat .env.local" \
    "Bash|deny|cat packages/api/.env.production" \
    "Bash|deny|source .env" \
    "Bash|deny|. ./.env" \
    'Bash|deny|x=$(<.env)' \
    "Bash|deny|xxd .env" \
    "Bash|deny|true && cat .env.local" \
    "Bash|deny|cd /tmp; cat .env.local" \
    "Bash|deny|false || cat .env.local" \
    'Bash|deny|x=$(cat .env)' \
    'Bash|deny|cat .env*' \
    'Bash|deny|cat .env.*' \
    'Bash|deny|cat .env?'; do
    run_verdict_row "$row" || return 1
  done
}

# --- Bash denies: bare environment dumps ---

@test "printenv NODE_ENV is denied (printenv has no runner form)" {
  run_hook_bash "printenv NODE_ENV"
  assert_denied_by_json
}

# --- Bash: shell control structures and variables ---
#
# A segment opening with a shell reserved word (a loop or conditional keyword,
# a group's `{`, `!`, `time`) runs the command after it, so that command is
# judged as if it opened the segment. A variable's value is never resolved: a
# read through one is judged on the reference's text alone.
# bats test_tags=protected
@test "a read inside a shell control structure is denied" {
  local row
  # shellcheck disable=SC2016
  for row in \
    "Bash|deny|for f in a.txt; do cat .env.local; done" \
    "Bash|deny|if true; then cat .env; fi" \
    "Bash|deny|if cat .env; then :; fi" \
    "Bash|deny|while cat .env; do :; done" \
    "Bash|deny|if false; then :; elif cat .env; then :; fi" \
    "Bash|deny|until cat .env; do :; done" \
    "Bash|deny|if false; then :; else cat .env; fi" \
    "Bash|deny|{ cat .env; }" \
    "Bash|deny|! cat .env" \
    "Bash|deny|time cat .env" \
    "Bash|deny|time -p cat .env" \
    "Bash|deny|while true; do printenv; done" \
    "Bash|deny|for f in a.txt; do head -1 certs/dev.key; done" \
    "Bash|deny|for f in a.txt; do while true; do cat .env; done; done"; do
    run_verdict_row "$row" || return 1
  done
}

@test "a loop whose word list and body sit on their own lines is judged the same" {
  run_hook_bash "$(printf 'for f in a.txt\ndo\n  cat .env.local\ndone')"
  assert_denied_by_json
}

# bats test_tags=protected
@test "a read wrapped over lines with a backslash is denied, and an ordinary wrapped command is allowed" {
  local row wrap=$'\\\n'
  for row in \
    "Bash|deny|grep -n TOKEN $wrap  .env" \
    "Bash|deny|cat notes.txt $wrap  notes.md $wrap  .env.local" \
    "Bash|deny|cat .e${wrap}nv" \
    "Bash|deny|cat .env$wrap" \
    "Bash|deny|head -1 $wrap  certs/server.key | wc -l" \
    "Bash|deny|cat <$wrap .env" \
    "Bash|deny|cat notes.txt $wrap  >| out.txt certs/server.key" \
    "Bash|deny|cat > notes.md <<'EOF'"$'\nplain text\nEOF\n'"cat $wrap  .env" \
    "Bash|deny|git commit $wrap  -F - <<'EOF'"$'\nplain text\nEOF\n'"cat $wrap  .env" \
    "Bash|allow|cat > notes.md <<'EOF'"$'\n'"cat $wrap  .env \\"$'\nEOF' \
    "Bash|allow|grep -n TOKEN $wrap  .env.example" \
    "Bash|allow|grep -n $wrap  '.env' .gitignore" \
    "Bash|allow|grep -rn dotenv $wrap  scripts/ # skips .env" \
    "Bash|allow|cat notes.txt $wrap  # not $wrap" \
    "Bash|deny|cat notes.txt $wrap  .env # the local one" \
    "Bash|deny|grep '# note' $wrap  .env" \
    "Bash|allow|sed -e 's/a/b/' $wrap  -e '/secrets/d' notes.txt" \
    "Bash|deny|sed -e 's/a/b/' $wrap  certs/server.key" \
    "Bash|allow|cat README.md && $wrap  ls .env" \
    "Bash|allow|cat $wrap  > notes.md <<'EOF'"$'\n'"cat $wrap  .env"$'\nEOF' \
    "Bash|allow|git commit $wrap  -F - <<'EOF'"$'\n'"cat $wrap  .env"$'\nEOF' \
    "Bash|deny|bash $wrap  -s <<'EOF'"$'\n'"cat $wrap  .env"$'\nEOF'; do
    run_verdict_row "$row" || return 1
  done
}

# Here bash ends the line at the newline, so the next line is its own command.
# bats test_tags=protected
@test "the line after a comment or an escaped backslash is judged as its own command" {
  local ending wrap=$'\\\n'
  for ending in '# a note \' "echo \"it's\" ; # a note \\" '  # a note \' 'cat notes.txt # a note \' "cat \$'it\\'s' # a note \\" "cat notes.txt $wrap  # a note \\" 'cat notes.txt \\'; do
    run_verdict_row "Bash|deny|$ending"$'\ncat .env' || return 1
    run_verdict_row "Bash|deny|$ending"$'\n'"cat $wrap  .env" || return 1
    run_verdict_row "Bash|allow|$ending"$'\nls .env' || return 1
  done
}

# bats test_tags=protected
@test "a # inside a word or a quoted string does not end a wrapped read" {
  local start wrap=$'\\\n'
  for start in 'grep a#b' "grep '# note'" 'grep "a # b"' 'grep \# notes.txt' 'cat `# the notes`' 'echo $(ls)#b ; cat' "grep a$wrap#b" 'grep "a \" # b"' "echo \$\$'a\\' ; cat 'a # b'" "awk '{ # x'"; do
    run_verdict_row "Bash|deny|$start $wrap  notes.txt .env" || return 1
  done
}

# A bash 3.2 hook that dies is a non-blocking error, so a long run of
# assignments ahead of a read must still end in a deny. Claude Code runs hooks
# under the first bash on PATH; a stock macOS /bin/bash is 3.2, so the second
# leg runs there and is skipped where /bin/bash is not bash 3 (CI's Linux
# runners).
@test "a read after 300 assignments is denied" {
  local command='true' index json
  for index in $(seq 1 300); do command="$command; v$index=src/file$index.ts"; done
  command="$command; cat .env.local"
  run_hook_bash "$command"
  assert_denied_by_json

  # shellcheck disable=SC2016 # expanded by the bash being probed
  [ "$(/bin/bash -c 'echo "${BASH_VERSINFO[0]}"' 2>/dev/null)" = 3 ] || skip '/bin/bash is not bash 3'
  json=$(jq -n --arg command "$command" '{tool_name: "Bash", tool_input: {command: $command}}')
  run /bin/bash -c 'printf %s "$1" | /bin/bash "$2"' _ "$json" "$HOOK_ABSOLUTE_PATH"
  assert_denied_by_json
}

@test "a control structure or variable that reads an ordinary file, or nothing, is allowed" {
  local row
  # shellcheck disable=SC2016
  for row in \
    'Bash|allow|cat a.txt b.txt' \
    'Bash|allow|for f in a.txt b.txt; do cat "$f"; done' \
    'Bash|allow|f=README.md; cat "$f"' \
    'Bash|allow|for f in .env.local; do echo "$f"; done' \
    'Bash|allow|f=.env.local; grep "$f" .gitignore' \
    "Bash|allow|if grep -q x README.md; then cat notes.txt; else echo no; fi" \
    'Bash|allow|while read -r line; do echo "$line"; done < notes.txt' \
    "Bash|allow|if false; then :; elif cat README.md; then :; fi" \
    "Bash|allow|until true; do :; done" \
    "Bash|allow|time ls -la" \
    "Bash|allow|time cat README.md" \
    "Bash|allow|! grep -q x README.md" \
    "Bash|allow|{ cat README.md; }" \
    "Bash|allow|time -p ls -la" \
    "Bash|allow|! true" \
    "Bash|allow|{ echo hi; }"; do
    run_verdict_row "$row" || return 1
  done
}

# bats test_tags=protected
@test "a protected path quoted in part is denied" {
  local command
  # shellcheck disable=SC2016
  for command in \
    'cat "$directory"/".env"' \
    'cat ".env".local' \
    "head -3 '.env'.local" \
    'cat < "$directory"/".env"' \
    'grep TOKEN "$directory"/"secrets"/prod.json' \
    'cat server."key"' \
    'cat "$directory"/mode=test/".env"' \
    "sed -n 1p config/'.env'.local" \
    "awk 1 \"\$directory\"/'.env'" \
    'sed -n 1,3p "$directory"/".env"' \
    'grep -c "(TOKEN)" < "$directory"/".env"' \
    "grep -c 'a|b' < \"\$directory\"/'.env'" \
    'grep -c "a;b" < "$directory"/".env"' \
    "grep -c 'a&b' < \"\$directory\"/'.env'" \
    'grep -c "(" < "$directory"/".env"' \
    'grep -c "b)" < "$directory"/".env"' \
    $'grep -c "a\nb" < "$directory"/".env"' \
    'grep -c "a;b" < "$directory"/"secrets"/prod.json' \
    'echo "a;b"; cat < "$directory"/".env"'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
  # The walk reads a word in pieces of 200 characters: here the backslash ends
  # one and the quote it escapes would open the next.
  run_verdict_row "Bash|deny|cat $(printf 'a%.0s' {1..199})\\\"/\".env\""
}

# bats test_tags=protected
@test "a quoted protected word in program text, a setting, a write target or a longer string is allowed, and a file beside it is denied" {
  local command
  # shellcheck disable=SC2016
  for command in \
    "sed 's/\"secrets\"/x/' notes.txt" \
    "sed 's|/\"secrets\"/|'\"\$directory\"'|' notes.txt" \
    "sed -e 's/a/b/' -e 's/\"secrets\"/x/' notes.txt" \
    "awk '/a/ || /\"secrets\"/ { print }' notes.txt" \
    "awk '\$1 < /\"secrets\"/ { print }' notes.txt" \
    'awk -v file="packages/api/.env" "{ print file }" notes.txt' \
    'nl -s/"secrets"/ notes.txt' \
    'awk 1 file=/"secrets"/ notes.txt' \
    'cat .env.example > "$directory"/".env"' \
    "grep 'a /\"secrets\"/ b' notes.txt" \
    'grep -rn "GitHub Secrets page" docs/' \
    'grep -rn "if entry.Key == nil" src/' \
    'grep -e "GitHub Secrets page" docs/' \
    'rg --regexp="GitHub Secrets page" docs/' \
    'grep -rne"GitHub Secrets page" docs/' \
    'grep -rn "use -g Secrets here" docs' \
    'grep -rn "pass --include Secrets now" docs' \
    'grep -rn "a > Secrets now" docs' \
    'grep -rn "<Secrets />" app' \
    "grep -rn '<Secrets />' app" \
    'git commit -m "feat: render <Secrets /> panel"' \
    'grep -rn "the <.ENV> placeholder" docs/' \
    "git commit -m 'docs: name the <SERVER.KEY> placeholder'" \
    'grep "set .ENV here" notes.txt' \
    'rg "set .ENV here" notes.txt' \
    'grep -e "open SERVER.KEY now" notes.txt' \
    "grep --regexp 'the Secrets/ folder' notes.txt" \
    'rg --regexp="set .ENV here" notes.txt' \
    'grep -rne"open SERVER.KEY now" notes.txt'; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
  # A file after a quoted pattern, or after a quoted `<` and a blank, is a path,
  # judged in any letter case. A continuation word, or a word glued to a quoted
  # `<`, is judged only when spelled exactly as a protected path.
  for command in \
    'grep "a b" .ENV' \
    'rg "a b" .ENV' \
    "grep 'a b c' certs/SERVER.KEY" \
    'grep -e "a b" certs/SERVER.KEY' \
    'grep --regexp "a b" Secrets/prod.json' \
    'rg --regexp="a b" .ENV' \
    'grep -rne"a b" certs/SERVER.KEY' \
    'grep -n -- "a b" .ENV' \
    "bash -c 'cat < .ENV -n'" \
    'bash -c "grep x < Secrets/prod.json"' \
    'grep "see .env now" notes.txt' \
    'grep -e "open server.key now" notes.txt' \
    'rg --regexp="the secrets/ folder" notes.txt' \
    'grep -rn "the <.env placeholder" docs/' \
    "git commit -m 'docs: name the <server.key placeholder'"; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
}

# bats test_tags=protected
@test "a trailing comment and an rg pattern after a value flag count letter case, and a file beside them does not" {
  local command
  for command in \
    'cat notes.txt # the Secrets section' \
    'grep -n token notes.txt # skips Secrets' \
    'sed -n 1,5p notes.txt # the Secrets section' \
    'head -5 README.md  # Secrets' \
    'diff a b # .ENV' \
    'cat notes.txt # See .Env.Local' \
    'cat notes.txt # SERVER.KEY' \
    'cat notes.txt # Server.PEM' \
    'cat notes.txt # the SECRETS/ folder' \
    "rg --color never 'Secrets' docs" \
    "rg --color never 'GitHub Secrets page' docs" \
    'rg -j 4 Secrets docs' \
    'rg -M 200 Secrets docs' \
    'rg -E utf-8 Secrets docs' \
    'rg -r X Secrets docs' \
    'rg -T js Secrets docs'; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
  for command in \
    'cat x # .env' \
    'cat notes.txt # .env.local' \
    'cat notes.txt # server.key' \
    'cat notes.txt # server.pem' \
    'cat notes.txt # the secrets/ folder' \
    'cat .ENV # the Secrets section' \
    'cat .Env.Local # note' \
    'head -5 certs/SERVER.KEY # note' \
    'cat certs/Server.PEM # note' \
    'cat Secrets/prod.json # note' \
    'cat CREDENTIALS.json # note' \
    'grep -n token .ENV # the Secrets section' \
    'sed -n 1,5p .Env # note' \
    'diff a certs/SERVER.KEY # b' \
    'cat notes.txt .ENV # note' \
    'cat a\ #b .ENV' \
    'cat "a # b" .ENV' \
    'rg --color never x .ENV' \
    'rg -j 4 x certs/SERVER.KEY' \
    'rg --color never secrets docs' \
    'rg -E utf-8 x .ENV' \
    'rg -r X x .Env.Local' \
    'rg -T js x certs/Server.PEM' \
    'rg -j 4 x .ENV' \
    'rg -M 200 x Secrets/prod.json' \
    'rg --color never Secrets docs CREDENTIALS.json' \
    'rg -E utf-8 Secrets docs .ENV' \
    'rg -r X Secrets docs certs/SERVER.KEY' \
    'rg -T js Secrets docs .Env' \
    'rg -j 4 Secrets docs certs/Server.PEM' \
    'rg -M 200 Secrets docs .ENV' \
    'grep -M x .ENV'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
}

# bats test_tags=protected
@test "a long run of backslashes before a protected name is judged in seconds under /bin/bash" {
  local backslash_count TIMEFORMAT='%U %S'
  for backslash_count in 8000 20000; do
    jq -n --arg command "cat $(printf '%*s' "$backslash_count" '' | tr ' ' '\\') .env" \
      '{tool_name: "Bash", tool_input: {command: $command}}' >"$BATS_TEST_TMPDIR/payload"
    status=0
    { time /bin/bash "$HOOK_ABSOLUTE_PATH" <"$BATS_TEST_TMPDIR/payload" >"$BATS_TEST_TMPDIR/output" 2>&1; } \
      2>"$BATS_TEST_TMPDIR/times" || status=$?
    output=$(cat "$BATS_TEST_TMPDIR/output")
    echo "$backslash_count backslashes, user and system seconds: $(cat "$BATS_TEST_TMPDIR/times")"
    assert_denied_by_json || return 1
    # CPU time, because a busy machine stretches the wall time.
    awk '{ exit !($1 + $2 < 2) }' "$BATS_TEST_TMPDIR/times" || return 1
  done
}

# Every Bash call waits for this hook, and one that times out lets the call
# through. Run by /bin/bash, the 3.2 on macOS, where cutting or replacing text
# copies the whole of it each time.
# bats test_tags=protected
@test "a command holding hundreds of quoted words is judged in seconds" {
  local glued spaced row verdict command_line payload TIMEFORMAT='%U %S'
  : >"$BATS_TEST_TMPDIR/times"
  glued=$(printf '"a%s"' {1..600})
  spaced=$(printf ' "a%s"' {1..600})
  for row in \
    "allow|curl -d '$glued' https://example.test/env < body.json" \
    "deny|awk '{$glued}' .env" \
    "deny|awk '{$spaced }' .env" \
    "deny|grep TOKEN$spaced .env"; do
    verdict=${row%%|*} command_line=${row#*|}
    payload=$(jq -n --arg command "$command_line" '{tool_name: "Bash", tool_input: {command: $command}}')
    status=0
    { time /bin/bash "$HOOK_ABSOLUTE_PATH" <<<"$payload" >"$BATS_TEST_TMPDIR/output" 2>&1; } \
      2>>"$BATS_TEST_TMPDIR/times" || status=$?
    output=$(cat "$BATS_TEST_TMPDIR/output")
    [ "$status" -eq 0 ] || return 1
    if [ "$verdict" = deny ]; then assert_denied_by_json || return 1; else assert_allowed_by_json || return 1; fi
  done
  # CPU time, because a busy machine stretches the wall time.
  awk '{ total += $1 + $2 } END { print "user and system seconds: " total; exit !(NR == 4 && total < 10) }' "$BATS_TEST_TMPDIR/times"
}

# The limit is above what judging these commands takes, and below what they take
# when each segment starts processes, or when awk rescans the long wrapped word
# for each character. CPU time, because a busy machine stretches the wall time.
# bats test_tags=protected
@test "a long command of many segments is judged in seconds under /bin/bash" {
  [ -x /bin/bash ] && /bin/bash -c '[ "${BASH_VERSINFO[0]}" -eq 3 ]' || skip "no bash 3.2 at /bin/bash"
  local segment long wrapped_word cpu_seconds TIMEFORMAT='%U %S'
  wrapped_word=$(printf '%*s' 300000 '' | tr ' ' a)
  for segment in 'echo env; ls .env|wc (x) ' 'x "env" < f; ' 'cat environment.md; ' $'cat environment.md \\\n x; ' "echo $wrapped_word "$'\\\n b;'; do
    long=''
    while [ "${#long}" -lt 5000 ]; do long="$long$segment"; done
    jq -n --arg command "$long cat .env" '{tool_name: "Bash", tool_input: {command: $command}}' >"$BATS_TEST_TMPDIR/payload"
    status=0
    { time env LC_ALL=en_US.UTF-8 /bin/bash "$HOOK_ABSOLUTE_PATH" <"$BATS_TEST_TMPDIR/payload" >"$BATS_TEST_TMPDIR/output" 2>&1; } \
      2>"$BATS_TEST_TMPDIR/times" || status=$?
    output=$(cat "$BATS_TEST_TMPDIR/output")
    cpu_seconds=$(cat "$BATS_TEST_TMPDIR/times")
    echo "case: ${segment:0:40} user and system seconds: $cpu_seconds"
    assert_denied_by_json || return 1
    awk '{ exit !($1 + $2 < 3) }' <<<"$cpu_seconds" || return 1
  done
}

# bats test_tags=protected
@test "an environment dump with a redirect is still a dump" {
  local command
  for command in 'env 2>/dev/null | grep node' 'env > dump.txt' 'env >dump.txt' 'env 2>&1 | sort' 'env &> dump.txt' 'env </dev/null' 'env < /dev/null' 'env 0</dev/null' 'env 0< /dev/null' 'env <&3' 'env 0<&3' 'env >| dump.txt' 'env >&| dump.txt' 'env 2>&1 # note'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
  run_verdict_row 'Bash|allow|env NODE_ENV=test node build.js > out.txt' || return 1
  run_verdict_row 'Bash|allow|env NODE_ENV=test node build.js 2>&1' || return 1
  for command in 'env < input.txt node build.js' 'env 0<input.txt node build.js' 'env 0< input.txt node build.js' 'env <&3 node build.js' 'env 0<&3 node build.js' 'env 0<&- node build.js' 'env 2>&1 node build.js'; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
  # `<&` copies an open descriptor, so the word after it is never a file.
  run_verdict_row 'Bash|allow|cat <&"$credential_fd"' || return 1
  run_verdict_row 'Bash|allow|grep 0<&3 .env' || return 1
  run_verdict_row 'Bash|deny|cat <&3 .env' || return 1
  # Digits that end a longer word belong to it, not to the redirect after it.
  run_verdict_row 'Bash|deny|grep -m1<&3 foo .env' || return 1
  run_verdict_row 'Bash|allow|cat .env1<&3' || return 1
  run_verdict_row 'Bash|deny|A=b<&3 cat .env' || return 1
  run_verdict_row 'Bash|deny|A=b<&3 env' || return 1
  # A `#` inside a quoted value starts no comment.
  run_verdict_row 'Bash|allow|env TITLE="Fix #123" node build.js' || return 1
  run_verdict_row 'Bash|allow|env TITLE="Fix #123" 2>&1 node build.js' || return 1
  run_verdict_row 'Bash|deny|env TITLE="Fix #123" 2>&1 | sort' || return 1
  # The digits after a redirect are its target, not the next one's descriptor.
  run_verdict_row 'Bash|deny|env 2>&1<&3' || return 1
  run_verdict_row 'Bash|allow|grep 2>&1<&- .env notes.md'
}

# The hook judges only the segments holding one of these words, so a path either
# predicate matches with none of them would be read unseen.
@test "every protected path spelling holds a word the segment skip looks for" {
  local path
  . "$HOOKS_SOURCE_DIRECTORY/lib/reader-operands.sh"
  . "$HOOKS_SOURCE_DIRECTORY/lib/sensitive-paths.sh"
  for path in .env .env.local 'a/.env*' a.key a.pem Credentials.json CREDENTIAL.md a/secrets/b secrets; do
    is_dotenv_path "$path" || is_secret_path "$path" || { echo "not protected: $path"; return 1; }
    gaia_names_sensitive_word "cat $path" || { echo "skipped: $path"; return 1; }
  done
  gaia_names_sensitive_word 'pnpm test 2>&1' && return 1
  return 0
}

# The other half of the segment skip: it walks only a segment that may dump, or
# holds a reader or a `<`, so a reader its pattern misses is never judged.
# bats test_tags=protected
@test "every reader and dump word is still judged, plain and quoted" {
  local reader readers=()
  . "$HOOKS_SOURCE_DIRECTORY/lib/reader-operands.sh"
  read -r -a readers <<<"$_GAIA_RO_PLAIN_READERS $_GAIA_RO_GREP_READERS"
  [ "${#readers[@]}" -gt 20 ] || return 1
  for reader in "${readers[@]}"; do
    run_verdict_row "Bash|deny|$reader x .env" || return 1
    run_verdict_row "Bash|deny|\"$reader\" x .env" || return 1
  done
  for reader in env printenv; do
    run_verdict_row "Bash|deny|$reader" || return 1
    run_verdict_row "Bash|deny|\"$reader\"" || return 1
  done
}

# Commands a shipped skill runs through a variable: a quoted grep pattern with a
# space, awk's own -v assignment, and a mktemp path read back.
@test "shipped skill commands that read through a variable are allowed" {
  local command
  # shellcheck disable=SC2016
  for command in \
    "for context in 'Vitest and Playwright' 'Value sets'; do grep -qxF \"    name: \$context\" .github/workflows/tests.yml && printf '%s\\n' \"\$context\"; done" \
    'default_branch=main; git worktree list --porcelain | awk -v held_line="branch refs/heads/$default_branch" '\''/^worktree / { n++ } n > 1 && $0 == held_line { held = 1 } END { exit !held }'\''' \
    "labels_sync_err=\"\$(mktemp)\"; labels_sync_json=\"\$(.gaia/cli/gaia labels sync --json 2>\"\$labels_sync_err\")\" || labels_sync_json=''; if [ -z \"\$labels_sync_json\" ]; then LABELS_STATE=nonzero; elif grep -q '^labels-sync: degraded' \"\$labels_sync_err\"; then LABELS_STATE=degraded; fi"; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
}

@test "a write redirect to a variable is allowed" {
  local operator
  # shellcheck disable=SC2016
  for operator in '> ' '>'; do
    run_hook_bash "$(printf 'f=$(mktemp); cat %s"$f" <<'\''EOF'\''\nbody\nEOF\ngh pr comment 1 --body-file "$f"' "$operator")"
    assert_allowed_by_json || { echo "case cat $operator\"\$f\": $output"; return 1; }
  done
}

# bats test_tags=protected
@test "a write redirect's target path is still judged" {
  local operator space target
  for target in .env certs/server.key; do
    for operator in '>' '>>' '>|' '&>' '&>>' '>&' '1>' '2>' '2>>'; do
      for space in ' ' ''; do
        run_verdict_row "Bash|deny|cat notes.txt ${operator}${space}${target}" || return 1
      done
    done
  done
  for target in .env.local packages/api/.env.production certs/server.pem secrets/prod.json credentials.json; do
    for space in ' ' ''; do
      run_verdict_row "Bash|deny|cat notes.txt >${space}${target}" || return 1
    done
  done
}

# bats test_tags=protected
@test "a grep-family redirect is taken as a redirect, not as the pattern or a file" {
  run_verdict_row 'Bash|allow|grep x <<< .env' || return 1
  run_verdict_row 'Bash|allow|rg -q x <<< .env' || return 1
  run_verdict_row 'Bash|deny|grep x notes.txt 2>.env' || return 1
  run_verdict_row 'Bash|deny|rg x src >.env.local'
}

# bats test_tags=protected
@test "a write redirect target holding a variable is allowed while a reader operand beside a redirect is still judged" {
  local command
  # shellcheck disable=SC2016
  for command in \
    'f=out.txt; cat notes.txt > "$f"' \
    'f=out.txt; cat notes.txt >"$f"' \
    'f=out.txt; cat notes.txt >> "$f"' \
    'f=out.txt; cat notes.txt >>"$f"' \
    'f=out.txt; cat notes.txt >| "$f"' \
    'f=out.txt; cat notes.txt >|"$f"' \
    'f=out.txt; cat notes.txt &> "$f"' \
    'f=out.txt; cat notes.txt &>> "$f"' \
    'f=out.txt; cat notes.txt >& "$f"' \
    'f=out.txt; cat notes.txt 1> "$f"' \
    'f=out.txt; cat notes.txt 2> "$f"' \
    'f=out.txt; cat notes.txt 2>"$f"' \
    'f=out.txt; cat notes.txt 2>> "$f"' \
    'f=out.txt; cat notes.txt > $f' \
    'f=out.txt; cat notes.txt > ${f}' \
    'f=out.txt; cat notes.txt > "build/$f"' \
    'f=out.txt; cat > "$f" notes.txt' \
    'f=out.txt; head -1 notes.txt > "$f"' \
    'f=out.txt; tail -1 notes.txt >"$f"' \
    'for f in a.txt b.txt; do cat notes.txt > "$f"; done' \
    'f=$(mktemp); grep -rn TODO src > "$f"' \
    'f=$(mktemp); grep -rn TODO src >"$f"' \
    'f=$(mktemp); grep -c TODO notes.txt 2> "$f"' \
    'f=$(mktemp); grep > "$f" TODO notes.txt' \
    'f=$(mktemp); rg TODO src >> "$f"' \
    'f=$(mktemp); rg TODO src >| "$f"' \
    'f=$(mktemp); rg TODO src &> "$f"' \
    "$(printf 'f=$(mktemp); cat > "$f" <<'\''EOF'\''\nbody\nEOF\ngh pr comment 1 --body-file "$f"')" \
    "$(printf 'f=$(mktemp); cat >"$f" <<'\''EOF'\''\nbody\nEOF\ngh pr comment 1 --body-file "$f"')"; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
  for command in \
    'cat < .env' \
    'cat .env > out.txt' \
    'cat .env >out.txt' \
    'cat .env >> out.txt' \
    'cat .env 2>/dev/null' \
    'cat .env 2>&1' \
    'cat a > out.txt .env' \
    'cat a >out.txt .env' \
    'cat > out.txt .env' \
    'cat >out.txt .env' \
    'cat >| out.txt .env' \
    'cat &> out.txt .env' \
    'cat &>> out.txt .env' \
    'cat >& out.txt .env' \
    'grep TODO .env > out.txt' \
    'grep TODO < .env' \
    'rg TODO .env 2>/dev/null' \
    'for f in a.txt b.txt; do cat .env > out.txt; done'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
}

# bats test_tags=protected
@test "a read-write redirect target is judged as a read" {
  local command
  for command in \
    'cat <> .env' \
    'cat <>.env' \
    'cat 0<>.env' \
    'grep x <>.env' \
    'grep x 0<> .env' \
    'exec 3<> .env; cat <&3' \
    'exec 3<>.env; cat <&3' \
    'cat <<<x<>.env' \
    'cat <> certs/server.key' \
    'cat 0<> .env' \
    'cat<>.env' \
    'cat <>certs/server.key' \
    'cat 0<> certs/server.key' \
    'cat 0<>certs/server.key' \
    'grep x <> certs/server.key' \
    'grep x 0<>certs/server.key' \
    'exec 3<> .env' \
    'exec 3<>certs/server.key' \
    'cat <>.env 2</dev/null' \
    'grep <>.env x 2</dev/null'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
  run_verdict_row 'Bash|allow|cat <> notes.txt'
}

@test "a here-string or heredoc word is stdin text, not a read" {
  local command
  # shellcheck disable=SC2016
  for command in \
    'out=$(git status); grep -q clean <<< "$out"' \
    'out=$(git status); grep -q clean <<<"$out"' \
    'out=$(git status); cat <<< "$out"' \
    'list=$(ls); while read -r f; do echo "$f"; done <<< "$list"' \
    'out=$(git status); rg -q clean <<< $out' \
    'cat <<< "<p>the Secrets page</p>"' \
    'grep -c page <<< "<p>the Secrets page</p>"' \
    'cat <<< .env'; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
  # A file named beside the here-string, or read by a redirect the shell ends
  # its word at, is still read and judged.
  run_verdict_row 'Bash|deny|cat .env <<< x' || return 1
  run_verdict_row 'Bash|deny|cat <<<x<.env' || return 1
  run_verdict_row 'Bash|deny|grep foo <<< x<.env' || return 1
  run_verdict_row 'Bash|deny|cat <<EOFX<.env'
}

# --- Bash: heredoc bodies and the dump reason ---
#
# Built with printf so each payload carries real newlines and tabs.
@test "a data heredoc is allowed and a runnable or unproven body is denied" {
  local row verdict payload
  for row in \
    "allow|cat > notes.md <<'EOF'\n(env) plus the transcript\nEOF" \
    "allow|tee notes.md <<-\"END\"\n\tprintenv\n\tEND" \
    "allow|cat > notes.md <<'EOF'\ncat .env.local\nEOF" \
    "allow|git commit -m \"\$(cat <<'EOF'\nfix: tidy the output\n\nenv\nEOF\n)\"" \
    "allow|gh pr create --draft --title t --body \"\$(cat <<'EOF'\nprintenv\nEOF\n)\"" \
    "deny|git commit -m \"\$(cat <<'EOF'\nx ) y\nenv\nEOF\n)\"" \
    "deny|git commit -m \"\$(cat <<'EOF'\nfix (scope)\nenv\nEOF\n)\"" \
    "deny|git commit -m \"\$(cat <<'EOF'\ndon't\nenv\nEOF\n)\"" \
    "deny|git commit -m \"\$(cat <<'EOF')\"\nenv\nEOF" \
    "deny|git commit -m \"\$(cat <<EOF\nenv\nEOF\n)\"" \
    "deny|git commit -m \"\$(cat <<'EOF'\nx\nEOF\n)\"\nprintenv" \
    "deny|git commit -m \"\$(cat <<'EOF'\nenv\nEOF\n)\" && cat > f <<'X'\ny\nX" \
    "deny|cat > notes.md <<'EOF'\nx\nEOF\nprintenv" \
    "deny|bash <<'EOF'\ncat .env\nEOF" \
    "deny|cat <<'EOF' | sh\nprintenv\nEOF" \
    "deny|cat > notes.md <<EOF\n\$(printenv)\nEOF" \
    "deny|cat > notes.md <<'EOF'\nprintenv" \
    "deny|cat <<<'EOF'\nprintenv\nEOF" \
    "deny|eval \"\$(cat <<'EOF'\ncat .env\nEOF\n)\"" \
    "deny|bash -c \"\$(cat <<'EOF'\nprintenv\nEOF\n)\"" \
    "deny|source <(cat <<'EOF'\ncat .env\nEOF\n)" \
    "deny|cat <<'EOF' > >(sh)\nprintenv\nEOF" \
    "deny|cat <<'EOF' | sh \\\\\n  -x\nprintenv\nEOF" \
    "deny|cat > notes.md <<'EOF' \\\\\n  && bash <<X\nprintenv\nEOF\nX" \
    "deny|cat > notes.md <<'A'B\nprintenv\nAB" \
    "deny|cat > notes.md <<'EOF' <<X\nprintenv\nEOF\nX"; do
    verdict=${row%%|*}
    payload=$(printf "${row#*|}")
    run_hook_bash "$payload"
    if [ "$verdict" = allow ]; then
      assert_allowed_by_json || { echo "not allowed: ${row#*|}"; return 1; }
    else
      assert_denied_by_json || { echo "not denied: ${row#*|}"; return 1; }
    fi
  done
}

# bats test_tags=protected
@test "a heredoc body that a shell or interpreter runs, or whose data status cannot be proven, is still judged for env dumps and dotenv reads" {
  local row verdict payload
  for row in \
    "deny|cat <<'EOF' | sh\nenv\nEOF" \
    "deny|eval \"\$(cat <<'EOF'\ncat .env\nEOF\n)\"" \
    "deny|cat <<'EOF' > >(sh)\nenv\nEOF" \
    "deny|cat <<'EOF' \\\\\n  | sh\nenv\nEOF" \
    "allow|cat > out.txt <<'EOF'\nenv\nEOF"; do
    verdict=${row%%|*}
    payload=$(printf "${row#*|}")
    run_hook_bash "$payload"
    if [ "$verdict" = allow ]; then
      assert_allowed_by_json || { echo "not allowed: ${row#*|}"; return 1; }
    else
      assert_denied_by_json || { echo "not denied: ${row#*|}"; return 1; }
    fi
  done
}

# bats test_tags=protected
@test "a message heredoc is not masked when an editor flag could run its body, so a dotenv read inside it is denied" {
  local row verdict payload
  for row in \
    "deny|git commit -e -F - <<'EOF'\ncat .env\nEOF" \
    "deny|git commit --edit -F - <<'EOF'\ncat .env\nEOF" \
    "deny|git commit -F - -e <<'EOF'\ncat .env\nEOF" \
    "deny|gh pr create --editor --body-file - <<'EOF'\ncat .env\nEOF" \
    "deny|gh pr edit 1 --editor --body-file - <<'EOF'\ncat .env\nEOF" \
    "allow|git commit -F - <<'EOF'\ncat .env\nEOF" \
    "allow|gh pr create --body-file - <<'EOF'\ncat .env\nEOF"; do
    verdict=${row%%|*}
    payload=$(printf "${row#*|}")
    run_hook_bash "$payload"
    if [ "$verdict" = allow ]; then
      assert_allowed_by_json || { echo "not allowed: ${row#*|}"; return 1; }
    else
      assert_denied_by_json || { echo "not denied: ${row#*|}"; return 1; }
    fi
  done
}

@test "a heredoc body naming a dotenv reader is allowed when only written or handed to a message flag on stdin" {
  local row payload
  for row in \
    "cat > notes.md <<'EOF'\ncat .env.local is blocked\nEOF" \
    "cat > \"\$f\" <<'EOF'\ncat .env.local\nEOF" \
    "cat > \"\${scratch}/a.md\" <<'EOF'\nsource .env\nEOF" \
    "cat > \${OUT}/a.md <<'EOF'\ncat .env\nEOF" \
    "tee \"\$f\" <<'EOF'\ncat .env\nEOF" \
    "cat >> \"\$f\" <<EOF\nhead .env.production\nEOF" \
    "git commit -F - <<'EOF'\nfix: tidy\n\nsource .env\nEOF" \
    "git -C /repo commit --file=- <<'EOF'\ncat .env\nEOF" \
    "gh issue create --title t --body-file - <<'EOF'\ncat .env.local (see notes)\nEOF" \
    "gh pr edit 12 -F - <<\"EOF\"\n. .env\nEOF" \
    "gh pr comment 12 --body-file=- <<'EOF'\ncat < .env\nEOF\n"; do
    payload=$(printf "$row")
    run_hook_bash "$payload"
    assert_allowed_by_json || { echo "not allowed: $row"; return 1; }
  done
}

# bats test_tags=protected
@test "a real dotenv read, or a dotenv reader line in a body that can run or cannot be proven data, is denied" {
  local row payload
  for row in \
    "cat .env" \
    "source .env" \
    ". .env.local" \
    "cat < .env" \
    "cat .env <<'EOF'\nx\nEOF" \
    "bash <<'EOF'\ncat .env\nEOF" \
    "sh <<'EOF'\nsource .env\nEOF" \
    "python3 - <<'EOF'\ncat .env.local\nEOF" \
    "cat <<'EOF' | sh\ncat .env\nEOF" \
    "cat <<'EOF' | gh issue create --body-file -\ncat .env.local\nEOF" \
    "cat > \"\$f\" <<EOF\n\$(cat .env)\nEOF" \
    "cat > \"\$(mktemp)\" <<'EOF'\ncat .env\nEOF" \
    "cat > \"\${f:-x}\" <<'EOF'\ncat .env\nEOF" \
    "cat > \"\$f\" <<'EOF' && cat .env\nx\nEOF" \
    "cat > \"\$f\" <<'EOF'\nx\nEOF\ncat .env" \
    "git commit -F - <<EOF\nsource .env\nEOF" \
    "git commit -F - <<'EOF' && cat .env\nx\nEOF" \
    "git commit -F - <<'EOF'\nx\nEOF\nsource .env" \
    "git commit -F notes.md <<'EOF'\ncat .env\nEOF" \
    "gh api -F - <<'EOF'\ncat .env\nEOF" \
    "bash -c 'git commit -F -' <<'EOF'\ncat .env\nEOF" \
    "gh issue create --body \"para\ncat .env.local\nend\""; do
    payload=$(printf "$row")
    run_hook_bash "$payload"
    assert_denied_by_json || { echo "not denied: $row"; return 1; }
  done
}

@test "a dotenv reader line inside a quoted string is denied with a reason naming the text match and an allowed spelling" {
  run_hook_bash "$(printf 'gh issue create --body "para\ncat .env.local\nend"')"
  assert_denied_by_json
  grep -qF -- "without regard for quotes" <<<"$output"
  grep -qF -- "--body-file -" <<<"$output"
}

@test "a regex alternation naming the dump words is denied with a reason naming the split and the -e spelling" {
  run_hook_bash "grep -n -E '(env|printenv)' notes.md"
  assert_denied_by_json
  grep -qF -- "without regard for quotes" <<<"$output"
  grep -qF -- "own -e operand" <<<"$output"
}

# --- allows: env as a runner, false-positive guards, non-reading uses ---
#
# `grep '.env' .gitignore` names .env as a pattern, not a file read; `ls` reads
# no content; `.environment` is not a dotenv variant.
@test "benign commands and non-reading uses of dotenv names are allowed" {
  local row
  for row in \
    "Read|allow|.env.example" \
    "Bash|allow|env NODE_ENV=production node app.js" \
    "Bash|allow|pnpm dev" \
    "Bash|allow|pnpm i && pnpm dev" \
    "Bash|allow|cat app/services/env.ts" \
    "Bash|allow|cat README.md" \
    "Bash|allow|cp .env.example .env" \
    "Bash|allow|grep '.env' .gitignore" \
    "Bash|allow|ls -la .env" \
    "Bash|allow|cat .env.example" \
    "Bash|allow|cat .environment"; do
    run_verdict_row "$row" || return 1
  done
}

# --- Bash: the grep family, which needs argument grammar (dotenv) ---
#
# -f names a file of patterns and -e supplies the pattern, which grep opens or
# reads itself; this walk does not treat that value as a candidate, and the
# positional target after it still is. --ignore-file names a file of globs and
# supplies no pattern, so the positional after it is still the pattern. A filter
# flag whose value SELECTS the files a recursive search reads (--include, -g,
# --glob) is judged on that value; ugrep negates each comma-list element alone,
# so every element is judged; --exclude names files not read. A select flag
# still consumes its value, so in `rg -g '*.ts' .env app` the .env is the
# pattern. The `!.env*` row is not a guard on the negation skip: the dotenv
# predicate never matches a basename starting with `!`, so it stays green with
# the skip removed; the skip is guarded by the derived negated-glob test below.
@test "grep and rg are judged on the target file and select-filter value, not the pattern or exclude operand (dotenv)" {
  local row
  for row in \
    "Bash|deny|grep SECRET .env" \
    "Bash|deny|grep -rn SECRET .env.local" \
    "Bash|deny|rg SECRET .env.production" \
    "Bash|deny|grep -f pats.txt .env.local" \
    "Bash|allow|grep -e .env .gitignore" \
    "Bash|allow|grep --include=*.ts SECRET app" \
    "Bash|deny|grep -r SECRET --include='.env' ." \
    "Bash|deny|rg -g '.env*' SECRET" \
    "Bash|deny|rg --glob=.env.local SECRET" \
    "Bash|allow|rg -g '!.env*' SECRET" \
    "Bash|deny|grep -r -g '!*.md,.env*' SECRET ." \
    "Bash|deny|grep -r -g '*.md,.env.local' SECRET ." \
    "Bash|allow|grep -r SECRET --exclude=.env ." \
    "Bash|allow|rg -g '*.ts' .env app" \
    "Bash|allow|grep SECRET .env.example" \
    "Bash|allow|rg --ignore-file .rgignore SECRET app"; do
    run_verdict_row "$row" || return 1
  done
}

@test "Monitor applies the same read deny" {
  local row
  for row in \
    "Monitor|deny|cat .env.local" \
    "Monitor|deny|tail -f secrets/api.key" \
    "Monitor|allow|tail -f app.log"; do
    run_verdict_row "$row" || return 1
  done
}

# Not merely "no Read(.env)": ANY Read() deny rule arms the bypass-immune
# deniedPathInsideDirectory breaker, so the guarantee this hook is paid to
# provide is the empty set, and a well-meaning re-addition of any one of them
# silently reinstates the prompt storm this suite exists to keep away.
# Edit(.env) blocks every file-writing tool (Write, Edit, MultiEdit,
# NotebookEdit), so a separate Write(.env) deny is redundant and is
# intentionally absent. Only the READ half moved to the hook layer; an Edit()
# rule arms no read breaker and therefore costs nothing to keep.
@test "permissions.deny keeps only the write-side backstop" {
  run_settings_row no-read-rule '[.permissions.deny[] | select(startswith("Read("))] | length == 0' || return 1
  run_settings_row edit-env-backstop '.permissions.deny | index("Edit(.env)")' || return 1
  run_settings_row no-example-or-glob-deny '[.permissions.deny[] | select(contains(".env.example") or contains(".env.*"))] | length == 0' || return 1
}

# --- grep flag arity: a discard-listed flag that is value-less for the invoked tool ---
#
# Each deny row was ALLOWED before the flag tables dropped -r, -T and the bare
# --color/--colour spelling. The flag ate the pattern, the path was then taken
# as the pattern, and the walk emitted no operand at all, so the guard passed a
# dotenv or secret read through in silence. `-rn` and `-R` denied throughout,
# which is what kept the class invisible: `grep -r PATTERN PATH` is the most
# idiomatic recursive spelling there is. rg's -r takes the next word as its
# value, and the pattern after it is still judged, as text, so those rows deny; an
# `=` form supplies its own value.
@test "grep flag arity: value-less, optional-value and equals forms (dotenv and secret)" {
  local row
  for row in \
    "Bash|deny|grep -r SECRET .env" \
    "Bash|deny|grep -ir PASSWORD .env.production" \
    "Bash|deny|grep -T SECRET .env" \
    "Bash|deny|grep --color SECRET .env" \
    "Bash|deny|grep --colour SECRET .env" \
    "Bash|deny|rg -r X .env.local" \
    "Bash|allow|grep --color=auto .env .gitignore" \
    "Bash|deny|grep -r TOKEN certs/server.key" \
    "Bash|deny|grep -T TOKEN certs/server.pem" \
    "Bash|deny|grep --color TOKEN certs/server.key" \
    "Bash|deny|rg -r X secrets/prod.json" \
    "Bash|allow|grep --color=auto server.key .gitignore"; do
    run_verdict_row "$row" || return 1
  done
}

# --- Grep tool: content mode returns file contents, so it reads a path ---

@test "the Grep tool is denied on dotenv and secret paths and globs" {
  local row
  for row in \
    "GrepPath|deny|.env.production" \
    "GrepGlob|deny|.env" \
    "GrepPath|allow|.env.example" \
    "GrepPath|allow|app/routes" \
    "GrepPath|deny|certs/server.key" \
    "GrepPath|deny|secrets/prod.json" \
    "GrepGlob|deny|*.key" \
    "GrepPath|allow|app/lib/keychain.ts"; do
    run_verdict_row "$row" || return 1
  done
}

# --- Fail-closed on a library-load failure ---
#
# The reader-operands arm used to be `exit 1`. Only exit 2 or a structured deny
# blocks under the hook's registration, so a missing library allowed every dotenv and secret
# read with a stderr line as the only trace. Asserting the deny payload rather
# than the exit status is the point: the exit status was 1 then and is 0 now,
# and neither value distinguishes a guard that is running from one that is not.
# The hook-payload row runs a scratch copy of the hooks directory with
# lib/hook-payload.sh removed, so the real library is never hidden from the live
# session's own calls; it refuses with exit 2.
@test "a missing reader-operands or hook-payload library denies rather than allows" {
  local label command_line scratch_directory json
  local reader_operands_message='BLOCKED: block-sensitive-read.sh could not load lib/reader-operands.sh, lib/reader-programs.sh or lib/sensitive-paths.sh, so the read-side dotenv and secret-path guard is not running. This denial is fail-closed by design. Restore these files in .claude/hooks/lib/ to clear it.'
  for label in reader-operands-dotenv reader-operands-secret-path; do
    case "$label" in
      reader-operands-dotenv) command_line='cat .env.local' ;;
      reader-operands-secret-path) command_line='cat certs/server.key' ;;
    esac
    run_hook_without_library "$command_line"
    [ "$status" -eq 0 ] || { echo "case $label: status=$status"; return 1; }
    grep -qF -- '"permissionDecision": "deny"' <<<"$output" || { echo "case $label: not denied"; return 1; }
    grep -qF -- "$reader_operands_message" <<<"$output" || { echo "case $label: no fail-closed reason"; return 1; }
  done

  scratch_directory="$BATS_TEST_TMPDIR/no-payload-lib"
  mkdir -p "$scratch_directory"
  cp -R "$HOOKS_SOURCE_DIRECTORY/lib" "$scratch_directory/lib"
  rm -f "$scratch_directory/lib/hook-payload.sh"
  cp "$HOOK_ABSOLUTE_PATH" "$scratch_directory/"
  json=$(jq -n --arg file_path ".env" '{tool_name: "Read", tool_input: {file_path: $file_path}}')
  invoke_hook "$json" "$scratch_directory/block-sensitive-read.sh"
  [ "$status" -eq 2 ] || { echo "case hook-payload-dotenv: status=$status, expected 2"; return 1; }
  grep -qF -- 'cannot load lib/hook-payload.sh' <<<"$output" || { echo "case hook-payload-dotenv: no load reason"; return 1; }
}

@test "a missing or cut-short safe-read library denies rather than allows" {
  local state json scratch_directory="$BATS_TEST_TMPDIR/no-safe-read-lib"
  mkdir -p "$scratch_directory"
  cp -R "$HOOKS_SOURCE_DIRECTORY/lib" "$scratch_directory/lib"
  cp "$HOOK_ABSOLUTE_PATH" "$scratch_directory/"
  json=$(jq -n '{tool_name: "Bash", tool_input: {command: "cat .env"}}')
  for state in cut-short missing; do
    if [ "$state" = cut-short ]; then
      # A conflict marker above this function leaves the earlier ones defined.
      awk '/^gaia_safe_strip_quote_bytes_or_refuse\(\)/ { print "<<<<<<< HEAD" } { print }' \
        "$HOOKS_SOURCE_DIRECTORY/lib/safe-read.sh" >"$scratch_directory/lib/safe-read.sh"
    else
      rm "$scratch_directory/lib/safe-read.sh"
    fi
    invoke_hook "$json" "$scratch_directory/block-sensitive-read.sh"
    [ "$status" -eq 2 ] || { echo "case $state: status=$status, expected 2"; return 1; }
    grep -qF -- 'cannot load lib/safe-read.sh' <<<"$output" || { echo "case $state: no load reason"; return 1; }
  done
}

@test "a read whose words cannot be split is denied rather than allowed" {
  local row json scratch_directory="$BATS_TEST_TMPDIR/failed-split"
  mkdir -p "$scratch_directory/lib"
  cp "$HOOK_ABSOLUTE_PATH" "$scratch_directory/"
  for row in 'words|cat .env' "commas|rg --glob '*.key' TOKEN" \
    "commas|rg --glob='*.key' TOKEN" "commas|rg -g'*.key' TOKEN"; do
    cp -R "$HOOKS_SOURCE_DIRECTORY/lib/." "$scratch_directory/lib"
    # The quote strip uses the field split too, so only the comma split fails.
    case "$row" in
      words*) printf '\ngaia_safe_read_words() { return 1; }\n' ;;
      *) printf '\neval "real_$(declare -f gaia_safe_read_fields)"\ngaia_safe_read_fields() { [ "$2" != , ] && real_gaia_safe_read_fields "$@"; }\n' ;;
    esac >>"$scratch_directory/lib/safe-read.sh"
    json=$(jq -n --arg command "${row#*|}" '{tool_name: "Bash", tool_input: {command: $command}}')
    invoke_hook "$json" "$scratch_directory/block-sensitive-read.sh"
    echo "case: $row"
    assert_denied_by_json || return 1
  done
}

# expect_denied_without_library <file>: a scratch copy of the hooks directory with
# one library removed, for the same reason as above: the real library is never
# hidden from live calls.
expect_denied_without_library() {
  local scratch_directory json
  scratch_directory="$BATS_TEST_TMPDIR/without-$1"
  mkdir -p "$scratch_directory"
  cp -R "$HOOKS_SOURCE_DIRECTORY/lib" "$scratch_directory/lib"
  rm -f "$scratch_directory/lib/$1"
  cp "$HOOK_ABSOLUTE_PATH" "$scratch_directory/"
  json=$(jq -n --arg command 'cat README.md' '{tool_name: "Bash", tool_input: {command: $command}}')
  invoke_hook "$json" "$scratch_directory/block-sensitive-read.sh"
  [ "$status" -eq 0 ] || return 1
  grep -qF -- 'could not load lib/reader-operands.sh, lib/reader-programs.sh or lib/sensitive-paths.sh' <<<"$output"
}

@test "a missing sensitive-paths library denies rather than allows" {
  expect_denied_without_library sensitive-paths.sh
}

@test "a missing reader-programs library denies rather than allows" {
  expect_denied_without_library reader-programs.sh
}

# --- The sandbox tier the removed Read() rules used to carry ---
#
# Read(.env) merged into the OS sandbox boundary, where it reached a subprocess
# spawned by sandboxed Bash. A hook never sees a subprocess open(), so deleting
# the rule without this declaration would have dropped that tier in silence.
# A sandbox filesystem path with no prefix resolves against the project root, so
# the bare dotenv pair reaches the root dotenv and nothing deeper; this hook
# decides on the basename and denies a dotenv at any depth, so without the
# depth-qualified pair the tool tier and the subprocess tier disagree about the
# same file in a monorepo. The hook lets a TypeScript file whose name mentions
# credentials through, so the sandbox re-opens the same spellings, or a
# sandboxed Playwright or Vitest run cannot open a login UAT spec the Read tool
# can. The docs never rank one glob against another, so each allow carries a
# narrower secrets/ re-deny that keeps such a file under a secrets directory
# denied. Markdown stays denied at both tiers.
@test "the settings.json sandbox denyRead block covers dotenv and secret classes" {
  run_settings_row dotenv-at-root '
    .sandbox.filesystem.denyRead as $d
    | ($d | index(".env")) != null and ($d | index(".env.*")) != null
  ' || return 1
  run_settings_row dotenv-at-any-depth '
    .sandbox.filesystem.denyRead as $d
    | ($d | index("**/.env")) != null and ($d | index("**/.env.*")) != null
  ' || return 1
  run_settings_row env-example-readable '
    .sandbox.filesystem.allowRead as $a
    | ($a | index(".env.example")) != null
      and ($a | index("**/.env.example")) != null
  ' || return 1
  run_settings_row secret-classes '
    .sandbox.filesystem.denyRead as $d
    | ["**/*.key", "**/*.pem", "**/*credential*", "**/secrets/**"]
    | all(. as $needle | $d | index($needle) != null)
  ' || return 1
  run_settings_row credential-typescript-reopened-only '
    .sandbox.filesystem as $f
    | ["ts", "tsx", "mts", "cts"]
    | all(. as $ext
          | ($f.allowRead | index("**/*credential*." + $ext)) != null
            and ($f.denyRead | index("**/secrets/**/*credential*." + $ext)) != null)
      and ($f.allowRead | map(select(test("credential"))) | length) == 4
  ' || return 1
}

# --- Read-tool denies, one per path class the removed Read() globs covered ---

# bats test_tags=protected
@test "Read certs/server.key is denied" {
  run_hook_read "certs/server.key"
  assert_denied_by_json
}

# The default macOS filesystem ignores letter case, so another spelling of a
# protected name opens the same file.
# bats test_tags=protected
@test "a protected path in another letter case is denied, and the example dotenv file stays readable" {
  local path row
  for path in .ENV .Env.Local config/.eNv.production certs/SERVER.KEY x.Pem Secrets/prod.json a/SECRETS/b; do
    for row in "Read|deny|$path" "Bash|deny|cat $path" "GrepPath|deny|$path"; do
      run_verdict_row "$row" || return 1
    done
  done
  run_verdict_row 'GrepGlob|deny|*.KEY' || return 1
  run_verdict_row 'Bash|deny|cat .ENV*' || return 1
  for path in .ENV.EXAMPLE config/.Env.Example Credentials.TS MySecrets/a Environment.md KEY.md; do
    for row in "Read|allow|$path" "Bash|allow|cat $path"; do
      run_verdict_row "$row" || return 1
    done
  done
}

# The replaced secrets/ glob matched only a file DIRECTLY inside secrets/;
# covering the whole subtree is a deliberate widening, as is matching in any
# letter case. Every credential-store spelling stays
# denied through the Read tool and a Bash reader once TypeScript names are
# carved out of the match, a TypeScript file under a secrets/ directory stays
# denied, and the near-misses a substring match would get wrong stay readable.
@test "credential-store paths are denied through Read and cat, TypeScript mentions stay readable" {
  local rows=() row credential_path source_path
  rows+=(
    "Read|deny|config/aws-credentials.json"
    "Read|deny|secrets/prod.json"
    "Read|deny|deploy/secrets/live/token.txt"
    "Read|deny|config/AWS_Credentials.json"
  )
  for credential_path in credentials credentials.json .aws/credentials \
    config/aws-credentials.json db.credentials CREDENTIALS credential.yml \
    gcloud/application_default_credentials.json google-credentials.txt \
    credentials.ini credentials.js docs/credentials.md docs/Credentials.MDX; do
    rows+=("Read|deny|$credential_path" "Bash|deny|cat $credential_path")
  done
  rows+=("Read|allow|apps/web/.playwright/e2e/auth/login-rejects-invalid-credentials.spec.ts")
  for source_path in app/auth/credentials.test.ts app/auth/credential-form.tsx \
    app/auth/credentials.ts app/auth/credentials.mts; do
    rows+=("Read|allow|$source_path" "Bash|allow|cat $source_path")
  done
  rows+=(
    "Read|deny|deploy/secrets/credentials.ts"
    "Read|allow|app/components/button/index.tsx"
    "Read|allow|app/lib/keychain.ts"
    "Read|allow|mysecrets/notes.md"
    "Read|allow|secrets-old/notes.md"
  )
  for row in "${rows[@]}"; do
    run_verdict_row "$row" || return 1
  done
}

# --- Each path class keeps its own deny reason, dotenv ruling first ---
#
# Each row: <label>|<tool>|<input>|<needles, ^-separated>|<forbidden needle>.
# Both dotenv denies name what Claude can do without the value; the secret-path
# deny names the next step. When an input matches both classes, the dotenv
# reason is the one emitted.
@test "each denial carries the reason for its class" {
  local row label tool input needles forbidden needle
  for row in \
    "dotenv-next-step-read|Read|.env.local|Next step: refer to the variable by its name^read '.env.example' for the list of keys|" \
    "dotenv-next-step-cat|Bash|cat .env.local|Next step: refer to the variable by its name^read '.env.example' for the list of keys|" \
    "secret-next-step-read|Read|credentials.json|Next step:|" \
    "secret-next-step-cat|Bash|cat credentials.json|Next step:|" \
    "bare-env-dump|Bash|env|reads as an environment dump|key, certificate, or credential" \
    "dotenv-tool-reason|Read|.env.local|reading '.env' / '.env.*' files is denied to protect local secrets. Only '.env.example' is readable.|" \
    "secret-tool-reason|Read|id_rsa.pem|reading key, certificate, and credential files is denied to protect local secrets.|" \
    "dotenv-reader-reason|Bash|cat .env|names a .env / .env.* file, which reads as reading it|" \
    "secret-reader-reason|Bash|cat certs/server.key|a command here reads a key, certificate, or credential path|" \
    "printenv-dump-reason|Bash|printenv|begins with env or printenv and names no command to run|" \
    "grep-secrets-directory|GrepPath|secrets/|reading key, certificate, and credential files is denied|" \
    "dotenv-wins-read|Read|secrets/.env|reading '.env' / '.env.*' files is denied|reading key, certificate, and credential files" \
    "dotenv-wins-command|Bash|cat certs/server.key; cat .env.local|names a .env / .env.* file|reads a key, certificate, or credential path"; do
    label=${row%%|*}; row=${row#*|}; tool=${row%%|*}; row=${row#*|}
    input=${row%%|*}; row=${row#*|}; needles=${row%%|*}; forbidden=${row#*|}
    run_verdict_row "$tool|deny|$input" || { echo "case $label: not denied"; return 1; }
    while [ -n "$needles" ]; do
      needle=${needles%%^*}
      grep -qF -- "$needle" <<<"$output" || { echo "case $label: missing reason: $needle"; return 1; }
      [ "$needle" = "$needles" ] && needles='' || needles=${needles#*^}
    done
    if [ -n "$forbidden" ] && grep -qF -- "$forbidden" <<<"$output"; then
      echo "case $label: carries the other class's reason: $forbidden"; return 1
    fi
  done
}

# --- Bash: the grep family over a secret path ---
#
# --file (long form of -f) supplies the pattern the same way -e/--regexp does,
# so the positional after it is still an ordinary target file; --exclude-from
# and --ignore-file name a file of globs and supply no pattern, so one still
# has to follow. None of the three flags' own values reach the predicate. The
# Grep tool arm already denies a `glob` naming a secret class; the filter rows
# pin the Bash spellings of the same filter to the same verdict. ugrep negates
# each comma-list element alone and reads a leading ^ as an exclusion. If -g
# stopped consuming its value in `rg -g '*.ts' server.key app`, '*.ts' would be
# taken as the pattern and server.key emitted as a file operand.
@test "grep and rg over a secret-path target or class filter" {
  local row
  for row in \
    "Bash|deny|grep TOKEN certs/server.pem" \
    "Bash|deny|rg TOKEN secrets/prod.json" \
    "Bash|deny|grep -f pats.txt certs/server.key" \
    "Bash|deny|grep --file pats.txt certs/server.key" \
    "Bash|deny|grep --exclude-from globs.txt TOKEN certs/server.key" \
    "Bash|deny|rg -g '*.key' TOKEN" \
    "Bash|deny|rg --glob '*.key' TOKEN" \
    "Bash|deny|rg --iglob '*.key' TOKEN" \
    "Bash|deny|grep -r TOKEN --include='*.key' ." \
    "Bash|deny|grep -r TOKEN --include='*.pem' ." \
    "Bash|allow|rg -g '!*.key' TOKEN" \
    "Bash|deny|grep -r -g '!*.md,*.key' TOKEN ." \
    "Bash|deny|grep -r --glob='*.md,*.key' TOKEN ." \
    "Bash|allow|grep -r -g '!*.key,!*.pem' TOKEN ." \
    "Bash|allow|grep -r -g '^*.key' TOKEN ." \
    "Bash|allow|grep -r TOKEN --exclude=*.key ." \
    "Bash|allow|grep -r TOKEN --exclude-dir=secrets ." \
    "Bash|allow|rg -g '*.ts' server.key app"; do
    run_verdict_row "$row" || return 1
  done
}

@test "every select flag reader-operands.sh carries denies a secret passed as its value" {
  local library_path="$HOOKS_SOURCE_DIRECTORY/lib/reader-operands.sh"
  # shellcheck source=.claude/hooks/lib/reader-operands.sh disable=SC1091
  . "$library_path"

  # Which tables exist is the library's to say, so read it rather than restate
  # it. Each table needs its own grammar arm below, so one added there and not
  # here would leave this test driving a subset under a name claiming the whole
  # set; comparing the two reds instead, and names the arm to write.
  #
  local declared mentioned missed found known
  declared=$(grep -oE '^_GAIA_RO_[A-Z0-9_]+=' "$library_path" | sed 's/=$//' | sort -u)

  # That anchor reads a bare column-0 assignment, which is how this library
  # declares every table today. Rather than widen it once per declaration
  # keyword someone might later reach for, sweep every _GAIA_RO_ name the file
  # mentions at all and require the anchor to have reached each one. A table
  # declared in a shape the anchor cannot read then reds here, rather than
  # sitting outside the comparison below with nothing left to notice it.
  mentioned=$(grep -ohE '_GAIA_RO_[A-Z0-9_]+' "$library_path" | sort -u)
  missed=$(comm -23 <(printf '%s\n' "$mentioned") <(printf '%s\n' "$declared"))
  if [ -n "$missed" ]; then
    echo "lib/reader-operands.sh names tables this test's discovery cannot read:" >&2
    echo "  $(echo "$missed" | tr '\n' ' ')" >&2
    return 1
  fi

  # Subtract the tables that carry no flag whose value reaches the predicate,
  # rather than selecting the ones that do by name. Selecting would rest the
  # comparison on a naming convention this test cannot enforce; subtracting puts
  # the burden the other way, so a new table is a mismatch until someone either
  # gives it a grammar arm below or writes it into this list. Deliberately not
  # judged tables: PLAIN_READERS and GREP_READERS hold command words rather than
  # flags, and SHORT_DISCARD and LONG_DISCARD hold the flags whose value the
  # walk throws away (including the file-of-patterns/globs flags: their value is
  # opened by grep itself, but this walk does not treat it as a candidate). The
  # SELECT tables name a glob choosing which files a recursive search opens.
  # RG_SHORT_VALUE holds rg-only flags whose value is no file either: the walk
  # drops it, or judges it as text once the pattern is known.
  found=$(printf '%s\n' "$declared" \
    | grep -vxE '_GAIA_RO_(PLAIN_READERS|GREP_READERS|SHORT_DISCARD|LONG_DISCARD|RG_SHORT_VALUE)') || true
  known=$(printf '%s\n' _GAIA_RO_LONG_SELECT _GAIA_RO_SHORT_SELECT | sort)
  if [ "$found" != "$known" ]; then
    echo "the judged-flag tables in lib/reader-operands.sh are not the ones this test builds commands for" >&2
    echo "  lib:  $(echo "$found" | tr '\n' ' ')" >&2
    echo "  test: $(echo "$known" | tr '\n' ' ')" >&2
    return 1
  fi

  # An empty table contributes no command and leaves this test asserting
  # nothing, which reads exactly like a pass. A table emptied in place passes
  # the comparison above, since the name is still there, so name whichever one
  # went hollow rather than iterating a set that quietly shrank.
  local name
  for name in $known; do
    if [ -z "${!name}" ]; then
      echo "$name is empty in lib/reader-operands.sh" >&2
      return 1
    fi
  done

  # Two spellings per flag, because the walk reaches the value down two
  # different paths: a separate token arrives through the pending branch, an
  # attached or `=` value through the emit beside it. Driving one leaves the
  # other free to be deleted with nothing red.
  #
  # The tables are the union of GNU grep's flags and ripgrep's, so no single
  # command word spells every member and the mismatches below are deliberate.
  # What is under test is the flag's grammar, which the guard reads the same way
  # for every word in its grep family, so one word per grammar is enough.
  local command_lines=() long_flag flag_letter i=0
  while [ "$i" -lt "${#_GAIA_RO_SHORT_SELECT}" ]; do
    flag_letter="${_GAIA_RO_SHORT_SELECT:$i:1}"
    command_lines+=("rg -$flag_letter '*.key' TOKEN")
    command_lines+=("rg -$flag_letter*.key TOKEN")
    i=$((i + 1))
  done
  for long_flag in $_GAIA_RO_LONG_SELECT; do
    command_lines+=("rg $long_flag '*.key' TOKEN")
    command_lines+=("rg $long_flag='*.key' TOKEN")
  done

  local command_line allowed=0
  for command_line in "${command_lines[@]}"; do
    run_hook_bash "$command_line"
    if [ "$status" -ne 0 ] || ! grep -qF -- '"permissionDecision": "deny"' <<<"$output"; then
      echo "not denied: $command_line" >&2
      allowed=1
    fi
  done
  [ "$allowed" -eq 0 ]
}

@test "every select flag reader-operands.sh carries allows a negated glob naming the secret class" {
  local library_path="$HOOKS_SOURCE_DIRECTORY/lib/reader-operands.sh"
  # shellcheck source=.claude/hooks/lib/reader-operands.sh disable=SC1091
  . "$library_path"

  # The test above holds the select tables to the library's declarations, so
  # this one only refuses a table emptied in place before deriving from it.
  if [ -z "$_GAIA_RO_SHORT_SELECT" ] || [ -z "$_GAIA_RO_LONG_SELECT" ]; then
    echo "a select table is empty in lib/reader-operands.sh" >&2
    return 1
  fi

  local command_lines=() long_flag flag_letter i=0
  while [ "$i" -lt "${#_GAIA_RO_SHORT_SELECT}" ]; do
    flag_letter="${_GAIA_RO_SHORT_SELECT:$i:1}"
    command_lines+=("rg -$flag_letter '!*.key' TOKEN")
    command_lines+=("rg -$flag_letter!*.key TOKEN")
    i=$((i + 1))
  done
  for long_flag in $_GAIA_RO_LONG_SELECT; do
    command_lines+=("rg $long_flag '!*.key' TOKEN")
    command_lines+=("rg $long_flag='!*.key' TOKEN")
  done

  local command_line denied=0
  for command_line in "${command_lines[@]}"; do
    run_hook_bash "$command_line"
    if [ "$status" -ne 0 ] || grep -qF -- '"permissionDecision": "deny"' <<<"$output"; then
      echo "not allowed: $command_line" >&2
      denied=1
    fi
  done
  [ "$denied" -eq 0 ]
}

# The single-quoted rows reach the hook verbatim, so it classifies the literal
# command text. `grep server.key .gitignore` is the single most important allow
# in this file: without grep argument grammar the pattern operand reads as a
# path and it denies.
@test "a secret read through redirection, substitution or segments is denied" {
  local row
  # shellcheck disable=SC2016
  for row in \
    'Bash|deny|x=$(<certs/server.key)' \
    "Bash|deny|true && cat certs/server.key" \
    "Bash|allow|grep server.key .gitignore" \
    "Bash|allow|ls -la certs/server.key" \
    "Bash|allow|cat mysecrets/notes.md" \
    'Bash|deny|x=$(cat certs/server.key)'; do
    run_verdict_row "$row" || return 1
  done
}

# --- Structural ---

@test "no settings.json handler names a retired read guard" {
  run jq -e '[.. | strings | select(contains("block-env-read.sh") or contains("block-secrets-read.sh") or contains("block-env-write.sh"))] | length == 0' "$SETTINGS_ABSOLUTE_PATH"
  [ "$status" -eq 0 ]
}

@test "settings.json registers block-sensitive-read.sh exactly once under the Read matcher" {
  run jq -e '[.hooks.PreToolUse[] | select(.matcher == "Read") | .hooks[] | select(.command | contains("block-sensitive-read.sh"))] | length == 1' "$SETTINGS_ABSOLUTE_PATH"
  [ "$status" -eq 0 ]
}

@test "settings.json registers block-sensitive-read.sh exactly once on the Bash|Monitor matcher" {
  run jq -e '[.hooks.PreToolUse[] | select(.matcher == "Bash|Monitor") | .hooks[] | select(.command | contains("block-sensitive-read.sh"))] | length == 1' "$SETTINGS_ABSOLUTE_PATH"
  [ "$status" -eq 0 ]
}

@test "settings.json registers block-sensitive-read.sh exactly once under the Grep matcher" {
  run jq -e '[.hooks.PreToolUse[] | select(.matcher == "Grep") | .hooks[] | select(.command | contains("block-sensitive-read.sh"))] | length == 1' "$SETTINGS_ABSOLUTE_PATH"
  [ "$status" -eq 0 ]
}

# --- the shared payload reader ---

@test "an ordinary Bash call and a Read call each run at most one jq" {
  local shim_directory="$BATS_TEST_TMPDIR/shim" real_jq json
  real_jq=$(command -v jq)
  mkdir -p "$shim_directory"
  printf '#!/usr/bin/env bash\nprintf "jq\\n" >> "%s/calls.log"\nexec "%s" "$@"\n' "$BATS_TEST_TMPDIR" "$real_jq" >"$shim_directory/jq"
  chmod +x "$shim_directory/jq"
  json=$(jq -n '{tool_name: "Bash", tool_input: {command: "ls -la"}}')
  PATH="$shim_directory:$PATH" invoke_hook "$json" "$HOOK_ABSOLUTE_PATH"
  assert_allowed_by_json
  [ "$(wc -l <"$BATS_TEST_TMPDIR/calls.log")" -le 1 ]
  rm -f "$BATS_TEST_TMPDIR/calls.log"
  json=$(jq -n '{tool_name: "Read", tool_input: {file_path: "app/root.tsx"}}')
  PATH="$shim_directory:$PATH" invoke_hook "$json" "$HOOK_ABSOLUTE_PATH"
  assert_allowed_by_json
  [ "$(wc -l <"$BATS_TEST_TMPDIR/calls.log")" -le 1 ]
}
