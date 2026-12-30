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
}
