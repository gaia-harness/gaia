#!/usr/bin/env bats
# The autonomy gate's clearance seen through the whole hook
# (.claude/hooks/autonomy-gate.sh): its time on a long heredoc, and a redirect
# pattern inherited from the environment. The clearance
# (.claude/hooks/lib/autonomy-clearance.sh) reads through the arm's detectors in
# audit-loop-write-scan.sh, bash-write-target.sh, autonomy-statements.sh,
# autonomy-assignments.sh, safe-read.sh, the redirect pattern in
# verb-arming-walk.sh and the program sets in write-programs.sh, named so a
# change to one of them selects this suite.
#
# The cases that time or load a long text run on a copy of a hook with a raised
# deadline, so no verdict depends on the host's load. The own-deadline case
# copies the hook AUTONOMY_GATE_HOOK names, the repo's when it is unset. Two
# cases use a copy of the repo's hook, which ignores AUTONOMY_GATE_HOOK: the
# long heredoc with blank lines, and the inherited pattern's last check, with the
# walker emptied. That case's hook run drives AUTONOMY_GATE_HOOK or the repo's
# hook itself.

# The `bash -c` bodies are single-quoted so their `$` reaches the inner
# interpreter.
# shellcheck disable=SC2016

setup() {
  # shellcheck source=/dev/null
  . "$BATS_TEST_DIRNAME/../helpers/autonomy-clearance-fixture.sh"
  clearance_setup
}

# patient_hook [hook]: set PATIENT_HOOK to a copy of the hook (the repo's by
# default), with the libraries and data files of its own tree, and a deadline no
# loaded host reaches.
patient_hook() {
  local hook="${1:-$REPO_ROOT/.claude/hooks/autonomy-gate.sh}" patient="$BATS_TEST_TMPDIR/patient" hooks tree
  hooks=$(cd "$(dirname "$hook")" && pwd)
  tree=$(cd "$hooks/../.." && pwd)
  mkdir -p "$patient/.claude" "$patient/.gaia" "$patient/apps/web"
  cp -R "$hooks" "$patient/.claude/hooks"
  cp -R "$tree/.gaia/scripts" "$patient/.gaia/scripts"
  cp "$tree/.gaia/autonomy-protected-paths.json" "$tree/.gaia/packages.json" "$patient/.gaia/"
  cp "$tree/apps/web/gaia.package.json" "$patient/apps/web/"
  PATIENT_HOOK="$patient/.claude/hooks/${hook##*/}"
  sed -i.bak 's/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=.*/AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=120/' "$PATIENT_HOOK"
  grep -qx 'AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=120' "$PATIENT_HOOK"
}

# Clearance itself is asked first: an allow alone could come from the full arm.
@test "under autonomy, a long read-only heredoc with blank lines is allowed" {
  local body='' command index shell
  gate_fixture
  patient_hook
  for ((index = 0; index < 600; index++)); do
    [ $((index % 4)) -ne 0 ] || body+=$'\n'
    body+='value = {"name": "item", "count": 1}'$'\n'
  done
  command=$(printf 'OUT=$(mktemp)\ncat <<EOF\n%sEOF\necho $OUT # .claude/hooks' "$body")
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "$command"
    [ "$status" -eq 0 ]
    [[ "$output" == "CLEAR "* ]] || { echo "$shell refused clearance"; return 1; }
  done
  run_hook /bin/bash "$PATIENT_HOOK" "$command"
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}

