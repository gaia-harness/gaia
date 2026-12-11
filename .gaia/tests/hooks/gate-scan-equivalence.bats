#!/usr/bin/env bats
# The gate's word readings (shell_scan, the write-target tokenizer and walk,
# gaia_safe_read_words and the assigned-values split) were rewritten for speed
# and must read every input as they did before. The helper compares each live
# reading with its frozen copy in .gaia/tests/fixtures/gate-scan-reference.sh.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  HELPER="$REPO_ROOT/.gaia/tests/helpers/gate-scan-equivalence.sh"
  REFERENCE="$REPO_ROOT/.gaia/tests/fixtures/gate-scan-reference.sh"
  LIBRARY="$REPO_ROOT/.claude/hooks/lib"
}

# equivalent_under <bash>: rc 0 when the helper, run by <bash>, reports no
# difference and compared every input in every reading.
equivalent_under() {
  local output inputs reading
  output=$("$1" "$HELPER" "$LIBRARY" "$REFERENCE") || {
    echo "helper failed under $1" >&2
    return 1
  }
  grep '^differ' <<<"$output" >&2 && return 1
  inputs=$(sed -n 's/^inputs \([0-9][0-9]*\)$/\1/p' <<<"$output")
  [ "${inputs:-0}" -gt 0 ] || return 1
  for reading in scan writes tokens words split; do
    grep -qx "compared $reading $inputs" <<<"$output" || {
      echo "$reading compared fewer than $inputs inputs under $1" >&2
      return 1
    }
  done
}

@test "the rewritten word readings read every input as their frozen copies do, under this bash" {
  equivalent_under "$BASH"
}

@test "the rewritten word readings read every input as their frozen copies do, under the system bash 3.2 where there is one" {
  [ -x /bin/bash ] && /bin/bash -c '[ "${BASH_VERSINFO[0]}" -eq 3 ]' || skip "no bash 3.2 at /bin/bash"
  equivalent_under /bin/bash
}
