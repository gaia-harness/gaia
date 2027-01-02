# shellcheck shell=bash
#
# Right side of the GAIA statusline: the GAIA nudges that nudges.sh lists, fitted
# to the statusline row (COLUMNS less Claude Code's built-in spacing, see
# gaia_statusline_measure_left). A developer's own global statusLine.command can
# replace the left side, never this one. Sourced by gaia-statusline.sh as
# "$GAIA_DIRECTORY/statusline/gaia-statusline-right.sh"; defines its functions
# and runs nothing at source time.
#
# Each nudge has its own Large, Medium and Small form, then an icon, then a
# `+N` for however many still do not fit; the lowest-priority nudge still at
# its current size shrinks first, so a higher-priority nudge is never at a
# later size step than a lower-priority one without a floor (a nudge with no Medium form, such
# as /gaia-cleanse, shows its Small text at that step).

# Sets columns and left_visible in the caller's scope from the caller's
# `left`; called only once a nudge is present, so a render with no right side
# pays no pipeline for it. `awk`'s END block reports the LAST line's
# length (the row the right side actually joins) rather than one number per
# line, and `column_count+0` forces a plain digit even on empty input.
#
# `LC_ALL=C` makes every awk (BWK, gawk, mawk) count bytes rather than
# characters, even under a UTF-8 locale where BSD awk otherwise miscounts a
# multi-byte glyph as more than one column and gawk raises an invalid-range
# error on the byte-range gsub below. Deleting every UTF-8 continuation byte
# (`\200`-`\277`) first leaves exactly one byte per character; a 4-byte lead
# byte (`\360`-`\364`, emoji and other astral-plane glyphs) is counted a
# second time (`wide_glyph_count`) to match its 2-column render. Known limit: a 3-byte
# glyph (CJK) still counts one column but renders two.
#
# `columns` is the statusline row's usable width, not COLUMNS. Claude Code sets
# COLUMNS to the full terminal width, but draws the statusline inside built-in
# spacing of 2 columns on each side, and cuts a longer line to fit with a
# trailing `…`. Measured with a ruler exactly COLUMNS wide at COLUMNS 189, 153
# and 100: each time the last column before the `…` was COLUMNS - 5, so the row
# holds COLUMNS - 4. Known limit: a user-set `statusLine.padding` narrows the
# row further and is not read here.
STATUSLINE_BUILT_IN_SPACING=4
gaia_statusline_measure_left() {
  columns=$(( ${COLUMNS:-120} - STATUSLINE_BUILT_IN_SPACING ))
  left_visible=$(printf '%b' "$left" | sed 's/\x1b\[[0-9;]*m//g' | LC_ALL=C awk '{wide_glyph_count = gsub(/[\360-\364]/, "&"); gsub(/[\200-\277]/, ""); column_count = length + wide_glyph_count} END {print column_count+0}')
  case "$left_visible" in
    ''|*[!0-9]*) left_visible=0 ;;
  esac
}

