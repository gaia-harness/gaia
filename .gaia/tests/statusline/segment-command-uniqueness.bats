#!/usr/bin/env bats

# The statusline's right side is a task queue, and each segment names the one
# slash command that discharges it. Two segments naming the same command read
# as two invocations of one command with nothing to tell them apart, and no
# argument selects between them, so a reader cannot act on one without the
# other. The invariant: no command appears in more than one segment of a
# rendered statusline.
#
# It has to be checked against the RENDERED line rather than against the
# source's `nudge_set` calls. `/gaia-cleanse` legitimately occupies two of
# those calls, an if/else over whether a reason is available, and only ever
# renders one of them; a source-level count would red on the very shape that
# is correct.
#
# COLUMNS=400 keeps every nudge at its Large size: the saturated fixture's
# segments do not all fit the width-tiered renderer's default (COLUMNS
# unset -> 120), and this suite's invariant is checked where every command
# still names itself, not where a narrower render has already shrunk to a
# bare command or an icon.
#
# The fixture mirrors the statusline half of codify-unclassified-segment.bats:
# a MAIN git checkout with setup marked complete,
# so the right-side indicators are eligible to render, and HOME pointing at an
# empty dir so left-side delegation stays inert.

setup() {
  STATUSLINE_SOURCE=$(cd "$BATS_TEST_DIRNAME/../../statusline" && pwd)

  MAIN=$(mktemp -d -t gaia-sl-unique-XXXXXX)
  git -C "$MAIN" init --quiet --initial-branch=main
  git -C "$MAIN" config user.email "test@example.com"
  git -C "$MAIN" config user.name "Test"
  git -C "$MAIN" config commit.gpgsign false
  mkdir -p "$MAIN/.gaia/statusline" "$MAIN/.gaia/local/cache/shared"
  cp "$STATUSLINE_SOURCE/gaia-statusline.sh" "$MAIN/.gaia/statusline/gaia-statusline.sh"
  cp "$STATUSLINE_SOURCE/gaia-statusline-right.sh" "$MAIN/.gaia/statusline/gaia-statusline-right.sh"
  cp "$STATUSLINE_SOURCE/nudges.sh" "$MAIN/.gaia/statusline/nudges.sh"
  cp "$STATUSLINE_SOURCE/nudges-setup.sh" "$MAIN/.gaia/statusline/nudges-setup.sh"
  echo "x" > "$MAIN/README.md"
  git -C "$MAIN" add -A
  git -C "$MAIN" commit --quiet -m "init"
  printf '{"completed_at":"2026-01-01T00:00:00Z"}' > "$MAIN/.gaia/local/setup-state.json"

  TEMPORARY_HOME=$(mktemp -d -t gaia-sl-unique-home-XXXXXX)
}

teardown() {
  [ -n "${MAIN:-}" ] && rm -rf "$MAIN" || true
  [ -n "${TEMPORARY_HOME:-}" ] && rm -rf "$TEMPORARY_HOME" || true
  return 0
}

# Render MAIN's statusline against a cache that arms every right-side
# indicator at once, which is the only state that can expose a duplicate.
run_saturated_statusline() {
  local json
  cat > "$MAIN/.gaia/local/cache/shared/update-check.json" <<'JSON'
{
  "gaiaHasUpdate": true,
  "gaiaLatest": "9.9.9",
  "outdatedCount": 3,
  "codifyCandidateCount": 2,
  "codifyUnclassifiedCount": 1,
  "residueCandidateCount": 5,
  "wikiDriftCount": 20,
  "cleanseNudge": true,
  "cleanseNudgeReason": "stale",
  "fitnessCommitCount": 20
}
JSON
  mkdir -p "$MAIN/.gaia/local/debt"
  printf '{"openCount":4}' > "$MAIN/.gaia/local/debt/count.json"
  json=$(jq -n --arg current_directory "$MAIN" '{workspace: {current_dir: $current_directory}, cwd: $current_directory, model: {display_name: "Test"}, context_window: {used_percentage: 10}}')
  run env HOME="$TEMPORARY_HOME" COLUMNS=400 bash -c "printf '%s' '$json' | bash '$MAIN/.gaia/statusline/gaia-statusline.sh'"
}

# Every slash command the rendered line names, one per line, sorted. The
# `Run ` prefix keeps a command named inside a segment's parameter text from
# counting as a segment of its own. `LC_ALL=C` so the order never depends on
# the invoking locale's collation of the hyphen.
rendered_commands() {
  grep -oE ' /(setup|update|gaia)-[a-z0-9-]*' <<<"$1" | sed 's/^ //' | LC_ALL=C sort
}

# The saturated fixture is what gives the uniqueness check below anything to
# check, so pin the exact set it arms rather than a cardinality floor. A floor
# still passes on the survivors when a fixture path drifts out from under one
# segment, and the invariant then goes unexercised over the command that
# dropped out with nothing to say coverage shrank.
@test "the saturated render names every right-side command exactly once" {
  echo "case: the saturated cache arms every right-side segment"
  run_saturated_statusline
  [ "$status" -eq 0 ]
  expected=$(printf '%s\n' \
    "/gaia-cleanse" \
    "/gaia-codify" \
    "/gaia-debt" \
    "/gaia-fitness" \
    "/gaia-residue" \
    "/gaia-wiki" \
    "/update-deps" \
    "/update-gaia")
  [ "$(rendered_commands "$output")" = "$expected" ]
  echo "case: no slash command appears in more than one rendered statusline segment"
  run_saturated_statusline
  [ "$status" -eq 0 ]
  duplicate_commands=$(rendered_commands "$output" | uniq -d)
  [ -z "$duplicate_commands" ]
}

# Same invariant, but with the cache carrying codifyNudgeReason: the codify
# segment now renders from that key rather than from the two counts, and the
# multi-trigger reason text must still produce exactly one /gaia-codify
# segment rather than one per trigger it names.
@test "one /gaia-codify segment when the cache carries a multi-trigger codifyNudgeReason" {
  cat > "$MAIN/.gaia/local/cache/shared/update-check.json" <<'JSON'
{
  "gaiaHasUpdate": true,
  "gaiaLatest": "9.9.9",
  "outdatedCount": 3,
  "codifyNudgeReason": "1 new pattern, drifting-duplicate rising",
  "residueCandidateCount": 5,
  "cleanseNudge": true,
  "cleanseNudgeReason": "stale"
}
JSON
  mkdir -p "$MAIN/.gaia/local/debt"
  printf '{"openCount":4}' > "$MAIN/.gaia/local/debt/count.json"
  json=$(jq -n --arg current_directory "$MAIN" '{workspace: {current_dir: $current_directory}, cwd: $current_directory, model: {display_name: "Test"}, context_window: {used_percentage: 10}}')
  run env HOME="$TEMPORARY_HOME" COLUMNS=400 bash -c "printf '%s' '$json' | bash '$MAIN/.gaia/statusline/gaia-statusline.sh'"
  [ "$status" -eq 0 ]
  grep -qF -- "🔨 /gaia-codify (1 new pattern, drifting-duplicate rising)" <<<"$output"
  [ "$(grep -oF -- "🔨 /gaia-codify" <<<"$output" | wc -l | tr -d ' ')" -eq 1 ]
  duplicate_commands=$(rendered_commands "$output" | uniq -d)
  [ -z "$duplicate_commands" ]
}
