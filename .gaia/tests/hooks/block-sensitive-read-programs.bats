#!/usr/bin/env bats

# The parts of .claude/hooks/block-sensitive-read.sh that tell a program, a
# search text or a trailing comment from a path a reader opens, a path quoted in
# part included, and an `env` that runs a program from one that dumps the
# environment. The guard's main suite is block-sensitive-read.bats.

setup() {
  . "$BATS_TEST_DIRNAME/helpers/read-guard.sh"
}

# Letter case counts in program and search text, and a path quoted in part is not
# joined there. A lowercase directory name between slashes is still refused.
@test "program text that spells a protected directory name capitalized or quoted is allowed" {
  local command
  # shellcheck disable=SC2016
  for command in \
    "awk '\$1 < /\"secrets\"/ || NR > 5' notes.txt" \
    "awk '\$1 < /\"secrets\"/{ print; next }' notes.txt" \
    "awk '\$1 < /Secrets/ { print }' notes.txt" \
    "awk '\$1 > /Secrets/ { print }' notes.txt" \
    'awk /"secrets"/ notes.txt' \
    "awk -F /Secrets/ '{ print \$2 }' notes.txt" \
    "awk 1 directory=/Secrets/ notes.txt" \
    'sed s/"secrets"/vault/ notes.txt' \
    'sed -n /"secrets"/p notes.txt' \
    'sed s/x/"secrets"/ notes.txt' \
    "sed -n '/Secrets/,/^## /p' README.md" \
    "sed 's/Secrets/Tokens/' notes.txt" \
    "sed 's/my Secrets/my Tokens/' notes.txt" \
    "sed 's/a<b/Secrets/' notes.txt" \
    "sed -i '' 's/Secrets/Tokens/' notes.txt" \
    "sed -Ei .bak 's/Secrets/Tokens/' notes.txt" \
    "awk -i inplace '/Secrets/ { print }' notes.txt" \
    "awk -i inplace -F : '/Secrets/ { print }' notes.txt" \
    "awk -f print.awk -F /Secrets/ notes.txt" \
    "awk -l readdir -F : '/Secrets/ { print }' notes.txt" \
    "perl -I lib -ne 'print if /Secrets/' notes.txt" \
    "sed -i.bak -e 's/Secrets/Tokens/' notes.txt" \
    "sed -ne'/Secrets/p' notes.txt" \
    "sed -ie 's/Secrets/Tokens/' notes.txt" \
    "sed --expression='s/Secrets/Tokens/' notes.txt" \
    "sed 2>/dev/null 's/Secrets/Tokens/' notes.txt" \
    "perl -pe 's/Secrets/Tokens/' notes.txt" \
    "sed -n '/credentials.TS' notes.txt" \
    "sed ':e;N;\$!be;s/Secrets/Tokens/' notes.txt" \
    "for file in a b; do sed 's/Secrets/Tokens/' \"\$file\"; done" \
    "sed 's/my Secrets/my Tokens/w changed.txt' notes.txt" \
    "awk '/Secrets/ { getline; print }' notes.txt" \
    "awk '/Secrets/ { print | \"sort\" }' notes.txt" \
    "awk '{ print \"Secrets/\" }' notes.txt > \"\$output\"" \
    "perl -pe 's/my Secrets/my Tokens/' notes.txt; open README.md" \
    "awk '{ if (NR > 1) next } \$1 < /Secrets/' notes.txt" \
    "awk -v day=\"\$(date)\" '\$1 < /Secrets/' notes.txt" \
    "xargs awk '\$1 < /Secrets/'" \
    "sed -E 's/(cat|less) Secrets/x/' notes.txt" \
    "cd app # don't stop"$'\n'"awk '\$1 < /\"secrets\"/ || NR > 5' notes.txt" \
    'less +/Secrets/ notes.txt' \
    'less -p Secrets notes.txt'; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
}

