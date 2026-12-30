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

@test "a raw HTML table fails, and one shown in code does not" {
  printf 'Text\n\n<table><tr><td>cell</td></tr></table>\n' > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 1 ]
  grep -qF -- 'README.md:3: raw HTML table' <<<"$output"

  printf 'Text with `<table>`\n\n```html\n<table>\n```\n' > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 0 ]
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

# expect_finding <finding>: the README at $ROOT fails with exactly that line.
expect_finding() {
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 1 ] || { echo "status $status, wanted: $1"; return 1; }
  grep -qxF -- "$1" <<<"$output" || { echo "wanted: $1, got: $output"; return 1; }
}

@test "text after a one-line triple-backtick span is still counted" {
  printf '```npx foo```\n\n%s\n\n```bash\nls\n```\n' "$(words 61)" > "$ROOT/README.md"
  expect_finding 'README.md:3: paragraph of 61 words, limit 60'
}

@test "a list item's indented paragraphs count toward the item" {
  printf -- '- %s\n\n  %s\n' "$(words 23)" "$(words 23)" > "$ROOT/README.md"
  expect_finding 'README.md:1: list item of 46 words, limit 45'

  printf -- '- %s\n\n<b>%s</b>\n' "$(words 23)" "$(words 23)" > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 0 ]
}

@test "a paragraph after a nested list is not counted toward the nested item" {
  printf -- '- %s\n  - %s\n\n  %s\n' "$(words 5)" "$(words 30)" "$(words 30)" > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 0 ]
}

@test "a wrapped link, image or tag does not split its paragraph" {
  local hidden
  for hidden in '[docs](\nhttps://example.com/)' 'docs\n![two\nlines](a.png)' 'docs <span\nid="a"\n>'; do
    printf "%s $hidden\n%s\n" "$(words 35)" "$(words 30)" > "$ROOT/README.md"
    expect_finding 'README.md:1: paragraph of 66 words, limit 60'
  done
}

@test "a table without leading pipes is held to the cell limit" {
  printf 'Command | What it does\n--- | ---\nfoo | %s\n' "$(words 36)" > "$ROOT/README.md"
  expect_finding 'README.md:3: table cell of 36 words, limit 35'

  printf 'A | B\n--- | ---\n%s | %s\n%s | %s\n' \
    "$(words 20)" "$(words 20)" "$(words 20)" "$(words 20)" > "$ROOT/README.md"
  run bash "$CHECK" --root "$ROOT"
  [ "$status" -eq 0 ]
}

@test "words on each side of a tag are counted apart" {
  printf '| %s one<br>two | b |\n| --- | --- |\n' "$(words 34)" > "$ROOT/README.md"
  expect_finding 'README.md:1: table cell of 36 words, limit 35'
}

@test "a raw HTML list fails" {
  local tag
  for tag in ul ol li; do
    printf 'Text\n\n<%s>\n' "$tag" > "$ROOT/README.md"
    expect_finding 'README.md:3: raw HTML list: use a Markdown list, whose items are counted'
  done
}

@test "a wrapped image or link target keeps later line numbers true" {
  printf '![two\nlines](a.png)\n\n[text](\nb.md)\n\n%s\n' "$(words 61)" > "$ROOT/README.md"
  expect_finding 'README.md:7: paragraph of 61 words, limit 60'
}