# gaia_statusline_right <gaia-directory> <state-root> <is-worktree> <left>
# Sets _GAIA_STATUSLINE_RIGHT to the rendered string (ANSI escapes included)
# and _GAIA_STATUSLINE_RIGHT_PADDING to the spaces that right-align it after
# <left>; returns 1 and leaves both empty when there is nothing to show, or when
# this machine shows its nudges as buttons above the prompt.
gaia_statusline_right() {
  local gaia_directory="${1:-}" state_root="${2:-}" is_worktree="${3:-}" left="${4:-}"
  local right="" right_width=0 columns=0 left_visible=0 padding
  local dense_color dense_small dense_large dense_mid dense_icon dense_floor dense_iconcount nudge_count
  local available_width nudge_size i hidden_count shrink_step shrink_target shrink_size
  _GAIA_STATUSLINE_RIGHT=""
  _GAIA_STATUSLINE_RIGHT_PADDING=""

  # shellcheck source=/dev/null
  . "$gaia_directory/statusline/nudges.sh" 2>/dev/null || return 1
  [ "$(gaia_nudges_place "$state_root")" != "buttons" ] || return 1
  gaia_nudges_read "$gaia_directory" "$state_root" "$is_worktree"
  nudge_count="${#dense_small[@]}"

  if [ "$nudge_count" -gt 0 ]; then
    gaia_statusline_measure_left
    # available_width reserves the 2-column minimum gap Compose keeps between the
    # two sides.
    available_width=$((columns - left_visible - 2))

    # Per-nudge size: 0 Large, 1 Medium, 2 Small, 3 icon, 4 hidden (folded
    # into the trailing `+N`). All start Large.
    nudge_size=()
    for ((i = 0; i < nudge_count; i++)); do
      nudge_size[i]=0
    done

    # Sets right_width, hidden_count, and right (composed inline, since
    # only the last call before the shrink loop below breaks is ever
    # printed) from the current $nudge_size values. Visible segments are
    # divided by ` │ `, and the trailing `+N` sits 1 column from its
    # neighbor. Every form leads with the nudge's emoji, so the icon form
    # is the one the text forms already taught; whatever follows sits 1
    # column from it, since flush the glyphs crowd together at statusline
    # font sizes. The emoji's width is hardcoded at 2 and only the ASCII
    # body after it is measured: `${#...}` counts an emoji as one
    # character in a UTF-8 locale, as several bytes in the C locale, and
    # counts a trailing U+FE0F presentation selector (⚙️) as another.
    measure() {
      right_width=0
      hidden_count=0
      right=""
      local i text_length text body icon_form last=-1
      for ((i = 0; i < nudge_count; i++)); do
        if [ "${nudge_size[$i]}" -eq 4 ]; then
          hidden_count=$((hidden_count + 1))
          continue
        fi
        case "${nudge_size[$i]}" in
          0) body="${dense_large[$i]}"; icon_form=0 ;;
          1)
            if [ -n "${dense_mid[$i]}" ]; then
              body="${dense_small[$i]} (${dense_mid[$i]})"
            else
              body="${dense_small[$i]}"
            fi
            icon_form=0
            ;;
          2) body="${dense_small[$i]}"; icon_form=0 ;;
          3) body="${dense_iconcount[$i]}"; icon_form=1 ;;
        esac
        if [ -n "$body" ]; then
          text="${dense_icon[$i]} ${body}"
          text_length=$((3 + ${#body}))
        else
          text="${dense_icon[$i]}"
          text_length=2
        fi
        if [ "$last" -ge 0 ]; then
          right_width=$((right_width + 3))
          right="${right} │ "
        fi
        right_width=$((right_width + text_length))
        if [ "$icon_form" -eq 1 ]; then
          right="${right}${text}"
        else
          right="${right}"$'\033['"${dense_color[$i]}"'m'"${text}"$'\033[00m'
        fi
        last=$i
      done
      if [ "$hidden_count" -gt 0 ]; then
        if [ "$last" -ge 0 ]; then
          right_width=$((right_width + 1))
          right="${right} "
        fi
        right_width=$((right_width + 1 + ${#hidden_count}))
        right="${right}+${hidden_count}"
      fi
    }

    # Shrink the lowest-priority nudge still at the current size, one step
    # at a time: every nudge to Medium bottom-up, then Medium to Small
    # bottom-up, then Small to icon bottom-up, then icon to hidden
    # bottom-up. A nudge with a floor skips any step past it but the step
    # still counts, so the others keep shrinking. shrink_step caps at
    # 4 * nudge_count (every nudge through every step), the point at which
    # every nudge that can be is hidden and the rest render with `+N`, even
    # past available_width, rather than emitting nothing. The measure() call
    # right before the break leaves `right` and `right_width` set to what
    # gets printed.
    shrink_step=0
    while :; do
      measure
      if [ "$right_width" -le "$available_width" ] || [ "$shrink_step" -ge $((4 * nudge_count)) ]; then
        break
      fi
      shrink_target=$((nudge_count - 1 - shrink_step % nudge_count))
      shrink_size=$((shrink_step / nudge_count + 1))
      if [ -z "${dense_floor[$shrink_target]}" ] || [ "$shrink_size" -le "${dense_floor[$shrink_target]}" ]; then
        nudge_size[shrink_target]=$shrink_size
      fi
      shrink_step=$((shrink_step + 1))
    done
  fi

  [ -n "$right" ] || return 1
  padding=$((columns - left_visible - right_width))
  [ "$padding" -lt 2 ] && padding=2
  _GAIA_STATUSLINE_RIGHT="$right"
  _GAIA_STATUSLINE_RIGHT_PADDING="$padding"
}