# bats test_tags=protected
@test "a file beside program text is still judged as a path" {
  local command
  # shellcheck disable=SC2016
  for command in \
    "sed 's/Secrets/Tokens/' Secrets/prod.json" \
    "sed -e 's/a/b/' Secrets/prod.json" \
    'sed "$directory"/".env" -e p' \
    'sed "$directory"/".env" -f print.sed' \
    "sed -n -f print.sed Secrets/prod.json" \
    "sed -nfprint.sed Secrets/prod.json" \
    'sed p -ie Secrets/prod.json' \
    "sed -i '' 's/a/b/' \"\$directory\"/\".env\"" \
    "sed 's/a/b/' < Secrets/prod.json" \
    "awk '/Secrets/ { print }' .ENV" \
    "awk -F : '{ print \$2 }' \"\$directory\"/\".env\"" \
    "awk -f print.awk Secrets/prod.json" \
    "awk 1 a=b Secrets/prod.json" \
    "awk 1 < /srv/\"secrets\"/prod.json" \
    "perl -ne 'print' Secrets/prod.json" \
    'perl Secrets/print.pl' \
    'less -p TOKEN Secrets/prod.json' \
    'more -p Secrets/prod.json' \
    "awk -FF '{ print \$2 }' Secrets/prod.json" \
    "awk -Fv '{ print \$2 }' Secrets/prod.json" \
    "awk -F\" \" '{ print \$2 }' Secrets/prod.json" \
    "awk -F' ' '{ print \$2 }' certs/SERVER.KEY" \
    "sed -e' s/a/b/' Secrets/prod.json" \
    "awk 1 -v Secrets/prod.json" \
    "sed -ee Secrets/prod.json" \
    "perl -Mautodie Secrets/print.pl" \
    "perl -mlocale Secrets/print.pl" \
    "perl -Ilibrarye Secrets/print.pl" \
    "perl print.pl -e Secrets/prod.json" \
    "perl -I lib print.pl -e Secrets/prod.json" \
    "awk -i inplace 1 -v Secrets/prod.json" \
    'ssh host "cd app && sed s/a/b/" < /srv/".env"' \
    'ssh host "cd app && awk 1" < /srv/Secrets/prod.json' \
    'ssh host "cd app; cat < Secrets/prod.json"' \
    "awk '{ print; next }' < Secrets/prod.json" \
    "awk '{ print; next }' notes.txt; cat Secrets/prod.json" \
    'ssh host "cd app && cat > settings" < "$directory"/".env"' \
    'ssh host "cd app && sed s/a/b/" < "$directory"/".env"'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
}

# bats test_tags=protected
@test "a reader that the split finds inside a quoted program or setting is judged by its paths" {
  local command
  # shellcheck disable=SC2016
  for command in \
    'sed "s/x/$(cat .ENV)/" notes.txt' \
    'sed "s/x/$(< .ENV)/" notes.txt' \
    'sed "s/a/b/; s/$(cat Secrets/a)/x/" notes.txt' \
    'awk -v key="$(cat "$directory"/".env")" "{ print key }" notes.txt' \
    'awk -v a="$(date)" -v key="$(cat Secrets/key)" "{ print key }" notes.txt' \
    'env TOKEN="Bearer $(cat "$directory"/".env")" node build.js' \
    'env TOKEN="Bearer $(< Secrets/token)" node build.js' \
    'env TOKEN="Bearer $(cd app && cat Secrets/token)" node build.js' \
    'env TOKEN="Bearer $(cd app; cat "$directory"/".env")" node build.js' \
    'env MSG="fix a; cat Secrets/prod.json" node build.js'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
  # The program or value goes on after the substitution, and `\$(` opens none.
  for command in \
    'awk "/$(date)/ { print; next } \$1 < /Secrets/" notes.txt' \
    'awk "\$(NF) < /Secrets/" notes.txt' \
    'env MSG="on $(date); a < Secrets/x" node build.js'; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
}

# bats test_tags=protected
@test "a reader after a quote that only the guard still reads as open is judged by its paths" {
  local command
  # shellcheck disable=SC2016
  for command in \
    "awk -F \$'\\'' '{ print \$2 }' notes.txt; cat Secrets/prod.json" \
    "awk -F \$'\\'' '{ print \$2 }' notes.txt; cat \"\$directory\"/\".env\"" \
    "awk 1 notes.txt # stop; sed doesn't work"$'\n'"cat Secrets/prod.json" \
    "cat <<X"$'\n'"the sed script doesn't work"$'\n'"X"$'\n'"cat .ENV"; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
}

