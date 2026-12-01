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
# The span is rewritten in place. When it is absent it goes, followed by one
# blank line, above the `gaia:audit-rounds:start` marker, else it is appended
# after one blank line. An
# empty render removes the span. Every byte outside the span is kept, a
# hand-written line under one of these headings included: the triage rule has
# the main thread list its own waivers there, and no record holds them.
#
# The body travels through `gh pr view` and `gh pr edit --body-file`, run at
# --root, never a command line; the offline pair --body-in/--body-out (both or
# neither) replaces both gh calls.
#
# Exit: 0 written or unchanged, 1 refusal (malformed markers) or a failed gh
# or --body-out write, 2 usage, missing jq, or any other failure before the
# write (a failed render, an unreadable body). Bash 3.2 and BWK awk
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

# Strip the old span to a placeholder line; the scan above refused a marker in
# a fence or sharing a line. The placeholder holds a control character no PR
# body line can.
placeholder="$(printf '\001gaia-audit-sections\001')"
LC_ALL=C awk -v start_marker="$START_MARKER" -v end_marker="$END_MARKER" -v placeholder="$placeholder" '
  in_span { if (index($0, end_marker) > 0) in_span = 0; next }
  index($0, start_marker) > 0 { in_span = 1; print placeholder; next }
  { print }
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
