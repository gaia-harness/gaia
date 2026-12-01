# shellcheck shell=bash
#
# Where a vetoed line sits after a fix, sourced by audit-veto-lib.sh, whose
# gaia_veto_keys_state reads _gaia_veto_rereport_spans; audit-loop-stop-lib.sh
# reads _GAIA_VETO_SPANS_AWK. A function here needs audit-loop-state-lib.sh
# sourced before it runs, and _GAIA_VETO_BASE_PAIRS_JQ from audit-veto-lib.sh.
# Defines functions and programs only and runs nothing at source time.
# Bash 3.2 compatible. Nothing here writes a file.

# spans_of(key, vetoed_line) prints, space-separated, the new-side span
# [low, high] of vetoed_line followed by the new-side span of every hunk
# stored under key (the lines the fix wrote), from the "-a,b +c,d" headers in
# hunk_header[key, 1..hunk_count[key]]. An unchanged line maps through the
# net offset of the hunks above it; a line inside a changed hunk maps to that
# hunk's whole new side. A deletion writes no line, so its span is the two
# lines around the gap. With no hunk the line maps to itself.
# shellcheck disable=SC2016 # awk program, expanded by awk
_GAIA_VETO_SPAN_FUNCTION_AWK='
function spans_of(key, vetoed_line,    hunks, hunk, sides, old_side, new_side, old_start, old_count, new_start, new_count, written_low, written_high, low, high, mapped, offset, answer) {
  hunks = hunk_count[key] + 0
  if (!hunks) return vetoed_line " " vetoed_line
  mapped = 0; offset = 0
  for (hunk = 1; hunk <= hunks; hunk++) {
    split(hunk_header[key, hunk], sides, " ")
    split(sides[1], old_side, ","); split(sides[2], new_side, ",")
    old_start = substr(old_side[1], 2) + 0; old_count = (old_side[2] == "" ? 1 : old_side[2] + 0)
    new_start = substr(new_side[1], 2) + 0; new_count = (new_side[2] == "" ? 1 : new_side[2] + 0)
    written_low[hunk] = new_start
    written_high[hunk] = (new_count > 0 ? new_start + new_count - 1 : new_start + 1)
    if (mapped) continue
    if (old_count > 0 && vetoed_line >= old_start && vetoed_line <= old_start + old_count - 1) {
      low = written_low[hunk]; high = written_high[hunk]; mapped = 1; continue
    }
    if ((old_count > 0 && old_start + old_count - 1 < vetoed_line) || (old_count == 0 && old_start < vetoed_line)) {
      offset += new_count - old_count; continue
    }
    low = vetoed_line + offset; high = low; mapped = 1
  }
  if (!mapped) { low = vetoed_line + offset; high = low }
  answer = sprintf("%d %d", low, high)
  for (hunk = 1; hunk <= hunks; hunk++) answer = answer sprintf(" %d %d", written_low[hunk], written_high[hunk])
  return answer
}'

# Reads `git diff -U0` of one path on stdin and prints spans_of for
# vetoed_line. No hunk exits 1 and prints nothing.
# shellcheck disable=SC2016 # awk program, expanded by awk
_GAIA_VETO_SPANS_AWK="$_GAIA_VETO_SPAN_FUNCTION_AWK"'
/^@@ / { hunk_header["", ++hunk_count[""]] = $2 " " $3 }
END {
  if (!hunk_count[""]) exit 1
  print spans_of("", vetoed_line)
}'

