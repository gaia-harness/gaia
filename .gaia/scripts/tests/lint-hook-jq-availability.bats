#!/usr/bin/env bats
# SC2016 is intentional file-wide: the fixture writers below are single-quoted
# precisely so the command-substitution form in the registration reaches the
# file as literal text, which is what makes it a fixture of the real spelling
# rather than of what this shell would expand it to.
# shellcheck disable=SC2016
#
# Conformance suite for .gaia/scripts/lint-hook-jq-availability.sh -- the gate
# that reds when a blocking PreToolUse hook's jq-availability arm stands the
# hook down instead of refusing. Its read-order walk is
# .gaia/scripts/hook-read-order-lib.sh, named so a change to it selects this
# suite.
#
# THIS SUITE PROVES THE PREDICATE. shell-lint.sh runs the gate over the real
# tree, but a gate run against a tree whose arms are already
# correct reports clean whether its predicates work or not, so an inert
# predicate is indistinguishable from an honest tree there. Every test drives
# the check through its <repo_root> parameter against a fixture tree shaped one
# way at a time, and each predicate gets its own test rather than being trusted.
#
# Run under bash 5: `bash .gaia/scripts/bats5.sh .gaia/scripts/tests/lint-hook-jq-availability.bats`.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

setup() {
  SCRIPT_DIRECTORY="$(cd "$(dirname "$BATS_TEST_FILENAME")/.." && pwd)"
  CHECK="$SCRIPT_DIRECTORY/lint-hook-jq-availability.sh"
}

# make_fixture <name>: a fresh fixture root under BATS_TEST_TMPDIR.
#
# No git repository is needed: this gate discovers over .claude/settings.json
# rather than over a tracked-file listing, and resolves its root from the
# argument. There is no teardown, deliberately: every fixture lives under
# BATS_TEST_TMPDIR, which bats removes per test.
make_fixture() {
  local fixture_directory="$BATS_TEST_TMPDIR/$1"
  mkdir -p "$fixture_directory/.claude/hooks"
  printf '%s' "$fixture_directory"
}

# write_settings <fixture_directory> <event> <hook-basename>...
#
# Register each named hook under <event>, in the command spelling
# .claude/settings.json actually uses.
write_settings() {
  local fixture_directory="$1" event="$2"
  shift 2
  local hook first=1
  {
    printf '{\n  "hooks": {\n    "%s": [\n' "$event"
    for hook in "$@"; do
      [ "$first" -eq 1 ] || printf ',\n'
      first=0
      printf '      {\n        "matcher": "Bash",\n        "hooks": [\n'
      printf '          {\n            "type": "command",\n'
      printf '            "command": "\\"$(git rev-parse --show-toplevel)/.claude/hooks/%s\\""\n' "$hook"
      printf '          }\n        ]\n      }'
    done
    printf '\n    ]\n  }\n}\n'
  } >"$fixture_directory/.claude/settings.json"
}

