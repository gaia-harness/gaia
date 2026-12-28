#!/usr/bin/env bats
#
# The `usage.sh` command surface (SPEC-087): write refusals and exit codes,
# `link --pr` / `link --merge` / `pr-branch`, the hooks-not-registered and
# unflushed markers, the jq-absent inactive line, and the frozen subcommand set.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/usage-cmd.bats

bats_require_minimum_version 1.5.0

setup() {
  SCRIPTS="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  USAGE="$SCRIPTS/usage.sh"
  FIXTURES_DIRECTORY="$BATS_TEST_DIRNAME/fixtures/usage/resolve"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  MAIN="$TEMPORARY_DIRECTORY/main"
  TELEMETRY_DIRECTORY="$MAIN/.gaia/local/telemetry"
  PROJECTS_DIRECTORY="$TEMPORARY_DIRECTORY/projects"
  mkdir -p "$MAIN"
  git -C "$MAIN" init -q -b main
  git -C "$MAIN" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false commit -q --allow-empty -m init
  register_hooks
  mkdir -p "$TELEMETRY_DIRECTORY" "$PROJECTS_DIRECTORY"
  unset CLAUDE_CODE_SESSION_ID GAIA_TALLY_PROJECTS_ROOT
}

register_hooks() {
  mkdir -p "$MAIN/.claude"
  cat >"$MAIN/.claude/settings.json" <<'EOF'
{"hooks": {
  "Stop": [{"hooks": [{"type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/usage-capture.sh"}]}],
  "SessionStart": [{"hooks": [{"type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/usage-capture.sh"}]}]
}}
EOF
}

run_usage() { bash "$USAGE" "$@" --main-root "$MAIN" --rate-table "$FIXTURES_DIRECTORY/rates-a.json" --projects-root "$PROJECTS_DIRECTORY"; }

has_line() { grep -qxF -- "$1" <<<"$output" || { printf 'missing line: [%s]\nin:\n%s\n' "$1" "$output" >&2; return 1; }; }

seed_links() {
  printf '%s\n' '{"schema_version":1,"kind":"edge","child":"issue:1","parent":"research:a","source":"link-command","ts":"2026-10-01T00:00:00Z","session_id":null,"sidechain":false}' >"$TELEMETRY_DIRECTORY/links.jsonl"
  cp "$TELEMETRY_DIRECTORY/links.jsonl" "$TEMPORARY_DIRECTORY/links-before"
}

# ---------- write refusals ----------

# reset_ledger: clears the telemetry directory so a later case in one test starts clean.
reset_ledger() {
  rm -rf "$TELEMETRY_DIRECTORY"
  mkdir -p "$TELEMETRY_DIRECTORY"
}

