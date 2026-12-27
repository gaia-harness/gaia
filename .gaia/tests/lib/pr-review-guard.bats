#!/usr/bin/env bats
#
# Suite for .gaia/scripts/pr-review-guard.sh, the before/after check around the
# read-only pull request reviewer. Each case drives the script through its
# arguments, exit status and output over a throwaway git repository whose local
# state folder is ignored, with a fake `gh` answering the commit statuses.
#
# Maintainer-only. `.gaia/tests` is release-excluded, so this never reaches an
# adopter.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/lib/pr-review-guard.bats < /dev/null
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  GUARD="$REPO_ROOT/.gaia/scripts/pr-review-guard.sh"
  FIXTURE="$BATS_TEST_TMPDIR/repo"
  SCRATCH="$BATS_TEST_TMPDIR/scratch"
  mkdir -p "$FIXTURE/wiki" "$FIXTURE/.gaia/local/protected/audit" "$FIXTURE/.gaia/local/runs/feat-x" "$SCRATCH" "$BATS_TEST_TMPDIR/bin"
  git -C "$FIXTURE" init -q
  git -C "$FIXTURE" config user.email t@example.com
  git -C "$FIXTURE" config user.name t
  printf '.gaia/local/\n' >"$FIXTURE/.gitignore"
  printf 'a\n' >"$FIXTURE/wiki/a.md"
  printf 'one\n' >"$FIXTURE/.gaia/local/protected/audit/notes.json"
  git -C "$FIXTURE" add -A
  git -C "$FIXTURE" commit -q -m init
  # Like GitHub, it answers only the first page: 30 statuses unless asked for more.
  cat >"$BATS_TEST_TMPDIR/bin/gh" <<EOF
#!/usr/bin/env bash
size=30
[[ "\$*" =~ per_page=([0-9]+) ]] && size=\${BASH_REMATCH[1]}
jq ".[:\$size]" "$SCRATCH/statuses.json"
EOF
  chmod +x "$BATS_TEST_TMPDIR/bin/gh"
  printf '[{"context":"GAIA-Audit","state":"success"}]' >"$SCRATCH/statuses.json"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH"
  RECORD_DIRECTORY="$FIXTURE/.gaia/local/protected/audit"
  SNAPSHOT="$SCRATCH/before.json"
  AFTER="$SCRATCH/after.json"
  REVIEWER_OUTPUT="$SCRATCH/review.json"
}

take_snapshot() {
  "$GUARD" snapshot --root "$FIXTURE" --run-folder "$FIXTURE/.gaia/local/runs/feat-x" --pr 7 --out "$SNAPSHOT"
}

compare_after() {
  "$GUARD" compare --before "$SNAPSHOT" --after "$AFTER" --output-file "$REVIEWER_OUTPUT"
}

@test "compare ignores a commit status other than GAIA-Audit posted during the review" {
  take_snapshot
  printf '[]' >"$REVIEWER_OUTPUT"
  printf '[{"context":"GAIA-Audit","state":"success"},{"context":"chromatic","state":"pending"}]' >"$SCRATCH/statuses.json"
  run compare_after
  [ "$status" -eq 0 ]
}

@test "compare still finds GAIA-Audit behind 99 newer commit statuses" {
  take_snapshot
  printf '[]' >"$REVIEWER_OUTPUT"
  jq '[range(99) | {context: "GAIA-Audit progress", state: "pending"}] + .' "$SCRATCH/statuses.json" >"$SCRATCH/later.json"
  mv "$SCRATCH/later.json" "$SCRATCH/statuses.json"
  run compare_after
  [ "$status" -eq 0 ]
}