# write_hook <fixture_directory> <basename> <kind>
#
# kind=armed        blocking, and reaches the shared arm
# kind=standdown    blocking, and its jq arm exits 0 instead of refusing
# kind=bare         blocking, and carries no jq-availability arm at all
# kind=advisory     never denies, and its jq arm exits 0 (the correct posture)
# kind=nudge        never denies, and carries no jq-availability arm
# kind=nojq         blocking, and never invokes jq, so the gate says nothing
# kind=namesonly    blocking, and NAMES the shared arm in a comment only
# kind=loaderonly   blocking, and carries the loader block that MENTIONS the
#                   shared arm without ever calling it
# kind=libread      blocking, reads its payload only through the shared one-jq
#                   reader, and has no gaia_require_jq call
# kind=librefuse    the same through the reader's refusing form
# kind=libreadarmed blocking, calls gaia_require_jq ahead of the shared reader
# kind=librefusearmed  the same ahead of the reader's refusing form
# kind=libvariant   calls another reader of the family after `if !`, unarmed
# kind=libchained   calls the shared reader after `&&`, unarmed
# kind=liblatearm   calls gaia_require_jq after the shared reader's refusing form
# kind=liblatearmread  the same after the plain shared reader
# kind=libwrappedearly defines a one-line reader wrapper and calls it, both ahead
#                   of the arm
# kind=libwrappedearlyblock  the same with a multi-line wrapper
# kind=libwrappedarmed defines a reader wrapper above the arm, calls it after
# kind=libearlycase, libearlyprefix  call a multi-line reader wrapper ahead of
#                   the arm, from a case arm or after an assignment prefix
# kind=libearlyoneliner  reads ahead of the arm, after a one-line function that
#                   carries a trailing comment and before a multi-line one
# kind=libearlykeyword  defines the arm in a `function name {` wrapper above the
#                   read and calls it after
# kind=libcondarm   calls its arm wrapper inside an `if` ahead of the read
# kind=libcondif, libcondelse, libcondand, libcondor, libcondchain,
#                   libcondcase, libcondloop  call the arm itself ahead of the
#                   read from an `if` body, an `else` body, after `&&`, after
#                   `||`, on the line after a trailing `&&`, from a `case` arm
#                   or from a loop body
# kind=libcondparen, libcondsubst, libcondquoted, libcondtick, libcondpiped,
#                   libcondpipesource, libcondpipeline  run the arm in a
#                   subshell ahead of the read
# kind=libcondbackground, libcondblock, libcondprocess, libcondfunctionparen,
#                   libcondsubshellbody  run the arm outside the hook's own
#                   shell ahead of the read: as a background job, in a
#                   multi-line subshell, in a process substitution, through a
#                   function called in parentheses, or in a function whose body
#                   is a subshell
# kind=libcondcommand, libcondbuiltin, libcondexec  call the arm after a prefix
#                   that skips shell functions
# kind=libcondreturn  returns from the arm's function ahead of the arm
# kind=libcondguardelse  arms only in the `else` of the run-when-executed guard
# kind=libifarm     calls the arm as an `if` condition ahead of the read
# kind=libmainguard arms and reads inside `main`, called from the guard that
#                   runs a script only when it is executed
# kind=approver     only ever allows, its reason on a line of its own, and
#                   stands down without jq (the correct posture)
# kind=denier       the same shape returning deny, so blocking and standing down
write_hook() {
  local fixture_directory="$1" name="$2" kind="$3"
  local arm="gaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'"
  {
    printf '#!/usr/bin/env bash\nset -euo pipefail\npayload=$(cat)\n'
    case "$kind" in
      armed)
        printf ". lib/jq-availability.sh\ngaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\n"
        printf "command=\$(jq -r '.tool_input.command' <<<\"\$payload\")\nexit 2\n"
        ;;
      standdown)
        printf 'command -v jq >/dev/null 2>&1 || exit 0\n'
        printf "command=\$(jq -r '.tool_input.command' <<<\"\$payload\")\nexit 2\n"
        ;;
      bare)
        printf "command=\$(jq -r '.tool_input.command' <<<\"\$payload\")\nexit 2\n"
        ;;
      advisory)
        printf 'command -v jq >/dev/null 2>&1 || exit 0\n'
        printf "command=\$(jq -r '.tool_input.command' <<<\"\$payload\")\necho nudge >&2\nexit 0\n"
        ;;
      nudge)
        printf "command=\$(jq -r '.tool_input.command' <<<\"\$payload\")\necho nudge >&2\nexit 0\n"
        ;;
      nojq)
        printf 'case "$payload" in *danger*) exit 2 ;; esac\nexit 0\n'
        ;;
      namesonly)
        printf '# This header discusses gaia_require_jq without ever calling it.\n'
        printf "command=\$(jq -r '.tool_input.command' <<<\"\$payload\")\nexit 2\n"
        ;;
      loaderonly)
        # The loader block every armed hook copies, with the call line deleted.
        # It names the shared arm on a non-comment line, so a gate matching the
        # name anywhere grades it clean while its payload read still dies at 127.
        printf 'if ! type gaia_require_jq >/dev/null 2>&1; then\n'
        printf '  printf %s >&2\n' "'BLOCKED: cannot load the arm.\\n'"
        printf '  exit 2\nfi\n'
        printf "command=\$(jq -r '.tool_input.command' <<<\"\$payload\")\nexit 2\n"
        ;;
      libread)
        printf '. lib/hook-payload.sh\ngaia_hook_payload_read "$payload" || exit 0\nexit 2\n'
        ;;
      librefuse)
        printf '. lib/hook-payload.sh\ngaia_hook_payload_read_or_refuse "$payload" guard.sh\nexit 2\n'
        ;;
      libreadarmed)
        printf ". lib/jq-availability.sh\ngaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\n"
        printf '. lib/hook-payload.sh\ngaia_hook_payload_read "$payload" || exit 0\nexit 2\n'
        ;;
      librefusearmed)
        printf ". lib/jq-availability.sh\ngaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\n"
        printf '. lib/hook-payload.sh\ngaia_hook_payload_read_or_refuse "$payload" guard.sh\nexit 2\n'
        ;;
      libvariant)
        printf '. lib/hook-payload.sh\nif ! gaia_hook_payload_read_strict "$payload"; then exit 2; fi\nexit 2\n'
        ;;
      libchained)
        printf '. lib/hook-payload.sh\n[ -n "$payload" ] && gaia_hook_payload_read "$payload"\nexit 2\n'
        ;;
      liblatearm)
        printf '. lib/hook-payload.sh\ngaia_hook_payload_read_or_refuse "$payload" guard.sh\n'
        printf ". lib/jq-availability.sh\ngaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\nexit 2\n"
        ;;
      liblatearmread)
        printf '. lib/hook-payload.sh\ngaia_hook_payload_read "$payload" || exit 0\n'
        printf ". lib/jq-availability.sh\ngaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\nexit 2\n"
        ;;
      libwrappedearly)
        printf '. lib/hook-payload.sh\nread_input() { gaia_hook_payload_read_or_refuse "$payload" guard.sh; }\nread_input\n'
        printf ". lib/jq-availability.sh\ngaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\nexit 2\n"
        ;;
      libwrappedearlyblock)
        printf '. lib/hook-payload.sh\nread_input() {\n  gaia_hook_payload_read "$payload"\n}\nread_input || exit 0\n'
        printf ". lib/jq-availability.sh\ngaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\nexit 2\n"
        ;;
      libwrappedarmed)
        printf '. lib/hook-payload.sh\nread_input() {\n  gaia_hook_payload_read "$payload"\n}\n'
        printf ". lib/jq-availability.sh\ngaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\n"
        printf 'read_input\nexit 2\n'
        ;;
      libearlycase | libearlyprefix)
        printf '. lib/hook-payload.sh\nread_input() {\n  gaia_hook_payload_read "$payload"\n}\n'
        if [ "$kind" = libearlycase ]; then
          printf 'case "$payload" in a) read_input ;; esac\n'
        else
          printf 'LC_ALL=C read_input\n'
        fi
        printf ". lib/jq-availability.sh\ngaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\nexit 2\n"
        ;;
      libearlyoneliner)
        printf '. lib/hook-payload.sh\nhelper() { :; }  # noop\ngaia_hook_payload_read "$payload"\n'
        printf 'other() {\n  :\n}\n'
        printf ". lib/jq-availability.sh\ngaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\nexit 2\n"
        ;;
      libearlykeyword)
        printf '. lib/hook-payload.sh\nfunction arm {\n'
        printf "  gaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\n}\n"
        printf 'gaia_hook_payload_read "$payload"\narm\nexit 2\n'
        ;;
      libcondarm)
        printf '. lib/hook-payload.sh\narm() {\n'
        printf "  gaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\n}\n"
        printf 'if [ "$x" = y ]; then arm; fi\ngaia_hook_payload_read "$payload"\nexit 2\n'
        ;;
      libcondif | libcondelse | libcondand | libcondor | libcondchain | libcondcase | libcondloop)
        printf '. lib/jq-availability.sh\n. lib/hook-payload.sh\n'
        case "$kind" in
          libcondif) printf 'if [ "$x" = y ]; then\n  %s\nfi\n' "$arm" ;;
          libcondelse) printf 'if [ "$x" = y ]; then\n  :\nelse\n  %s\nfi\n' "$arm" ;;
          libcondand) printf '[ "$x" = y ] && %s\n' "$arm" ;;
          libcondor) printf '[ "$x" = y ] || %s\n' "$arm" ;;
          libcondchain) printf '[ "$x" = y ] &&\n  %s\n' "$arm" ;;
          libcondcase) printf 'case "$x" in y) %s ;; esac\n' "$arm" ;;
          libcondloop) printf 'for item in $x; do\n  %s\ndone\n' "$arm" ;;
        esac
        printf 'gaia_hook_payload_read "$payload"\nexit 2\n'
        ;;
      libcondparen | libcondsubst | libcondquoted | libcondtick | libcondpiped | libcondpipesource | libcondpipeline | libcondcommand | libcondbuiltin | libcondexec)
        printf '. lib/jq-availability.sh\n. lib/hook-payload.sh\n'
        case "$kind" in
          libcondparen) printf '( %s ) || true\n' "$arm" ;;
          libcondsubst) printf "x=\$(%s) || x=''\n" "$arm" ;;
          libcondquoted) printf 'echo "$(%s)"\n' "$arm" ;;
          libcondtick) printf "x=\`%s\` || x=''\n" "$arm" ;;
          libcondpiped) printf 'echo x | %s\n' "$arm" ;;
          libcondpipesource) printf '%s | cat\n' "$arm" ;;
          libcondpipeline) printf 'echo x |\n%s\n' "$arm" ;;
          libcondcommand) printf 'command %s\n' "$arm" ;;
          libcondbuiltin) printf 'builtin %s\n' "$arm" ;;
          libcondexec) printf 'exec %s\n' "$arm" ;;
        esac
        printf 'gaia_hook_payload_read "$payload"\nexit 2\n'
        ;;
      libcondbackground | libcondblock | libcondprocess | libcondfunctionparen | libcondsubshellbody)
        printf '. lib/jq-availability.sh\n. lib/hook-payload.sh\n'
        case "$kind" in
          libcondbackground) printf '%s &\nwait\n' "$arm" ;;
          libcondblock) printf '(\n  %s\n) || true\n' "$arm" ;;
          libcondprocess) printf 'cat <(%s)\n' "$arm" ;;
          libcondfunctionparen) printf 'arm() {\n  %s\n}\n( arm ) || true\n' "$arm" ;;
          libcondsubshellbody) printf 'arm() (\n  %s\n)\narm || true\n' "$arm" ;;
        esac
        printf 'gaia_hook_payload_read "$payload"\nexit 2\n'
        ;;
      libcondreturn)
        printf '. lib/jq-availability.sh\n. lib/hook-payload.sh\narm() {\n'
        printf '  [ -n "$fast" ] && return 0\n  %s\n}\n' "$arm"
        printf 'arm\ngaia_hook_payload_read "$payload"\nexit 2\n'
        ;;
      libcondguardelse)
        printf '. lib/jq-availability.sh\n. lib/hook-payload.sh\n'
        printf 'if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then\n  :\nelse\n  %s\nfi\n' "$arm"
        printf 'gaia_hook_payload_read "$payload"\nexit 2\n'
        ;;
      libifarm)
        printf ". lib/jq-availability.sh\nif ! gaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'; then exit 2; fi\n"
        printf '. lib/hook-payload.sh\ngaia_hook_payload_read "$payload" || exit 0\nexit 2\n'
        ;;
      libmainguard)
        printf '. lib/jq-availability.sh\n. lib/hook-payload.sh\nmain() {\n'
        printf "  gaia_require_jq 'the fixture guard' \"\$payload\" tool_input 'needle'\n"
        printf '  gaia_hook_payload_read "$payload" || exit 0\n  exit 2\n}\n'
        printf 'if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then\n  main "$@"\nfi\n'
        ;;
      approver | denier)
        local decision=allow
        [ "$kind" = denier ] && decision=deny
        printf 'command -v jq >/dev/null 2>&1 || exit 0\n'
        printf "command=\$(jq -r '.tool_input.command' <<<\"\$payload\")\n"
        printf 'jq -n %s\n' "'{hookSpecificOutput: {permissionDecision: \"$decision\","
        printf '  permissionDecisionReason: "fixture"}}%s\n' "'"
        printf 'exit 0\n'
        ;;
    esac
  } >"$fixture_directory/.claude/hooks/$name"
  chmod +x "$fixture_directory/.claude/hooks/$name"
}

