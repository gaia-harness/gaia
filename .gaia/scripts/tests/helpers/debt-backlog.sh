# shellcheck shell=bash
# Fixtures for the debt-backlog.sh suites. $BACKLOG is set by their setup.

# issue <number> <class|-> <path|-> [label,label...] [footprint] [body]: one
# element in the ordering query's emitted shape. A "-" path writes a null
# key, whatever the class.
issue() {
  jq -nc --argjson number "$1" --arg class "$2" --arg path "$3" \
    --arg labels "${4:-}" --arg footprint "${5:-code}" --arg body "${6:-no path here}" \
    '{number: $number,
      labels: ($labels | if . == "" then [] else split(",") end),
      key: (if $path == "-" then null else {class: $class, path: $path, line: 1} end),
      body: $body, footprint: $footprint}'
}

# write_backlog <issue-json>...: the ordered array at $BACKLOG.
write_backlog() {
  local joined="" element
  for element in "$@"; do joined="$joined$element,"; done
  printf '[%s]' "${joined%,}" >"$BACKLOG"
}

# field <jq-expression>: one value out of $output.
# shellcheck disable=SC2154 # bats `run` sets $output.
field() {
  printf '%s' "$output" | jq -c "$1"
}