# bats test_tags=protected
@test "search text given by a long flag, a quoted flag or a here-string is no path, and a file beside it is" {
  local command
  for command in \
    'diff -r --exclude Secrets old new' \
    'diff -r --exclude=Secrets old new' \
    'diff --ignore-matching-lines "/Secrets/" old new' \
    'less --pattern=/Secrets/ notes.txt' \
    'less --pattern /Secrets/ notes.txt' \
    'less "+/Secrets/" notes.txt' \
    "more '+/the Secrets/ page' notes.txt" \
    "awk --field-separator /Secrets/ '{ print }' notes.txt" \
    "awk --assign=name=/Secrets/ '{ print }' notes.txt" \
    "perl -F/Secrets/ -ane 'print' notes.txt" \
    "perl -lanF/Secrets/ -e 'print' notes.txt" \
    'grep -c page <<< "the Secrets page"' \
    'grep -c page <<<"the Secrets page"' \
    'cat <<< "the Secrets page"' \
    'sed s/a/b/ <<< "open Server.Key now"'; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
  for command in \
    'diff -r --exclude build Secrets/old new' \
    'diff --exclude-from Secrets/list old new' \
    'less --pattern x Secrets/prod.json' \
    'less "+e" Secrets/prod.json' \
    "awk --assign a=1 1 Secrets/prod.json" \
    "awk --field-separator : -f print.awk Secrets/prod.json" \
    "perl -F: -ane 'print' Secrets/prod.json" \
    "perl -F Secrets/print.pl" \
    'grep -c page <<< "the page" Secrets/prod.json' \
    'cat <<< "a b" Secrets/prod.json' \
    'cat - Secrets/prod.json <<< "a b"' \
    'cat <<< "the secrets/ page"' \
    'grep -c page <<< "a b" .ENV'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
}

# bats test_tags=protected
@test "a word glued to < in quoted text is text, and a spaced one is a file" {
  local command
  for command in \
    'git commit -m "feat: add panel (uses <Secrets />)"' \
    'gh pr create --title "Panel" --body "One; two <Secrets/> three"' \
    $'git commit -m "feat: add panel\n\nRender the <Secrets /> panel"'; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
  for command in \
    'bash -c "cd app; jq . < Secrets/prod.json"' \
    "bash -c 'jq -r .key < Secrets/prod.json'" \
    'ssh host "wc -l < Secrets/prod.json"' \
    'bash -c "cd app; cat <Secrets/prod.json"' \
    'ssh host "cd app && head -1 <Secrets/prod.json"' \
    'bash -c "cd app; jq ." <Secrets/prod.json' \
    'git commit -m "docs: open it (see <secrets/a>)"'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
}

# bats test_tags=protected
@test "program text that holds a protected path in its usual spelling is denied" {
  local command
  # shellcheck disable=SC2016
  for command in \
    "sed 's/secrets/tokens/' notes.txt" \
    "sed 'r secrets/prod.json' notes.txt" \
    "awk '/x/ { getline line < \"secrets/prod.json\"; print line }' notes.txt" \
    "awk 'BEGIN { file = \".env\"; while ((getline line < file) > 0) print line }'" \
    "perl -e 'open F, \"secrets/prod.json\"; print <F>'" \
    "less -p secrets/a notes.txt" \
    'env MSG="fix a; cat .env b" node build.js'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
}

