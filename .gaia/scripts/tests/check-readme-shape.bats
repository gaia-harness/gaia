#!/usr/bin/env bats
# Tests for .gaia/scripts/check-readme-shape.sh, which holds the root README.md
# to its word limits. The verdict on the real README comes from shell-lint.sh.

setup() {
  CHECK="$(cd "$(dirname "$BATS_TEST_FILENAME")/.." && pwd)/check-readme-shape.sh"
  ROOT="$BATS_TEST_TMPDIR"
}

# words <count>: that many words on one line.
words() {
  local index
  for ((index = 0; index < $1; index++)); do printf 'word '; done
}

# write_block <kind> <count>: a README whose line 3 opens one block of that kind.
write_block() {
  local sentence
  printf '# Title\n\n' > "$ROOT/README.md"
  case "$1" in
    paragraph) printf '%s\n' "$(words "$2")" ;;
    'list item') printf -- '- %s\n' "$(words "$2")" ;;
    'table cell') printf '| %s | b |\n| --- | --- |\n' "$(words "$2")" ;;
    section)
      printf '## Part\n'
      sentence="$(words 50)"
      printf '\n%s\n' "$sentence" "$sentence" "$sentence" "$sentence" "$(words "$(($2 - 200))")"
      ;;
  esac >> "$ROOT/README.md"
}

@test "each kind passes at its limit and fails one word over, naming the line, the kind and the count" {
  local row kind limit
  for row in 'paragraph|60' 'list item|45' 'table cell|35' 'section|250'; do
    kind="${row%|*}"; limit="${row#*|}"
    write_block "$kind" "$limit"
    run bash "$CHECK" --root "$ROOT"
    [ "$status" -eq 0 ] || { echo "$kind at its limit: $output"; return 1; }
    write_block "$kind" "$((limit + 1))"
    run bash "$CHECK" --root "$ROOT"
    [ "$status" -eq 1 ] || { echo "$kind over its limit: status $status"; return 1; }
    grep -qxF -- "README.md:3: $kind of $((limit + 1)) words, limit $limit" <<<"$output" || { echo "$kind: $output"; return 1; }
    grep -qF -- 'Never raise a limit' <<<"$output" || return 1
  done
}

@test "each form the check does not measure is refused, naming the line" {
  local name body
  while IFS='~' read -r name body; do
    printf 'Text\n\n%b\n' "$body" > "$ROOT/README.md"
    run bash "$CHECK" --root "$ROOT"
    [ "$status" -eq 1 ] || { echo "$name passed: $body"; return 1; }
    grep -qF -- "README.md:3: $name: " <<<"$output" || { echo "wanted $name for $body, got: $output"; return 1; }
  done <<'ROWS'
tab~-\ttext
raw HTML tag~<table>
raw HTML tag~one<br>two
raw HTML tag~<span\nid="a">text</span>
raw HTML tag~text <img src="a.png">
indented line~  - nested
indented line~  ```bash\n  ls\n  ```
wrapped link or image~[two\nlines](a.md)
wrapped link or image~[text](\na.md)
wrapped link or image~![two\nlines](a.png)
wrapped link or image~[![Build](https://a/b.svg)\n](https://a)
wrapped link or image~[see [1] the\ndocs](a.md)
table row with no leading pipe~A | B\n--- | ---\nfoo | bar
table row with no leading pipe~A | B\n| --- | --- |
ROWS

  printf '| A | B |\n| --- | --- |\nfoo | bar\n' > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 1 ]
  grep -qF -- 'README.md:3: table row with no leading pipe: ' <<<"$output"

  printf 'A | B\n--- | ---\nfoo | bar\nbaz | qux\n' > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 1 ]
  local line
  for line in 1 2 3 4; do
    grep -qF -- "README.md:$line: table row with no leading pipe: " <<<"$output" || { echo "line $line: $output"; return 1; }
  done
}

@test "a refused form inside code or a comment passes, and so does an image tag alone on its line" {
  printf 'Text `<n>`\n\n```html\n\t<table>\n```\n\n<!--\n  <br>\n-->\n\n<img src="a.png">\n' > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
}

@test "text after a one-line triple-backtick span is still counted" {
  printf '```npx foo```\n\n%s\n\n```bash\nls\n```\n' "$(words 61)" > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 1 ]
  grep -qxF -- 'README.md:3: paragraph of 61 words, limit 60' <<<"$output"
}

@test "a missing README and one with no words fail" {
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 1 ]
  grep -qF -- 'cannot be read (ENOENT)' <<<"$output"

  printf '\n<!-- nothing shown -->\n' > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 1 ]
  grep -qF -- 'holds no words' <<<"$output"

  : > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 1 ]
  grep -qF -- 'holds no words' <<<"$output"
}
