#!/usr/bin/env bats
# Tests for how .gaia/scripts/pr-wait-merge.sh ends on a required check GitHub
# never marked finished although its Actions run has ended. The `gh` stub runs
# the script's own filters through real jq, and `sleep` returns at once.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  WAIT="$REPO_ROOT/.gaia/scripts/pr-wait-merge.sh"
  STUB_DIRECTORY="$BATS_TEST_TMPDIR"
  export STUB_DIRECTORY
  mkdir -p "$STUB_DIRECTORY/bin"
  printf '#!/usr/bin/env bash\necho . >>"$STUB_DIRECTORY/slept"\n' >"$STUB_DIRECTORY/bin/sleep"
  # The checks read after a wait's Nth sleep are in checks-<N>.json, else in
  # checks.json, and a run's status is in run-<id>.
  cat >"$STUB_DIRECTORY/bin/gh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$STUB_DIRECTORY/argv.log"
arguments="$*"
filter=.
while [ "$#" -gt 0 ]; do
  [ "$1" = --jq ] && filter="$2"
  shift
done
case "$arguments" in
  'pr view '*) printf 'OPEN\tMERGEABLE\tmain\n' ;;
  'pr checks '*)
    slept=$(wc -l 2>/dev/null <"$STUB_DIRECTORY/slept" | tr -d ' ')
    checks="$STUB_DIRECTORY/checks-${slept:-0}.json"
    [ -f "$checks" ] || checks="$STUB_DIRECTORY/checks.json"
    jq -r "$filter" "$checks"
    ;;
  'run view '*)
    run_id="${arguments#run view }"
    cat "$STUB_DIRECTORY/run-${run_id%% *}"
    ;;
  *'/rules/branches/'*) printf '' ;;
  *'/branches/'*) printf '"build"\n' ;;
  *) exit 1 ;;
esac
STUB
  chmod +x "$STUB_DIRECTORY/bin/gh" "$STUB_DIRECTORY/bin/sleep"
  PATH="$STUB_DIRECTORY/bin:$PATH"
  checks pending 5 >"$STUB_DIRECTORY/checks.json"
  echo completed >"$STUB_DIRECTORY/run-99"
}

# checks <bucket> <job id>: the required check, as `gh pr checks` lists it.
checks() {
  printf '[{"name":"build","bucket":"%s","link":"https://github.com/o/r/actions/runs/99/job/%s"}]\n' "$1" "$2"
}

# wait_for <attempts> [flag...]: a wait that reads every minute.
wait_for() {
  local attempts="$1"
  shift
  run bash "$WAIT" --pr 7 --interval 60 --attempts "$attempts" "$@"
}

@test "a check unfinished two minutes after its run ended ends the wait, naming the check and the command, and reruns nothing" {
  local mode
  for mode in "" --until-green; do
    rm -f "$STUB_DIRECTORY/slept" "$STUB_DIRECTORY/argv.log"
    wait_for 20 ${mode:+"$mode"}
    [ "$status" -eq 7 ] || { echo "mode '$mode': $status: $output"; return 1; }
    [ "${lines[0]}" = STALE_CHECK ]
    grep -qF -- 'required check "build"' <<<"$output"
    grep -qF -- 'gh run rerun --job 5' <<<"$output"
    [ "$(wc -l <"$STUB_DIRECTORY/slept")" -eq 2 ]
    grep -q '^run rerun' "$STUB_DIRECTORY/argv.log" && return 1
  done
  true
}

@test "a second stale job of one run is named to start after the first" {
  printf '[{"name":"build","bucket":"pending","link":"https://github.com/o/r/actions/runs/99/job/5"},{"name":"lint","bucket":"pending","link":"https://github.com/o/r/actions/runs/99/job/6"}]\n' \
    >"$STUB_DIRECTORY/checks.json"
  wait_for 20
  [ "$status" -eq 7 ] || { echo "$status: $output"; return 1; }
  local first_command later_note second_command
  first_command=$(grep -nF -- 'gh run rerun --job 5' <<<"$output" | cut -d: -f1)
  later_note=$(grep -nF -- 'only once the job above has finished' <<<"$output" | cut -d: -f1)
  second_command=$(grep -nF -- 'gh run rerun --job 6' <<<"$output" | cut -d: -f1)
  [ "$first_command" -lt "$later_note" ]
  [ "$later_note" -lt "$second_command" ]
}

@test "--repo reaches the read of the run and the command" {
  wait_for 20 --repo acme/app
  [ "$status" -eq 7 ]
  grep -qF -- 'gh run rerun --job 5 --repo acme/app' <<<"$output"
  grep -qE '^run view 99 .*--repo acme/app' "$STUB_DIRECTORY/argv.log"
}

@test "a check whose run goes on, that finishes late, or whose job was started again is waited for" {
  echo in_progress >"$STUB_DIRECTORY/run-99"
  wait_for 6
  [ "$status" -eq 5 ] || { echo "running: $status: $output"; return 1; }

  echo completed >"$STUB_DIRECTORY/run-99"
  rm -f "$STUB_DIRECTORY/slept"
  checks pending 5 >"$STUB_DIRECTORY/checks-0.json"
  checks pass 5 >"$STUB_DIRECTORY/checks.json"
  wait_for 6 --until-green
  [ "$status" -eq 0 ] || { echo "late: $status: $output"; return 1; }

  rm -f "$STUB_DIRECTORY/slept"
  checks pending 6 >"$STUB_DIRECTORY/checks.json"
  wait_for 4
  [ "$status" -eq 5 ] || { echo "started again: $status: $output"; return 1; }
}
