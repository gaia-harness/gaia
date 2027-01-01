#!/usr/bin/env bats

# .claude/skills/gaia-usage: the Claude Code mod that stores the account's usage
# windows. A driver stands in for Claude Code's side of the mod API, and the
# write command behind it is the real one. That the engine loads the mod and
# sends these fields is not tested here.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/tests/hooks/usage-mod.bats < /dev/null

bats_require_minimum_version 1.5.0

SESSION_A="0a1b2c3d-1111-4222-8333-444455556666"
SESSION_B="1b2c3d4e-2222-4333-8444-555566667777"

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  MAIN="$TEMPORARY_DIRECTORY/main"
  FOLDER="$MAIN/.gaia/local/cache/shared/rate-limits"
  # 2026-11-23T13:20:00Z
  export GAIA_RATE_LIMITS_NOW=1795440000
  mkdir -p "$MAIN/.gaia/scripts" "$MAIN/.claude/skills" "$MAIN/apps/web/.claude/skills"
  local script_name
  for script_name in rate-limits.sh rate-limits-lib.sh rate-limits-programs-lib.sh session-id-lib.sh main-root-lib.sh; do
    cp "$REPO_ROOT/.gaia/scripts/$script_name" "$MAIN/.gaia/scripts/"
  done
  cp -R "$REPO_ROOT/.claude/skills/gaia-usage" "$MAIN/.claude/skills/"
  cp -R "$REPO_ROOT/.claude/skills/gaia-usage" "$MAIN/apps/web/.claude/skills/"
  git -C "$MAIN" init -q -b main
  git -C "$MAIN" add .
  git -C "$MAIN" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false commit -q -m init
}

# drive <mod folder> <steps JSON>: runs from a directory outside the checkout,
# so only the mod's own folder can name it.
drive() {
  run --separate-stderr bash -c 'cd "$1" && exec node "$2" "$3" "$4"' _ \
    "$TEMPORARY_DIRECTORY" "$REPO_ROOT/.gaia/tests/helpers/usage-mod-driver.mjs" "$1" "$2"
  [ "$status" -eq 0 ] || { echo "driver: $output $stderr"; return 1; }
}

windows_of() {
  jq -c '.windows | map_values([.used_percentage, .resets_at])' "$FOLDER/$1.json"
}

@test "every window the session has is stored under the main checkout, from a linked worktree's root or app copy" {
  local folder
  git -C "$MAIN" worktree add -q "$TEMPORARY_DIRECTORY/linked" -b linked
  for folder in .claude/skills/gaia-usage apps/web/.claude/skills/gaia-usage; do
    rm -rf "$FOLDER"
    drive "$TEMPORARY_DIRECTORY/linked/$folder" "$(jq -nc --arg session "$SESSION_A" '[{session: $session, measure: [
      {kind: "five_hour", percentUsed: 89.5, resetsAt: "2026-11-23T16:00:00.412Z"},
      {kind: "seven_day", percentUsed: 41.4, resetsAt: "2026-11-26T16:00:00Z"},
      {kind: "spend_limit", percentUsed: 1200}]}]')"
    [ "$output" = '1 {"changed":["cost"]}' ] || { echo "$folder: $output"; return 1; }
    [ "$(windows_of "$SESSION_A")" = '{"five_hour":[90,1795449600],"seven_day":[41,1795708800]}' ] || { echo "$folder: $(windows_of "$SESSION_A")"; return 1; }
    [ ! -e "$TEMPORARY_DIRECTORY/linked/.gaia/local" ] || { echo "$folder: written in the worktree"; return 1; }
  done
}

@test "a session that inherits GIT_DIR still stores its reading" {
  export GIT_DIR="$MAIN/.git"
  drive "$MAIN/.claude/skills/gaia-usage" "$(jq -nc --arg session "$SESSION_A" '[{session: $session, measure: [{kind: "seven_day", percentUsed: 7, resetsAt: "2026-11-26T16:00:00Z"}]}]')"
  [ "$(windows_of "$SESSION_A")" = '{"seven_day":[7,1795708800]}' ]
}

