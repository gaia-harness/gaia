#!/usr/bin/env bats
# The shell readings the attended write guards run (shell_scan, the
# write-target tokenizer and walk, gaia_safe_read_words, runs_guarded_script
# and its segment split) were rewritten for speed and must read every input
# as they did before. The helper compares each live reading with its frozen
# copy in .gaia/tests/fixtures/write-scan-reference.sh.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  HELPER="$REPO_ROOT/.gaia/tests/helpers/write-scan-equivalence.sh"
  REFERENCE="$REPO_ROOT/.gaia/tests/fixtures/write-scan-reference.sh"
  LIBRARY="$REPO_ROOT/.claude/hooks/lib"
}

# frozen_functions: every old_ function the reference defines.
frozen_functions() {
  sed -n 's/^\(old_[a-z_]*\)() {$/\1/p' "$REFERENCE" | sort -u
}

# reached_from <entry>...: the frozen functions the entries call, directly or
# through other frozen functions, the entries included.
reached_from() {
  local pending=("$@") reached=' ' name callee
  while [ "${#pending[@]}" -gt 0 ]; do
    name="${pending[0]}"
    pending=("${pending[@]:1}")
    case "$reached" in *" $name "*) continue ;; esac
    reached="$reached$name "
    for callee in $(awk -v name="$name" '$0 == name"() {" {on=1; next} on && /^}/ {exit} on' "$REFERENCE" | grep -oE 'old_[a-z_]+' | sort -u); do
      pending+=("$callee")
    done
  done
  printf '%s\n' $reached | sort -u
}

# equivalent_under <bash>: rc 0 when the helper, run by <bash>, reports no
# difference, every reading it declares compared every input, and those
# readings reach every frozen function.
equivalent_under() {
  local output inputs reading entry count expected actual
  local -a readings entries
  output=$("$1" "$HELPER" "$LIBRARY" "$REFERENCE") || {
    echo "helper failed under $1" >&2
    return 1
  }
  grep '^differ' <<<"$output" >&2 && return 1
  inputs=$(sed -n 's/^inputs \([0-9][0-9]*\)$/\1/p' <<<"$output")
  [ "${inputs:-0}" -gt 0 ] || return 1
  readings=()
  entries=()
  while read -r _ reading entry; do
    readings+=("$reading")
    entries+=("$entry")
  done < <(grep -E '^reading [a-z]+ old_[a-z_]+$' <<<"$output")
  [ "${#readings[@]}" -gt 0 ] || {
    echo "the helper declared no reading under $1" >&2
    return 1
  }
  for reading in "${readings[@]}"; do
    count=$(sed -n "s/^compared $reading \\([0-9][0-9]*\\)\$/\\1/p" <<<"$output")
    [ "${count:-0}" -eq "$inputs" ] || {
      echo "$reading compared ${count:-0} of $inputs inputs under $1" >&2
      return 1
    }
  done
  expected=$(frozen_functions)
  [ -n "$expected" ] || return 1
  actual=$(reached_from "${entries[@]}")
  [ "$expected" = "$actual" ] || {
    echo "frozen functions no compared reading reaches under $1:" >&2
    comm -23 <(printf '%s\n' "$expected") <(printf '%s\n' "$actual") >&2
    return 1
  }
}

@test "the rewritten write readings read every input as their frozen copies do, under this bash" {
  equivalent_under "$BASH"
}

@test "the rewritten write readings read every input as their frozen copies do, under the system bash 3.2 where there is one" {
  [ -x /bin/bash ] && /bin/bash -c '[ "${BASH_VERSINFO[0]}" -eq 3 ]' || skip "no bash 3.2 at /bin/bash"
  equivalent_under /bin/bash
}