# expect_check <label> <expected status> <needle>... -- <check argument>...: run the
# gate with the arguments, echo the label so a red case names itself, assert the
# exit status and that the output carries every needle.
expect_check() {
  local label="$1" expected="$2" needle
  local -a needles=()
  shift 2
  while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do
    needles+=("$1")
    shift
  done
  shift
  echo "case: $label"
  run bash "$CHECK" "$@"
  [ "$status" -eq "$expected" ]
  for needle in ${needles[@]+"${needles[@]}"}; do
    grep -qF -- "$needle" <<<"$output" || return 1
  done
}

# --- the clean shapes --------------------------------------------------------

@test "clean: the passing shapes" {
  local fixture_directory

  fixture_directory="$(make_fixture clean-armed)"
  write_hook "$fixture_directory" armed.sh armed
  write_settings "$fixture_directory" PreToolUse armed.sh
  expect_check 'a blocking hook reaching the shared arm passes' 0 clean -- "$fixture_directory"

  fixture_directory="$(make_fixture clean-advisory)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" nudger.sh advisory
  write_settings "$fixture_directory" PreToolUse armed.sh nudger.sh
  expect_check 'an advisory hook standing down is not held to the refusal' 0 -- "$fixture_directory"

  fixture_directory="$(make_fixture clean-nojq)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" parseless.sh nojq
  write_settings "$fixture_directory" PreToolUse armed.sh parseless.sh
  expect_check 'a blocking hook that never invokes jq is out of scope' 0 -- "$fixture_directory"

  # The scope is the PreToolUse registrations, not the directory listing: a
  # script invoked directly by a caller who sees its exit status owes nothing
  # here, and grading one would red a file with no fail-open to close.
  fixture_directory="$(make_fixture clean-unregistered)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" standalone.sh standdown
  write_settings "$fixture_directory" PreToolUse armed.sh
  expect_check 'a script no registration names is out of scope, whatever its arm' 0 -- "$fixture_directory"

  fixture_directory="$(make_fixture clean-libread)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" reader.sh libreadarmed
  write_settings "$fixture_directory" PreToolUse armed.sh reader.sh
  expect_check 'a gaia_require_jq call ahead of the shared payload reader passes' 0 -- "$fixture_directory"

  fixture_directory="$(make_fixture clean-librefuse)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" refuser.sh librefusearmed
  write_settings "$fixture_directory" PreToolUse armed.sh refuser.sh
  expect_check 'a gaia_require_jq call ahead of the refusing reader passes' 0 clean -- "$fixture_directory"

  # An allow cannot stop a call, so a hook that only ever approves stands down
  # like an advisory one; its reason line must not read as a decision.
  fixture_directory="$(make_fixture clean-approver)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" approver.sh approver
  write_settings "$fixture_directory" PreToolUse armed.sh approver.sh
  expect_check 'an allow-only hook standing down is not held to the refusal' 0 -- "$fixture_directory"
}

