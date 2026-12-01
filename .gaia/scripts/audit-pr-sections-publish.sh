#!/usr/bin/env bash
# The one writer of the PR body's audit disposition sections: the accepted
# residuals, out-of-scope, waived, cross-remit-fixed, not-filed and
# decided-unattended records `audit-dispositions-check.sh pr-sections` renders.
#
#   audit-pr-sections-publish.sh --root <R> --run-folder <D> --pr <N>
#       [--body-in <file> --body-out <file>]
#
# It renders the sections itself, so a failed render writes nothing, and puts
# them between their own markers:
#
#   <!-- gaia:audit-sections:start -->
#   <the pr-sections output>
#   <!-- gaia:audit-sections:end -->
#
# The span is rewritten in place. When it is absent it goes directly above the
# `## Audit rounds` start marker, else it is appended after one blank line. An
# empty render removes the span. Before writing, any of these sections found
# outside the span, a hand-spliced copy from before the span existed included,
# is removed, so the body never carries two copies: each removal runs from the
# heading to the next `## ` line or `<!-- gaia:` marker line, and never inside
# a fenced code block. Every other byte is kept.
#
# The body travels through `gh pr view` and `gh pr edit --body-file`, run at
# --root, never a command line; the offline pair --body-in/--body-out (both or
# neither) replaces both gh calls.
#
# Exit: 0 written or unchanged, 1 refusal (malformed markers) or a failed gh
# write, 2 usage, a failed render or an unreadable body. Bash 3.2 and BWK awk
# safe; never changes directory except in the gh subshells.
set -u

