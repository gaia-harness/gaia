# The shape of one run record, run by .gaia/tests/verify-harness.sh from its
# EXIT trap with the fields it passes as arguments. A field that could not be
# read is null.
#
# Maintainer-only: .gaia/tests is release-excluded wholesale.

def text: if . == "" then null else . end;
def number: if . == null or . == "" then null else (tonumber? // null) end;
def lines: split("\n") | map(select(length > 0) | split("\t"));
def heavy: if . == null then null else {verify_harness: (.[0] | number), audit_run: (.[1] | number), bats5: (.[2] | number)} end;
($samples | lines) as $sample_rows
| ($load_start | number) as $load_at_start
| ($sample_rows | map(.[0] | number)) as $load_samples
| ($heavy_start | if . == "" then null else split("\t") | heavy end) as $heavy_at_start
| ([$heavy_at_start] + ($sample_rows | map(.[1:4] | if (.[0] // "") == "" then null else heavy end)) | map(select(. != null))) as $heavy_seen
| ($failures | lines | map({step: .[0], class: .[1], item: (.[2:] | join("\t"))})) as $failure_rows
| {
    schema: 1,
    mode: $mode,
    branch: ($branch | text),
    head: ($head | text),
    merge_base: ($merge_base | text),
    started_at: ($started_at | text),
    duration_seconds: ($duration | number),
    startup_seconds: ($startup | number),
    exit_status: ($exit_status | number),
    verdict: ($verdict | text),
    steps: ($steps | lines | map(.[0] as $step_name | {
      name: $step_name,
      result: .[1],
      failures: ($failure_rows | map(select(.step == $step_name) | {item, class})),
      seconds: (.[2] | number),
      cpu_user_seconds: (.[3] | number),
      cpu_system_seconds: (.[4] | number),
      base_rerun: (if (.[5] // "") == "" and (.[6] // "") == "" then null
        else {worktree_seconds: (.[5] | number), run_seconds: (.[6] | number),
          reproduced: (if (.[7] // "") == "" then null else .[7] == "true" end)} end)
    })),
    host: {cores: ($cores | number), os: ($os | text)},
    runner: {
      bash: ($bash_version | text),
      shellcheck: ($shellcheck_version | text),
      node: ($node_version | text),
      jq: ($jq_version | text),
      git: ($git_version | text),
      rsync: ($rsync_version | text)
    },
    load_average_at_start: $load_at_start,
    load_average_peak: ([$load_at_start] + $load_samples | map(select(. != null)) | max),
    load_samples: $load_samples,
    overlapping_heavy_runs: (if ($heavy_seen | length) == 0 then null else {
      at_start: $heavy_at_start,
      peak: {
        verify_harness: ($heavy_seen | map(.verify_harness // 0) | max),
        audit_run: ($heavy_seen | map(.audit_run // 0) | max),
        bats5: ($heavy_seen | map(.bats5 // 0) | max)
      }
    } end),
    changed_paths: ($changed_paths | number),
    swapouts_delta: ($swapouts_delta | number)
  }
