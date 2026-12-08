#!/usr/bin/env bats
#
# The Code Audit Team row of the per-PR box (`usage.sh pr ... --auditors`), and
# the one-sentence figure `--line` prints for the PR body:
# it sums the in-window branch segments whose agent_type is a listed name, and
# a segment with no agent_type stays out of that sum, lands in Execute, and is
# counted for the lower-bound marker. Figures are hand-added literals: opus at $2 per
# million input and $10 per million output, fresh input and output only.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   .gaia/scripts/bats5.sh .gaia/scripts/tests/usage-audit-line.bats
#
# Expected lines carry literal dollar signs, so they are single-quoted on purpose.
# shellcheck disable=SC2016

bats_require_minimum_version 1.5.0

setup() {
  SCRIPTS="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  RATES="$BATS_TEST_DIRNAME/fixtures/usage/resolve/rates-a.json"
  TEMPORARY_DIRECTORY="$(cd "$BATS_TEST_TMPDIR" && pwd -P)"
  MAIN="$TEMPORARY_DIRECTORY/main"
  TELEMETRY_DIRECTORY="$MAIN/.gaia/local/telemetry"
  mkdir -p "$MAIN/.claude" "$TELEMETRY_DIRECTORY" "$TEMPORARY_DIRECTORY/projects"
  git -C "$MAIN" init -q -b main
  git -C "$MAIN" -c user.email=t@example.com -c user.name=T -c commit.gpgsign=false commit -q --allow-empty -m init
  # shellcheck disable=SC2016  # the hook commands are written literally
  printf '%s\n' '{"hooks": {' \
    '  "Stop": [{"hooks": [{"type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/usage-capture.sh"}]}],' \
    '  "SessionStart": [{"hooks": [{"type": "command", "command": "bash \"$CLAUDE_PROJECT_DIR\"/.claude/hooks/usage-capture.sh"}]}]' \
    '}}' >"$MAIN/.claude/settings.json"
  unset CLAUDE_CODE_SESSION_ID GAIA_TALLY_PROJECTS_ROOT
  audit_rows
}

run_usage() { bash "$SCRIPTS/usage.sh" "$@" --main-root "$MAIN" --rate-table "$RATES" --projects-root "$TEMPORARY_DIRECTORY/projects"; }

# segment <agent fields json fragment> <first_ts> <fresh_input> <output>
segment() {
  printf '{"schema_version":1,"kind":"segment","key":"branch:feat/audit","session_id":"s1","inherit":false,"first_ts":"%s","last_ts":"%s",%s"messages":1,"by_model":{"claude-opus-5-5":{"fresh_input":%s,"cache_write_5m":0,"cache_write_1h":0,"cache_read":0,"output":%s}}}\n' \
    "$2" "$2" "$1" "$3" "$4" >>"$TELEMETRY_DIRECTORY/usage.jsonl"
}

# Main 101,000; the two roster sidecars 202,000 + 303,000 (505,000, $1.05);
# a general-purpose sidecar 404,000; an unknown one 505,000; and 606,000 on a
# segment written before the agent fields existed. 2,121,000 in all.
audit_rows() {
  segment '"agent_type":"main",' 2026-10-01T10:00:00Z 100000 1000
  segment '"agent_type":"code-audit-frontend","agent_id":"a1",' 2026-10-01T10:10:00Z 200000 2000
  segment '"agent_type":"code-audit-maintainer-shell","agent_id":"a2",' 2026-10-01T10:20:00Z 300000 3000
  segment '"agent_type":"general-purpose","agent_id":"a3",' 2026-10-01T10:30:00Z 400000 4000
  segment '"agent_type":"unknown","agent_id":"a4",' 2026-10-01T10:40:00Z 500000 5000
  segment '' 2026-10-01T09:50:00Z 600000 6000
}