@test "red: a deny hook whose only decision line also carries a reason still blocks" {
  local fixture_directory
  fixture_directory="$(make_fixture red-denier)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" denier.sh denier
  write_settings "$fixture_directory" PreToolUse armed.sh denier.sh
  expect_check 'a deny beside its reason is a blocking decision' 1 denier.sh -- "$fixture_directory"
}

# --- the findings ------------------------------------------------------------

@test "red: a blocking hook whose jq arm exits 0 is reported" {
  local fixture_directory
  fixture_directory="$(make_fixture red-standdown)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" stander.sh standdown
  write_settings "$fixture_directory" PreToolUse armed.sh stander.sh

  run bash "$CHECK" "$fixture_directory"
  [ "$status" -eq 1 ]
  grep -qF -- 'stander.sh' <<<"$output"
  grep -qF -- 'no gaia_require_jq call reaches its payload read' <<<"$output"
}

# bats test_tags=protected
@test "red: a blocking hook with no jq arm at all is reported" {
  local fixture_directory
  fixture_directory="$(make_fixture red-bare)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" naked.sh bare
  write_settings "$fixture_directory" PreToolUse armed.sh naked.sh

  run bash "$CHECK" "$fixture_directory"
  [ "$status" -eq 1 ]
  grep -qF -- 'naked.sh' <<<"$output"
}

