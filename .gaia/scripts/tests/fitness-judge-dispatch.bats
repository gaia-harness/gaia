#!/usr/bin/env bats
#
# Pins the contracts the /gaia-fitness judgment step relies on, all owned by
# .gaia/scripts/fitness-judge-input.sh:
#   1. the dispatch condition (build exits 3 when there is nothing to judge), and
#   2. the input build: what enters it, per-file line numbers, parts that fit
#      one Read, and groups that keep a file's slices together.
#
# Run under bash 5: `.gaia/scripts/bats5.sh .gaia/scripts/tests/fitness-judge-dispatch.bats < /dev/null`
# (.claude/rules/bats-assertions.md).

setup() {
  . "$BATS_TEST_DIRNAME/helpers/fitness-judge-project.sh"
  fitness_judge_setup
}

@test "nothing to judge: only third-party and ignored skills" {
  write_report "$(entry .claude/skills/vendored/SKILL.md skill third-party false),$(entry .claude/skills/local/SKILL.md skill ignored false)"
  build
  [ "$status" -eq 3 ]
}

@test "nothing to judge: a rule that is not path scoped" {
  write_report "$(entry .claude/rules/always.md rule adopter false)"
  build
  [ "$status" -eq 3 ]
}

@test "nothing to judge: references and wiki pages alone" {
  write_report "$(entry .claude/skills/example/references/a.md reference adopter false),$(entry wiki/page.md wiki adopter false)"
  build
  [ "$status" -eq 3 ]
}

@test "nothing to judge: an empty inventory" {
  write_report ""
  build
  [ "$status" -eq 3 ]
}

@test "nothing to judge: a listed path that is not a regular file" {
  write_report "$(entry .claude/agents/missing.md agent adopter false)"
  build
  [ "$status" -eq 3 ]
}

@test "dispatch runs for a gaia-shipped command, an unknown agent, an adopter skill and a scoped rule" {
  local kind ownership path_scoped rows_run=0
  while read -r kind ownership path_scoped; do
    rm -rf "$OUT"
    mkdir -p "$PROJECT/.claude/x"
    printf 'body\n' >"$PROJECT/.claude/x/$kind.md"
    write_report "$(entry ".claude/x/$kind.md" "$kind" "$ownership" "$path_scoped")"
    build
    [ "$status" -eq 0 ] || return 1
    rows_run=$((rows_run + 1))
  done <<'ROWS'
command gaia-shipped false
agent unknown false
skill adopter false
rule adopter true
ROWS
  [ "$rows_run" -eq 4 ]
}

@test "the input numbers each judged line within its own file" {
  local tab=$'\t'
  small_project
  build
  [ "$status" -eq 0 ]
  run bash -c "cat '$OUT'/part-*.md | grep -E '^ *[0-9]+${tab}(first|second|third) '"
  [ "${#lines[@]}" -eq 5 ]
  [[ "${lines[0]}" =~ ^\ *5${tab}first\ a$ ]]
  [[ "${lines[2]}" =~ ^\ *1${tab}first\ b$ ]]
  [[ "${lines[4]}" =~ ^\ *3${tab}third\ b$ ]]
}

