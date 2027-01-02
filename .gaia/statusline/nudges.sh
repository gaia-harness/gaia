# shellcheck shell=bash
#
# Builds the list of due GAIA nudges: their order, texts, command and color.
# check-updates.sh decides when the cleanse nudge is due and composes the
# cleanse and codify reasons. Two readers: gaia-statusline-right.sh fits the
# list to the statusline row, and nudges-json.sh prints it for the GAIA mod,
# which draws it as buttons. Defines functions and runs nothing at source time.
#
# In linked worktrees the list is empty: it is a task queue for the main
# checkout, and a linked worktree cannot act on any of it. Every nudge reads
# SHARED state -- the update-check cache, the debt count and the setup marker
# are all scope "shared" in `.gaia/state-registry.json`, one physical copy
# under the main checkout's `.gaia/local`. A flow that genuinely must run on the
# main checkout refuses out loud when it is invoked, which is where the harder
# guarantee belongs.

# gaia_nudges_place <state-root>: prints where a terminal session shows the
# nudges, `statusline` or `buttons`, from `statusline.right` in this machine's
# .gaia/local/settings.json. Anything but a valid `buttons` is `statusline`, as
# with no file at all. The content check keeps the common render free of a jq.
gaia_nudges_place() {
  local settings_file="$1/.gaia/local/settings.json" settings="" place=""
  [ -r "$settings_file" ] && settings=$(<"$settings_file")
  case "$settings" in
    *'"buttons"'*)
      place=$(jq -r 'if type == "object" and .version == 1 and (.statusline | type) == "object" and .statusline.right == "buttons" then "buttons" else empty end' <<<"$settings" 2>/dev/null)
      ;;
  esac
  printf '%s\n' "${place:-statusline}"
}

