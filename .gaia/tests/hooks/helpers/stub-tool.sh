# shellcheck shell=bash
# A stand-in for one of the Node tools the worthiness gate runs, so a case can
# drive an exit status and the output that goes with it.

# write_stub_tool <path> <exit-code> <stdout> <stderr>: both texts are written
# whole, so a case can hand over a multi-line stack trace.
write_stub_tool() {
  printf 'process.stdout.write(%s);\nprocess.stderr.write(%s);\nprocess.exitCode = %s;\n' \
    "$(jq -Rsn --arg s "$3" '$s')" "$(jq -Rsn --arg s "$4" '$s')" "$2" >"$1"
}