@test "the input also judges a Markdown file that names AskUserQuestion, never a vendored or worktree copy" {
  mkdir -p "$PROJECT/.claude/skills/a" "$PROJECT/.claude/skills/b" "$PROJECT/wiki" "$PROJECT/.claude/skills/vendored" \
    "$PROJECT/.claude/worktrees/other/.claude/skills/c" "$PROJECT/apps/web/.claude/rules"
  printf 'plain\n' >"$PROJECT/.claude/skills/a/SKILL.md"
  printf 'asks via AskUserQuestion\n' >"$PROJECT/.claude/skills/b/SKILL.md"
  printf 'wiki page using AskUserQuestion\n' >"$PROJECT/wiki/page.md"
  printf 'unrelated\n' >"$PROJECT/wiki/other.md"
  printf 'vendored AskUserQuestion\n' >"$PROJECT/.claude/skills/vendored/SKILL.md"
  printf 'sibling worktree AskUserQuestion\n' >"$PROJECT/.claude/worktrees/other/.claude/skills/c/SKILL.md"
  printf 'app rule AskUserQuestion\n' >"$PROJECT/apps/web/.claude/rules/r.md"
  git -C "$PROJECT" add .claude/skills/a .claude/skills/b .claude/skills/vendored apps wiki
  write_report "$(entry .claude/skills/a/SKILL.md skill adopter false),$(entry .claude/skills/vendored/SKILL.md skill third-party false)"
  build
  [ "$status" -eq 0 ]
  run bash -c "cat '$OUT'/part-*.md | grep '^<<<GAIA-FITNESS-FILE-BEGIN ' | sort -u"
  [ "${#lines[@]}" -eq 4 ]
  [ "${lines[0]}" = "<<<GAIA-FITNESS-FILE-BEGIN .claude/skills/a/SKILL.md" ]
  [ "${lines[1]}" = "<<<GAIA-FITNESS-FILE-BEGIN .claude/skills/b/SKILL.md" ]
  [ "${lines[2]}" = "<<<GAIA-FITNESS-FILE-BEGIN apps/web/.claude/rules/r.md" ]
  [ "${lines[3]}" = "<<<GAIA-FITNESS-FILE-BEGIN wiki/page.md" ]
}

@test "the first part is a digest of every skill's frontmatter, and only that" {
  small_project
  build
  [ "$status" -eq 0 ]
  [ "$(jq -r '.groups[0].parts[0].path' "$OUT/manifest.json")" = "$OUT/part-001.md" ]
  grep -q '^This part is a skill-descriptions digest part' "$OUT/part-001.md"
  run grep -c '^<<<GAIA-FITNESS-FILE-BEGIN ' "$OUT/part-001.md"
  [ "$output" = "1" ]
  grep -qF 'description: does a' "$OUT/part-001.md"
  grep -qF 'first a' "$OUT/part-001.md" && return 1
  grep -q '^This part is a skill-descriptions digest part' "$OUT/part-002.md" && return 1
  true
}

@test "a skill digest larger than one part keeps every digest part in one group, each carrying the digest declaration" {
  local name
  for name in a b c d; do
    mkdir -p "$PROJECT/.claude/skills/$name"
    printf -- '---\nname: %s\ndescription: %s\n---\nbody %s\n' "$name" "$(printf 'trigger words for %s ' "$name" | head -c 200)" "$name" >"$PROJECT/.claude/skills/$name/SKILL.md"
  done
  git -C "$PROJECT" add .claude
  write_report "$(entry .claude/skills/a/SKILL.md skill adopter false),$(entry .claude/skills/b/SKILL.md skill adopter false),$(entry .claude/skills/c/SKILL.md skill adopter false),$(entry .claude/skills/d/SKILL.md skill adopter false)"
  build --part-bytes 800 --group-bytes 600
  [ "$status" -eq 0 ]
  run bash -c "grep -l '^This part is a skill-descriptions digest part' '$OUT'/part-*.md"
  [ "${#lines[@]}" -gt 1 ]
  run bash -c "grep -h '^This part is a skill-descriptions digest part' '$OUT'/part-*.md | sort -u"
  [ "${#lines[@]}" -eq 1 ]
  [[ "$output" == *"across all digest parts together"* ]]
  run bash -c "grep -l '^This part is a skill-descriptions digest part' '$OUT'/part-*.md | while read -r part; do jq -r --arg part \"\$part\" '.groups[] | select(any(.parts[]; .path == \$part)) | .group' '$OUT/manifest.json'; done | sort -u"
  [ "${#lines[@]}" -eq 1 ]
  [ "$(jq '.groups | length' "$OUT/manifest.json")" -gt 1 ]
}

