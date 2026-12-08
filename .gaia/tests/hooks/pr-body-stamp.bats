#!/usr/bin/env bats
#
# The PR body's head stamp: the library (.claude/hooks/lib/pr-body-stamp.sh),
# and the script that writes and checks it (.gaia/scripts/pr-body-stamp.sh).
# The poster's refusal lives with its other cases in post-audit-status.bats.
#
# Run: .gaia/scripts/bats5.sh .gaia/tests/hooks/pr-body-stamp.bats < /dev/null
# Assertion style: .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

HEAD_SHA=1111111111111111111111111111111111111111
OLD_SHA=2222222222222222222222222222222222222222

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  STAMP_LIBRARY="$REPO_ROOT/.claude/hooks/lib/pr-body-stamp.sh"
  STAMP_SCRIPT="$REPO_ROOT/.gaia/scripts/pr-body-stamp.sh"
}

stamp_of() {
  printf '<!-- gaia-pr-body-head: %s -->' "$1"
}

verdict() {
  bash -c '. "$1"; pr_body_stamp_verdict "$2" "$3"' _ "$STAMP_LIBRARY" "$1" "$2"
}

restamp() {
  bash -c '. "$1"; pr_body_restamp "$2" "$3"' _ "$STAMP_LIBRARY" "$1" "$2"
}

# --- library -----------------------------------------------------------------

@test "stamp verdict table: current, no stamp, other head, two stamps, mid-line prose, CRLF" {
  # Each row: name, body, expected status, expected output (exact, or ~substring, or * for unchecked).
  local -a rows=(
    "current" "Summary.

Closes #<N>

$(stamp_of "$HEAD_SHA")" 0 ""
    "no stamp" "Summary.

Closes #<N>" 1 "the PR body carries no head stamp"
    "other head" "Summary.
$(stamp_of "$OLD_SHA")" 1 "~not for head ${HEAD_SHA:0:12}"
    "two stamps" "$(stamp_of "$OLD_SHA")
Summary.
$(stamp_of "$HEAD_SHA")" 1 "the PR body carries 2 head stamps, not one"
    "mid-line prose" "The gate reads the \`$(stamp_of "$OLD_SHA")\` line.
$(stamp_of "$HEAD_SHA")" 0 "*"
    "CRLF" "$(printf 'Summary.\r\n\r\n%s\r\n' "$(stamp_of "$HEAD_SHA")")" 0 "*"
  )
  local index name body expected_status expected_output
  for ((index = 0; index < ${#rows[@]}; index += 4)); do
    name="${rows[index]}" body="${rows[index + 1]}"
    expected_status="${rows[index + 2]}" expected_output="${rows[index + 3]}"
    run verdict "$body" "$HEAD_SHA"
    [ "$status" -eq "$expected_status" ] || { echo "row $name: status $status, want $expected_status" >&2; return 1; }
    case "$expected_output" in
      '*') ;;
      '~'*) grep -qF -- "${expected_output#\~}" <<<"$output" || { echo "row $name: output [$output] lacks [${expected_output#\~}]" >&2; return 1; } ;;
      *) [ "$output" = "$expected_output" ] || { echo "row $name: output [$output], want [$expected_output]" >&2; return 1; } ;;
    esac
  done
}

@test "a line led by NBSP is not a stamp under a UTF-8 locale, matching the audit's filter" {
  local nbsp_line body
  nbsp_line="$(printf '\xc2\xa0%s' "$(stamp_of "$OLD_SHA")")"
  # The case only proves the C-locale pin where a UTF-8 grep would count NBSP
  # as `[[:space:]]` (BSD grep); glibc's does not, and a missing locale falls
  # back to C, so there the case passes with or without the pin.
  if ! printf '%s\n' "$nbsp_line" | LC_ALL=en_US.UTF-8 grep -qE -- '^[[:space:]]*<!--' 2>/dev/null; then
    skip "this grep does not count NBSP as [[:space:]] under en_US.UTF-8"
  fi
  body="Summary.
$nbsp_line
$(stamp_of "$HEAD_SHA")"
  LC_ALL=en_US.UTF-8 run verdict "$body" "$HEAD_SHA"
  [ "$status" -eq 0 ]
  LC_ALL=en_US.UTF-8 run restamp "$body" "$HEAD_SHA"
  [ "$status" -eq 0 ]
  grep -qF -- "$nbsp_line" <<<"$output"
}

@test "restamp keeps every other line, is idempotent and moves only the stamp" {
  local body once twice
  body="Summary.

Closes #<N>

## Audit rounds
- round 1: clean
$(stamp_of "$OLD_SHA")"
  once="$(restamp "$body" "$HEAD_SHA")"
  twice="$(restamp "$once" "$HEAD_SHA")"
  [ "$once" = "$twice" ]
  run verdict "$once" "$HEAD_SHA"
  [ "$status" -eq 0 ]
  # Every non-stamp line survives in order.
  [ "$(grep -v 'gaia-pr-body-head' <<<"$once" | grep -v '^$')" = "$(grep -v 'gaia-pr-body-head' <<<"$body" | grep -v '^$')" ]

  # A stamp moved with no body change passes: the re-read found nothing false.
  local short_body moved
  short_body="Summary.
$(stamp_of "$OLD_SHA")"
  moved="$(restamp "$short_body" "$HEAD_SHA")"
  [ "$(diff <(printf '%s\n' "$short_body") <(printf '%s\n' "$moved") | grep -c '^[<>] .*gaia-pr-body-head')" -eq 2 ]
  run verdict "$moved" "$HEAD_SHA"
  [ "$status" -eq 0 ]
}