@test "the Audit row sums exactly the roster sidecars; listing one more name adds only that type" {
  run run_usage pr --key branch:feat/audit --auditors code-audit-frontend,code-audit-maintainer-shell
  [ "$status" -eq 0 ] || { echo "case roster of two: status $status" >&2; return 1; }
  [ "$output" = 'branch:feat/audit Cost

+------------------------------------+
| Execute: 1.6M tokens, $3.36, 50m0s |
|   Audit: 0.5M tokens, $1.05, 10m0s |
+------------------------------------+
|   Total: 2.1M tokens, $4.41, 50m0s |
+------------------------------------+
  ! lower bound: branch spend may predate coverage start
  ! lower bound: 1 segment(s) predate agent fields' ] || { echo "case roster of two: box" >&2; printf '%s\n' "$output" >&2; return 1; }
  run run_usage pr --key branch:feat/audit --auditors code-audit-frontend,code-audit-maintainer-shell --json
  [ "$status" -eq 0 ] || { echo "case roster of two json: status $status" >&2; return 1; }
  [ "$(jq -c '[.sum.total, .audit.sum.total, .audit.rest.sum.total, (.audit.sum.usd * 100 | round), .audit.predate]' <<<"$output")" = '[2121000,505000,1616000,105,1]' ] || { echo "case roster of two: json figures" >&2; return 1; }
  run run_usage pr --key branch:feat/audit --auditors code-audit-frontend,code-audit-maintainer-shell,general-purpose --json
  [ "$status" -eq 0 ] || { echo "case one more name: status $status" >&2; return 1; }
  [ "$(jq -c '[.audit.sum.total, (.audit.sum.usd * 100 | round), .audit.rest.sum.total]' <<<"$output")" = '[909000,189,1212000]' ] || { echo "case one more name: figures" >&2; return 1; }
}

@test "with every segment carrying agent fields, the lower-bound marker does not print" {
  grep -v '"agent_type"' "$TELEMETRY_DIRECTORY/usage.jsonl" >/dev/null
  grep '"agent_type"' "$TELEMETRY_DIRECTORY/usage.jsonl" >"$BATS_TEST_TMPDIR/fielded"
  cp "$BATS_TEST_TMPDIR/fielded" "$TELEMETRY_DIRECTORY/usage.jsonl"
  run run_usage pr --key branch:feat/audit --auditors code-audit-frontend
  [ "$status" -eq 0 ]
  grep -qE '^\|   Audit: 0\.2M tokens, \$0\.42, 0s +\|$' <<<"$output" || { printf '%s\n' "$output" >&2; return 1; }
  grep -qF 'predate agent fields' <<<"$output" && return 1
  true
}

@test "without --auditors the PR prints as one Cost line with no Audit row and no marker" {
  run run_usage pr --key branch:feat/audit
  [ "$status" -eq 0 ]
  [ "${lines[0]}" = 'Cost: 2.1M tokens, $4.41, 50m0s' ] || { printf '%s\n' "$output" >&2; return 1; }
  grep -qF 'Audit' <<<"$output" && return 1
  grep -qF 'predate agent fields' <<<"$output" && return 1
  true
}

@test "an --auditors value outside the name grammar prints an error, exits 0, and prints no block" {
  local bad_value
  for bad_value in 'bad name' 'Code-Audit' 'a,,b' ',a' '-lead' 'a;b'; do
    run --separate-stderr run_usage pr --key branch:feat/audit --auditors "$bad_value"
    [ "$status" -eq 0 ] || { printf '%s exited %s\n' "$bad_value" "$status" >&2; return 1; }
    [ -z "$output" ] || { printf '%s printed:\n%s\n' "$bad_value" "$output" >&2; return 1; }
    [ "$stderr" = 'usage pr: --auditors takes comma-separated names of lowercase letters, digits and dashes' ]
  done
}

@test "--exclude-sessions drops exactly the listed sessions' segments; a bad id or unreadable file is refused" {
  segment '"agent_type":"main",' 2026-10-01T10:50:00Z 700000 7000
  sed -i.bak '$ s/"session_id":"s1"/"session_id":"child-2"/' "$TELEMETRY_DIRECTORY/usage.jsonl"
  run run_usage pr --key branch:feat/audit --json
  [ "$(jq -c '.sum.total' <<<"$output")" = 2828000 ] || { echo "case no exclusion: total" >&2; printf '%s\n' "$output" >&2; return 1; }
  printf 'child-2\n\nunused-id' >"$BATS_TEST_TMPDIR/excluded"
  run run_usage pr --key branch:feat/audit --exclude-sessions "$BATS_TEST_TMPDIR/excluded" --json
  [ "$status" -eq 0 ] || { echo "case exclusion: status $status" >&2; return 1; }
  [ "$(jq -c '.sum.total' <<<"$output")" = 2121000 ] || { echo "case exclusion: total" >&2; printf '%s\n' "$output" >&2; return 1; }
  printf 'a"b\n' >"$BATS_TEST_TMPDIR/bad"
  run --separate-stderr run_usage pr --key branch:feat/audit --exclude-sessions "$BATS_TEST_TMPDIR/bad"
  [ "$stderr" = 'usage pr: --exclude-sessions holds an invalid session id' ] || { echo "case bad id: $stderr" >&2; return 1; }
  [ -z "$output" ] || { echo "case bad id printed a box" >&2; return 1; }
  run --separate-stderr run_usage pr --key branch:feat/audit --exclude-sessions "$BATS_TEST_TMPDIR/absent"
  [ "$stderr" = 'usage pr: --exclude-sessions file is not readable' ] || { echo "case unreadable: $stderr" >&2; return 1; }
}

@test "--line prints the figure as one sentence, At least when it is a lower bound, its markers on stderr only" {
  run --separate-stderr run_usage pr --key branch:feat/audit --line
  [ "$status" -eq 0 ] || { echo "case line: status $status" >&2; return 1; }
  [ "$output" = 'At least 2.1M tokens, $4.41, 50m0s.' ] || { echo "case line: stdout" >&2; printf '%s\n' "$output" >&2; return 1; }
  grep -qF '! lower bound' <<<"$stderr" || { echo "case line: no marker on stderr" >&2; printf '%s\n' "$stderr" >&2; return 1; }
  grep -qF '!' <<<"$output" && { echo "case line: a marker on stdout" >&2; return 1; }
  run --separate-stderr run_usage pr --key branch:feat/audit --line --json
  [ "$stderr" = 'usage pr: --line and --json are exclusive' ] || { echo "case line json: $stderr" >&2; return 1; }
  [ -z "$output" ]
}

@test "--line says At least when transcripts are unflushed or segments predate the agent fields, and not otherwise" {
  # shellcheck source=/dev/null
  . "$SCRIPTS/usage-lib.sh"
  # shellcheck source=/dev/null
  . "$SCRIPTS/usage-render-lib.sh"
  local view='{"key":"branch:x","sum":{"total":1200000,"usd":3.1,"unpriced":[]},"elapsed_seconds":2400,"lower_bound":false}'
  run --separate-stderr usage_render_pr_line "$view" 1 ""
  [ "$output" = '1.2M tokens, $3.10, 40m0s.' ] || { echo "case exact: $output" >&2; return 1; }
  run --separate-stderr usage_render_pr_line "$view" 1 "$(printf '2\t500')"
  [ "$output" = 'At least 1.2M tokens, $3.10, 40m0s.' ] || { echo "case unflushed: $output" >&2; return 1; }
  run --separate-stderr usage_render_pr_line "$(jq -c '. + {audit: {predate: 1}}' <<<"$view")" 1 ""
  [ "$output" = 'At least 1.2M tokens, $3.10, 40m0s.' ] || { echo "case predate: $output" >&2; return 1; }
  grep -qF '! lower bound: 1 segment(s) predate agent fields' <<<"$stderr" || { echo "case predate stderr: $stderr" >&2; return 1; }
}

@test "--line never flushes the calling session, which may still be writing its transcript" {
  local copy="$BATS_TEST_TMPDIR/scripts"
  mkdir -p "$copy"
  cp "$SCRIPTS"/*.sh "$copy/"
  printf '#!/usr/bin/env bash\n: >"%s"\n' "$BATS_TEST_TMPDIR/flushed" >"$copy/usage-flush.sh"
  CLAUDE_CODE_SESSION_ID=live-session SCRIPTS="$copy" run --separate-stderr run_usage pr --key branch:feat/audit --line
  [ "$status" -eq 0 ] || { echo "status $status: $stderr" >&2; return 1; }
  [ "$output" = 'At least 2.1M tokens, $4.41, 50m0s.' ] || { echo "stdout: $output" >&2; return 1; }
  [ ! -e "$BATS_TEST_TMPDIR/flushed" ] || { echo "the session was flushed" >&2; return 1; }
}

@test "--line prints no figure and a usage error line when the view cannot be read" {
  # shellcheck source=/dev/null
  . "$SCRIPTS/usage-lib.sh"
  # shellcheck source=/dev/null
  . "$SCRIPTS/usage-render-lib.sh"
  run --separate-stderr usage_render_pr_line 'not json' 1 ""
  [ "$status" -eq 0 ] || { echo "case malformed: status $status" >&2; return 1; }
  [ -z "$output" ] || { echo "case malformed: stdout $output" >&2; return 1; }
  grep -qxF 'usage pr: could not read the usage view' <<<"$stderr" || { echo "case malformed: stderr $stderr" >&2; return 1; }
}