case "${BASH_SOURCE[0]}" in
  */*) script_directory="${BASH_SOURCE[0]%/*}" ;;
  *) script_directory="." ;;
esac
# shellcheck source=pr-body-sections-lib.sh
. "$script_directory/pr-body-sections-lib.sh" || {
  printf 'audit-pr-sections-publish: cannot load pr-body-sections-lib.sh\n' >&2
  exit 2
}

START_MARKER='<!-- gaia:audit-sections:start -->'
END_MARKER='<!-- gaia:audit-sections:end -->'
ROUNDS_START_MARKER='<!-- gaia:audit-rounds:start -->'

fail() {
  printf 'audit-pr-sections-publish: %s\n' "$2" >&2
  exit "$1"
}

usage() {
  fail 2 'usage: audit-pr-sections-publish.sh --root <R> --run-folder <D> --pr <N> [--body-in <file> --body-out <file>]'
}

root="" run_folder="" pr="" body_in="" body_out=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --root | --run-folder | --pr | --body-in | --body-out)
      [ "$#" -ge 2 ] || usage
      case "$1" in
        --root) root="$2" ;;
        --run-folder) run_folder="$2" ;;
        --pr) pr="$2" ;;
        --body-in) body_in="$2" ;;
        --body-out) body_out="$2" ;;
      esac
      shift 2
      ;;
    *) usage ;;
  esac
done
[ -n "$root" ] && [ -n "$run_folder" ] && [ -n "$pr" ] || usage
case "$pr" in
  *[!0-9]*) usage ;;
esac
if [ -n "$body_in" ] || [ -n "$body_out" ]; then
  [ -n "$body_in" ] && [ -n "$body_out" ] || usage
  [ -f "$body_in" ] || fail 2 "--body-in file not found: $body_in"
fi

work="$(mktemp -d)" || exit 2
trap 'rm -rf "$work"' EXIT

bash "$script_directory/audit-dispositions-check.sh" pr-sections --root "$root" --run-folder "$run_folder" >"$work/render.md" \
  || fail 2 'pr-sections could not render the sections; nothing written'

if [ -n "$body_in" ]; then
  cp "$body_in" "$work/body.md" || fail 2 "cannot read $body_in"
else
  command -v jq >/dev/null 2>&1 || fail 2 'jq is required'
  pr_view_json="$( (cd "$root" && gh pr view "$pr" --json body) 2>/dev/null)" || pr_view_json=""
  printf '%s' "$pr_view_json" | jq -e 'has("body")' >/dev/null 2>&1 || fail 2 "gh could not read PR #$pr"
  printf '%s' "$pr_view_json" | jq -j '.body // ""' >"$work/body.md"
fi

read -r start_count end_count start_line end_line fenced not_alone <<EOF
$(gaia_pr_body_marker_scan "$work/body.md" "$START_MARKER" "$END_MARKER")
EOF
[ "$fenced" -eq 0 ] || fail 1 'refusing: an audit-sections marker sits inside a fenced code block'
[ "$not_alone" -eq 0 ] || fail 1 'refusing: an audit-sections marker is not alone on its line'
[ "$start_count" -le 1 ] && [ "$end_count" -le 1 ] || fail 1 'refusing: duplicate audit-sections markers'
[ "$start_count" -eq "$end_count" ] || fail 1 'refusing: unbalanced audit-sections markers'
[ "$start_count" -eq 0 ] || [ "$end_line" -gt "$start_line" ] || fail 1 'refusing: the audit-sections end marker comes before the start marker'

# The span to write: empty when the render is, so an empty render removes it.
if grep -q '[^[:space:]]' "$work/render.md"; then
  {
    printf '%s\n' "$START_MARKER"
    LC_ALL=C awk '{ lines[NR] = $0 } $0 ~ /[^[:space:]]/ { last = NR } END { for (n = 1; n <= last; n++) print lines[n] }' "$work/render.md"
    printf '%s\n' "$END_MARKER"
  } >"$work/span.md"
else
  : >"$work/span.md"
fi

# Strip the old span to a placeholder line and every copy of these sections
# outside it. The placeholder holds a control character no PR body line can.
placeholder="$(printf '\001gaia-audit-sections\001')"
GAIA_PR_BODY_HEADINGS="$(gaia_pr_body_dispositions_headings)" LC_ALL=C awk \
  -v start_marker="$START_MARKER" -v end_marker="$END_MARKER" -v placeholder="$placeholder" '
  BEGIN {
    heading_count = split(ENVIRON["GAIA_PR_BODY_HEADINGS"], headings, "\n")
    for (heading_index = 1; heading_index <= heading_count; heading_index++) owned[headings[heading_index]] = 1
  }
  {
    line = $0
    if (in_span) { if (index(line, end_marker) > 0) in_span = 0; next }
    if (!in_fence && index(line, start_marker) > 0) { in_span = 1; dropping = 0; print placeholder; next }
    stripped_line = line
    sub(/^ ? ? ?/, "", stripped_line)
    first_character = substr(stripped_line, 1, 1)
    is_fence = (first_character == "`" || first_character == "~") && substr(stripped_line, 1, 3) == first_character first_character first_character
    if (!in_fence) {
      trimmed_line = line
      sub(/[ \t\r]+$/, "", trimmed_line)
      if (trimmed_line in owned) dropping = 1
      else if (substr(trimmed_line, 1, 3) == "## " || index(trimmed_line, "<!-- gaia:") == 1) dropping = 0
    }
    if (is_fence) {
      if (!in_fence) { in_fence = 1; fence_character = first_character }
      else if (first_character == fence_character) { in_fence = 0 }
    }
    if (!dropping) print line
  }
' "$work/body.md" >"$work/stripped.md" || fail 2 'awk could not rewrite the body'

if grep -qxF "$placeholder" "$work/stripped.md"; then
  LC_ALL=C awk -v placeholder="$placeholder" -v span_file="$work/span.md" '
    $0 == placeholder { while ((getline span_line < span_file) > 0) print span_line; next }
    { print }
  ' "$work/stripped.md" >"$work/body.new"
elif [ ! -s "$work/span.md" ]; then
  cp "$work/stripped.md" "$work/body.new"
else
  rounds_line="$(grep -nxF "$ROUNDS_START_MARKER" "$work/stripped.md" | head -n 1 | cut -d: -f1)"
  if [ -n "$rounds_line" ]; then
    {
      # BSD head rejects `-n 0`, so a rounds span on line 1 skips head.
      [ "$rounds_line" -le 1 ] || head -n "$((rounds_line - 1))" "$work/stripped.md"
      cat "$work/span.md"
      printf '\n'
      tail -n "+$rounds_line" "$work/stripped.md"
    } >"$work/body.new"
  else
    {
      if [ -s "$work/stripped.md" ]; then
        cat "$work/stripped.md"
        if [ "$(tail -c 1 "$work/stripped.md" | od -An -tx1 | tr -d ' \n')" = "0a" ]; then
          printf '\n'
        else
          printf '\n\n'
        fi
      fi
      cat "$work/span.md"
    } >"$work/body.new"
  fi
fi

if [ -n "$body_out" ]; then
  cat "$work/body.new" >"$body_out" || fail 1 "could not write $body_out"
  exit 0
fi
cmp -s "$work/body.md" "$work/body.new" && exit 0
(cd "$root" && gh pr edit "$pr" --body-file "$work/body.new" >/dev/null 2>&1) \
  || fail 1 "gh could not write the PR body of #$pr"
exit 0
