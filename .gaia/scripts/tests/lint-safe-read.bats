#!/usr/bin/env bats
# Tests for .gaia/scripts/lint-safe-read.sh: the static gate that bans a read
# on the clearance path whose failure looks like an empty result.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.
#
# The linter reads its file list relative to cwd, so every fixture is a
# directory holding each listed file, and the linter runs from inside it.

setup() {
  THIS_DIRECTORY="$(cd "$(dirname "$BATS_TEST_FILENAME")" && pwd)"
  REPO_ROOT="$(cd "$THIS_DIRECTORY/../../.." && pwd)"
  LINTER="$REPO_ROOT/.gaia/scripts/lint-safe-read.sh"
  FIXTURE="$(mktemp -d -t lint-safe-read-XXXXXX)"
  # Every listed file, read from the linter itself so the fixture follows it.
  LISTED=()
  while IFS= read -r path; do
    LISTED[${#LISTED[@]}]="$path"
    mkdir -p "$FIXTURE/$(dirname "$path")"
    printf '#!/usr/bin/env bash\nclean() { :; }\n' >"$FIXTURE/$path"
  done < <(sed -n '/^files=(/,/^)/{/^  [^ ]/s/^  //p;}' "$LINTER")
}

teardown() {
  [ -n "${FIXTURE:-}" ] && [ -d "$FIXTURE" ] && rm -rf "$FIXTURE"
  return 0
}

run_linter() {
  run bash -c "cd '$FIXTURE' && bash '$LINTER' 2>&1"
}

# plant <line>: append the line to the clearance library in the fixture.
plant() {
  printf '%s\n' "$1" >>"$FIXTURE/.claude/hooks/lib/autonomy-clearance.sh"
}

@test "the fixture holds every listed file, the clearance library among them" {
  [ "${#LISTED[@]}" -ge 10 ]
  [ -f "$FIXTURE/.claude/hooks/lib/autonomy-clearance.sh" ]
  [ -f "$FIXTURE/.gaia/scripts/autonomy-lib.sh" ]
}

@test "passes on files that read through the primitive" {
  plant 'gaia_safe_read_lines "$text" || return 1'
  run_linter
  [ "$status" -eq 0 ]
  [[ "$output" == *"clean (${#LISTED[@]} files)"* ]]
}

# bats test_tags=protected
@test "fails on a here-string read" {
  plant 'while IFS= read -r line; do :; done <<<"$text"'
  run_linter
  [ "$status" -eq 1 ]
  [[ "$output" == *"autonomy-clearance.sh:3:"* ]]
}

@test "the quoted here-string literal passes and a here-string beside it is still flagged" {
  plant "view_text+='<<<'"
  plant "view_text+='<<<'; read -r name <<<\"\$text\""
  run_linter
  [ "$status" -eq 1 ]
  [[ "$output" == *"autonomy-clearance.sh:4:"* ]] || return 1
  [[ "$output" != *"autonomy-clearance.sh:3:"* ]]
}

@test "fails on a pipe into tr, with or without a locale prefix" {
  plant 'parts=$(printf "%s" "$text" | tr ";" "\n")'
  run_linter
  [ "$status" -eq 1 ]
  [[ "$output" == *"autonomy-clearance.sh:3:"* ]] || return 1

  printf '#!/usr/bin/env bash\n' >"$FIXTURE/.claude/hooks/lib/autonomy-clearance.sh"
  plant 'parts=$(printf "%s" "$text" | LC_ALL=C tr ";" "\n")'
  run_linter
  [ "$status" -eq 1 ]
  [[ "$output" == *"autonomy-clearance.sh:2:"* ]]
}

@test "fails on a loop fed by process substitution" {
  plant 'done < <(printf "%s\n" "$text")'
  run_linter
  [ "$status" -eq 1 ]
  [[ "$output" == *"autonomy-clearance.sh:3:"* ]]
}

@test "fails on a jq read whose failure is swallowed" {
  local spelling
  for spelling in "value=''" 'value=""' 'value=null' 'value=' 'true' ':' "echo ''" 'echo ""' 'echo' \
    "value='' && next" 'true&& next' "value='' }" "value='' | cat" "value='' &"; do
    printf '#!/usr/bin/env bash\n' >"$FIXTURE/.claude/hooks/lib/autonomy-clearance.sh"
    plant "value=\$(jq -r .field <<EOF) || $spelling"
    run_linter
    [ "$status" -eq 1 ]
    [[ "$output" == *"autonomy-clearance.sh:2:"* ]] || return 1
  done
}

@test "the gate's AskUserQuestion function is excepted and the rest of the gate is scanned" {
  printf '%s\n' 'ask_gate() {' '  done <<<"$labels"' '}' "target=\$(jq -r .path file) || target=''" \
    >"$FIXTURE/.claude/hooks/autonomy-gate.sh"
  run_linter
  [ "$status" -eq 1 ]
  [[ "$output" == *"autonomy-gate.sh:4:"* ]] || return 1
  [[ "$output" != *"autonomy-gate.sh:2:"* ]]
}

@test "each excepted gate line passes while another here-string in the gate is flagged" {
  local gate="$FIXTURE/.claude/hooks/autonomy-gate.sh" literal
  for literal in \
    'done < <(git -C "$target" ls-files -u -z 2>/dev/null)' \
    'library=$(grep -F "/${1##*/}" <<<"$_gate_conflict_libraries")'; do
    printf '  %s\n  read -r name <<<"$text"\n' "$literal" >"$gate"
    run_linter
    [ "$status" -eq 1 ]
    [[ "$output" == *"autonomy-gate.sh:2:"* ]] || return 1
    [[ "$output" != *"autonomy-gate.sh:1:"* ]] || return 1
  done
}

@test "the AskUserQuestion exemption ends at a commented closing brace and fails when it never ends" {
  local gate="$FIXTURE/.claude/hooks/autonomy-gate.sh"
  printf '%s\n' 'ask_gate() {' '}  # end ask_gate' 'read -r name <<<"$text"' >"$gate"
  run_linter
  [ "$status" -eq 1 ]
  [[ "$output" == *"autonomy-gate.sh:3:"* ]] || return 1

  printf '%s\n' 'ask_gate() {' '  }' 'read -r name <<<"$text"' >"$gate"
  run_linter
  [ "$status" -eq 1 ]
  [[ "$output" == *"ends inside the ask_gate exemption"* ]]
}

@test "a jq status capture is not a fallback" {
  plant 'printf "%s" "$payload" | jq -e .field >/dev/null 2>&1 || status=$?'
  run_linter
  [ "$status" -eq 0 ]
}

@test "a full-line comment that names a banned shape passes" {
  plant '  # a here-string (<<<) or `| tr` fails quietly on bash 3.2'
  run_linter
  [ "$status" -eq 0 ]
}

@test "fails when a listed file is missing" {
  rm "$FIXTURE/.claude/hooks/lib/write-programs.sh"
  run_linter
  [ "$status" -eq 1 ]
  [[ "$output" == *"write-programs.sh is missing"* ]]
}

# bats test_tags=whole-tree
@test "passes on the repository's own files" {
  run bash -c "cd '$REPO_ROOT' && bash '$LINTER' 2>&1"
  [ "$status" -eq 0 ]
}