@test "usage.sh write refusals: each refused input exits with its code and writes nothing, and the accepted neighbors (research declare, released lock) write" {
  # link: a ref failing the grammar exits 2
  seed_links
  run run_usage link spec:spec-001 research:x
  [ "$status" -eq 2 ] || { echo "case bad grammar: status $status" >&2; return 1; }
  cmp "$TEMPORARY_DIRECTORY/links-before" "$TELEMETRY_DIRECTORY/links.jsonl" || { echo "case bad grammar: ledger changed" >&2; return 1; }
  run run_usage link issue:2 'research:../x'
  [ "$status" -eq 2 ] || { echo "case dot-dot ref: status $status" >&2; return 1; }
  cmp "$TEMPORARY_DIRECTORY/links-before" "$TELEMETRY_DIRECTORY/links.jsonl" || { echo "case dot-dot ref: ledger changed" >&2; return 1; }

  # declare: only research: and init: refs; a branch ref exits 2
  reset_ledger
  run run_usage declare branch:fix/foo --session s1
  [ "$status" -eq 2 ] || { echo "case declare branch ref: status $status" >&2; return 1; }
  [ ! -e "$TELEMETRY_DIRECTORY/usage.jsonl" ] || { echo "case declare branch ref: wrote usage.jsonl" >&2; return 1; }
  run run_usage declare research:x --session s1 --at 2026-10-01T09:00:00Z
  [ "$status" -eq 0 ] || { echo "case declare research ref: status $status" >&2; return 1; }
  jq -e -s 'length == 1 and .[0].kind == "binding" and .[0].type == "declare" and .[0].ref == "research:x"
    and .[0].session_id == "s1" and .[0].ts == "2026-10-01T09:00:00Z" and .[0].source == "declare-command"
    and .[0].invoking_session_id == null and .[0].sidechain == false and .[0].schema_version == 1' "$TELEMETRY_DIRECTORY/usage.jsonl" || { echo "case declare research ref: row shape" >&2; return 1; }

  # link: a cycle exits 1 and names the path
  reset_ledger
  seed_links
  run run_usage link research:a issue:1
  [ "$status" -eq 1 ] || { echo "case cycle: status $status" >&2; return 1; }
  grep -qxF '  cycle: research:a -> issue:1 -> research:a' <<<"$output" || { echo "case cycle: path not named" >&2; return 1; }
  cmp "$TEMPORARY_DIRECTORY/links-before" "$TELEMETRY_DIRECTORY/links.jsonl" || { echo "case cycle: ledger changed" >&2; return 1; }
  run run_usage link research:a research:a
  [ "$status" -eq 1 ] || { echo "case self cycle: status $status" >&2; return 1; }
  cmp "$TEMPORARY_DIRECTORY/links-before" "$TELEMETRY_DIRECTORY/links.jsonl" || { echo "case self cycle: ledger changed" >&2; return 1; }

  # link: a cycle through a derived branch edge is refused too
  reset_ledger
  printf '%s\n' '{"schema_version":1,"kind":"segment","key":"branch:fix/5-x","session_id":"s","inherit":false,"first_ts":"2026-10-01T00:00:00Z","last_ts":"2026-10-01T00:00:00Z","messages":1,"by_model":{}}' >"$TELEMETRY_DIRECTORY/usage.jsonl"
  run run_usage link issue:5 branch:fix/5-x
  [ "$status" -eq 1 ] || { echo "case derived-edge cycle: status $status" >&2; return 1; }
  grep -qF '  cycle: ' <<<"$output" || { echo "case derived-edge cycle: no cycle line" >&2; return 1; }
  grep -qF 'issue:5 -> branch:fix/5-x' <<<"$output" || { echo "case derived-edge cycle: path not named" >&2; return 1; }
  [ ! -e "$TELEMETRY_DIRECTORY/links.jsonl" ] || { echo "case derived-edge cycle: wrote links.jsonl" >&2; return 1; }

  # link: a held ledger lock exits 75
  reset_ledger
  mkdir "$TELEMETRY_DIRECTORY/specs.lock.d"
  GAIA_LEDGER_LOCK_FORCE_FALLBACK=1 GAIA_LEDGER_LOCK_TIMEOUT_SECONDS=1 GAIA_LEDGER_LOCK_POLL_SECONDS=0.1 \
    run run_usage link branch:fix/foo research:x
  [ "$status" -eq 75 ] || { echo "case held lock: status $status" >&2; return 1; }
  grep -qF 'nothing was written' <<<"$output" || { echo "case held lock: no nothing-written line" >&2; return 1; }
  [ ! -e "$TELEMETRY_DIRECTORY/links.jsonl" ] || { echo "case held lock: wrote links.jsonl" >&2; return 1; }
  rmdir "$TELEMETRY_DIRECTORY/specs.lock.d"
  GAIA_LEDGER_LOCK_FORCE_FALLBACK=1 run run_usage link branch:fix/foo research:x
  [ "$status" -eq 0 ] || { echo "case released lock: status $status" >&2; return 1; }
  [ "$(wc -l <"$TELEMETRY_DIRECTORY/links.jsonl" | tr -d ' ')" -eq 1 ] || { echo "case released lock: link count" >&2; return 1; }
}