# The batched form, for _gaia_veto_rereport_spans: one awk over every row
# and every tree pair, so the cost is one git diff per pair rather than a git,
# awk and jq spawn per row, which grew with rounds times vetoes times repair
# paths until the bound hook's checkpoint ran past its deadline. Its stdin is
# the request rows, `R<TAB>base<TAB>round<TAB>line<TAB>path`, then one section
# per pair: `P<TAB>base..round` followed by the pair's `git diff -U0` over all
# its paths, or `S<TAB>base..round<TAB>path` followed by that one path's diff.
# No diff line starts with `R`, `P` or `S` and a tab. A `diff --git` header in
# a P section is read as `a/<path> b/<path>`; a header that does not read so,
# or that names a path no row of the pair asked for, makes the whole pair
# ambiguous, printed as `F<TAB>base..round` so the caller re-reads it path by
# path in S sections. A row prints `base..round<TAB>path<TAB>line<TAB>spans`
# when its own path had an S section or its pair had an unambiguous P
# section; a row with neither (its diff could not be read) prints nothing.
# shellcheck disable=SC2016 # awk program, expanded by awk
_GAIA_VETO_BATCHED_SPANS_AWK="$_GAIA_VETO_SPAN_FUNCTION_AWK"'
BEGIN { FS = "\t" }
/^R\t/ { rows++; row_pair[rows] = $2 ".." $3; row_line[rows] = $4; row_path[rows] = $5; asked[$2 ".." $3, $5] = 1; next }
/^P\t/ { pair = $2; path = ""; single = 0; sectioned[pair] = 1; next }
/^S\t/ { pair = $2; path = $3; single = 1; sectioned[pair, path] = 1; hunk_count[pair, path] = 0; next }
/^diff --git / {
  if (single) next
  header = substr($0, 14); half = (length(header) - 3) / 2; path = ""
  if (half >= 1 && half == int(half) && substr(header, half + 1, 3) == " b/" && substr(header, 1, half) == substr(header, half + 4) \
    && substr(header, 1, 1) != "\"" && ((pair, substr(header, 1, half)) in asked)) path = substr(header, 1, half)
  else ambiguous[pair] = 1
  next
}
/^@@ / {
  if (path == "" || (pair in ambiguous)) next
  split($0, header_fields, " ")
  hunk_header[pair, path, ++hunk_count[pair, path]] = header_fields[2] " " header_fields[3]
}
END {
  for (pair in ambiguous) print "F\t" pair
  for (row = 1; row <= rows; row++) {
    if (!((row_pair[row], row_path[row]) in sectioned) && (!(row_pair[row] in sectioned) || (row_pair[row] in ambiguous))) continue
    print row_pair[row] "\t" row_path[row] "\t" row_line[row] "\t" spans_of(row_pair[row] SUBSEP row_path[row], row_line[row])
  }
}'