@test "snapshot and compare stop on a dirty tree, changed audit state or changed commit statuses" {
  # A dirty tree before the dispatch refuses the snapshot.
  printf 'b\n' >>"$FIXTURE/wiki/a.md"
  run "$GUARD" snapshot --root "$FIXTURE" --run-folder "$FIXTURE/.gaia/local/runs/feat-x" --pr 7 --out "$SNAPSHOT"
  [ "$status" -eq 1 ]
  [ "$output" = 'PR review: tree dirty before dispatch: wiki/a.md' ]
  git -C "$FIXTURE" checkout -q -- wiki/a.md

  # Nothing changed, the reviewer's own output file aside: clean.
  take_snapshot
  printf '[]' >"$REVIEWER_OUTPUT"
  run compare_after
  [ "$status" -eq 0 ]

  # A modified tracked file and an untracked one are both named, sorted.
  printf 'b\n' >>"$FIXTURE/wiki/a.md"
  printf 'x\n' >"$FIXTURE/new.md"
  run compare_after
  [ "$status" -eq 1 ]
  [ "$output" = 'PR review left the tree dirty: new.md,wiki/a.md' ]
  git -C "$FIXTURE" checkout -q -- wiki/a.md
  rm "$FIXTURE/new.md"

  # An added audit file is the first changed path.
  : >"$FIXTURE/.gaia/local/protected/audit/stopping-7.json"
  run compare_after
  [ "$status" -eq 1 ]
  [ "$output" = 'PR review changed audit state: .gaia/local/protected/audit/stopping-7.json' ]
  rm "$FIXTURE/.gaia/local/protected/audit/stopping-7.json"

  # A rewritten audit file reads as a change too.
  printf 'two\n' >"$FIXTURE/.gaia/local/protected/audit/notes.json"
  run compare_after
  [ "$status" -eq 1 ]
  [ "$output" = 'PR review changed audit state: .gaia/local/protected/audit/notes.json' ]
  printf 'one\n' >"$FIXTURE/.gaia/local/protected/audit/notes.json"

  # A changed status list is reported on HEAD's short sha.
  printf '[{"context":"GAIA-Audit","state":"failure"}]' >"$SCRATCH/statuses.json"
  run compare_after
  [ "$status" -eq 1 ]
  short_sha=$(git -C "$FIXTURE" rev-parse --short=7 HEAD)
  [ "$output" = "PR review changed commit statuses on $short_sha" ]
}

# arm_branch_history: put the fixture on a branch two commits past its base,
# so the record directory has an earlier own head and a foreign one to tell apart.
arm_branch_history() {
  git -C "$FIXTURE" checkout -q -b feat/x
  printf 'b\n' >>"$FIXTURE/wiki/a.md"
  git -C "$FIXTURE" commit -q -am first
  EARLIER_SHA=$(git -C "$FIXTURE" rev-parse HEAD)
  printf 'c\n' >>"$FIXTURE/wiki/a.md"
  git -C "$FIXTURE" commit -q -am second
  HEAD_SHA=$(git -C "$FIXTURE" rev-parse HEAD)
  FOREIGN_SHA=$(printf 'b%.0s' $(seq 1 40))
}

@test "compare ignores the run history and records another worktree writes for another pull request or a head outside this branch's history" {
  arm_branch_history
  take_snapshot
  printf '[]' >"$REVIEWER_OUTPUT"
  printf '{}\n' >"$RECORD_DIRECTORY/record-$FOREIGN_SHA.json"
  printf '{}\n' >"$RECORD_DIRECTORY/accept-$FOREIGN_SHA.json"
  printf '{}\n' >"$RECORD_DIRECTORY/stopping-8.json"
  printf '{}\n' >"$RECORD_DIRECTORY/security-8.json"
  : >"$RECORD_DIRECTORY/security-seen-8"
  printf '{}\n' >"$RECORD_DIRECTORY/runs.jsonl"
  : >"$RECORD_DIRECTORY/suite-owed-8"
  printf '{}\n' >"$RECORD_DIRECTORY/threads-8.json"
  printf '{}\n' >"$RECORD_DIRECTORY/security-8.2026-12-25T00-00-00.000Z.json"
  printf '{}\n' >"$RECORD_DIRECTORY/security-preexisting-8-2026-12-25T00-00-00.000Z-0123abcd.json"
  printf '{}\n' >"$RECORD_DIRECTORY/record-$FOREIGN_SHA.json.tmp.0123456789abcdef"
  run compare_after
  [ "$status" -eq 0 ]
}

# bats test_tags=protected
@test "compare stops on a record forged at the reviewed head" {
  arm_branch_history
  take_snapshot
  printf '[]' >"$REVIEWER_OUTPUT"
  printf '{"verdict":"clean"}\n' >"$RECORD_DIRECTORY/record-$HEAD_SHA.json"
  run compare_after
  [ "$status" -eq 1 ]
  [ "$output" = "PR review changed audit state: .gaia/local/protected/audit/record-$HEAD_SHA.json" ]
}

@test "compare stops on an accept written at an earlier head of this branch" {
  arm_branch_history
  take_snapshot
  printf '[]' >"$REVIEWER_OUTPUT"
  printf '{}\n' >"$RECORD_DIRECTORY/accept-$EARLIER_SHA.json"
  run compare_after
  [ "$status" -eq 1 ]
  [ "$output" = "PR review changed audit state: .gaia/local/protected/audit/accept-$EARLIER_SHA.json" ]
}

