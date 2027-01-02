#!/usr/bin/env bats

# The nudges as buttons above the prompt: .gaia/statusline/nudges-json.sh, which
# prints the list the statusline also shows, and the part of
# .claude/skills/gaia-usage that draws it. A driver stands in for Claude Code's
# side of the mod API, and every script behind it is the real one. That Claude
# Code draws the row and runs the command is not tested here.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/tests/statusline/nudge-buttons.bats < /dev/null

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  MAIN="$TEMPORARY_DIRECTORY/main"
  CACHE="$MAIN/.gaia/local/cache/shared/update-check.json"
  mkdir -p "$MAIN/.gaia/scripts" "$MAIN/.gaia/local/cache/shared" "$MAIN/.gaia/local/debt" "$MAIN/.claude/skills"
  cp -R "$REPO_ROOT/.gaia/statusline" "$MAIN/.gaia/"
  cp "$REPO_ROOT/.gaia/scripts/main-root-lib.sh" "$MAIN/.gaia/scripts/"
  cp -R "$REPO_ROOT/.claude/skills/gaia-usage" "$MAIN/.claude/skills/"
  git init -q -b main "$MAIN"
  git -C "$MAIN" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false commit -q --allow-empty -m init
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' >"$MAIN/.gaia/local/setup-state.json"
  printf '{"openCount":103}' >"$MAIN/.gaia/local/debt/count.json"
  printf '{"gaiaHasUpdate":true,"gaiaLatest":"9.9.9","outdatedCount":3,"cleanseNudge":true,"cleanseNudgeReason":"34 days since review","wikiDriftCount":24}' >"$CACHE"
  mkdir "$TEMPORARY_DIRECTORY/home"
}

list() {
  run --separate-stderr bash "$MAIN/.gaia/statusline/nudges-json.sh" "${1:-$MAIN}"
  [ "$status" -eq 0 ] || { echo "list: $output $stderr"; return 1; }
}

# drive <steps JSON>
drive() {
  run --separate-stderr node "$REPO_ROOT/.gaia/tests/helpers/usage-mod-driver.mjs" "$MAIN/.claude/skills/gaia-usage" "$1"
  [ "$status" -eq 0 ] || { echo "driver: $output $stderr"; return 1; }
}

statusline_text() {
  jq -n --arg folder "$MAIN" '{workspace: {current_dir: $folder}}' \
    | env HOME="$TEMPORARY_DIRECTORY/home" COLUMNS=400 bash "$MAIN/.gaia/statusline/gaia-statusline.sh" \
    | sed $'s/\x1b\\[[0-9;]*m//g'
}

@test "the list names the statusline's commands in the statusline's order" {
  local expected
  printf '{"gaiaHasUpdate":true,"gaiaLatest":"9.9.9","outdatedCount":3,"codifyCandidateCount":4,"codifyNudgeReason":"4 recurring patterns","cleanseNudge":true,"residueCandidateCount":6,"wikiDriftCount":25,"fitnessGrade":"B+"}' >"$CACHE"
  printf '{"features":[{"id":"alpha","scope":"machine"}]}' >"$MAIN/.gaia/setup-features.json"
  expected="$(statusline_text | grep -oE '/[a-z]+-[a-z]+')"
  [ "$(wc -l <<<"$expected")" -eq 9 ] || { echo "$expected"; return 1; }
  list
  [ "$(jq -r '.nudges[] | "/" + .command' <<<"$output")" = "$expected" ] || { echo "$output"; return 1; }
}

@test "a nudge shows its short reason, or its full one without a short form, and a teammate's update names no command" {
  printf '{"ghLogin":"me","gaiaUpdateClaims":[{"number":1,"tag":"v9.9.9","authorLogin":"mate"}],"outdatedCount":3,"cleanseNudge":true,"cleanseNudgeReason":"34 days since review"}' >"$CACHE"
  list
  [ "$(jq -c '[.nudges[] | [.text, .command]]' <<<"$output")" = '[["⌛️ GAIA 9.9.9 (@mate)",null],["📦 /update-deps (3)","update-deps"],["🔎 /gaia-cleanse (34 days since review)","gaia-cleanse"],["🐛 /gaia-debt (103)","gaia-debt"]]' ] || { echo "$output"; return 1; }
}