# _gaia_veto_rereport_spans <main-root> <state-json> <r> <vetoes-file> <records-json>:
# for every veto effective by round r with an integer line, and each pair of
# one of its base trees and a later round tree through r, the line spans of its
# path where a re-report reads as the vetoed finding, from the diff of the base
# tree to that round tree, as {"<base-tree>..<round-tree>": {"<path>\n<line>":
# [[low, high], ...]}}. A pair whose diff cannot be read is left out, and the
# caller falls back to ignoring the line, which can only leave a veto
# unsatisfied. A pair whose diff is readable but holds no hunk gets the
# identity span [[line, line]]: the path did not change, so the line maps to
# itself. Each repair path of a veto also gets an entry under line 0, whose
# first span is a placeholder and whose other spans are the hunks written there.
_gaia_veto_rereport_spans() {
  local main="$1" rows pairs row_line row_kind pair_line base_tree round_tree line path diff_text batched fallback_pairs="" fallback_seen="" stream
  local -a pair_fields
  rows="$(jq -r -s --argjson state "$2" --argjson round "$3" --argjson records "$5" "$_GAIA_VETO_BASE_PAIRS_JQ"'
    [.[0].keys[]? | select((.effective_from_round | type == "number" and . <= $round)
        and (.line | type == "number" and . == floor) and (.path | type == "string"))
      | . as $veto | base_pairs | . as $pair
      | ([($veto.line | tostring), $veto.path], (($veto.repair_paths | arrays | .[] | strings) | ["0", .])) as $tail
      | $pair + $tail
      | select((.[0] | type == "string") and (.[1] | type == "string") and (.[3] | length > 0))] as $rows
    | ($rows[] | ["R"] + . | @tsv),
      ($rows | group_by(.[0:2])[] | ["P", .[0][0], .[0][1]] + (map(.[3]) | unique) | @tsv)' <"$4" 2>/dev/null)" || return 0
  stream=""
  pairs=""
  while IFS= read -r row_line; do
    case "$row_line" in
      R$'\t'*) stream="$stream$row_line"$'\n' ;;
      P$'\t'*) pairs="$pairs$row_line"$'\n' ;;
    esac
  done <<<"$rows"
  while IFS=$'\t' read -r -a pair_fields; do
    [ "${#pair_fields[@]}" -ge 4 ] || continue
    base_tree="${pair_fields[1]}"
    round_tree="${pair_fields[2]}"
    if ! gaia_loop_is_oid "$base_tree" || ! gaia_loop_is_oid "$round_tree"; then continue; fi
    # A path is data, never a pathspec pattern. Fixed prefixes and unquoted
    # names keep every header in the `a/<path> b/<path>` form the awk reads
    # whatever the user's diff configuration.
    diff_text="$(GIT_LITERAL_PATHSPECS=1 _gaia_loop_git -c core.quotePath=false -C "$main" diff -U0 --no-color --no-ext-diff --no-renames \
      --src-prefix=a/ --dst-prefix=b/ "$base_tree" "$round_tree" -- "${pair_fields[@]:3}" 2>/dev/null)" || continue
    stream="${stream}P"$'\t'"$base_tree..$round_tree"$'\n'"$diff_text"$'\n'
  done <<<"$pairs"
  batched="$(printf '%s' "$stream" | awk "$_GAIA_VETO_BATCHED_SPANS_AWK")" || return 0
  case "$batched" in
    F$'\t'* | *$'\n'F$'\t'*)
      while IFS= read -r pair_line; do
        case "$pair_line" in F$'\t'*) fallback_pairs="$fallback_pairs${pair_line#F$'\t'}"$'\n' ;; esac
      done <<<"$batched"
      stream=""
      while IFS=$'\t' read -r row_kind base_tree round_tree line path; do
        [ "$row_kind" = R ] || continue
        case $'\n'"$fallback_pairs" in *$'\n'"$base_tree..$round_tree"$'\n'*) ;; *) continue ;; esac
        stream="${stream}R"$'\t'"$base_tree"$'\t'"$round_tree"$'\t'"$line"$'\t'"$path"$'\n'
        case $'\n'"$fallback_seen" in *$'\n'"$base_tree..$round_tree"$'\t'"$path"$'\n'*) continue ;; esac
        fallback_seen="$fallback_seen$base_tree..$round_tree"$'\t'"$path"$'\n'
        diff_text="$(GIT_LITERAL_PATHSPECS=1 _gaia_loop_git -C "$main" diff -U0 --no-color --no-ext-diff --no-renames "$base_tree" "$round_tree" -- "$path" 2>/dev/null)" || continue
        stream="${stream}S"$'\t'"$base_tree..$round_tree"$'\t'"$path"$'\n'"$diff_text"$'\n'
      done <<<"$rows"
      batched="$batched"$'\n'"$(printf '%s' "$stream" | awk "$_GAIA_VETO_BATCHED_SPANS_AWK")" || return 0
      ;;
  esac
  printf '%s\n' "$batched" | jq -R -n -c '
    reduce (inputs | select(length > 0 and (startswith("F\t") | not)) | split("\t")) as [$pair, $path, $line, $spans] ({};
      ($spans | split(" ") | map(tonumber)) as $bounds
      | .[$pair][$path + "\n" + $line] = [range(0; $bounds | length; 2) as $index | $bounds[$index:$index + 2]])' 2>/dev/null || return 0
}