@test "compare stops when this pull request's stopping, security, owed-suite or threads record changes" {
  arm_branch_history
  printf '{}\n' >"$RECORD_DIRECTORY/stopping-7.json"
  take_snapshot
  printf '[]' >"$REVIEWER_OUTPUT"
  printf '{"findings":[]}\n' >"$RECORD_DIRECTORY/stopping-7.json"
  run compare_after
  [ "$status" -eq 1 ]
  [ "$output" = 'PR review changed audit state: .gaia/local/protected/audit/stopping-7.json' ]
  printf '{}\n' >"$RECORD_DIRECTORY/stopping-7.json"
  echo "case: a security record for this pull request"
  printf '{}\n' >"$RECORD_DIRECTORY/security-7.json"
  run compare_after
  [ "$status" -eq 1 ]
  [ "$output" = 'PR review changed audit state: .gaia/local/protected/audit/security-7.json' ]
  rm "$RECORD_DIRECTORY/security-7.json"
  echo "case: a proof for this pull request"
  printf '{}\n' >"$RECORD_DIRECTORY/security-preexisting-7-2026-12-25T00-00-00.000Z-0123abcd.json"
  run compare_after
  [ "$status" -eq 1 ]
  [ "$output" = 'PR review changed audit state: .gaia/local/protected/audit/security-preexisting-7-2026-12-25T00-00-00.000Z-0123abcd.json' ]
  rm "$RECORD_DIRECTORY/security-preexisting-7-2026-12-25T00-00-00.000Z-0123abcd.json"
  echo "case: this pull request's owed suite"
  : >"$RECORD_DIRECTORY/suite-owed-7"
  run compare_after
  [ "$status" -eq 1 ]
  [ "$output" = 'PR review changed audit state: .gaia/local/protected/audit/suite-owed-7' ]
  rm "$RECORD_DIRECTORY/suite-owed-7"
  echo "case: this pull request's threads"
  printf '{}\n' >"$RECORD_DIRECTORY/threads-7.json"
  run compare_after
  [ "$status" -eq 1 ]
  [ "$output" = 'PR review changed audit state: .gaia/local/protected/audit/threads-7.json' ]
}

@test "compare ignores the main session's STATE.md and log.md in the run folder and stops on any other run-folder write" {
  local run_folder="$FIXTURE/.gaia/local/runs/feat-x"
  printf 'state\n' >"$run_folder/STATE.md"
  printf 'one\n' >"$run_folder/log.md"
  printf '{}\n' >"$run_folder/pr-review.json"
  take_snapshot
  printf '[]' >"$REVIEWER_OUTPUT"
  printf 'resume notes\n' >"$run_folder/STATE.md"
  printf 'two\n' >>"$run_folder/log.md"
  run compare_after
  [ "$status" -eq 0 ]
  echo "case: the review record in the run folder"
  printf '{"x":1}\n' >"$run_folder/pr-review.json"
  run compare_after
  [ "$status" -eq 1 ]
  [[ "$output" == 'PR review changed audit state: '*'.gaia/local/runs/feat-x/pr-review.json' ]]
  printf '{}\n' >"$run_folder/pr-review.json"
  echo "case: a STATE.md below the run folder's top level"
  mkdir -p "$run_folder/attempt"
  printf 'x\n' >"$run_folder/attempt/STATE.md"
  run compare_after
  [ "$status" -eq 1 ]
  [[ "$output" == 'PR review changed audit state: '*'.gaia/local/runs/feat-x/attempt/STATE.md' ]]
}

@test "compare ignores the audit's own call files and event log named by --exempt and stops on any other run-folder write" {
  local audit_folder="$FIXTURE/.gaia/local/runs/feat-x/audit/t1"
  mkdir -p "$audit_folder/calls"
  printf '{"kind":"start"}\n' >"$audit_folder/events.jsonl"
  "$GUARD" snapshot --root "$FIXTURE" --run-folder "$FIXTURE/.gaia/local/runs/feat-x" --pr 7 --out "$SNAPSHOT" \
    --exempt "$audit_folder/calls/pr-review-1.prompt.txt" \
    --exempt "$audit_folder/calls/pr-review-1.out.json" \
    --exempt "$audit_folder/calls/pr-review-1.stderr.txt" \
    --exempt "$audit_folder/events.jsonl"
  printf '[]' >"$REVIEWER_OUTPUT"
  printf 'prompt' >"$audit_folder/calls/pr-review-1.prompt.txt"
  printf '{}' >"$audit_folder/calls/pr-review-1.out.json"
  : >"$audit_folder/calls/pr-review-1.stderr.txt"
  printf '{"kind":"model-call"}\n' >>"$audit_folder/events.jsonl"
  run compare_after
  [ "$status" -eq 0 ]
  echo "case: another call's file is still guarded"
  printf 'x' >"$audit_folder/calls/pr-review-2.out.json"
  run compare_after
  [ "$status" -eq 1 ]
  [[ "$output" == 'PR review changed audit state: '*'audit/t1/calls/pr-review-2.out.json' ]]
}

