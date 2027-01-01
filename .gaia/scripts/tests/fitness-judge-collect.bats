#!/usr/bin/env bats
#
# Pins how `collect` of .gaia/scripts/fitness-judge-input.sh classifies a judge's
# reply: one that does not prove it read every part to its end is a no-op, never
# a clean pass. Also pins that the reply's documented shape can be saved.
#
# Run under bash 5: `.gaia/scripts/bats5.sh .gaia/scripts/tests/fitness-judge-collect.bats < /dev/null`
# (.claude/rules/bats-assertions.md).

setup() {
  . "$BATS_TEST_DIRNAME/helpers/fitness-judge-project.sh"
  fitness_judge_setup
}

# receipts <group>: a reply holding a correct receipt for every part of the group.
receipts() {
  jq --argjson group "$1" '[.groups[] | select(.group == $group) | .parts[] | {judgment: "input-read", file: .path, end_mark: .end_mark}]' "$OUT/manifest.json"
}

collect() {
  run bash "$SCRIPT" collect --manifest "$OUT/manifest.json" --out "$BATS_TEST_TMPDIR/judgment.json"
}

# bats test_tags=protected
@test "collect: an empty array is a no-op, never a clean pass" {
  small_project
  build
  printf '[]\n' >"$OUT/reply-1.json"
  collect
  [ "$status" -eq 1 ]
  [[ "$output" == "no-op group 1: "* ]]
  [ ! -e "$BATS_TEST_TMPDIR/judgment.json" ]
}

@test "collect: an absent reply is a no-op" {
  small_project
  build
  collect
  [ "$status" -eq 1 ]
}

@test "collect: a reply missing one part's receipt is a no-op" {
  small_project
  build
  receipts 1 | jq '.[1:] + [{"judgment":"terminology","file":"a.md","line":3,"message":"m","remediation":"r"}]' >"$OUT/reply-1.json"
  collect
  [ "$status" -eq 1 ]
  [[ "$output" == *"receipts do not match"* ]]
}

@test "collect: a receipt with a wrong end mark is a no-op" {
  small_project
  build
  receipts 1 | jq '.[0].end_mark = "guessed"' >"$OUT/reply-1.json"
  collect
  [ "$status" -eq 1 ]
}

@test "collect: a could-not-read element is a no-op" {
  small_project
  build
  receipts 1 | jq '. + [{"judgment":"input-unreadable","file":"part","line":1,"message":"too large","remediation":"r"}]' >"$OUT/reply-1.json"
  collect
  [ "$status" -eq 1 ]
  [[ "$output" == *"could not read"* ]]
}

@test "collect: a finding of an unknown judgment or a string line is a no-op" {
  small_project
  build
  receipts 1 | jq '. + [{"judgment":"vibes","file":"a.md","line":3,"message":"m","remediation":"r"}]' >"$OUT/reply-1.json"
  collect
  [ "$status" -eq 1 ]
  receipts 1 | jq '. + [{"judgment":"terminology","file":"a.md","line":"3","message":"m","remediation":"r"}]' >"$OUT/reply-1.json"
  collect
  [ "$status" -eq 1 ]
}

@test "collect: full receipts merge every group's findings with receipts removed" {
  mkdir -p "$PROJECT/.claude/agents"
  seq 1 60 | sed 's/^/a line /' >"$PROJECT/.claude/agents/a.md"
  seq 1 60 | sed 's/^/b line /' >"$PROJECT/.claude/agents/b.md"
  git -C "$PROJECT" add .claude
  write_report "$(entry .claude/agents/a.md agent adopter false),$(entry .claude/agents/b.md agent adopter false)"
  build --part-bytes 1200 --group-bytes 1200
  [ "$status" -eq 0 ]
  [ "$(jq '.groups | length' "$OUT/manifest.json")" -eq 2 ]
  receipts 1 | jq '. + [{"judgment":"recommendation-authority","file":"a.md","line":3,"message":"m","remediation":"r"}]' >"$OUT/reply-1.json"
  receipts 2 >"$OUT/reply-2.json"
  collect
  [ "$status" -eq 0 ]
  [ "$(jq -c 'map(.judgment)' "$BATS_TEST_TMPDIR/judgment.json")" = '["recommendation-authority"]' ]
}

# bats test_tags=whole-tree
@test "a reply in the judge's documented shape passes the secret guard and collect" {
  local repository_root guard receipt_shape reply
  repository_root="$(cd "$SCRIPTS_DIR/../.." && pwd)"
  guard="$repository_root/.claude/hooks/block-secrets-write.sh"
  receipt_shape="$(grep -F '{"judgment":"input-read"' "$repository_root/.claude/agents/fitness-judge.md")"
  [ "$(wc -l <<<"$receipt_shape")" -eq 1 ]
  small_project
  build
  [ "$status" -eq 0 ]
  reply="$(jq -c --arg shape "$receipt_shape" '
    [.groups[] | select(.group == 1) | .parts[] as $part
      | $shape | fromjson
      | map_values(if . == "<input path>" then $part.path elif . == "<end mark>" then $part.end_mark else . end)]
  ' "$OUT/manifest.json")"

  guard_answer() {
    jq -n --arg file_path "$OUT/reply-1.json" --arg content "$1" \
      '{hook_event_name: "PreToolUse", tool_name: "Write", tool_input: {file_path: $file_path, content: $content}}' \
      | bash "$guard"
  }
  # The refusal shows that the guard reads this payload, so the silence below is
  # an answer.
  run guard_answer "${reply//end_mark/token}"
  [ "$status" -eq 0 ]
  [[ "$output" == *'"deny"'* ]]
  run guard_answer "$reply"
  [ "$status" -eq 0 ]
  [ -z "$output" ]

  printf '%s\n' "$reply" >"$OUT/reply-1.json"
  collect
  [ "$status" -eq 0 ]
}