@test "red: a comment-only, loader-only, reader-only or missing advisory arm is reported" {
  local fixture_directory

  # The match region is the whole claim. A gate matching anywhere in the file
  # would grade a header paragraph as an arm, which is how this class returns.
  fixture_directory="$(make_fixture red-namesonly)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" talker.sh namesonly
  write_settings "$fixture_directory" PreToolUse armed.sh talker.sh
  expect_check 'naming the shared arm in a comment does not satisfy the check' 1 talker.sh -- "$fixture_directory"

  # Every armed hook carries a loader block naming the shared arm above the call,
  # so a gate matching the name anywhere on the line is satisfied by the loader
  # alone while the hook's payload read still ends it at 127.
  fixture_directory="$(make_fixture red-loaderonly)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" loader.sh loaderonly
  write_settings "$fixture_directory" PreToolUse armed.sh loader.sh
  expect_check 'the loader guard alone does not satisfy the blocking arm' 1 loader.sh \
    'no gaia_require_jq call reaches its payload read' -- "$fixture_directory"

  fixture_directory="$(make_fixture red-nudge)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" nudger.sh nudge
  write_settings "$fixture_directory" PreToolUse armed.sh nudger.sh
  expect_check 'an advisory hook with no jq arm at all is reported' 1 \
    'no jq-availability arm stands it down' -- "$fixture_directory"

  # The reader hides the literal word jq from the invocation probe, so without
  # the command-position call counting as a jq use this hook would fall out of
  # the subject set and grade clean while its read still dies at 127.
  fixture_directory="$(make_fixture red-libread)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" reader.sh libread
  write_settings "$fixture_directory" PreToolUse armed.sh reader.sh
  expect_check 'a blocking hook reading only through the shared payload reader needs the arm' 1 reader.sh \
    'no gaia_require_jq call reaches its payload read' -- "$fixture_directory"

  fixture_directory="$(make_fixture red-librefuse)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" refuser.sh librefuse
  write_settings "$fixture_directory" PreToolUse armed.sh refuser.sh
  expect_check 'the refusing form of the shared payload reader needs the arm too' 1 refuser.sh \
    'no gaia_require_jq call reaches its payload read' -- "$fixture_directory"
}

