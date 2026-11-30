#!/usr/bin/env bats

# Contract and cost budget for gaia_scan_first_command
# (.claude/hooks/lib/repo-scope.sh), the word scanner both gaia_scan_gh_merge
# and command_targets_foreign_repo_slug read a tool call's first command through.
#
# WHY A COST BUDGET LIVES BESIDE THE CONTRACT TESTS. The scanner walks its
# input one character at a time, and the only thing that bounds how much text
# one word holds is the input itself: inside a quoted span whitespace,
# separators and newlines are all ordinary text, so a quoted `--body` is a
# single word however long the prose is. Accumulating that word one character
# at a time is quadratic, which made an ordinary multi-kilobyte pull-request
# body a multi-second synchronous stall in front of the user on a deny-capable
# gate. The scanner now accumulates into a block-bounded chunk and appends
# that chunk to the word once per block, and skips whole runs of ordinary text
# inside a quoted span in one shell operation. Both are pure cost changes, so
# the contract tests below are what prove they changed nothing observable, and
# the ceilings are what keep the quadratic form from coming back unnoticed.
#
# MEASURED (Apple Silicon macOS; bash 3.2.57 stock /bin/bash and bash 5.3.15
# Homebrew; library call, no hook process, CPU time of a single run at the stated size; the
# quoted rows' before-figures are the original elapsed times, which a
# single-process CPU-bound scan matches to within milliseconds):
#
#   shape                     size    before            after
#   quoted --body             16KB    ~893-904ms        ~9-11ms
#   quoted --body             32KB    ~3060-3103ms      ~27-30ms
#   unquoted long word        16KB    ~916ms            ~232ms
#   unquoted long word        64KB    ~12208ms          ~904ms
#
# The two shapes are measured separately because they are held by different
# halves of the change, and a ceiling over one says nothing about the other:
# remove the per-block flush and every quoted ceiling still passes while the
# unquoted shape returns to quadratic. Each ceiling below states its own
# headroom (over the measured after-figure) and its margin (below the measured
# before-figure, the failure mode it actually guards against), so ordinary
# runner variance cannot red a ceiling and only losing the bulk accumulation can.
#
# Maintainer-only: `.gaia/tests` is wholesale release-excluded via
# `.gaia/release-exclude`, so this never reaches an adopter.

bats_require_minimum_version 1.5.0

