#!/usr/bin/env bats

# The nudges as buttons above the prompt: .gaia/statusline/nudges-json.sh, which
# prints the list the statusline also shows, and the part of
# .claude/skills/gaia-mod that draws it. A driver stands in for Claude Code's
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
  cp -R "$REPO_ROOT/.claude/skills/gaia-mod" "$MAIN/.claude/skills/"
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
  run --separate-stderr node "$REPO_ROOT/.gaia/tests/helpers/gaia-mod-driver.mjs" "$MAIN/.claude/skills/gaia-mod" "$1"
  [ "$status" -eq 0 ] || { echo "driver: $output $stderr"; return 1; }
}

# statusline_text [<folder the session was opened in>]
statusline_text() {
  jq -n --arg folder "$MAIN" --arg opened "${1:-$MAIN}" '{workspace: {current_dir: $folder, project_dir: $opened}}' \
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
  [ "$(jq -r '.[] | "/" + .command' <<<"$output")" = "$expected" ] || { echo "$output"; return 1; }
}

@test "a nudge shows its short reason, or its full one without a short form, and a teammate's update names no command" {
  printf '{"ghLogin":"me","gaiaUpdateClaims":[{"number":1,"tag":"v9.9.9","authorLogin":"mate"}],"outdatedCount":3,"cleanseNudge":true,"cleanseNudgeReason":"34 days since review"}' >"$CACHE"
  list
  [ "$(jq -c '[.[] | [.text, .command]]' <<<"$output")" = '[["⌛️ GAIA 9.9.9 (@mate)",null],["📦 /update-deps (3)","update-deps"],["🔎 /gaia-cleanse (34 days since review)","gaia-cleanse"],["🐛 /gaia-debt (103)","gaia-debt"]]' ] || { echo "$output"; return 1; }
}

@test "a linked worktree, a setup that runs and one that never finished have no nudges" {
  git -C "$MAIN" worktree add -q "$TEMPORARY_DIRECTORY/linked" -b linked
  list "$TEMPORARY_DIRECTORY/linked"
  [ "$(jq -c . <<<"$output")" = "[]" ] || { echo "linked: $output"; return 1; }
  touch "$MAIN/.gaia/local/setup-running"
  list
  [ "$(jq -c . <<<"$output")" = "[]" ] || { echo "running: $output"; return 1; }
  rm "$MAIN/.gaia/local/setup-running" "$MAIN/.gaia/local/setup-state.json"
  list
  [ "$(jq -c . <<<"$output")" = "[]" ] || { echo "unfinished: $output"; return 1; }
}