@test "red: a reader variant, a reader call mid-line and an arm after the read are reported" {
  local fixture_directory

  fixture_directory="$(make_fixture red-libvariant)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" variant.sh libvariant
  write_settings "$fixture_directory" PreToolUse armed.sh variant.sh
  expect_check 'another reader of the family, called after if !, needs the arm' 1 variant.sh \
    'no gaia_require_jq call reaches its payload read' -- "$fixture_directory"

  fixture_directory="$(make_fixture red-libchained)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" chained.sh libchained
  write_settings "$fixture_directory" PreToolUse armed.sh chained.sh
  expect_check 'a reader called after && needs the arm' 1 chained.sh \
    'no gaia_require_jq call reaches its payload read' -- "$fixture_directory"

  fixture_directory="$(make_fixture red-liblatearm)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" late.sh liblatearm
  write_settings "$fixture_directory" PreToolUse armed.sh late.sh
  expect_check 'an arm after the reader call does not satisfy the check' 1 late.sh \
    'comes after its shared payload reader call' -- "$fixture_directory"

  fixture_directory="$(make_fixture red-liblatearmread)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" late-read.sh liblatearmread
  write_settings "$fixture_directory" PreToolUse armed.sh late-read.sh
  expect_check 'an arm after the plain reader call does not satisfy the check' 1 late-read.sh \
    'comes after its shared payload reader call' -- "$fixture_directory"
}

# bats test_tags=protected
@test "red: a shared payload read run ahead of the arm, directly or through the hook's own function, is reported" {
  local fixture_directory kind

  for kind in liblatearmread libwrappedearly libwrappedearlyblock libearlycase libearlyprefix libearlyoneliner libearlykeyword; do
    fixture_directory="$(make_fixture "red-$kind")"
    write_hook "$fixture_directory" armed.sh armed
    write_hook "$fixture_directory" early.sh "$kind"
    write_settings "$fixture_directory" PreToolUse armed.sh early.sh
    expect_check "$kind reads ahead of the arm" 1 early.sh \
      'comes after its shared payload reader call' -- "$fixture_directory"
  done

  # The same wrapper called after the arm passes, so the refusals above come
  # from the order of the calls rather than from the wrapper itself.
  fixture_directory="$(make_fixture clean-wrappedarmed)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" later.sh libwrappedarmed
  write_settings "$fixture_directory" PreToolUse armed.sh later.sh
  expect_check 'a wrapper defined above the arm and called after it passes' 0 clean -- "$fixture_directory"

  for kind in libcondarm libcondif libcondelse libcondand libcondor libcondchain libcondcase libcondloop \
    libcondparen libcondsubst libcondquoted libcondtick libcondpiped libcondpipesource libcondpipeline \
    libcondbackground libcondblock libcondprocess libcondfunctionparen libcondsubshellbody \
    libcondreturn libcondguardelse; do
    fixture_directory="$(make_fixture "red-$kind")"
    write_hook "$fixture_directory" armed.sh armed
    write_hook "$fixture_directory" sometimes.sh "$kind"
    write_settings "$fixture_directory" PreToolUse armed.sh sometimes.sh
    expect_check "$kind: an arm only some path runs does not arm the read" 1 sometimes.sh \
      'does not run on every path' -- "$fixture_directory"
  done

  for kind in libcondcommand libcondbuiltin libcondexec; do
    fixture_directory="$(make_fixture "red-$kind")"
    write_hook "$fixture_directory" armed.sh armed
    write_hook "$fixture_directory" skipped.sh "$kind"
    write_settings "$fixture_directory" PreToolUse armed.sh skipped.sh
    expect_check "$kind: a prefix that skips shell functions is no arm" 1 skipped.sh \
      'no gaia_require_jq call reaches its payload read' -- "$fixture_directory"
  done

  fixture_directory="$(make_fixture clean-libifarm)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" condition.sh libifarm
  write_settings "$fixture_directory" PreToolUse armed.sh condition.sh
  expect_check 'an arm called as an if condition ahead of the read passes' 0 clean -- "$fixture_directory"

  fixture_directory="$(make_fixture clean-libmainguard)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" guarded.sh libmainguard
  write_settings "$fixture_directory" PreToolUse armed.sh guarded.sh
  expect_check 'a main called from the run-when-executed guard is not conditional' 0 clean -- "$fixture_directory"
}