@test "a linked worktree, a setup that runs and one that never finished have no nudges" {
  git -C "$MAIN" worktree add -q "$TEMPORARY_DIRECTORY/linked" -b linked
  list "$TEMPORARY_DIRECTORY/linked"
  [ "$(jq -c .nudges <<<"$output")" = "[]" ] || { echo "linked: $output"; return 1; }
  touch "$MAIN/.gaia/local/setup-running"
  list
  [ "$(jq -c .nudges <<<"$output")" = "[]" ] || { echo "running: $output"; return 1; }
  rm "$MAIN/.gaia/local/setup-running" "$MAIN/.gaia/local/setup-state.json"
  list
  [ "$(jq -c .nudges <<<"$output")" = "[]" ] || { echo "unfinished: $output"; return 1; }
}

@test "a terminal shows the nudges in exactly one place, and Desktop shows the buttons either way" {
  local settings place terminal row
  while IFS='|' read -r settings place; do
    rm -f "$MAIN/.gaia/local/settings.json"
    [ "$settings" = none ] || printf '%s' "$settings" >"$MAIN/.gaia/local/settings.json"
    drive '[{"event":"turn.complete","surfaces":["terminal","desktop"]},{"draw":{"surface":"terminal","bodyColumns":200}},{"draw":{"surface":"desktop","bodyColumns":200}}]'
    terminal="$(sed -n 2p <<<"$output")"
    row="$(sed -n 3p <<<"$output")"
    grep -qF '[🐛 /gaia-debt (103)]' <<<"$row" || { echo "$settings: desktop: $row"; return 1; }
    if [ "$place" = buttons ]; then
      grep -qF '[🐛 /gaia-debt (103)]' <<<"$terminal" || { echo "$settings: row: $terminal"; return 1; }
      [ "$(statusline_text | grep -c '/gaia-debt')" -eq 0 ] || { echo "$settings: both"; return 1; }
    else
      [ "$terminal" = engine ] || { echo "$settings: row: $terminal"; return 1; }
      [ "$(statusline_text | grep -c '/gaia-debt')" -eq 1 ] || { echo "$settings: neither"; return 1; }
    fi
  done <<'CASES'
none|statusline
{"version":1,"statusline":{"left":"gaia"}}|statusline
{"version":1,"statusline":{"right":"statusline"}}|statusline
{"version":1,"statusline":{"left":"gaia","right":"buttons"}}|buttons
{"version":1,"statusline":{"right":["buttons"]}}|statusline
{"statusline":{"right":"buttons"}}|statusline
{"version":1,"statusline":{"right":"buttons"}|statusline
CASES
}

@test "a terminal row is right-aligned and holds what fits with a +N, and a Desktop row is left-aligned and wraps every nudge" {
  printf '{"version":1,"statusline":{"right":"buttons"}}' >"$MAIN/.gaia/local/settings.json"
  # The five buttons with their gaps take 142 columns, and the first two with
  # ` +3` take 54.
  drive '[{"event":"turn.complete","surfaces":["terminal"]},
    {"draw":{"surface":"terminal","bodyColumns":142}},{"draw":{"surface":"terminal","bodyColumns":141}},
    {"draw":{"surface":"terminal","bodyColumns":54}},{"draw":{"surface":"terminal","bodyColumns":53}},
    {"draw":{"surface":"terminal","bodyColumns":10}},{"draw":{"surface":"desktop","bodyColumns":10}}]'
  [ "$(tail -n +2 <<<"$output")" = "flex-end nowrap | [🚀 /update-gaia (9.9.9)] | [📦 /update-deps (3)] | [🔎 /gaia-cleanse (34 days since review)] | [🐛 /gaia-debt (103)] | [🧠 /gaia-wiki (24)]
flex-end nowrap | [🚀 /update-gaia (9.9.9)] | [📦 /update-deps (3)] | [🔎 /gaia-cleanse (34 days since review)] | [🐛 /gaia-debt (103)] | +1
flex-end nowrap | [🚀 /update-gaia (9.9.9)] | [📦 /update-deps (3)] | +3
flex-end nowrap | [🚀 /update-gaia (9.9.9)] | +4
flex-end nowrap | +5
flex-start wrap | [🚀 /update-gaia (9.9.9)] | [📦 /update-deps (3)] | [🔎 /gaia-cleanse (34 days since review)] | [🐛 /gaia-debt (103)] | [🧠 /gaia-wiki (24)]" ] || { echo "$output"; return 1; }
}

# Claude Desktop holds a command until the first message and shows nothing of it.
@test "outside a terminal the buttons wait for the session's first answer" {
  local surface draws
  printf '{"version":1,"statusline":{"right":"buttons"}}' >"$MAIN/.gaia/local/settings.json"
  for surface in desktop vscode mobile; do
    draws='{"draw":{"surface":"terminal","bodyColumns":20}},{"draw":{"surface":"'"$surface"'","bodyColumns":20}}'
    drive '[{"event":"session.start","surfaces":["terminal","'"$surface"'"]},'"$draws"',{"event":"turn.complete"},'"$draws"']'
    [ "$(grep -v '^[0-9]*$' <<<"$output" | cut -d' ' -f1 | tr '\n' ' ')" = "flex-end engine flex-end flex-start " ] || { echo "$surface: $output"; return 1; }
  done
}

@test "a press runs the nudge's command once, shows that it waits for a turn, and says so when it is refused" {
  local draw='{"draw":{"surface":"desktop","bodyColumns":200}}'
  printf '{"outdatedCount":3}' >"$CACHE"
  drive '[{"event":"turn.complete","surfaces":["desktop"]},'"$draw"',{"press":"gaia-debt"}]'
  [ "$(tail -n +3 <<<"$output")" = "flex-start wrap | [📦 /update-deps (3)] | 🐛 /gaia-debt (103): waiting for Claude
gaia-debt gaia-debt" ] || { echo "$output"; return 1; }
  drive '[{"event":"turn.complete","surfaces":["desktop"]},'"$draw"',{"refuse":"gaia-debt"},'"$draw"']'
  [ "$(tail -n +3 <<<"$output")" = "/gaia-debt did not start. Type it to run it.
flex-start wrap | [📦 /update-deps (3)] | [🐛 /gaia-debt (103)]" ] || { echo "$output"; return 1; }
}

@test "where the buttons show, a turn's end runs both refreshers and draws what they found" {
  printf '#!/bin/bash\nprintf "%%s" "{\\"outdatedCount\\":7}" >"%s"\n' "$CACHE" >"$MAIN/.gaia/scripts/check-updates.sh"
  printf '#!/bin/bash\nprintf "{\\"openCount\\":8}" >"%s"\n' "$MAIN/.gaia/local/debt/count.json" >"$MAIN/.gaia/scripts/debt-count-refresh.sh"
  chmod +x "$MAIN"/.gaia/scripts/*.sh
  echo "case: a headless run starts nothing, and a terminal leaves the refreshers to its statusline"
  drive '[{"event":"turn.complete","surfaces":[]},{"event":"turn.complete","surfaces":["terminal"]}]'
  [ "$(head -1 <<<"$output")" = 0 ] || { echo "$output"; return 1; }
  [ "$(jq .openCount "$MAIN/.gaia/local/debt/count.json")" -eq 103 ]
  echo "case: a subagent's turn reads nothing"
  drive '[{"event":"turn.complete","surfaces":["desktop"],"input":{"agentId":"a1"}}]'
  [ "$output" = 0 ] || { echo "$output"; return 1; }
  echo "case: a turn ends in Desktop"
  drive '[{"event":"turn.complete","surfaces":["desktop"]},{"draw":{"surface":"desktop","bodyColumns":200}}]'
  [ "$(tail -1 <<<"$output")" = "flex-start wrap | [📦 /update-deps (7)] | [🐛 /gaia-debt (8)]" ] || { echo "$output"; return 1; }
}

@test "with nothing due, during a survey or with a list it cannot read, the mod leaves the row to Claude Code" {
  local draw='{"draw":{"surface":"desktop","bodyColumns":200}}'
  drive '[{"event":"turn.complete","surfaces":["desktop"]},{"draw":{"surface":"desktop","bodyColumns":200,"hasSurvey":true}}]'
  [ "$(tail -1 <<<"$output")" = engine ] || { echo "survey: $output"; return 1; }
  drive '[{"event":"turn.complete","surfaces":["desktop"]},'"$draw"',{"command":["mv","'"$MAIN"'/.gaia/statusline/nudges.sh","'"$MAIN"'/away"]},{"event":"turn.complete"},'"$draw"']'
  [ "$(sed -n 2p <<<"$output")" != engine ] || { echo "before: $output"; return 1; }
  [ "$(tail -1 <<<"$output")" = engine ] || { echo "unreadable: $output"; return 1; }
  mv "$MAIN/away" "$MAIN/.gaia/statusline/nudges.sh"
  rm "$CACHE" "$MAIN/.gaia/local/debt/count.json"
  drive '[{"event":"turn.complete","surfaces":["desktop"]},'"$draw"']'
  [ "$(tail -1 <<<"$output")" = engine ] || { echo "nothing due: $output"; return 1; }
}