# The first heredoc is cleared as it stands. The second holds lines the
# detectors would read as redirects, so it is cleared only by dropping its inert
# cat body; the arm, whose heredoc view grows steeply with such a body, would
# outrun the deadline on it. The third adds a `$` to that body, which may
# expand, so it is not cleared. A wall-clock deadline would fail on a loaded
# host, so the cleared ones run the patient copy and each one's CPU time, best
# of three, is held to two thirds of the deadline the hook under test sets.
# The UTF-8 locale is where bash 3.2 handles a long text slowest.
@test "under autonomy, long read-only heredocs are allowed inside the gate's own deadline" {
  local cleared='' declined='' prefaced expanding command index line attempt user system spent lowest utf8_locale deadline budget
  gate_fixture
  patient_hook "$HOOK"
  deadline=$(sed -n 's/^AUTONOMY_GATE_SCAN_DEADLINE_SECONDS=\([0-9][0-9]*\)$/\1/p' "$HOOK")
  [ -n "$deadline" ] || { echo "no deadline line in $HOOK"; return 1; }
  budget=$((deadline * 1000 * 2 / 3))
  utf8_locale=$(locale -a 2>/dev/null | grep -iE -m 1 '^(en_US|C)\.utf-?8$') || utf8_locale=C
  for ((index = 0; index < 600; index++)); do
    [ $((index % 4)) -ne 0 ] || cleared+=$'\n'
    cleared+='value = {"name": "item", "count": 1}'$'\n'
  done
  for ((index = 0; index < 150; index++)); do
    for line in 'step one -> step two' '> quoted line' 'then install the package' 'set NAME="item" in the file'; do
      declined+="$line"$'\n'
    done
  done
  cleared=$(printf 'OUT=$(mktemp)\ncat <<EOF\n%sEOF\necho $OUT # .claude/hooks' "$cleared")
  expanding=$(printf 'OUT=$(mktemp)\ncat <<EOF\n%s> $HOME\nEOF\necho $OUT # .claude/hooks' "$declined")
  declined=$(printf 'OUT=$(mktemp)\ncat <<EOF\n%sEOF\necho $OUT # .claude/hooks' "$declined")
  prefaced=$'set -euo pipefail\n'"$declined"
  verdicts /bin/bash "$cleared" "$declined" "$expanding" "$prefaced"
  [ "$status" -eq 0 ]
  [[ "${lines[3]}" == "CLEAR "* ]] || { echo 'a set preface kept the inert body'; return 1; }
  [[ "${lines[0]}" == "CLEAR "* ]] || { echo 'the first heredoc was refused clearance'; return 1; }
  [[ "${lines[1]}" == "CLEAR "* ]] || { echo 'the inert body was not dropped'; return 1; }
  [[ "${lines[2]}" == "ARM "* ]] || { echo 'a body that may expand was cleared'; return 1; }
  local -x LC_ALL="$utf8_locale"
  local TIMEFORMAT='%3U %3S'
  for command in "$cleared" "$declined" "$prefaced"; do
    lowest=999999
    for attempt in 1 2 3; do
      { time run_hook /bin/bash "$PATIENT_HOOK" "$command"; } 2>"$BATS_TEST_TMPDIR/cpu-time"
      [ "$status" -eq 0 ]
      [ -z "$output" ] || { echo "$output"; return 1; }
      read -r user system <"$BATS_TEST_TMPDIR/cpu-time"
      spent=$((10#${user/[.,]/} + 10#${system/[.,]/}))
      [ "$spent" -ge "$lowest" ] || lowest=$spent
    done
    echo "attempts=$attempt lowest=${lowest}ms budget=${budget}ms"
    [ "$lowest" -lt "$budget" ]
  done
}

# A pattern that matches nothing would clear a /dev/null opener whose body
# hides a protected write, and one that matches everything would refuse a
# read-only heredoc whose body the clearance keeps, since a `$` in it may
# expand. The last case is a walker that supplies no pattern, where
# only the inherited one is left to answer.
# bats test_tags=protected
@test "an inherited _GAIA_VA_REDIRECT_REGEX never decides clearance, the walker's own pattern does" {
  local shell
  local hidden=$'cat >/dev/null <<\'EOF\'\n\'\nEOF\nsed -e s/x/y/ -i \'\' .claude/hooks/h.sh # end\''
  local read_only=$'cat <<EOF\nbody $HOME\nEOF'
  gate_fixture
  patient_hook

  export _GAIA_VA_REDIRECT_REGEX='forged-matches-nothing'
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "$hidden"
    [ "$status" -eq 0 ] || return 1
    [[ "$output" == "ARM "* ]] || { echo "$shell cleared under a pattern matching nothing"; return 1; }
  done
  run_hook bash "$HOOK" "$hidden"
  denied || return 1

  export _GAIA_VA_REDIRECT_REGEX='.'
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "$read_only"
    [ "$status" -eq 0 ] || return 1
    [[ "$output" == "CLEAR "* ]] || { echo "$shell refused under a pattern matching everything"; return 1; }
  done

  export _GAIA_VA_REDIRECT_REGEX='forged-matches-nothing'
  LIBRARY="${PATIENT_HOOK%/*}/lib"
  [ -s "$LIBRARY/verb-arming-walk.sh" ] || return 1
  : >"$LIBRARY/verb-arming-walk.sh"
  for shell in "${SHELLS[@]}"; do
    verdicts "$shell" "$read_only"
    [ "$status" -eq 0 ] || return 1
    [[ "$output" == "ARM "* ]] || { echo "$shell cleared on the inherited pattern alone"; return 1; }
  done
}
