#!/usr/bin/env bats
# Pins `.gaia/scripts/override-audit-advisory-ids.sh`, the check the update-deps
# override audit runs before it trusts a `pnpm audit` finding set: it writes
# the set only when the audit answered with an `advisories` object whose
# findings it can all read, and exits non-zero with the reason otherwise, so an
# audit that errored never reads as an empty set that makes every
# security-floor override look obsolete.
#
# `pnpm` is a stub on PATH, so no test reaches the registry.

setup() {
  REPO_ROOT="$(cd "${BATS_TEST_DIRNAME}/../../.." && pwd)"
  SCRIPT="${REPO_ROOT}/.gaia/scripts/override-audit-advisory-ids.sh"
  STUB_BIN="${BATS_TEST_TMPDIR}/bin"
  OUT="${BATS_TEST_TMPDIR}/ids"
  mkdir -p "$STUB_BIN"
}

# stub_pnpm <stdout> <stderr> <exit>: a pnpm that prints the given text and
# exits with the given status, whatever its arguments.
stub_pnpm() {
  printf '%s' "$1" >"${BATS_TEST_TMPDIR}/pnpm.out"
  printf '%s' "$2" >"${BATS_TEST_TMPDIR}/pnpm.err"
  cat >"${STUB_BIN}/pnpm" <<EOF
#!/bin/sh
cat '${BATS_TEST_TMPDIR}/pnpm.out'
cat '${BATS_TEST_TMPDIR}/pnpm.err' >&2
exit $3
EOF
  chmod +x "${STUB_BIN}/pnpm"
}

run_script() {
  run env PATH="${STUB_BIN}:${PATH}" bash "$SCRIPT" "$@"
}

# advisory_json <path>...: one advisory on minimatch@10.2.6 reached by the
# given paths.
advisory_json() {
  jq -cn '{advisories: {"1102": {github_advisory_id: "GHSA-a", module_name: "minimatch",
    findings: [{version: "10.2.6", paths: $ARGS.positional}]}}}' --args "$@"
}

# capture <json> <file>: the script's capture of an audit that printed <json>.
capture() {
  stub_pnpm "$1" '' 1
  run_script "$2"
  [ "$status" -eq 0 ] || { echo "capture: status $status, output '$output'"; return 1; }
}

@test "an answered audit writes one sorted line per finding path, by GHSA id else pnpm id, and an empty advisories object writes an empty set" {
  capture '{"advisories":{"1102":{"github_advisory_id":"GHSA-a","module_name":"minimatch","findings":[{"version":"9.0.0","paths":["x>minimatch"]},{"version":"10.2.6","paths":["b>minimatch","a>minimatch"]}]},"1099":{"github_advisory_id":"","module_name":"ms","findings":[{"version":"2.0.0","paths":["c>ms"]}]}}}' "$OUT"
  [ "$(cat "$OUT")" = "$(printf '1099\t2.0.0\tc>ms\nGHSA-a\t10.2.6\ta>minimatch\nGHSA-a\t10.2.6\tb>minimatch\nGHSA-a\t9.0.0\tx>minimatch')" ] || { echo "lines: got '$(cat "$OUT")'"; return 1; }

  rm -f "$OUT"
  stub_pnpm '{"advisories":{}}' '' 0
  run_script "$OUT"
  [ "$status" -eq 0 ] || { echo "empty: status $status"; return 1; }
  [ -f "$OUT" ] || { echo "empty: no output file"; return 1; }
  [ ! -s "$OUT" ] || { echo "empty: output file not empty"; return 1; }
}

# bats test_tags=protected
@test "an advisory already open on one path that a removal brings to a second path shows up as a new line" {
  capture "$(advisory_json 'a>minimatch')" "${OUT}.base"
  capture "$(advisory_json 'a>minimatch' 'b>minimatch')" "${OUT}.now"
  added="$(LC_ALL=C comm -13 "${OUT}.base" "${OUT}.now")"
  [ "$added" = "$(printf 'GHSA-a\t10.2.6\tb>minimatch')" ] || { echo "added: '$added'"; return 1; }
}

# bats test_tags=protected
@test "a finding with 100 paths is marked truncated even when nothing is new, and one with 99 is not" {
  local count paths i
  for count in 100 99; do
    paths=()
    for ((i = 0; i < count; i++)); do paths+=("p${i}>minimatch"); done
    capture "$(advisory_json "${paths[@]}")" "${OUT}.base"
    capture "$(advisory_json "${paths[@]}")" "${OUT}.now"
    [ -z "$(LC_ALL=C comm -13 "${OUT}.base" "${OUT}.now")" ] || { echo "$count: new lines"; return 1; }
    marked="$(grep '^truncated' "${OUT}.now" || true)"
    if [ "$count" -eq 100 ]; then
      [ "$marked" = "$(printf 'truncated\tminimatch\tGHSA-a\t10.2.6')" ] || { echo "100: marked '$marked'"; return 1; }
    else
      [ -z "$marked" ] || { echo "99: marked '$marked'"; return 1; }
    fi
  done
}