# --- the script --------------------------------------------------------------

# install_script_gh_stub <body>: a gh whose `pr view` answers a record for PR 7
# at HEAD_SHA carrying <body>, and whose `pr edit` copies the --body-file it is
# handed to edited-body. Every call is logged.
install_script_gh_stub() {
  local stub_directory="$BATS_TEST_TMPDIR/stub"
  mkdir -p "$stub_directory/bin"
  jq -n --arg body "$1" --arg head "$HEAD_SHA" '{number: 7, headRefOid: $head, body: $body}' > "$stub_directory/record.json"
  cat > "$stub_directory/bin/gh" <<EOF
#!/usr/bin/env bash
stub_directory="$stub_directory"
EOF
  cat >> "$stub_directory/bin/gh" <<'EOF'
printf '%s\n' "$*" >> "$stub_directory/gh.log"
case "$1 ${2-}" in
  "pr view") cat "$stub_directory/record.json"; exit 0 ;;
  "pr edit")
    previous=''
    for argument in "$@"; do
      [ "$previous" != --body-file ] || cp "$argument" "$stub_directory/edited-body"
      previous="$argument"
    done
    exit 0
    ;;
esac
exit 1
EOF
  chmod +x "$stub_directory/bin/gh"
  STUB_DIRECTORY="$stub_directory"
  export PATH="$stub_directory/bin:$PATH"
}

@test "script contract table: write stale edits once, write current is a no-op, gh failure exit 3, usage exit 2, missing lib exit 2 with no edit" {
  # Row: write on a stale body edits the pull request once with a current body.
  install_script_gh_stub "Summary.

Closes #<N>
$(stamp_of "$OLD_SHA")"
  run bash "$STAMP_SCRIPT" write --pr 7
  [ "$status" -eq 0 ]
  [ "$output" = "stamp: written ${HEAD_SHA:0:12}" ]
  [ "$(grep -c '^pr edit 7 --body-file ' "$STUB_DIRECTORY/gh.log")" -eq 1 ]
  run verdict "$(cat "$STUB_DIRECTORY/edited-body")" "$HEAD_SHA"
  [ "$status" -eq 0 ]
  grep -qxF -- 'Closes #<N>' "$STUB_DIRECTORY/edited-body" || return 1

  # Row: write on a current body leaves the pull request alone.
  rm -f "$STUB_DIRECTORY/gh.log" "$STUB_DIRECTORY/edited-body"
  install_script_gh_stub "Summary.
$(stamp_of "$HEAD_SHA")"
  run bash "$STAMP_SCRIPT" write
  [ "$status" -eq 0 ]
  [ "$output" = "stamp: current ${HEAD_SHA:0:12}" ]
  grep -q '^pr edit' "$STUB_DIRECTORY/gh.log" && return 1

  # Rows: an unreadable pull request exits 3, and a malformed call exits 2.
  local empty_bin="$BATS_TEST_TMPDIR/empty-bin"
  mkdir -p "$empty_bin"
  printf '#!/usr/bin/env bash\nexit 1\n' > "$empty_bin/gh"
  chmod +x "$empty_bin/gh"
  PATH="$empty_bin:$PATH" run bash "$STAMP_SCRIPT" write --pr 7
  [ "$status" -eq 3 ]
  run bash "$STAMP_SCRIPT" write --pr seven
  [ "$status" -eq 2 ]
  run bash "$STAMP_SCRIPT" stamp
  [ "$status" -eq 2 ]

  # Row: a missing stamp library exits 2 and never edits the pull request.
  rm -f "$STUB_DIRECTORY/gh.log"
  install_script_gh_stub "Summary.
$(stamp_of "$OLD_SHA")"
  local scratch="$BATS_TEST_TMPDIR/scratch-copy"
  mkdir -p "$scratch/.gaia/scripts" "$scratch/.claude/hooks/lib"
  cp "$STAMP_SCRIPT" "$scratch/.gaia/scripts/pr-body-stamp.sh"
  run bash "$scratch/.gaia/scripts/pr-body-stamp.sh" write --pr 7
  [ "$status" -eq 2 ]
  grep -qF -- 'cannot load the stamp library' <<<"$output"
  [ ! -e "$STUB_DIRECTORY/gh.log" ]
}


# bats test_tags=protected
@test "check exits 1 on a stale body with the reason, and 0 on a current one" {
  install_script_gh_stub "Summary."
  run bash "$STAMP_SCRIPT" check --pr 7
  [ "$status" -eq 1 ]
  [ "$output" = "the PR body carries no head stamp" ]

  install_script_gh_stub "$(stamp_of "$HEAD_SHA")"
  run bash "$STAMP_SCRIPT" check --pr 7
  [ "$status" -eq 0 ]
}