@test "a skill's SKILL.md and reference file land in the same group when the pair straddles a group boundary" {
  local line
  mkdir -p "$PROJECT/.claude/agents" "$PROJECT/.claude/skills/s/references"
  for line in $(seq 1 20); do printf 'agent line %s\n' "$line"; done >"$PROJECT/.claude/agents/x.md"
  for line in $(seq 1 20); do printf 'skill line %s\n' "$line"; done >"$PROJECT/.claude/skills/s/SKILL.md"
  for line in $(seq 1 20); do printf 'ref line %s\n' "$line"; done >"$PROJECT/.claude/skills/s/references/ref.md"
  git -C "$PROJECT" add .claude
  write_report "$(entry .claude/agents/x.md agent adopter false),$(entry .claude/skills/s/SKILL.md skill adopter false),$(entry .claude/skills/s/references/ref.md skill adopter false)"
  build --group-bytes 1400
  [ "$status" -eq 0 ]
  [ "$(jq '.groups | length' "$OUT/manifest.json")" -eq 2 ]
  run bash -c "grep -l '^<<<GAIA-FITNESS-FILE-BEGIN .claude/skills/s/' '$OUT'/part-*.md | while read -r part; do jq -r --arg part \"\$part\" '.groups[] | select(any(.parts[]; .path == \$part)) | .group' '$OUT/manifest.json'; done | sort -u"
  [ "${#lines[@]}" -eq 1 ]
  run bash -c "cat '$OUT'/part-*.md | grep -c '^<<<GAIA-FITNESS-FILE-BEGIN .claude/skills/s/'"
  [ "$output" = "2" ]
}

@test "every part fits its budget, ends with its own end mark, and every judged line appears exactly once" {
  local file line expected actual part budget=600
  mkdir -p "$PROJECT/.claude/agents"
  for file in one two three; do
    for line in $(seq 1 40); do printf '%s line %s\n' "$file" "$line"; done >"$PROJECT/.claude/agents/$file.md"
  done
  git -C "$PROJECT" add .claude
  write_report "$(entry .claude/agents/one.md agent adopter false),$(entry .claude/agents/two.md agent adopter false),$(entry .claude/agents/three.md agent adopter false)"
  build --part-bytes "$budget" --group-bytes 100000
  [ "$status" -eq 0 ]
  [ "$(jq '[.groups[].parts[]] | length' "$OUT/manifest.json")" -gt 3 ]
  while IFS=$'\t' read -r part end_mark; do
    [ "$(LC_ALL=C wc -c <"$part" | tr -d ' ')" -le "$budget" ] || return 1
    [ "$(tail -n 1 "$part")" = "<<<GAIA-FITNESS-PART-END $end_mark" ] || return 1
  done < <(jq -r '.groups[].parts[] | "\(.path)\t\(.end_mark)"' "$OUT/manifest.json")
  [ "$(jq '[.groups[].parts[].end_mark] | unique | length' "$OUT/manifest.json")" = "$(jq '[.groups[].parts[]] | length' "$OUT/manifest.json")" ]
  expected="$(cat "$PROJECT"/.claude/agents/*.md | sort)"
  actual="$(cat "$OUT"/part-*.md | grep -E $'^ *[0-9]+\t' | cut -f2- | sort)"
  [ "$actual" = "$expected" ]
}

@test "a file larger than a part is sliced with its own line numbers, all in one group" {
  local tab=$'\t'
  mkdir -p "$PROJECT/.claude/agents"
  seq 1 200 | sed 's/^/big line /' >"$PROJECT/.claude/agents/big.md"
  printf 'small\n' >"$PROJECT/.claude/agents/small.md"
  git -C "$PROJECT" add .claude
  write_report "$(entry .claude/agents/big.md agent adopter false),$(entry .claude/agents/small.md agent adopter false)"
  build --part-bytes 800 --group-bytes 3000
  [ "$status" -eq 0 ]
  run bash -c "grep -l '^<<<GAIA-FITNESS-FILE-BEGIN .claude/agents/big.md' '$OUT'/part-*.md"
  [ "${#lines[@]}" -gt 1 ]
  run jq -r --arg first "${lines[0]}" --arg last "${lines[${#lines[@]}-1]}" '[.groups[] | select(any(.parts[]; .path == $first or .path == $last)) | .group] | unique | length' "$OUT/manifest.json"
  [ "$output" = "1" ]
  run bash -c "cat '$OUT'/part-*.md | grep -E '^ *200${tab}big line 200$'"
  [ "$status" -eq 0 ]
  [ "$(jq '.groups | length' "$OUT/manifest.json")" -gt 1 ]
}