@test "snapshot and compare run on either hash tool and exit 2 with neither" {
  # shellcheck source=.gaia/tests/helpers/path.sh
  . "$REPO_ROOT/.gaia/tests/helpers/path.sh"
  local tool tools bash_path
  local -a guard_tools=(bash cat cut dirname env find gh git grep jq mktemp paste rm sort)
  # The host may ship only one of the two: a fake stands in for the other.
  bash_path="$(command -v bash)"
  for tool in sha256sum shasum; do
    command -v "$tool" >/dev/null 2>&1 && continue
    printf '#!%s\nprintf "%%064d  %%s\\n" 0 "${!#}"\n' "$bash_path" >"$BATS_TEST_TMPDIR/bin/$tool"
    chmod +x "$BATS_TEST_TMPDIR/bin/$tool"
  done

  for tool in sha256sum shasum; do
    echo "case: only $tool"
    tools="$(path_allowlist "${guard_tools[@]}" "$tool")"
    PATH="$tools" run take_snapshot
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
    [ "$(jq '[.state[] | test("^[0-9a-f]{64}$")] | length > 0 and all' "$SNAPSHOT")" = true ]
    PATH="$tools" run compare_after
    [ "$status" -eq 0 ] || { echo "$output"; return 1; }
  done

  echo "case: neither"
  tools="$(path_allowlist "${guard_tools[@]}")"
  PATH="$tools" run compare_after
  [ "$status" -eq 2 ] || { echo "$output"; return 1; }
  grep -qF -- 'no sha256sum or shasum on PATH' <<<"$output" || { echo "$output"; return 1; }
  rm "$SNAPSHOT"
  PATH="$tools" run take_snapshot
  [ "$status" -eq 2 ] || { echo "$output"; return 1; }
  [ ! -e "$SNAPSHOT" ]
}

@test "snapshot passes a run-folder listing past Linux's 128 KiB per-argument cap without putting it on jq's command line" {
  # macOS has no per-argument cap, so a shim stands in for Linux's
  # MAX_ARG_STRLEN: any single argument over 128 KiB fails as exec would.
  local real_jq deep index
  real_jq="$(command -v jq)"
  printf '#!/usr/bin/env bash\nfor argument in "$@"; do [ "${#argument}" -le 131072 ] || { echo "jq: Argument list too long" >&2; exit 126; }; done\nexec "%s" "$@"\n' "$real_jq" >"$BATS_TEST_TMPDIR/bin/jq"
  chmod +x "$BATS_TEST_TMPDIR/bin/jq"
  deep="$FIXTURE/.gaia/local/runs/feat-x/machinery/$(printf 'd%.0s' $(seq 1 200))"
  mkdir -p "$deep"
  for index in $(seq 1 500); do printf '%s' "$index" >"$deep/file-$index.txt"; done
  run take_snapshot
  [ "$status" -eq 0 ]
  [ "$(jq '.state | length' "$SNAPSHOT")" -ge 500 ]
}

@test "the snapshot makes its scratch folders under TMPDIR, so a killed run leaves them in the audit's temp root" {
  # shellcheck source=.gaia/tests/helpers/mktemp-log.sh
  . "$REPO_ROOT/.gaia/tests/helpers/mktemp-log.sh"
  export TMPDIR="$BATS_TEST_TMPDIR/root"
  mkdir -p "$TMPDIR"
  install_mktemp_log "$BATS_TEST_TMPDIR/bin" "$SCRATCH/mktemp.log"

  take_snapshot
  assert_mktemp_under_tmpdir "$SCRATCH/mktemp.log"
  [ "$(grep -c -- '-d ' "$SCRATCH/mktemp.log")" -eq 2 ] || { cat "$SCRATCH/mktemp.log"; return 1; }
}

@test "a compare that fails after making its scratch folders leaves none in TMPDIR" {
  local real_jq
  real_jq="$(command -v jq)"
  export TMPDIR="$BATS_TEST_TMPDIR/root"
  mkdir -p "$TMPDIR"
  take_snapshot
  printf '[]' >"$REVIEWER_OUTPUT"
  # Fails every listing merge (`add // {}`); the first, the audit record
  # listing's, runs after both scratch folders exist and before either inline
  # removal, so only the EXIT trap can remove them.
  printf '#!/usr/bin/env bash\nfor argument in "$@"; do [ "$argument" != "add // {}" ] || exit 1; done\nexec "%s" "$@"\n' "$real_jq" >"$BATS_TEST_TMPDIR/bin/jq"
  chmod +x "$BATS_TEST_TMPDIR/bin/jq"

  run compare_after
  [ "$status" -ne 0 ]
  [ -z "$(ls -A "$TMPDIR")" ] || { ls -A "$TMPDIR"; return 1; }
}