@test "a plan without a 5-hour window stores the 7-day one alone, and no window at all stores nothing" {
  drive "$MAIN/.claude/skills/gaia-usage" "$(jq -nc --arg first "$SESSION_A" --arg second "$SESSION_B" '[
    {session: $first, measure: [{kind: "seven_day", percentUsed: 7, resetsAt: "2026-11-26T16:00:00Z"}]},
    {session: $second, measure: []}]')"
  [ "$output" = $'1 {"changed":["cost"]}\n0 {"changed":["cost"]}' ] || { echo "$output"; return 1; }
  [ "$(windows_of "$SESSION_A")" = '{"seven_day":[7,1795708800]}' ]
  [ ! -e "$FOLDER/$SESSION_B.json" ]
}

@test "a figure is written once, again when it moves or the session changes, and again after a write that failed" {
  local script="$MAIN/.gaia/scripts/rate-limits.sh"
  drive "$MAIN/.claude/skills/gaia-usage" "$(jq -nc --arg first "$SESSION_A" --arg second "$SESSION_B" --arg script "$script" '
    def measure($session; $percentage): {session: $session, measure: [{kind: "seven_day", percentUsed: $percentage, resetsAt: "2026-11-26T16:00:00Z"}]};
    [measure($first; 40), measure($first; 40.2), measure($first; 41), measure($second; 41),
     {command: ["mv", $script, ($script + ".away")]}, measure($second; 42),
     {command: ["mv", ($script + ".away"), $script]}, measure($second; 42), measure($second; 42)]')"
  [ "$(cut -d' ' -f1 <<<"$output" | tr '\n' ' ')" = "1 0 1 1 1 1 0 " ] || { echo "$output"; return 1; }
  [ "$(windows_of "$SESSION_A")" = '{"seven_day":[41,1795708800]}' ]
  [ "$(windows_of "$SESSION_B")" = '{"seven_day":[42,1795708800]}' ]
}

@test "a deleted reading is stored again once the same figures are a few minutes old" {
  drive "$MAIN/.claude/skills/gaia-usage" "$(jq -nc --arg session "$SESSION_A" --arg file "$FOLDER/$SESSION_A.json" '
    {session: $session, measure: [{kind: "seven_day", percentUsed: 92, resetsAt: "2026-11-26T16:00:00Z"}]} as $measure
    | [$measure, {command: ["rm", $file]}, {elapse: 60000}, $measure, {elapse: 300000}, $measure]')"
  [ "$(cut -d' ' -f1 <<<"$output" | tr '\n' ' ')" = "1 0 1 " ] || { echo "$output"; return 1; }
  [ "$(windows_of "$SESSION_A")" = '{"seven_day":[92,1795708800]}' ]
}

@test "outside a checkout, or with no bash to run, the mod stays silent and the turn's result is unchanged" {
  local steps
  steps="$(jq -nc --arg session "$SESSION_A" '[{session: $session, measure: [{kind: "seven_day", percentUsed: 7, resetsAt: "2026-11-26T16:00:00Z"}]}]')"
  cp -R "$REPO_ROOT/.claude/skills/gaia-usage" "$TEMPORARY_DIRECTORY/loose"
  drive "$TEMPORARY_DIRECTORY/loose" "$steps"
  [ "$output" = '0 {"changed":["cost"]}' ] || { echo "$output"; return 1; }
  [ -z "$stderr" ] || { echo "$stderr"; return 1; }

  mkdir "$TEMPORARY_DIRECTORY/no-bash"
  ln -s "$(command -v git)" "$TEMPORARY_DIRECTORY/no-bash/git"
  ln -s "$(command -v env)" "$TEMPORARY_DIRECTORY/no-bash/env"
  run --separate-stderr env PATH="$TEMPORARY_DIRECTORY/no-bash" "$(command -v node)" \
    "$REPO_ROOT/.gaia/tests/helpers/usage-mod-driver.mjs" "$MAIN/.claude/skills/gaia-usage" "$steps"
  [ "$status" -eq 0 ] || { echo "$output $stderr"; return 1; }
  [ "$output" = '1 {"changed":["cost"]}' ] || { echo "$output"; return 1; }
  [ -z "$stderr" ] || { echo "$stderr"; return 1; }
  [ ! -e "$FOLDER" ]
}