# The override audit keeps a key when the capture taken without it holds any
# `truncated` line, whichever package the line names, so the marker carries no
# condition on the key.
# bats test_tags=protected
@test "a truncated finding on a package other than the floored one is still marked" {
  local json
  json="$(jq -cn '{advisories: {
    "1": {github_advisory_id: "GHSA-a", module_name: "foo", findings: [{version: "1.0.0", paths: ["a>foo"]}]},
    "2": {github_advisory_id: "GHSA-b", module_name: "bar", findings: [{version: "2.0.0", paths: [range(100) | "p\(.)>bar"]}]}}}')"
  capture "$json" "${OUT}.now"
  [ "$(grep '^truncated' "${OUT}.now")" = "$(printf 'truncated\tbar\tGHSA-b\t2.0.0')" ] || { echo "marked: '$(grep '^truncated' "${OUT}.now")'"; return 1; }
}

# A project's auditLevel makes pnpm leave lower-severity advisories out of the
# JSON unless the capture asks for every level.
# bats test_tags=protected
@test "the capture asks for every severity, so an auditLevel hides no finding" {
  advisory_json 'a>minimatch' >"${BATS_TEST_TMPDIR}/pnpm.out"
  cat >"${STUB_BIN}/pnpm" <<STUB
#!/bin/sh
case " \$* " in
  *" --audit-level info "*) cat '${BATS_TEST_TMPDIR}/pnpm.out' ;;
  *) printf '{"advisories":{}}' ;;
esac
STUB
  chmod +x "${STUB_BIN}/pnpm"
  run_script "$OUT"
  [ "$status" -eq 0 ] || { echo "status $status, output '$output'"; return 1; }
  [ "$(cat "$OUT")" = "$(printf 'GHSA-a\t10.2.6\ta>minimatch')" ] || { echo "lines: '$(cat "$OUT")'"; return 1; }
}

# bats test_tags=protected
@test "an advisory with no readable finding paths exits 1, never a set that omits it" {
  local advisory
  for advisory in '{}' '{"module_name":"ms","findings":[]}' '{"module_name":"ms","findings":[{"version":"2.0.0","paths":[]}]}' \
    '{"module_name":"ms","findings":[{"paths":["c>ms"]}]}'; do
    stub_pnpm "{\"advisories\":{\"1\":${advisory}}}" '' 1
    run_script "$OUT"
    [ "$status" -eq 1 ] || { echo "$advisory: status $status"; return 1; }
    [ ! -s "$OUT" ] || { echo "$advisory: output '$(cat "$OUT")'"; return 1; }
  done

  # A readable advisory ahead of an unreadable one has its line written before
  # the filter fails.
  stub_pnpm '{"advisories":{"1":{"module_name":"ms","findings":[{"version":"2.0.0","paths":["c>ms"]}]},"2":{"module_name":"ms","findings":[]}}}' '' 1
  run_script "$OUT"
  [ "$status" -eq 1 ] || { echo "partial: status $status"; return 1; }
  [ ! -s "$OUT" ] || { echo "partial: output '$(cat "$OUT")'"; return 1; }
}

# bats test_tags=protected
@test "an audit that errored or printed no JSON exits 1 naming its reason and leaves no stale finding set or raw capture behind" {
  local row stdout_text stderr_text expected
  for row in \
    '{"error":{"code":"ERR_PNPM_AUDIT_BAD_RESPONSE","message":"The audit endpoint responded with 503"}}||The audit endpoint responded with 503' \
    '|request to https://registry.npmjs.org failed, reason: getaddrinfo ENOTFOUND|ENOTFOUND' \
    '||pnpm audit produced no JSON'; do
    stdout_text=${row%%|*}
    stderr_text=${row#*|}; stderr_text=${stderr_text%%|*}
    expected=${row##*|}
    printf '1099\n' >"$OUT"
    stub_pnpm "$stdout_text" "$stderr_text" 1
    run_script "$OUT"
    [ "$status" -eq 1 ] || { echo "row $expected: status $status"; return 1; }
    grep -qF -- "$expected" <<<"$output" || { echo "row $expected: output '$output'"; return 1; }
    [ ! -s "$OUT" ] || { echo "row $expected: a stale finding set stayed in the output file"; return 1; }
    [ -z "$(find "$BATS_TEST_TMPDIR" -maxdepth 1 -name 'ids.*')" ] || { echo "row $expected: a raw capture file stayed beside the output"; return 1; }
  done
}
