#!/usr/bin/env bats
#
# Suite for the usage line fields of the autonomy switch file: the commands the
# Autonomy Switch wiki page documents keep the fields they do not set, a line
# reads only from a placed object file with no unknown key whatever the switch
# says, and line fields never change how the switch itself reads.
#
# Run: .gaia/scripts/bats5.sh .gaia/scripts/tests/autonomy-lib-usage-line.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  PAGE="$REPO_ROOT/wiki/concepts/Autonomy Switch.md"
  WORK=$(cd "$(mktemp -d "$BATS_TEST_TMPDIR/work.XXXXXX")" && pwd -P)
  SWITCH_RELATIVE=.gaia/local/protected/autonomy.json
}

# page_command <n>: the nth fenced command of the page's "Turning it on and
# off" section, 1-based, printed whole.
page_command() {
  awk -v want="$1" '
    /^## / { inside = ($0 == "## Turning it on and off"); next }
    inside && /^```/ { if (open) { open = 0 } else { open = 1; count++ } next }
    inside && open && count == want { print }
  ' "$PAGE"
}

# run_in <shell> <command>: run the command in the scratch folder with the shell.
run_in() {
  (cd "$WORK" && "$1" -c "$2")
}

@test "the documented on, off and line-setting commands keep the fields they do not set" {
  local on off set_line shell_name
  on=$(page_command 1)
  off=$(page_command 2)
  set_line=$(page_command 3)
  [ -n "$on" ] && [ -n "$off" ] && [ -n "$set_line" ] || return 1
  [ -z "$(page_command 4)" ] || return 1

  for shell_name in sh zsh; do
    echo "case: $shell_name"
    command -v "$shell_name" >/dev/null 2>&1 || return 1
    rm -rf "$WORK/.gaia"

    echo "case: $shell_name, line-setting command with no file"
    run_in "$shell_name" "$set_line"
    [ "$(jq -S -c . "$WORK/$SWITCH_RELATIVE")" = '{"usage_line_five_hour":80}' ] || return 1

    echo "case: $shell_name, on command keeps the line field"
    run_in "$shell_name" "$on"
    [ "$(jq -r .usage_line_five_hour "$WORK/$SWITCH_RELATIVE")" = 80 ] || return 1
    [ "$(jq -r .enabled "$WORK/$SWITCH_RELATIVE")" = true ] || return 1
    [ "$(jq -r '.expires_at | fromdateiso8601 > now' "$WORK/$SWITCH_RELATIVE")" = true ] || return 1

    echo "case: $shell_name, off command keeps a line field and drops the switch fields"
    jq '.usage_line_seven_day = 70' "$WORK/$SWITCH_RELATIVE" >"$WORK/edited.json"
    mv "$WORK/edited.json" "$WORK/$SWITCH_RELATIVE"
    run_in "$shell_name" "$off"
    [ "$(jq -S -c . "$WORK/$SWITCH_RELATIVE")" = '{"usage_line_five_hour":80,"usage_line_seven_day":70}' ] || return 1

    echo "case: $shell_name, on command with no file creates a live switch"
    rm -rf "$WORK/.gaia"
    run_in "$shell_name" "$on"
    [ "$(jq -r '[.enabled, .may_merge] | @tsv' "$WORK/$SWITCH_RELATIVE")" = "$(printf 'true\tfalse')" ] || return 1
  done
}

# fixture_checkout: a fresh git checkout at $CHECKOUT with an empty protected
# folder; SWITCH is where the autonomy file sits.
fixture_checkout() {
  CHECKOUT="$WORK/checkout.$RANDOM"
  mkdir -p "$CHECKOUT"
  git -C "$CHECKOUT" init -q -b main
  git -C "$CHECKOUT" -c user.email=t@example.com -c user.name=t commit -q --allow-empty -m init
  mkdir -p "$CHECKOUT/.gaia/local/protected"
  SWITCH="$CHECKOUT/$SWITCH_RELATIVE"
}

# lib <command...>: run the command in bash with the autonomy library loaded.
lib() {
  bash -c '. "$1/.gaia/scripts/autonomy-lib.sh"; shift; "$@"' _ "$REPO_ROOT" "$@"
}

# both_lines: print "<five_hour> <seven_day>" for the fixture checkout.
both_lines() {
  printf '%s %s\n' "$(lib autonomy_usage_line five_hour "$CHECKOUT")" "$(lib autonomy_usage_line seven_day "$CHECKOUT")"
}

# spend_unit: spend one audit unit under one key against the fixture checkout.
spend_unit() {
  bash -c '
    scripts="$1/.gaia/scripts"
    . "$scripts/autonomy-lib.sh"
    . "$scripts/audit-loop-state-lib.sh"
    . "$scripts/audit-budget-lib.sh"
    gaia_audit_budget_spend "$2" "pr:1"' _ "$REPO_ROOT" "$CHECKOUT"
}

# bats test_tags=protected
@test "a set usage line applies whatever the switch says, only from a placed object file with no unknown key" {
  fixture_checkout

  echo "case: switch off and expired, a set line still applies"
  printf '%s' '{"enabled": false, "expires_at": "2026-01-01T00:00:00Z", "may_merge": false, "usage_line_seven_day": 70}' >"$SWITCH"
  [ "$(both_lines)" = "90 70" ] || return 1

  echo "case: an unknown key voids the file's lines"
  printf '%s' '{"usage_line_five_hour": 80, "colour": "red"}' >"$SWITCH"
  [ "$(both_lines)" = "90 90" ] || return 1

  echo "case: the autonomy file is a symlink"
  printf '%s' '{"usage_line_five_hour": 80, "usage_line_seven_day": 70}' >"$CHECKOUT/elsewhere.json"
  rm -f "$SWITCH"
  ln -s "$CHECKOUT/elsewhere.json" "$SWITCH"
  [ "$(both_lines)" = "90 90" ] || return 1

  echo "case: the protected folder is a symlink"
  rm -rf "$CHECKOUT/.gaia/local/protected"
  mkdir -p "$CHECKOUT/real-protected"
  printf '%s' '{"usage_line_five_hour": 80, "usage_line_seven_day": 70}' >"$CHECKOUT/real-protected/autonomy.json"
  ln -s "$CHECKOUT/real-protected" "$CHECKOUT/.gaia/local/protected"
  [ "$(both_lines)" = "90 90" ] || return 1

  echo "case: .gaia/local is a symlink to a folder outside the main checkout"
  fixture_checkout
  mkdir -p "$WORK/outside-local/protected"
  printf '%s' '{"usage_line_five_hour": 80, "usage_line_seven_day": 70}' >"$WORK/outside-local/protected/autonomy.json"
  rm -rf "$CHECKOUT/.gaia/local"
  ln -s "$WORK/outside-local" "$CHECKOUT/.gaia/local"
  [ "$(both_lines)" = "90 90" ] || return 1

  local content
  for content in '[{"usage_line_five_hour": 80}]' '"usage_line_five_hour"' '{"usage_line_five_hour": 80'; do
    echo "case: not a JSON object: $content"
    fixture_checkout
    printf '%s' "$content" >"$SWITCH"
    [ "$(both_lines)" = "90 90" ] || return 1
  done

  echo "case: enabled is a string, the line still applies and the switch reads off"
  fixture_checkout
  printf '%s' '{"enabled": "yes", "usage_line_five_hour": 80}' >"$SWITCH"
  [ "$(lib autonomy_usage_line five_hour "$CHECKOUT")" = 80 ] || return 1
  run lib autonomy_active "$CHECKOUT"
  [ "$status" -eq 1 ] || return 1
}

# bats test_tags=protected
@test "a lines-only file reads as switch off and a live switch carrying line fields stays live" {
  local ahead
  ahead=$(jq -n -r 'now + 3600 | todate')

  echo "case: lines-only file reads as off and the SessionStart notice is silent"
  fixture_checkout
  printf '%s' '{"usage_line_five_hour": 80}' >"$SWITCH"
  run lib autonomy_active "$CHECKOUT"
  [ "$status" -eq 1 ] || return 1
  run bash -c 'printf "%s" "$1" | bash "$2"' _ "{\"session_id\":\"s\",\"source\":\"startup\",\"cwd\":\"$CHECKOUT\"}" "$REPO_ROOT/.claude/hooks/autonomy-session-start.sh"
  [ "$status" -eq 0 ] || return 1
  [ -z "$output" ] || return 1

  echo "case: live switch carrying a line stays live"
  fixture_checkout
  jq -n --arg at "$ahead" '{enabled: true, expires_at: $at, may_merge: false, usage_line_five_hour: 80}' >"$SWITCH"
  run lib autonomy_active "$CHECKOUT"
  [ "$status" -eq 0 ] || return 1
  [ "$(lib autonomy_field may_merge "$CHECKOUT")" = false ] || return 1

  echo "case: no may_merge reads as off, the line still applies"
  jq -n --arg at "$ahead" '{enabled: true, expires_at: $at, usage_line_five_hour: 80}' >"$SWITCH"
  run lib autonomy_active "$CHECKOUT"
  [ "$status" -eq 1 ] || return 1
  [ "$(lib autonomy_usage_line five_hour "$CHECKOUT")" = 80 ] || return 1

  echo "case: enabled as a string reads as off"
  jq -n --arg at "$ahead" '{enabled: "true", expires_at: $at, may_merge: false, usage_line_five_hour: 80}' >"$SWITCH"
  run lib autonomy_active "$CHECKOUT"
  [ "$status" -eq 1 ] || return 1

  echo "case: a live switch with line 0 stays live and the line reads 90"
  jq -n --arg at "$ahead" '{enabled: true, expires_at: $at, may_merge: false, usage_line_five_hour: 0}' >"$SWITCH"
  run lib autonomy_active "$CHECKOUT"
  [ "$status" -eq 0 ] || return 1
  [ "$(lib autonomy_usage_line five_hour "$CHECKOUT")" = 90 ] || return 1

  echo "case: editing a line on a live switch with spent audit units starts a fresh budget"
  jq -n --arg at "$ahead" '{enabled: true, expires_at: $at, may_merge: false, audit_extra_units_per_pr: 1, audit_units_pool: 1, usage_line_five_hour: 80}' >"$SWITCH"
  run spend_unit
  [ "$status" -eq 0 ] || return 1
  [ "$output" = "spent 1 0" ] || return 1
  run spend_unit
  [ "$status" -eq 1 ] || return 1
  [ "$output" = "refused per-pr-limit" ] || return 1
  jq '.usage_line_five_hour = 70' "$SWITCH" >"$CHECKOUT/edited.json"
  mv "$CHECKOUT/edited.json" "$SWITCH"
  run lib autonomy_active "$CHECKOUT"
  [ "$status" -eq 0 ] || return 1
  run spend_unit
  [ "$status" -eq 0 ] || return 1
  [ "$output" = "spent 1 0" ] || return 1
}