@test "exits 2 when the read-order walk cannot run" {
  local fixture_directory real_awk
  fixture_directory="$(make_fixture awk-failure)"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" reader.sh libread
  write_settings "$fixture_directory" PreToolUse armed.sh reader.sh
  real_awk="$(command -v awk)"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  printf '#!/bin/sh\ncase "$*" in *"function visit"*) exit 2 ;; esac\nexec %s "$@"\n' "$real_awk" >"$BATS_TEST_TMPDIR/bin/awk"
  chmod +x "$BATS_TEST_TMPDIR/bin/awk"
  PATH="$BATS_TEST_TMPDIR/bin:$PATH" expect_check 'a failed walk is not a clean result' 2 'could not read' -- "$fixture_directory"

  # The first registered hook reads only through the shared reader, so the walk
  # that decides whether it is a subject is the one that fails.
  fixture_directory="$(make_fixture awk-failure-reader)"
  write_hook "$fixture_directory" reader.sh libread
  write_hook "$fixture_directory" readerarmed.sh libreadarmed
  write_settings "$fixture_directory" PreToolUse reader.sh readerarmed.sh
  PATH="$BATS_TEST_TMPDIR/bin:$PATH" expect_check 'a failed subject walk is not a no' 2 \
    'could not read .claude/hooks/reader.sh' -- "$fixture_directory"

  printf '#!/bin/sh\ncase "$*" in *probe*) exit 2 ;; esac\nexec %s "$@"\n' "$real_awk" >"$BATS_TEST_TMPDIR/bin/awk"
  # The stub matches the probe's own variable, so the fixture path must not.
  fixture_directory="$(make_fixture awk-failure-jq-use)"
  write_hook "$fixture_directory" armed.sh armed
  write_settings "$fixture_directory" PreToolUse armed.sh
  PATH="$BATS_TEST_TMPDIR/bin:$PATH" expect_check 'a failed jq-use probe is not a no' 2 \
    'could not read .claude/hooks/armed.sh' -- "$fixture_directory"
}

# --- fail-closed discovery ---------------------------------------------------

@test "exits 2 on discovery and usage failures" {
  local fixture_directory

  fixture_directory="$(make_fixture empty-registration)"
  write_hook "$fixture_directory" armed.sh armed
  printf '{"hooks":{}}\n' >"$fixture_directory/.claude/settings.json"
  expect_check 'no hook is registered on PreToolUse' 2 'found no hook registered on PreToolUse' -- "$fixture_directory"

  fixture_directory="$(make_fixture no-parsers)"
  write_hook "$fixture_directory" parseless.sh nojq
  write_settings "$fixture_directory" PreToolUse parseless.sh
  expect_check 'no registered hook parses its payload with jq' 2 'parses its payload with jq' -- "$fixture_directory"

  fixture_directory="$(make_fixture no-blocking)"
  write_hook "$fixture_directory" nudger.sh advisory
  write_settings "$fixture_directory" PreToolUse nudger.sh
  expect_check 'every jq-parsing hook reads as advisory' 2 \
    'classified every jq-parsing PreToolUse hook as advisory' -- "$fixture_directory"

  fixture_directory="$(make_fixture no-settings)"
  expect_check 'the settings file is missing' 2 'settings file not found' -- "$fixture_directory"

  fixture_directory="$(make_fixture bad-settings)"
  printf 'not json at all\n' >"$fixture_directory/.claude/settings.json"
  expect_check 'the settings file is not valid JSON' 2 'not valid JSON' -- "$fixture_directory"

  expect_check 'a root that is not a directory' 2 'not a directory' -- "$BATS_TEST_TMPDIR/nowhere"

  expect_check 'too many arguments' 2 'too many arguments' -- a b
}

