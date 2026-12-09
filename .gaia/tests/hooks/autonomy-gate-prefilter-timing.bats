#!/usr/bin/env bats
# Timing of the autonomy gate's raw pre-filter on bash 3.2. Its own suite so
# the slow, load-sensitive measurement stays apart from the deny-case suites.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
}

# prefilter_input <escapes|late-append> <lines> <path>: write a benign command of
# that shape as the payload from the tool_input key on, the text the raw
# pre-filter reads.
prefilter_input() {
  jq -nj --arg shape "$1" --argjson lines "$2" '
    if $shape == "escapes" then "A=1; echo $A\n" + ("\"x\"\n" * $lines)
    elif $shape == "heredoc" then "OUT=$(mktemp)\npython3 - \"$OUT\" <<'"'"'EOF'"'"'\nimport sys, json\n" + ("value = {\"name\": \"item\", \"count\": 1, \"flag\": value == 3}\n" * $lines) + "EOF\necho \"wrote $OUT\"\n"
    else "OUT=$(mktemp)\ncat <<EOF\n" + ("value = {\"name\": \"item\", \"count\": 1}\n" * $lines) + "EOF\necho $OUT\nx+=1\n"
    end | ":" + ({command: .} | tojson) + "}"' >"$3"
}

# prefilter_ratio <shape> <small-lines> <large-lines>: print "<small> <large>",
# the fastest of three /bin/bash runs of the raw pre-filter on each size, the two
# sizes alternating so a load spike hits both. Fails when the pre-filter admits
# either command, since an early answer would time nothing.
prefilter_ratio() {
  prefilter_input "$1" "$2" "$BATS_TEST_TMPDIR/small.json"
  prefilter_input "$1" "$3" "$BATS_TEST_TMPDIR/large.json"
  /bin/bash -c '
    . "$1"
    TIMEFORMAT=%3R
    best_small="" best_large=""
    measure() {
      local text output seconds
      text=$(<"$1")
      # One call: its status prints on stdout, the time on stderr after it.
      output=$({ time { gaia_autonomy_may_assemble_guarded_spelling "$text"; echo "rc=$?"; }; } 2>&1)
      [[ "$output" == "rc=1"$'"'"'\n'"'"'* ]] || exit 1
      seconds=${output##*$'"'"'\n'"'"'}
      [ -n "$seconds" ] || exit 1
      printf "%s" "$((10#${seconds/./}))"
    }
    for run in 1 2 3; do
      milliseconds=$(measure "$2") || exit 1
      [ -n "$best_small" ] && [ "$best_small" -le "$milliseconds" ] || best_small=$milliseconds
      milliseconds=$(measure "$3") || exit 1
      [ -n "$best_large" ] && [ "$best_large" -le "$milliseconds" ] || best_large=$milliseconds
    done
    printf "%s %s" "$best_small" "$best_large"
  ' _ "$REPO_ROOT/.claude/hooks/lib/autonomy-guarded-spellings.sh" "$BATS_TEST_TMPDIR/small.json" "$BATS_TEST_TMPDIR/large.json"
}

@test "on bash 3.2 the raw pre-filter's time grows linearly with escape-dense text and with a heredoc ending in a late +=" {
  local case shape lines sizes small large
  [ "$(/bin/bash -c 'printf %s "${BASH_VERSINFO[0]}"')" -eq 3 ] || skip "no bash 3.2 at /bin/bash"
  for case in escapes:5000 late-append:400; do
    shape=${case%:*} lines=${case#*:}
    sizes=$(prefilter_ratio "$shape" "$lines" "$((lines * 4))")
    small=${sizes% *} large=${sizes#* }
    echo "case: $shape: $small ms, then $large ms at four times the input"
    # A ratio, not a wall-clock bound, which swings with the runner: linear work
    # costs about 4 times as much, quadratic work about 16.
    [ "$large" -lt "$((small * 8))" ]
  done
}

@test "on bash 3.2 the raw pre-filter reads a 200-line and a 500-line benign heredoc well inside the gate's deadline" {
  local sizes small large
  [ "$(/bin/bash -c 'printf %s "${BASH_VERSINFO[0]}"')" -eq 3 ] || skip "no bash 3.2 at /bin/bash"
  sizes=$(prefilter_ratio heredoc 200 500)
  small=${sizes% *} large=${sizes#* }
  echo "case: heredoc: $small ms at 200 lines, $large ms at 500 lines"
  # Half the gate's 6 s deadline, in milliseconds. Past the deadline the
  # pre-filter admits on the clock, which prefilter_ratio already refuses.
  [ "$large" -lt 3000 ]
}