# gaia_nudges_read <gaia-directory> <state-root> <is-worktree>
# Sets the dense_* arrays, one entry per due nudge with the most urgent first;
# all are empty when nothing is due. `dense_small` holds the bare command, and
# starts with `/` exactly when the nudge has a command to run.
gaia_nudges_read() {
  local gaia_directory="${1:-}" state_root="${2:-}" is_worktree="${3:-}"
  local cache_file="$state_root/.gaia/local/cache/shared/update-check.json"
  local debt_cache="$state_root/.gaia/local/debt/count.json"
  local setup_complete setup_pending_count
  local nudge_color nudge_small nudge_large nudge_mid nudge_icon nudge_floor setup_noun full
  local local_version cache_fields outdated_count security_count update_state update_version update_login
  local codify_count has_codify_reason codify_reason cleanse_nudge cleanse_reason
  local codify_unclassified residue_count wiki_drift_count codify_mid deps_outdated deps_security
  local fallback_reason codify_noun
  local fitness_grade fitness_blend_count fitness_commit_count fitness_commit_threshold fitness_large fitness_mid
  local RESIDUE_NUDGE_THRESHOLD residue_suffix WIKI_NUDGE_THRESHOLD debt_count debt_noun slot
  dense_color=()
  dense_small=()
  dense_large=()
  dense_mid=()
  dense_icon=()
  dense_floor=()
  dense_iconcount=()

  # shellcheck source=/dev/null
  . "$gaia_directory/statusline/nudges-setup.sh" 2>/dev/null || return 0
  gaia_nudges_read_setup "$gaia_directory" "$state_root"
  [ "$setup_complete" = "true" ] || return 0
  [ "$is_worktree" != "true" ] || return 0

  # Nudge slots, indexed by render priority rather than by where each one
  # is armed below: setup-gaia 0, update-gaia 1, update-deps 3, gaia-cleanse 4,
  # gaia-fitness 5, gaia-codify 6, gaia-debt 7, gaia-residue 8, gaia-wiki 9;
  # slot 2 is free. The update-check-derived nudges stay gated on $cache_file;
  # the setup nudge and the debt nudge are gated independently (on the setup
  # read above and on $debt_cache) so they still render when update-check.json
  # is absent, which is why debt (7) is armed after residue (8) in source
  # order but renders before it.
  #
  # Each slot carries its Large text, its bare Small command, and `mid`,
  # the Medium form's parenthetical content; an empty mid means the nudge
  # has no Medium size (its Large shrinks straight to Small).
  # gaia-statusline-right.sh sizes each nudge independently (Large, then
  # Medium, then Small, then icon, then folded into the trailing `+N`), and
  # shows an icon's mid as its count only when mid is all digits.
  #
  # A slot may also carry a floor (empty means none; 1 means Medium): the
  # smallest size the shrink loop will take that nudge down to. Its mid text
  # is what names who the nudge is about, so it never shrinks past the form
  # that still shows it; the loop keeps shrinking and hiding every other
  # nudge, and when the line still does not fit it renders past the
  # available width with the `+N`.
  #
  # Each slot's SGR color follows the color table
  # in wiki/concepts/Claude Skills.md (Statusline update indicators): a new
  # nudge takes its color by that page's rule, not by eye.
  nudge_color=()
  nudge_small=()
  nudge_large=()
  nudge_mid=()
  nudge_icon=()
  nudge_floor=()
  nudge_set() {
    nudge_color[$1]="$2"
    nudge_small[$1]="$3"
    nudge_large[$1]="$4"
    nudge_mid[$1]="$5"
    nudge_icon[$1]="$6"
    nudge_floor[$1]="${7:-}"
  }
  # Post-completion setup nudge: machine-scope setup choices the shipped list
  # holds and this machine has not decided, plus the owed project-scope ones
  # this machine can act on (setup-owed.sh). Highest priority because it is
  # the only nudge that tells a teammate who pulled a release about a choice
  # only they can make.
  if [ "$setup_pending_count" -gt 0 ] 2>/dev/null; then
    setup_noun="choices"
    [ "$setup_pending_count" -eq 1 ] && setup_noun="choice"
    printf -v full '/setup-gaia (%d %s pending)' "$setup_pending_count" "$setup_noun"
    nudge_set 0 '01;95' '/setup-gaia' "$full" "$setup_pending_count" '⚙️'
  fi
  if [ -f "$cache_file" ] && command -v jq >/dev/null 2>&1; then
    # One jq call reads every cache field this block uses, joined by a control
    # character no value contains; each value has control bytes stripped
    # (escape sequences, newlines, the delimiter itself) before it reaches a
    # terminal, since codify-tally's finding_class segments and the review
    # snapshot behind the cached reasons originate in PR text any author
    # controls. securityCount is never defaulted to 0: null (no advisory
    # source answered) must stay distinguishable from a real zero, so an
    # unreadable value yields an empty field. A cache written before
    # codifyNudgeReason existed has no key, which the has_codify_reason flag
    # carries. Silent on jq failure: every field then reads empty.
    #
    # The update nudge's state resolves in this same call: one ordered chain
    # of conditions yields the state, version and login fields, first match
    # wins (the checkout is behind origin, then a teammate's live update
    # claim, then the reader's own, then a plain available update). A claim whose tag or login falls outside the
    # sets the claim writer validates against is ignored rather than
    # stripped, and \A..\z anchor the whole value because ^ and $ match at
    # line breaks in jq. A cache without the claim fields resolves to the
    # plain update state.
    #
    # The pull state sits above all of them: origin's default branch carries a
    # higher version than the checkout's own version file, which is read live
    # with a shell builtin and passed in. Only the numeric core orders two
    # versions, and a local value or origin value that is not a version never
    # yields pull.
    local_version=""
    [ -r "$state_root/.gaia/VERSION" ] && { read -r local_version <"$state_root/.gaia/VERSION" || true; }
    local_version="${local_version%"${local_version##*[![:space:]]}"}"
    cache_fields=$(jq -r --arg local "$local_version" '
      def clean: tostring | gsub("[\u0000-\u001f\u007f]"; "");
      def version_core: if type == "string" then (capture("\\A(?<a>[0-9]+)\\.(?<b>[0-9]+)\\.(?<c>[0-9]+)(-[0-9A-Za-z.-]+)?\\z") | [(.a | tonumber), (.b | tonumber), (.c | tonumber)]) else null end;
      def valid_login: type == "string" and length <= 39 and test("\\A[A-Za-z0-9](-?[A-Za-z0-9])*\\z");
      def valid_tag: type == "string" and test("\\Av[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?\\z");
      (($local | version_core) // null) as $local_core
      | ((.gaiaOriginVersion | version_core) // null) as $origin_core
      | (if (.ghLogin | valid_login) then .ghLogin else "" end) as $me
      | ((if (.gaiaUpdateClaims | type) == "array" then .gaiaUpdateClaims else [] end)
          | map(select(type == "object" and (.number | type) == "number"
                       and (.tag | valid_tag) and (.authorLogin | valid_login)))
          | sort_by(.number)) as $claims
      | ([$claims[] | select(.authorLogin != $me)][0]) as $teammate
      | ([$claims[] | select(.authorLogin == $me)][0]) as $own
      | (if $local_core != null and $origin_core != null and $origin_core > $local_core then ["pull", .gaiaOriginVersion, ""]
         elif $me != "" and $teammate != null then ["progress", ($teammate.tag | .[1:]), $teammate.authorLogin]
         elif $me != "" and $own != null then ["resume", ($own.tag | .[1:]), ""]
         elif ((.gaiaHasUpdate // false | tostring) == "true") and ((.gaiaLatest // "" | clean) != "")
           then ["update", (.gaiaLatest | clean), ""]
         else ["", "", ""] end) as $state
      | [ (.outdatedCount // 0 | clean),
        (.securityCount | if type == "number" then (floor | tostring) else "" end),
        $state[0], $state[1], $state[2],
        ((.codifyCandidateCount // 0) | if type == "number" then (floor | tostring) else "0" end),
        (if has("codifyNudgeReason") then "1" else "0" end),
        ((.codifyNudgeReason // "") | clean),
        (.cleanseNudge // false | clean),
        (.cleanseNudgeReason // "" | clean),
        (.codifyUnclassifiedCount // 0 | clean),
        (.residueCandidateCount // 0 | clean),
        (.wikiDriftCount // 0 | clean),
        (.fitnessGrade // "" | clean),
        (.fitnessBlendCount | if type == "number" then (floor | tostring) else "" end | clean),
        (.fitnessCommitCount | if type == "number" then (floor | tostring) else "" end | clean),
        (.fitnessCommitThreshold | if type == "number" then (floor | tostring) else "" end | clean) ]
      | join("\u001f")' "$cache_file" 2>/dev/null) || cache_fields=""
    IFS=$'\037' read -r outdated_count security_count update_state update_version update_login \
      codify_count has_codify_reason codify_reason cleanse_nudge cleanse_reason \
      codify_unclassified residue_count wiki_drift_count \
      fitness_grade fitness_blend_count fitness_commit_count fitness_commit_threshold <<<"$cache_fields"
    case "$security_count" in
      ''|*[!0-9]*) security_count="" ;;
    esac
    case "$codify_count" in
      ''|*[!0-9]*) codify_count=0 ;;
    esac
    # The Medium/icon form for /gaia-codify; empty when there is no
    # candidate count, so the segment goes straight to Small.
    codify_mid=""
    [ "$codify_count" -gt 0 ] 2>/dev/null && codify_mid="$codify_count"

    case "$update_state" in
      pull)
        nudge_set 1 '01;36' '/update-gaia' "/update-gaia (pull $update_version)" "pull $update_version" '🚀'
        ;;
      progress)
        # A teammate holds the update, so there is nothing for this person to
        # run: no command, and the floor keeps the version and who is on it
        # visible at every width.
        nudge_set 1 '01;93' "GAIA $update_version" "GAIA $update_version in progress (@$update_login)" "@$update_login" '⌛️' 1
        ;;
      resume)
        nudge_set 1 '01;36' '/update-gaia' "/update-gaia (resume $update_version)" "resume $update_version" '🚀'
        ;;
      update)
        # No Medium: the Large reason is already just the version.
        nudge_set 1 '01;36' '/update-gaia' "/update-gaia ($update_version)" '' '🚀'
        ;;
    esac
    deps_outdated=0
    deps_security=0
    [ -n "$outdated_count" ] && [ "$outdated_count" -gt 0 ] 2>/dev/null && deps_outdated="$outdated_count"
    [ -n "$security_count" ] && [ "$security_count" -gt 0 ] 2>/dev/null && deps_security="$security_count"
    if [ "$deps_outdated" -gt 0 ] || [ "$deps_security" -gt 0 ]; then
      if [ "$deps_outdated" -gt 0 ] && [ "$deps_security" -gt 0 ]; then
        printf -v full '/update-deps (%d outdated, %d security)' "$deps_outdated" "$deps_security"
      elif [ "$deps_outdated" -gt 0 ]; then
        printf -v full '/update-deps (%d outdated)' "$deps_outdated"
      else
        printf -v full '/update-deps (%d security)' "$deps_security"
      fi
      nudge_set 3 '01;33' '/update-deps' "$full" "$((deps_outdated + deps_security))" '📦'
    fi
    # Both signals are discharged by the same bare `/gaia-codify` run, and no
    # argument selects between them, so they stack into one segment's reason
    # parameter rather than into a second segment naming the same command.
    # Same shape as the /gaia-cleanse segment below, which folds its reason in
    # the same way. This reads the refresher's own cached composition only:
    # it never reads the review snapshot itself. A cache written before
    # codifyNudgeReason existed has no key to read, so it falls back to
    # composing today's count text the same way the refresher's own
    # upgrade-window seed does.
    if [ "$has_codify_reason" = "1" ]; then
      if [ -n "$codify_reason" ]; then
        printf -v full '/gaia-codify (%s)' "$codify_reason"
        nudge_set 6 '01;35' '/gaia-codify' "$full" "$codify_mid" '🔨'
      fi
    else
      fallback_reason=""
      if [ "$codify_count" -gt 0 ] 2>/dev/null; then
        codify_noun="recurring patterns"
        [ "$codify_count" -eq 1 ] && codify_noun="recurring pattern"
        fallback_reason=$(printf '%d %s' "$codify_count" "$codify_noun")
      fi
      if [ -n "$codify_unclassified" ] && [ "$codify_unclassified" -gt 0 ] 2>/dev/null; then
        [ -n "$fallback_reason" ] && fallback_reason="${fallback_reason}, "
        fallback_reason=$(printf '%s%d unclassified' "$fallback_reason" "$codify_unclassified")
      fi
      if [ -n "$fallback_reason" ]; then
        printf -v full '/gaia-codify (%s)' "$fallback_reason"
        nudge_set 6 '01;35' '/gaia-codify' "$full" "$codify_mid" '🔨'
      fi
    fi
    if [ "$cleanse_nudge" = "true" ]; then
      if [ -n "$cleanse_reason" ]; then
        printf -v full '/gaia-cleanse (%s)' "$cleanse_reason"
        nudge_set 4 '01;32' '/gaia-cleanse' "$full" '' '🔎'
      else
        nudge_set 4 '01;32' '/gaia-cleanse' '/gaia-cleanse' '' '🔎'
      fi
    fi
    # Fitness nudge: arms on the first true of a cached grade of B+ or below
    # (info findings alone never go below A-), a positive
    # blended-file count, or a harness-commit count at or past the cached
    # threshold (15 when the cache holds none usable). Reads only the
    # fields the refresher cached.
    fitness_large=""
    fitness_mid=""
    case "$fitness_grade" in
      # subset of .gaia/cli/src/fitness/types.ts#Grade
      'B+'|B|B-|'C+'|C|C-|'D+'|D|D-|F)
        fitness_large="/gaia-fitness (grade $fitness_grade)"
        fitness_mid="$fitness_grade"
        ;;
    esac
    case "$fitness_blend_count" in
      ''|*[!0-9]*) fitness_blend_count=0 ;;
    esac
    case "$fitness_commit_count" in
      ''|*[!0-9]*) fitness_commit_count=0 ;;
    esac
    case "$fitness_commit_threshold" in
      ''|*[!0-9]*) fitness_commit_threshold=15 ;;
    esac
    [ "$((10#$fitness_commit_threshold))" -ge 1 ] || fitness_commit_threshold=15
    if [ -z "$fitness_large" ] && [ "$((10#$fitness_blend_count))" -gt 0 ]; then
      if [ "$((10#$fitness_blend_count))" -eq 1 ]; then
        fitness_large="/gaia-fitness (1 blended file)"
      else
        fitness_large="/gaia-fitness ($((10#$fitness_blend_count)) blended files)"
      fi
      fitness_mid="$((10#$fitness_blend_count))"
    fi
    if [ -z "$fitness_large" ] && [ "$((10#$fitness_commit_count))" -gt 0 ] \
      && [ "$((10#$fitness_commit_count))" -ge "$((10#$fitness_commit_threshold))" ]; then
      if [ "$((10#$fitness_commit_count))" -eq 1 ]; then
        fitness_large="/gaia-fitness (1 harness commit)"
      else
        fitness_large="/gaia-fitness ($((10#$fitness_commit_count)) harness commits)"
      fi
      fitness_mid="$((10#$fitness_commit_count))"
    fi
    if [ -n "$fitness_large" ]; then
      nudge_set 5 '01;94' '/gaia-fitness' "$fitness_large" "$fitness_mid" '💪'
    fi
    # Residue nudge: renders once at least RESIDUE_NUDGE_THRESHOLD keyed
    # candidates are due (a deferred one at merge, any other at 30 days;
    # the age dial lives in the tally,
    # computed pre-cap over the full post-suppression population) and
    # clears once the count falls back below it. Both dials are calibrated
    # against a corpus younger than one quarter and are re-measured after
    # two.
    RESIDUE_NUDGE_THRESHOLD=5
    case "$residue_count" in
      ''|*[!0-9]*) residue_count=0 ;;
    esac
    if [ "$residue_count" -ge "$RESIDUE_NUDGE_THRESHOLD" ] 2>/dev/null; then
      residue_suffix="s"
      [ "$residue_count" -eq 1 ] && residue_suffix=""
      printf -v full '/gaia-residue (%d residual%s)' "$residue_count" "$residue_suffix"
      nudge_set 8 '01' '/gaia-residue' "$full" "$residue_count" '🧹'
    fi
    # Wiki nudge: renders once the wiki trails HEAD by at least
    # WIKI_NUDGE_THRESHOLD non-bookkeeping commits. A maintainer constant,
    # deliberately not adopter-configurable. Reads only the count the
    # refresher cached; no repository query runs on this render path.
    WIKI_NUDGE_THRESHOLD=20
    case "$wiki_drift_count" in
      ''|*[!0-9]*) wiki_drift_count=0 ;;
    esac
    if [ "$wiki_drift_count" -ge "$WIKI_NUDGE_THRESHOLD" ] 2>/dev/null; then
      nudge_set 9 '01;96' '/gaia-wiki' "/gaia-wiki ($wiki_drift_count commits)" "$wiki_drift_count" '🧠'
    fi
  fi
  # Debt-backlog nudge, read from the pinned debt cache. Independent of
  # update-check.json so it renders whenever an open tech-debt count exists.
  if [ -f "$debt_cache" ] && command -v jq >/dev/null 2>&1; then
    debt_count=$(jq -r '.openCount // 0' "$debt_cache" 2>/dev/null)
    if [ -n "$debt_count" ] && [ "$debt_count" -gt 0 ] 2>/dev/null; then
      debt_noun="issues"
      [ "$debt_count" -eq 1 ] && debt_noun="issue"
      printf -v full '/gaia-debt (%d %s)' "$debt_count" "$debt_noun"
      nudge_set 7 '01;91' '/gaia-debt' "$full" "$debt_count" '🐛'
    fi
  fi

  # Compact the sparse priority slots into dense, priority-ordered arrays;
  # a gap between slots is a nudge that did not arm this render. `${!arr[@]}`
  # walks an indexed array's set keys in ascending order, which is what
  # makes the slot numbers double as the render order. dense_iconcount is
  # derived in the same pass: a nudge's mid is shown on its icon only when
  # it is all digits.
  for slot in "${!nudge_small[@]}"; do
    dense_color+=("${nudge_color[$slot]}")
    dense_small+=("${nudge_small[$slot]}")
    dense_large+=("${nudge_large[$slot]}")
    dense_mid+=("${nudge_mid[$slot]}")
    dense_icon+=("${nudge_icon[$slot]}")
    dense_floor+=("${nudge_floor[$slot]:-}")
    case "${nudge_mid[$slot]}" in
      ''|*[!0-9]*) dense_iconcount+=("") ;;
      *) dense_iconcount+=("${nudge_mid[$slot]}") ;;
    esac
  done
}