@test "build refuses a non-empty output folder" {
  small_project
  mkdir -p "$OUT"
  : >"$OUT/stale"
  build
  [ "$status" -eq 2 ]
}

@test "prompt prints one Input line per part, then the Rule line" {
  small_project
  build
  [ "$status" -eq 0 ]
  run bash "$SCRIPT" prompt --manifest "$OUT/manifest.json" --group 1 --rule /abs/user-questions.md
  [ "$status" -eq 0 ]
  [ "${lines[0]}" = "Input: $OUT/part-001.md" ]
  [ "${lines[${#lines[@]}-1]}" = "Rule: /abs/user-questions.md" ]
  [ "${#lines[@]}" -eq "$(($(jq '.groups[0].parts | length' "$OUT/manifest.json") + 1))" ]
}

# bats test_tags=protected
@test "a content line over 1900 bytes is split into continuation lines that keep its line number" {
  local tab=$'\t'
  mkdir -p "$PROJECT/.claude/agents"
  { printf 'short\n'; head -c 4500 /dev/zero | tr '\0' 'x'; printf '\n'; } >"$PROJECT/.claude/agents/long.md"
  git -C "$PROJECT" add .claude
  write_report "$(entry .claude/agents/long.md agent adopter false)"
  build
  [ "$status" -eq 0 ]
  run bash -c "cat '$OUT'/part-*.md | grep -cE '^ *2${tab}x+\$'"
  [ "$output" = "3" ]
  [ "$(cat "$OUT"/part-*.md | LC_ALL=C awk '{ if (length($0) > 1999) bad = 1 } END { print bad + 0 }')" = "0" ]
}

@test "a listed path under a symlinked folder that points outside the project is skipped" {
  mkdir -p "$PROJECT/.claude" "$BATS_TEST_TMPDIR/outside"
  printf 'outside secret\n' >"$BATS_TEST_TMPDIR/outside/a.md"
  ln -s "$BATS_TEST_TMPDIR/outside" "$PROJECT/.claude/agents"
  write_report "$(entry .claude/agents/a.md agent adopter false)"
  build
  [ "$status" -eq 3 ]
}

@test "build never copies a file reached through a symlinked parent folder that points outside the project" {
  small_project
  sentinel="OUTSIDE-SENTINEL-7f3a9c1e"
  mkdir -p "$BATS_TEST_TMPDIR/outside"
  printf '%s\n' "$sentinel" >"$BATS_TEST_TMPDIR/outside/a.md"
  ln -s "$BATS_TEST_TMPDIR/outside" "$PROJECT/.claude/agents"
  write_report "$(entry .claude/skills/a/SKILL.md skill adopter false),$(entry .claude/agents/a.md agent adopter false)"
  build
  [ "$status" -eq 0 ]
  ls "$OUT"/part-*.md >/dev/null
  grep -rqF -- "$sentinel" "$OUT" && return 1
  grep -qF -- "first a" "$OUT"/part-*.md
}

@test "a failed build leaves the output folder empty so a retry is not refused" {
  small_project
  mkdir -p "$BATS_TEST_TMPDIR/broken-bin"
  printf '#!/bin/sh\nexit 1\n' >"$BATS_TEST_TMPDIR/broken-bin/od"
  chmod +x "$BATS_TEST_TMPDIR/broken-bin/od"
  PATH="$BATS_TEST_TMPDIR/broken-bin:$PATH" build
  [ "$status" -ne 0 ]
  [ -z "$(ls -A "$OUT")" ]
  build
  [ "$status" -eq 0 ]
}