setup() {
  LIBRARY_FILE=$(cd "$BATS_TEST_DIRNAME/../../../.claude/hooks/lib" && pwd)/repo-scope.sh

  # An ASCII record separator: no test payload below contains one, so joining
  # the scanned words with it is unambiguous even for a word holding a
  # newline, a space, or an empty string.
  RS=$'\036'

  # Assembled rather than written whole so this file's own text does not read
  # as a merge command to the repo's verb-arming hooks when it is edited.
  MERGE_PREFIX='gh pr me'
  MERGE_PREFIX="${MERGE_PREFIX}rge 5 --squash --body"
}

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# Runs gaia_scan_first_command on CMD in a fresh child shell and prints a
# canonical record: the return code, the closed flag, the word count, and the
# words joined by RS.
#
# The payload reaches the child on a FILE, never in argv. Linux caps a single
# exec argument at MAX_ARG_STRLEN (128KB) independently of the much larger
# total ARG_MAX, and passing a payload through argv would make the cost tests
# below depend on that cap rather than on the scanner. The read happens
# outside the timed region in time_scan_ms, so the round-trip never enters a
# measurement.
scan_record() {
  local command_text="$1" command_file record
  command_file=$(mktemp)
  printf '%s' "$command_text" > "$command_file"
  record=$(bash -c '
    . "$1"
    # -d "" reads to NUL, i.e. the whole file, keeping a trailing newline that
    # a $(<file) substitution would strip. Non-zero at EOF is expected.
    IFS= read -r -d "" _command_text < "$2" || :
    if gaia_scan_first_command "$_command_text"; then printf "rc=0\n"; else printf "rc=1\n"; fi
    printf "closed=%s\n" "$GAIA_FIRST_COMMAND_CLOSED"
    printf "n=%s\n" "${#GAIA_FIRST_COMMAND_WORDS[@]}"
    separator=""
    for word in ${GAIA_FIRST_COMMAND_WORDS[@]+"${GAIA_FIRST_COMMAND_WORDS[@]}"}; do
      printf "%s%s" "$separator" "$word"
      separator="$3"
    done
  ' _ "$LIBRARY_FILE" "$command_file" "$RS")
  rm -f "$command_file"
  printf '%s' "$record"
}

# assert_scan <command_text> <want_exit_status> <want_closed> [<want_word>...]
#
# Ends its failing branch with an explicit `return 1` rather than leaning on a
# bare comparison, per .claude/rules/bats-assertions.md: a non-final assertion
# has to fail on its own on bash 3.2.
assert_scan() {
  local command_text="$1" want_exit_status="$2" want_closed="$3"
  shift 3
  local joined="" separator="" word want record
  for word in "$@"; do
    joined="$joined$separator$word"
    separator="$RS"
  done
  want="rc=$want_exit_status
closed=$want_closed
n=$#
$joined"
  record=$(scan_record "$command_text")
  if [ "$record" != "$want" ]; then
    printf 'scan mismatch\n--- want ---\n%s\n--- got ---\n%s\n' "$want" "$record" >&2
    return 1
  fi
}

# A quoted `--body` of exactly TOTAL characters of ordinary text. Whitespace
# inside the span would be ordinary text too, so filler needs no spaces to
# reproduce the one-long-word shape a real prose body takes.
build_quoted_body() {
  local total="$1" body
  body=$(head -c "$total" < /dev/zero | tr '\0' 'y')
  printf '%s "%s"' "$MERGE_PREFIX" "$body"
}

# A bare, unquoted word of exactly TOTAL characters, with a following word so
# the scan closes it the ordinary way. This is the shape the per-block chunk
# flush is the only thing bounding: no quoted span means no bulk run to skip,
# so the flush alone is what keeps the word's accumulation out of quadratic.
build_unquoted_word() {
  local total="$1" word
  word=$(head -c "$total" < /dev/zero | tr '\0' 'z')
  printf '%s %s end' "$MERGE_PREFIX" "$word"
}

# Times one gaia_scan_first_command call with no hook process around it, and
# sets REPLY_MS to the CPU time (user plus system) in milliseconds. CPU time
# rather than elapsed time: a loaded machine stretches elapsed time by the
# time the process spends waiting for a core, which no regression caused. Uses
# bash's own `time` reserved word plus TIMEFORMAT, a builtin with
# millisecond-plus resolution on every bash version, so nothing here depends
# on a GNU-only (`date +%s%N`) or BSD-only (`date -v`) flag.
time_scan_ms() {
  local text="$1" textfile cpu_seconds
  textfile=$(mktemp)
  printf '%s' "$text" > "$textfile"
  # LC_ALL=C on both halves, and it is load-bearing rather than tidiness.
  # bash renders TIMEFORMAT's %U and %S with the LOCALE's radix character, so
  # under a comma locale a 904ms scan prints `0,901 0,003`. A C-locale awk
  # reads each field up to the comma and stops, so the timing FLOORS TO WHOLE
  # SECONDS: `0,904` reads as 0 and `3,028` as 3000. Sub-second costs vanish
  # entirely, which defeats the 16KB ceiling on precisely the ~904ms quadratic
  # regression it exists to catch, and zeroes the growth ratio's 16KB baseline,
  # which the check below refuses.
  # A cost budget that greens when the cost it guards has returned is the one
  # failure this file must not have. Pinning the child pins the radix bash
  # writes; pinning the awk pins the radix it reads. The scanner pins LC_ALL=C
  # for itself and restores it, so the stronger pin here changes nothing about
  # what is being measured.
  cpu_seconds=$(LC_ALL=C bash -c '
    TIMEFORMAT="%U %S"
    . "$1"
    IFS= read -r -d "" _text < "$2" || :
    { time gaia_scan_first_command "$_text" >/dev/null; } 2>&1
  ' _ "$LIBRARY_FILE" "$textfile")
  rm -f "$textfile"
  REPLY_MS=$(printf '%s' "$cpu_seconds" | LC_ALL=C awk '{printf "%d", (($1 + $2) * 1000) + 0.5}')
  # Fail closed on an unparseable timing. No scan this file measures is
  # sub-millisecond, so a zero here means the parse lost the number, not that
  # the scan was fast, and a silent zero would pass every ceiling.
  [ "$REPLY_MS" -gt 0 ] || return 1
}

# ---------------------------------------------------------------------------
# Ceilings
# ---------------------------------------------------------------------------

# One scan of a 16KB quoted body. Measured ~9-11ms after, ~893-904ms before.
# Headroom: 250/11 ~= 22x. Margin below the quadratic figure: 904/250 ~= 3.6x.
# 16KB is the size that matters most: GAIA_VERB_ARM_MAXIMUM_CHARACTERS is 16,384, so a
# payload at this size is the largest one still inside the armed population,
# and the quadratic cost was already ~0.9s there.
CEILING_SCAN_16K_MS=250

# One scan of a 32KB quoted body. Measured ~27-30ms after, ~3060-3103ms
# before. Headroom: 400/30 ~= 13x. Margin below the quadratic figure:
# 3060/400 ~= 7.7x. Doubling the size must not quadruple the time, which is
# what this second ceiling, set at well under 2x the first, actually pins.
CEILING_SCAN_32K_MS=400

# The CPU time of one scan of a 64KB UNQUOTED word, as a multiple of one scan
# of a 16KB one, each taken as the minimum of three runs. Measured 3.9-4.4x
# with the machine idle and 3.9-5.4x with 8 other scans running in parallel
# (linear is 4x); 11.4-13.3x with the per-block chunk flush removed (quadratic
# is 16x). 7x is 1.3x above the loaded worst case and 1.6x below the removed-
# flush case, so the guard holds in both directions.
#
# This ratio exists because the two ceilings above cannot see half the fix.
# They feed a quoted body, where the bulk run consumes the whole span and the
# per-block chunk flush is very nearly free: delete the flush and both of them
# still pass, while an unquoted long word goes straight back to quadratic.
# Pinning only the shape that the more visible half of the change happens to
# cover is how a guard ends up asserting less than its header claims.
#
# A ratio rather than an absolute ceiling because the absolute figure moves
# with the runner's speed: a fixed number sized for a fast runner fails on a
# slow one with no regression present, and one sized for a slow runner stops
# catching the regression on a fast one. A growth ratio between two sizes
# measured in the same run cancels that speed and keeps only how the cost grows
# with the input.
RATIO_SCAN_UNQUOTED_64K_OVER_16K=7

# ---------------------------------------------------------------------------
# Contract: quoted spans
#
# These are the cases the bulk run-skipping touches. Inside a span the scan
# stops only at the closing quote and, in a double-quoted span, at a
# backslash; everything else is ordinary text however it would read unquoted.
# ---------------------------------------------------------------------------

# assert_scan_row <row> <assert_scan args...>: assert_scan that names the failing row.
assert_scan_row() {
  local row="$1"
  shift
  assert_scan "$@" || { echo "row '$row' failed" >&2; return 1; }
}

@test "scan: quoted spans keep every character inside one word" {
  assert_scan_row "an escaped double quote stays inside the double-quoted word" \
    "$MERGE_PREFIX \"a\\\"b\"" 0 0 gh pr merge 5 --squash --body 'a"b'
  assert_scan_row "an escaped backslash collapses to one inside a double-quoted word" \
    "$MERGE_PREFIX \"a\\\\b\"" 0 0 gh pr merge 5 --squash --body 'a\b'
  assert_scan_row "a backslash is literal inside a single-quoted word" \
    "$MERGE_PREFIX 'a\\b'" 0 0 gh pr merge 5 --squash --body 'a\b'
  assert_scan_row "a double quote is ordinary text inside a single-quoted word" \
    "$MERGE_PREFIX 'a\"b'" 0 0 gh pr merge 5 --squash --body 'a"b'
  assert_scan_row "a single quote is ordinary text inside a double-quoted word" \
    "$MERGE_PREFIX \"a'b\"" 0 0 gh pr merge 5 --squash --body "a'b"
  assert_scan_row "separators inside a quoted span do not close the command" \
    "$MERGE_PREFIX \"a; b | c && d\"" 0 0 gh pr merge 5 --squash --body 'a; b | c && d'
  assert_scan_row "a newline inside a quoted span is ordinary text" \
    "$MERGE_PREFIX \"a"$'\n'"b\"" 0 0 gh pr merge 5 --squash --body "a"$'\n'"b"
  assert_scan_row "a hash inside a quoted span does not open a comment" \
    "$MERGE_PREFIX \"a #b\"" 0 0 gh pr merge 5 --squash --body 'a #b'
  assert_scan_row "an empty quoted span still yields a word" \
    "$MERGE_PREFIX \"\"" 0 0 gh pr merge 5 --squash --body ''
  assert_scan_row "adjacent quoted and unquoted pieces join into one word" \
    'a"b"'"'"'c'"'"'d e' 0 0 abcd e
  assert_scan_row "an unterminated quote still yields the text it opened" \
    "$MERGE_PREFIX \"abc" 0 0 gh pr merge 5 --squash --body abc
  assert_scan_row "a separator after a closing quote closes the command" \
    "$MERGE_PREFIX \"ab\" && echo hi" 0 1 gh pr merge 5 --squash --body ab
}

# ---------------------------------------------------------------------------
# Contract: block boundaries
#
# The scan slices its input into fixed-size blocks and accumulates a chunk per
# block, so a word that spans a block edge is the case where a bulk
# accumulation can lose or duplicate text. These sizes straddle the 256-byte
# block on both sides and land exactly on it.
# ---------------------------------------------------------------------------

@test "scan: words spanning 256-byte block boundaries survive intact" {
  local size body word
  for size in 255 256 257 511 512 513; do
    body=$(head -c "$size" < /dev/zero | tr '\0' 'y')
    assert_scan "$MERGE_PREFIX \"$body\"" 0 0 \
      gh pr merge 5 --squash --body "$body" \
      || { echo "row 'quoted word, size $size' failed" >&2; return 1; }
    word=$(head -c "$size" < /dev/zero | tr '\0' 'z')
    assert_scan "$MERGE_PREFIX $word end" 0 0 \
      gh pr merge 5 --squash --body "$word" end \
      || { echo "row 'unquoted word, size $size' failed" >&2; return 1; }
  done
  # 254 and 255 put the backslash of the trailing \" on either side of the
  # 256-byte edge, and 256 puts the escaped quote itself across it.
  for size in 254 255 256; do
    body=$(head -c "$size" < /dev/zero | tr '\0' 'y')
    assert_scan "$MERGE_PREFIX \"$body\\\"tail\"" 0 0 \
      gh pr merge 5 --squash --body "${body}\"tail" \
      || { echo "row 'escape straddling the edge, size $size' failed" >&2; return 1; }
  done
}

# ---------------------------------------------------------------------------
# Contract: start and end offsets
#
# command_targets_foreign_repo walks every command in a tool call by scanning
# again from where the last command ended, so the end offset has to land just
# past the closing character, in bytes, and a scan from it has to read the next
# command whole.
# ---------------------------------------------------------------------------

# scan_from <command_text> <start>: prints `<rc> <closed> <end> <words joined by RS>`.
scan_from() {
  bash -c '
    . "$1"
    if gaia_scan_first_command "$2" "$3"; then exit_status=0; else exit_status=1; fi
    words=""; separator=""
    for word in ${GAIA_FIRST_COMMAND_WORDS[@]+"${GAIA_FIRST_COMMAND_WORDS[@]}"}; do
      words="$words$separator$word"; separator="$4"
    done
    printf "%s %s %s %s" "$exit_status" "$GAIA_FIRST_COMMAND_CLOSED" "$GAIA_FIRST_COMMAND_END" "$words"
  ' _ "$LIBRARY_FILE" "$1" "$2" "$RS"
}

# expect_scan_from <row> <expected> <command_text> <start>: names the failing row.
expect_scan_from() {
  local row="$1" expected="$2" actual
  actual="$(scan_from "$3" "$4")"
  if [ "$actual" != "$expected" ]; then
    printf "row '%s': expected [%s], got [%s]\n" "$row" "$expected" "$actual" >&2
    return 1
  fi
}

@test "scan: the end offset lands past the closing character, in bytes, and a rescan reads the next command" {
  local word
  expect_scan_from "the end offset lands just past the separator" \
    "0 1 12 git${RS}status" "git status && git commit -m y" 0
  expect_scan_from "a scan from the separator's end reads the next command" \
    "0 0 29 git${RS}commit${RS}-m${RS}y" "git status && git commit -m y" 12
  expect_scan_from "a comment closes with the end offset just past the hash" \
    "0 1 8 echo${RS}a" "echo a # note" 0
  word=$(head -c 300 < /dev/zero | tr '\0' 'z')
  expect_scan_from "the end offset counts bytes, across a block edge" \
    "0 1 308 echo${RS}é$word" "echo é$word; git commit" 0
  expect_scan_from "a rescan from the byte offset reads the next command" \
    "0 0 319 git${RS}commit" "echo é$word; git commit" 308
}

# ---------------------------------------------------------------------------
# Cost
# ---------------------------------------------------------------------------

@test "cost: one scan of a 16KB quoted body stays inside the ceiling" {
  local payload
  payload=$(build_quoted_body 16384)
  time_scan_ms "$payload"
  echo "scan 16KB: ${REPLY_MS}ms (ceiling ${CEILING_SCAN_16K_MS}ms)" >&2
  [ "$REPLY_MS" -le "$CEILING_SCAN_16K_MS" ]
}

@test "cost: doubling a quoted body to 32KB does not quadruple the scan" {
  local payload
  payload=$(build_quoted_body 32768)
  time_scan_ms "$payload"
  echo "scan 32KB: ${REPLY_MS}ms (ceiling ${CEILING_SCAN_32K_MS}ms)" >&2
  [ "$REPLY_MS" -le "$CEILING_SCAN_32K_MS" ]
}

@test "cost: an unquoted 64KB word scans in at most the ratio ceiling times a 16KB one's CPU time" {
  local small_payload large_payload small_milliseconds large_milliseconds
  small_payload=$(build_unquoted_word 16384)
  large_payload=$(build_unquoted_word 65536)
  # The minimum of three runs of each size, so one run that lands on a slower
  # core or a contended moment cannot move the ratio.
  for _ in 1 2 3; do
    time_scan_ms "$small_payload"
    if [ -z "${small_milliseconds:-}" ] || [ "$REPLY_MS" -lt "$small_milliseconds" ]; then small_milliseconds="$REPLY_MS"; fi
    time_scan_ms "$large_payload"
    if [ -z "${large_milliseconds:-}" ] || [ "$REPLY_MS" -lt "$large_milliseconds" ]; then large_milliseconds="$REPLY_MS"; fi
  done
  echo "scan unquoted 16KB: ${small_milliseconds}ms, 64KB: ${large_milliseconds}ms (ratio ceiling ${RATIO_SCAN_UNQUOTED_64K_OVER_16K}x)" >&2
  [ "$large_milliseconds" -le $((small_milliseconds * RATIO_SCAN_UNQUOTED_64K_OVER_16K)) ]
}