@test "a terminal shows the nudges in its statusline alone, and the other apps wrap every nudge as a button" {
  local surface
  drive '[{"event":"turn.complete","surfaces":["terminal"]},{"draw":{"surface":"terminal"}}]'
  [ "$output" = "0
engine" ] || { echo "terminal: $output"; return 1; }
  [ "$(statusline_text | grep -c '/gaia-debt')" -eq 1 ]
  for surface in desktop vscode mobile; do
    drive '[{"event":"turn.complete","surfaces":["terminal","'"$surface"'"]},{"draw":{"surface":"terminal"}},{"draw":{"surface":"'"$surface"'"}}]'
    [ "$(tail -n +2 <<<"$output")" = "engine
wrap | [🚀 /update-gaia (9.9.9)] | [📦 /update-deps (3)] | [🔎 /gaia-cleanse (34 days since review)] | [🐛 /gaia-debt (103)] | [🧠 /gaia-wiki (24)]" ] || { echo "$surface: $output"; return 1; }
  done
}

# Claude Desktop holds a command until the first message and shows nothing of it.
@test "the buttons wait for the session's first answer, and after /clear or /resume for the next one" {
  local draw='{"draw":{"surface":"desktop"}}'
  printf '{"outdatedCount":3}' >"$CACHE"
  rm "$MAIN/.gaia/local/debt/count.json"
  drive '[{"event":"session.state","input":{"status":"idle"},"surfaces":["desktop"]},'"$draw"',{"event":"turn.complete"},'"$draw"',
    {"event":"session.end","input":{"reason":"other"}},'"$draw"',{"event":"session.end","input":{"reason":"clear"}},'"$draw"',{"event":"turn.complete"},'"$draw"',
    {"event":"session.end","input":{"reason":"resume"}},'"$draw"',{"event":"turn.complete"},'"$draw"']'
  [ "$(grep -v '^[0-9]*$' <<<"$output")" = "engine
wrap | [📦 /update-deps (3)]
wrap | [📦 /update-deps (3)]
engine
wrap | [📦 /update-deps (3)]
engine
wrap | [📦 /update-deps (3)]" ] || { echo "$output"; return 1; }
}

@test "a pressed nudge shows that it waits and runs, and takes no second press until the command has ended" {
  local draw='{"draw":{"surface":"desktop"}}' press='{"press":"gaia-debt"}' turn_end='{"event":"turn.complete"}'
  local idle='{"event":"session.state","input":{"status":"idle"}}' begin end
  rm "$CACHE"
  begin='{"event":"turn.complete","surfaces":["desktop"]},'"$draw,$press,$press,$draw"
  echo "case: a command with a turn of its own, beside a subagent's turn and a change of state"
  drive "[$begin,"'{"start":"busy"},'"$press,$draw"',{"event":"turn.complete","input":{"agentId":"a1"}},{"event":"session.state","input":{"status":"waiting"}},'"$draw,$turn_end,$draw,$press]"
  [ "$(grep -v '^[0-9]*$' <<<"$output")" = "wrap | [🐛 /gaia-debt (103)]
gaia-debt
gaia-debt
wrap | 🐛 /gaia-debt (103): waiting for Claude
gaia-debt
wrap | 🐛 /gaia-debt (103): running
wrap | 🐛 /gaia-debt (103): running
wrap | [🐛 /gaia-debt (103)]
gaia-debt gaia-debt" ] || { echo "$output"; return 1; }
  echo "case: the turn it waits for ends, and the command still waits"
  drive "[$begin,$turn_end,$draw,$press]"
  [ "$(grep -v '^[0-9]*$' <<<"$output" | tail -2)" = "wrap | 🐛 /gaia-debt (103): waiting for Claude
gaia-debt" ] || { echo "$output"; return 1; }
  echo "case: a command that started no turn, its end heard after it or before it"
  for end in '{"start":"busy"},'"$idle" '{"start":"idle"}'; do
    drive "[$begin,$end,$draw]"
    [ "$(tail -1 <<<"$output")" = "wrap | [🐛 /gaia-debt (103)]" ] || { echo "$end: $output"; return 1; }
  done
  echo "case: it started, and whether it is over cannot be read"
  drive "[$begin,"'{"fail":"info"},{"start":"busy"},'"$draw]"
  [ "$(tail -1 <<<"$output")" = "wrap | [🐛 /gaia-debt (103)]" ] || { echo "$output"; return 1; }
  echo "case: /clear while it runs"
  drive "[$begin,"'{"start":"busy"},{"event":"session.end","input":{"reason":"clear"}},'"$turn_end,$draw]"
  [ "$(tail -1 <<<"$output")" = "wrap | [🐛 /gaia-debt (103)]" ] || { echo "$output"; return 1; }
  echo "case: refused, as when the person stops the turn it waits for"
  drive "[$begin,"'{"refuse":true},'"$draw]"
  [ "$(tail -2 <<<"$output")" = "/gaia-debt did not start. Type it to run it.
wrap | [🐛 /gaia-debt (103)]" ] || { echo "$output"; return 1; }
}

@test "outside a terminal a turn's end runs both refreshers and draws what they found" {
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
  drive '[{"event":"turn.complete","surfaces":["desktop"]},{"draw":{"surface":"desktop"}}]'
  [ "$(tail -1 <<<"$output")" = "wrap | [📦 /update-deps (7)] | [🐛 /gaia-debt (8)]" ] || { echo "$output"; return 1; }
}

@test "a turn that ends while the refreshers run gets one more run of them after" {
  local draw='{"draw":{"surface":"desktop"}}' turn_end='{"event":"turn.complete","surfaces":["desktop"]}'
  printf '#!/bin/bash\nprintf x >>"%s"\nprintf "{\\"openCount\\":%%s}" "$(wc -c <"%s" | tr -d " ")" >"%s"\n' \
    "$TEMPORARY_DIRECTORY/runs" "$TEMPORARY_DIRECTORY/runs" "$MAIN/.gaia/local/debt/count.json" >"$MAIN/.gaia/scripts/debt-count-refresh.sh"
  chmod +x "$MAIN/.gaia/scripts/debt-count-refresh.sh"
  rm "$CACHE"
  drive '[{"hold":"--refresh"},'"$turn_end,$turn_end,$turn_end"',{"release":true},{"release":true},{"release":true},'"$draw"']'
  [ "$(cat "$TEMPORARY_DIRECTORY/runs")" = xx ] || { cat "$TEMPORARY_DIRECTORY/runs"; return 1; }
  [ "$(tail -1 <<<"$output")" = "wrap | [🐛 /gaia-debt (2)]" ] || { echo "$output"; return 1; }
}

# Every nudge's command runs GAIA's scripts by a path that starts at the checkout.
@test "a session opened in an app's folder is offered no nudge, in the row or the statusline" {
  local folder
  mkdir -p "$MAIN/apps/web/.claude/skills"
  cp -R "$MAIN/.claude/skills/gaia-mod" "$MAIN/apps/web/.claude/skills/"
  for folder in "$MAIN" "$MAIN/apps/web"; do
    run --separate-stderr node "$REPO_ROOT/.gaia/tests/helpers/gaia-mod-driver.mjs" "$folder/.claude/skills/gaia-mod" \
      '[{"event":"turn.complete","surfaces":["desktop"]},{"draw":{"surface":"desktop"}}]'
    [ "$status" -eq 0 ] || { echo "$output $stderr"; return 1; }
    printf '%s: %s; %s\n' "${folder#"$MAIN"}" "$(tail -1 <<<"$output" | grep -c '/gaia-debt')" "$(statusline_text "$folder" | grep -c '/gaia-debt')"
  done >"$TEMPORARY_DIRECTORY/offered"
  [ "$(cat "$TEMPORARY_DIRECTORY/offered")" = ": 1; 1
/apps/web: 0; 0" ] || { cat "$TEMPORARY_DIRECTORY/offered"; return 1; }
}

@test "with nothing due, during a survey or with a list it cannot read, the mod leaves the row to Claude Code" {
  local draw='{"draw":{"surface":"desktop"}}'
  drive '[{"event":"turn.complete","surfaces":["desktop"]},{"draw":{"surface":"desktop","hasSurvey":true}}]'
  [ "$(tail -1 <<<"$output")" = engine ] || { echo "survey: $output"; return 1; }
  drive '[{"event":"turn.complete","surfaces":["desktop"]},'"$draw"',{"command":["mv","'"$MAIN"'/.gaia/statusline/nudges.sh","'"$MAIN"'/away"]},{"event":"turn.complete"},'"$draw"']'
  [ "$(sed -n 2p <<<"$output")" != engine ] || { echo "before: $output"; return 1; }
  [ "$(tail -1 <<<"$output")" = engine ] || { echo "unreadable: $output"; return 1; }
  mv "$MAIN/away" "$MAIN/.gaia/statusline/nudges.sh"
  rm "$CACHE" "$MAIN/.gaia/local/debt/count.json"
  drive '[{"event":"turn.complete","surfaces":["desktop"]},'"$draw"']'
  [ "$(tail -1 <<<"$output")" = engine ] || { echo "nothing due: $output"; return 1; }
}