@test "link: a failed append warns of a partly written row; a missing lock helper says nothing was written" {
  mkdir "$TELEMETRY_DIRECTORY/links.jsonl"
  run run_usage link branch:fix/foo research:x
  [ "$status" -eq 1 ] || { echo "case failed append: status $status" >&2; return 1; }
  grep -qF 'links.jsonl may end in a partly written row' <<<"$output" || { echo "case failed append: no partly-written warning" >&2; return 1; }
  if grep -qF 'nothing was written' <<<"$output"; then echo "case failed append: claims nothing was written" >&2; return 1; fi
  reset_ledger
  mkdir -p "$TEMPORARY_DIRECTORY/no-lock/.gaia/scripts"
  cp "${USAGE%/*}"/*.sh "$TEMPORARY_DIRECTORY/no-lock/.gaia/scripts/"
  rm "$TEMPORARY_DIRECTORY/no-lock/.gaia/scripts/with-ledger-lock.sh"
  USAGE="$TEMPORARY_DIRECTORY/no-lock/.gaia/scripts/usage.sh" run run_usage link branch:fix/foo research:x
  [ "$status" -eq 1 ] || { echo "case failed setup: status $status" >&2; return 1; }
  grep -qF 'nothing was written' <<<"$output" || { echo "case failed setup: no nothing-written line" >&2; return 1; }
}

# ---------- link --pr, link --merge, pr-branch ----------

@test "link --pr / --merge: raw worktree spellings normalize; repeats and the default branch write nothing; pr-branch follows tombstones" {
  run run_usage link --pr 42 --branch worktree-debt+42-fix
  [ "$status" -eq 0 ]
  [ "$(jq -sc '[.[] | [.kind, .child, .parent]]' "$TELEMETRY_DIRECTORY/links.jsonl")" = '[["edge","pr:42","branch:debt/42-fix"]]' ]
  run run_usage link --pr 42 --branch worktree-debt+42-fix
  [ "$status" -eq 0 ]
  run run_usage link --pr 43 --branch main
  [ "$status" -eq 0 ]
  [ "$(wc -l <"$TELEMETRY_DIRECTORY/links.jsonl" | tr -d ' ')" -eq 1 ]
  run run_usage link --merge 42 --branch worktree-debt+42-fix --merged-at 2026-10-02T00:00:00Z
  [ "$status" -eq 0 ]
  [ "$(tail -n 1 "$TELEMETRY_DIRECTORY/links.jsonl" | jq -c '[.kind, .pr, .key, .merged_at, .source]')" = '["merge",42,"branch:debt/42-fix","2026-10-02T00:00:00Z","link-command"]' ]
  run run_usage pr-branch 42
  [ "$status" -eq 0 ]
  [ "$output" = "branch:debt/42-fix" ]
  run run_usage unlink pr:42 branch:debt/42-fix
  [ "$status" -eq 0 ]
  run run_usage pr-branch 42
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

@test "link --merge --key: a hashed key is written verbatim; a key with a dot-dot segment exits 2" {
  run run_usage link --merge 43 --key 'branch:%0123456789abcdef' --merged-at 2026-10-03T00:00:00Z
  [ "$status" -eq 0 ]
  [ "$(jq -r .key "$TELEMETRY_DIRECTORY/links.jsonl")" = 'branch:%0123456789abcdef' ]
  cp "$TELEMETRY_DIRECTORY/links.jsonl" "$TEMPORARY_DIRECTORY/links-before"
  run run_usage link --merge 44 --key 'branch:../x'
  [ "$status" -eq 2 ]
  run run_usage link --merge 44 --key 'research:x'
  [ "$status" -eq 2 ]
  cmp "$TEMPORARY_DIRECTORY/links-before" "$TELEMETRY_DIRECTORY/links.jsonl"
}

@test "pr --branch with no number reads the branch's spend over a window open at both ends" {
  printf '%s\n' '{"schema_version":1,"kind":"segment","key":"branch:fix/bar","session_id":"s","inherit":false,"first_ts":"2026-10-01T00:00:00Z","last_ts":"2026-10-01T00:00:00Z","messages":1,"by_model":{"claude-opus-5-5":{"fresh_input":100000,"output":10000}}}' >"$TELEMETRY_DIRECTORY/usage.jsonl"
  run run_usage pr --branch fix/bar
  [ "$status" -eq 0 ]
  grep -qE '^Cost: 0\.1M tokens, \$[0-9]+\.[0-9]{2}, 0s$' <<<"$output" || { printf '%s\n' "$output" >&2; return 1; }
  run --separate-stderr run_usage pr --branch fix/bar --json
  [ "$status" -eq 0 ]
  [ "$(jq -c '[.pr, .key, .sum.total, .sum.fresh, .sum.out, .window.from_iso, .window.to_iso]' <<<"$output")" = '[null,"branch:fix/bar",110000,100000,10000,null,null]' ]
}

@test "pr --json: a branch with no recorded spend reads as a zero total, and a refused branch prints nothing" {
  run --separate-stderr run_usage pr 9999 --branch feat/never-seen --json
  [ "$status" -eq 0 ]
  [ "$(jq -c '[.key, .sum.total, .first_spend_at]' <<<"$output")" = '["branch:feat/never-seen",0,null]' ]
  # The audit reads this exact line as "no record" rather than a failed readout.
  run --separate-stderr run_usage pr 9999 --branch main --json
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ "$stderr" = "usage pr: --branch names no feature branch" ]
}

@test "pr --json: the view alone is on stdout, with the first spend's time, and the markers are on stderr" {
  printf '%s\n' \
    '{"schema_version":1,"kind":"segment","key":"branch:feat/x","session_id":"s","inherit":false,"first_ts":"2026-10-01T02:00:00Z","last_ts":"2026-10-01T03:00:00Z","messages":1,"by_model":{"claude-opus-5-5":{"fresh_input":100000,"output":10000}}}' \
    '{"schema_version":1,"kind":"segment","key":"branch:feat/x","session_id":"t","inherit":false,"first_ts":"2026-10-01T01:00:00Z","last_ts":"2026-10-01T01:10:00Z","messages":1,"by_model":{"claude-unlisted-1":{"fresh_input":5,"output":5}}}' >"$TELEMETRY_DIRECTORY/usage.jsonl"
  rm "$MAIN/.claude/settings.json"
  run --separate-stderr run_usage pr 12 --branch feat/x --json
  [ "$status" -eq 0 ]
  [ "$(jq -r '.first_spend_at' <<<"$output")" = '2026-10-01T01:00:00Z' ]
  [ "$(jq -c '[.hooks_registered, .unflushed]' <<<"$output")" = '[false,false]' ]
  local marker
  for marker in 'capture hooks not registered' 'branch spend may predate coverage start' 'unpriced model(s) claude-unlisted-1'; do
    grep -qF -- "$marker" <<<"$stderr" || { printf 'missing marker: %s\n%s\n' "$marker" "$stderr" >&2; return 1; }
  done
}

@test "pr --exclude-sessions drops the listed sessions' spend, however long the list" {
  printf '%s\n' \
    '{"schema_version":1,"kind":"segment","key":"branch:feat/x","session_id":"s","inherit":false,"first_ts":"2026-10-01T02:00:00Z","last_ts":"2026-10-01T03:00:00Z","messages":1,"by_model":{"claude-opus-5-5":{"fresh_input":100000,"output":10000}}}' \
    '{"schema_version":1,"kind":"segment","key":"branch:feat/x","session_id":"t","inherit":false,"first_ts":"2026-10-01T01:00:00Z","last_ts":"2026-10-01T01:10:00Z","messages":1,"by_model":{"claude-opus-5-5":{"fresh_input":5,"output":5}}}' >"$TELEMETRY_DIRECTORY/usage.jsonl"
  # Past the 128 KiB one argument may hold on Linux.
  local list="$TEMPORARY_DIRECTORY/excluded"
  seq -f 'audit-session-of-an-earlier-run-%06g' 1 4000 >"$list"
  printf 's\n' >>"$list"
  run --separate-stderr run_usage pr 12 --branch feat/x --exclude-sessions "$list" --json
  [ "$status" -eq 0 ]
  [ "$(jq -c '.sum.total' <<<"$output")" = 10 ]
}

@test "pr --line is refused, never ignored" {
  run --separate-stderr run_usage pr 9999 --line
  [ "$status" -eq 0 ]
  [ -z "$output" ]
  [ "$stderr" = "usage pr: unknown flag --line" ]
}

# ---------- UAT-025 markers ----------

@test "UAT-025: without the capture hooks registered, every readout prints the marker in place of figures" {
  cp "$FIXTURES_DIRECTORY/prs/usage.jsonl" "$FIXTURES_DIRECTORY/prs/links.jsonl" "$TELEMETRY_DIRECTORY/"
  rm "$MAIN/.claude/settings.json"
  local subcommand_line
  for subcommand_line in "pr 501" "initiative research:topic-a-2026-10-01" reconcile; do
    # shellcheck disable=SC2086
    run run_usage $subcommand_line
    [ "$status" -eq 0 ]
    has_line "  ! capture hooks not registered"
    grep -qE 'tokens[: ][^0-9]*[0-9]' <<<"$output" && { printf 'figure printed for %s:\n%s\n' "$subcommand_line" "$output" >&2; return 1; }
  done
  true
}

# make_transcript <bytes>: one candidate transcript for the main checkout.
make_transcript() {
  local project_directory
  project_directory="$PROJECTS_DIRECTORY/$(printf '%s' "$MAIN" | LC_ALL=C sed 's/[^A-Za-z0-9]/-/g')"
  mkdir -p "$project_directory"
  head -c "$1" /dev/zero | tr '\0' 'x' >"$project_directory/sess-1.jsonl"
  TRANSCRIPT="$project_directory/sess-1.jsonl"
}

# cursors <offset>: the cursor cache in its frozen shape, one file entry.
cursors() {
  jq -n --arg transcript_path "$TRANSCRIPT" --argjson offset "$1" '{schema_version: 1, ledger_bytes: 0,
    files: {($transcript_path): {session_id: "sess-1", role: "main", offset: $offset, size: $offset}}, pairs: {}}' >"$TELEMETRY_DIRECTORY/usage-cursors.json"
}

@test "UAT-025: a transcript larger than its cursor prints the unflushed marker beside the figure; a flushed one does not" {
  cp "$FIXTURES_DIRECTORY/prs/usage.jsonl" "$FIXTURES_DIRECTORY/prs/links.jsonl" "$TELEMETRY_DIRECTORY/"
  make_transcript 1000
  cursors 400
  run run_usage pr 503
  grep -q '^Cost: 0\.4M tokens, ' <<<"$output" || { printf '%s\n' "$output" >&2; return 1; }
  has_line "  ! unflushed: 1 file(s), 600 bytes not yet recorded"
  run run_usage initiative issue:200
  has_line "  ! unflushed: 1 file(s), 600 bytes not yet recorded"
  run --separate-stderr run_usage pr 503 --json
  [ "$(jq -c '[.hooks_registered, .unflushed]' <<<"$output")" = '[true,true]' ]
  cursors 1000
  run --separate-stderr run_usage pr 503 --json
  [ "$(jq -c '[.hooks_registered, .unflushed]' <<<"$output")" = '[true,false]' ]
  run run_usage pr 503
  grep -q '^Cost: 0\.4M tokens, ' <<<"$output" || { printf '%s\n' "$output" >&2; return 1; }
  grep -qF 'unflushed' <<<"$output" && return 1
  true
}

# ---------- UAT-013 jq absent ----------

@test "UAT-013: with jq absent link, unlink, declare, pr, pr-branch, initiative and reconcile print the inactive line, exit 0, and create no telemetry" {
  local bin="$TEMPORARY_DIRECTORY/nojq" tool_name subcommand_line
  mkdir -p "$bin"
  for tool_name in dirname date git cat mkdir mktemp rm sed awk tr head find xargs stat shasum sha256sum; do
    if command -v "$tool_name" >/dev/null 2>&1; then ln -s "$(command -v "$tool_name")" "$bin/$tool_name"; fi
  done
  [ ! -e "$bin/jq" ]
  rm -rf "$MAIN/.gaia/local"
  local subcommand_lines=(
    "link branch:fix/foo research:x" "unlink branch:fix/foo research:x"
    "declare research:x --session s1" "pr 1" "pr-branch 1" "initiative research:x" "reconcile"
  )
  for subcommand_line in "${subcommand_lines[@]}"; do
    # shellcheck disable=SC2086
    run env PATH="$bin" "$BASH" "$USAGE" $subcommand_line --main-root "$MAIN" --projects-root "$PROJECTS_DIRECTORY"
    [ "$status" -eq 0 ]
    [ "$output" = "usage tracking inactive: jq not found" ] || { printf '%s: [%s]\n' "$subcommand_line" "$output" >&2; return 1; }
  done
  [ ! -e "$MAIN/.gaia/local" ]
}

# ---------- help and the frozen subcommand set ----------

@test "no arguments and --help print the summary and exit 0; an unknown subcommand exits 2" {
  run bash "$USAGE"
  [ "$status" -eq 0 ]
  grep -qF 'usage: bash .gaia/scripts/usage.sh <subcommand>' <<<"$output"
  run bash "$USAGE" --help
  [ "$status" -eq 0 ]
  grep -qF 'usage: bash .gaia/scripts/usage.sh <subcommand>' <<<"$output"
  run bash "$USAGE" frobnicate
  [ "$status" -eq 2 ]
}

@test "subcommand set: the dispatch arms are exactly the frozen names" {
  local arms
  arms="$(awk '/^case "\$SUBCOMMAND" in$/ { in_case = 1; next } in_case && /^esac$/ { exit }
    in_case && /^  [^ ]/ { sub(/^  /, ""); sub(/\).*/, ""); print }' "$USAGE" |
    grep -vxF -e '"" | -h | --help' -e '*' | sort)"
  [ "$(printf '%s\n' "$arms" | wc -l | tr -d ' ')" -eq 11 ]
  [ "$arms" = "$(printf '%s\n' link unlink declare pr pr-branch initiative reconcile record represented handoff join | sort)" ]
  # Both excluded arms are present, so the exclusion above removed something real.
  [ "$(awk '/^case "\$SUBCOMMAND" in$/ { in_case = 1; next } in_case && /^esac$/ { exit } in_case' "$USAGE" | grep -cE '^  ("" \| -h \| --help|\*)\)')" -eq 2 ]
}