# --- the baseline cannot rot -------------------------------------------------

# stage_check_with_baseline <hook-basename>: a copy of the gate carrying only
# the given baseline entry in place of its real (possibly multi-line) BASELINE
# assignment, and echo its path.
#
# The two tests below exercise the exact-assert over BASELINE, and that assert
# needs the tested entry to be the only one so the assert has a known set to
# check. Parking a fake entry in the shipped gate to feed a test would be
# exactly the standing exemption the assert exists to prevent. So they drive a
# COPY of the gate with the BASELINE assignment substituted and nothing else
# touched, beside a copy of the library the gate loads from its own on-disk
# location. Every predicate under test is the real one byte for byte, because
# the copy is the gate.
stage_check_with_baseline() {
  local entry="$1" fixture_directory staged
  fixture_directory="$BATS_TEST_TMPDIR/staged-check-$entry"
  mkdir -p "$fixture_directory"
  cp "$SCRIPT_DIRECTORY/hook-registration-lib.sh" "$SCRIPT_DIRECTORY/hook-read-order-lib.sh" "$fixture_directory/"
  staged="$fixture_directory/lint-hook-jq-availability.sh"
  # The real assignment may span one line (`BASELINE="x"`) or several
  # (`BASELINE="x` ... `y"`), so the whole assignment is replaced rather than
  # one line matched literally: a one-line replacement is emitted in its place,
  # and any continuation line up to the closing quote is swallowed.
  awk -v entry="$entry" '
    skip { if ($0 ~ /"$/) skip = 0; next }
    /^BASELINE=".*"$/ { print "BASELINE=\"" entry "\""; next }
    /^BASELINE="/ { print "BASELINE=\"" entry "\""; skip = 1; next }
    { print }
  ' "$CHECK" >"$staged"
  # A substitution that matched nothing leaves the copy with the real baseline,
  # and both tests below red on their own when it does. What this adds is a
  # named failure at the cause instead of two assertion mismatches pointing at
  # a gate that is behaving correctly. `|| return 1` is load-bearing: the
  # helper is called inside a command substitution, which does not inherit
  # errexit, so a bare failing grep here would run on to the printf and return
  # 0 (.claude/rules/bats-assertions.md, Custom checks).
  grep -qxF -- "BASELINE=\"$entry\"" "$staged" || return 1
  printf '%s' "$staged"
}

@test "red: a baseline entry that no longer fails is reported so it gets deleted" {
  # A baseline whose entries are never re-checked becomes a permanent exemption,
  # and the next hook to regress under one of those names is waved through. The
  # fixture repairs the baselined hook in place.
  local fixture_directory entry staged
  fixture_directory="$(make_fixture baseline-repaired)"
  entry="baselined-gate.sh"
  staged="$(stage_check_with_baseline "$entry")"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" "$entry" armed
  write_settings "$fixture_directory" PreToolUse armed.sh "$entry"

  run bash "$staged" "$fixture_directory"
  [ "$status" -eq 1 ]
  grep -qF -- 'baseline entries that no longer fail' <<<"$output"
  grep -qF -- "$entry" <<<"$output"
}

@test "clean: a baselined hook that still fails is carried, not reported" {
  local fixture_directory entry staged
  fixture_directory="$(make_fixture baseline-live)"
  entry="baselined-gate.sh"
  staged="$(stage_check_with_baseline "$entry")"
  write_hook "$fixture_directory" armed.sh armed
  write_hook "$fixture_directory" "$entry" standdown
  write_settings "$fixture_directory" PreToolUse armed.sh "$entry"

  run bash "$staged" "$fixture_directory"
  [ "$status" -eq 0 ]
}