# In some rows the split cuts the quoted value at `(`, `;`, `|` or `&`, so the
# program after it lands in another segment. The `git commit` rows hold `env` as
# prose in a message, which is no dump either.
@test "env that runs a program after a quoted value is allowed, and one that names none is denied" {
  local command
  for command in \
    'env PR_TITLE="Fix #123 (web)" node build.js' \
    'env MSG="a > b; c" node build.js' \
    'env MSG="a >& b; c" node build.js' \
    'env MSG="a <b; c" node build.js' \
    'env QUERY="total > 10 && active" node build.js' \
    'env FILTER="size > 5 | sort" node build.js' \
    'env MSG="fix --all; done" node build.js' \
    'env MSG="a <Secrets/x; c" node build.js' \
    'env GREETING="hello world" node build.js' \
    'env MSG="hello world (web)" node build.js' \
    'env -S"node build.js"' \
    'env MESSAGE="hello world" STAMP=$(date +%s) node build.js' \
    'env NODE_OPTIONS="--a --b" PORT=$((3000 + 1)) node build.js' \
    'env MESSAGE="hello world" URL=http://x.test/?a=1\&b=2 node build.js' \
    "git commit -m \"docs: name the build step (env TITLE='a b')\"" \
    'env A="x > y" B="c;d" node build.js' \
    'env TITLE="Fix bug (urgent)" node build.js' \
    'env OPTS="a=1 b two|c=3" node build.js' \
    'git commit -m "docs: the order is (env > file > default)"' \
    'git commit -m "fix: name the dump file (env >out.txt)"' \
    $'git commit -m "docs: list the sources\n\nenv > file > default"'; do
    run_verdict_row "Bash|allow|$command" || return 1
  done
  for command in 'env GREETING="hello world"' 'env A="a b" | sort' 'env A="x y" B=2 > dump.txt' 'env TITLE="Fix #123" | sort' 'env A="x #1" B=2 > dump.txt' 'env A="x > y" | sort' \
    'env CONNECTION="host=db port=$(cat port)"' \
    'env OPTS="a=1 b=2" TAG=$(git rev-parse HEAD)' \
    'env OPTS="a=1 b=2" URL=http://x.test/?a=1\&b=2' \
    'env OPTS="a=1 b=2" FILE=<(date)'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
}

# bats test_tags=protected
@test "an env command of only flags and settings is a dump however the split cut the text after it" {
  local command
  # shellcheck disable=SC2016
  for command in \
    'env -i' \
    'env A=1' \
    'env -i A=1 B=2' \
    'env -i | sort' \
    'env A=1; true' \
    'env A=1 && ls' \
    'env A=1 || ls' \
    'env A=1 & wait' \
    $'env A=1\nls' \
    '(env -i A=1)' \
    'x=$(env A=1)' \
    'env A=$(date)' \
    'env A="b|c"' \
    'env A="b;c"' \
    'env A="b&c"' \
    'env A="(c)"' \
    $'env A="b\nc"'; do
    run_verdict_row "Bash|deny|$command" || return 1
  done
}

# bash 3.2 copies a function's own arguments at every call it makes.
# bats test_tags=protected
@test "env with a quoted value of 20,000 characters is judged in under a second under /bin/bash" {
  [ -x /bin/bash ] && /bin/bash -c '[ "${BASH_VERSINFO[0]}" -eq 3 ]' || skip "no bash 3.2 at /bin/bash"
  local words TIMEFORMAT='%U %S'
  words=$(printf 'plain%.0s ' {1..3400})
  jq -n --arg command "env PR_BODY=\"$words\" node publish.js" '{tool_name: "Bash", tool_input: {command: $command}}' >"$BATS_TEST_TMPDIR/payload"
  # shellcheck disable=SC2034 # assert_allowed_by_json reads status and output
  status=0
  # shellcheck disable=SC2034
  { time /bin/bash "$HOOK_ABSOLUTE_PATH" <"$BATS_TEST_TMPDIR/payload" >"$BATS_TEST_TMPDIR/output" 2>&1; } \
    2>"$BATS_TEST_TMPDIR/times" || status=$?
  # shellcheck disable=SC2034
  output=$(cat "$BATS_TEST_TMPDIR/output")
  echo "user and system seconds: $(cat "$BATS_TEST_TMPDIR/times")"
  assert_allowed_by_json || return 1
  # CPU time, because a busy machine stretches the wall time.
  awk '{ exit !($1 + $2 < 1) }' "$BATS_TEST_TMPDIR/times"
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
