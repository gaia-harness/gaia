#!/usr/bin/env bats

# The part of .claude/hooks/block-sensitive-read.sh that tells a program or a
# search text (sed, awk, perl, less, env) from a path a reader opens. The guard's
# main suite is block-sensitive-read.bats.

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
# program after it lands in another segment. The `git commit` row holds `env` as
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
    'env A="x > y" B="c;d" node build.js'; do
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
