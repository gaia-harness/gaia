# shellcheck shell=bash
#
# What setup means for the nudges. Sourced by nudges.sh from its own directory;
# defines one function and runs nothing at source time.

# gaia_nudges_read_setup <gaia-directory> <state-root>
# Sets setup_complete, `true` only when setup finished and none runs now, and
# setup_pending_count, the setup choices still open, in the caller's scope.
# shellcheck disable=SC2034 # the caller reads setup_complete
gaia_nudges_read_setup() {
  local gaia_directory="$1" state_root="$2"
  local setup_read setup_completed_at setup_project_arguments
  local SETUP_STATE_FILE SETUP_FEATURES_FILE SETUP_PROJECT_FILE GAIA_SETUP_OWED_JQ
  setup_complete="false"
  setup_pending_count=0

  # Per-clone setup gate: when .gaia/local/setup-state.json is missing or its
  # completed_at is null, there are no nudges, /gaia-init's run included:
  # the nudges name commands that need what setup installs.
  # .claude/hooks/setup-question-inject.sh asks for the missing setup on the
  # session's first prompt.
  #
  # A re-run of /setup-gaia on a completed clone empties the list too: the
  # pending-choices nudge would tell the user to run the command already
  # running. /gaia-init and /setup-gaia touch .gaia/local/setup-running while
  # setup runs. The marker expires after 120 minutes: a session that dies
  # mid-setup never removes it, and a stale one must let the nudges come back.
  # `find -mmin` is the freshness test because it behaves the same on BSD and
  # GNU, where `stat` flags differ. It is not .gaia/local/setup-in-progress,
  # which also stands down the main-branch commit guard and so has to stay
  # short-lived. The -f test first keeps the common no-marker render free of a
  # fork.
  if [ -f "$state_root/.gaia/local/setup-running" ] \
    && [ -n "$(find "$state_root/.gaia/local/setup-running" -mmin -120 2>/dev/null)" ]; then
    return 0
  fi

  SETUP_STATE_FILE="$state_root/.gaia/local/setup-state.json"
  SETUP_FEATURES_FILE="$state_root/.gaia/setup-features.json"
  setup_completed_at=""
  if [ -f "$SETUP_STATE_FILE" ]; then
    if command -v jq >/dev/null 2>&1; then
      # The pending setup choices ride the completion read, so a render spawns
      # one jq whether or not the list exists: the undecided machine-scope ids
      # plus the project-scope ids this machine can act on (setup-owed.sh,
      # shared with /setup-gaia's closing message). The list and the project
      # config go in as raw strings and are parsed under try, so a malformed
      # file yields a zero count and never fails the completion read it shares
      # a process with. Count first, then completed_at: the count never holds
      # a comma.
      if [ -f "$SETUP_FEATURES_FILE" ]; then
        # shellcheck disable=SC2016 # jq variables, expanded by jq.
        GAIA_SETUP_OWED_JQ='def gaia_setup_owed($list_text; $project_text): [];'
        # shellcheck source=/dev/null
        . "$gaia_directory/statusline/setup-owed.sh" 2>/dev/null || true
        SETUP_PROJECT_FILE="$state_root/.gaia/project.json"
        if [ -f "$SETUP_PROJECT_FILE" ]; then
          setup_project_arguments=(--rawfile project "$SETUP_PROJECT_FILE")
        else
          setup_project_arguments=(--arg project "")
        fi
        setup_read=$(jq -r --rawfile list "$SETUP_FEATURES_FILE" "${setup_project_arguments[@]}" "$GAIA_SETUP_OWED_JQ"'
          (.decisions | if type == "object" then . else {} end) as $decisions
          | [ ((try ([$list | fromjson | .features | arrays | .[] | objects
                      | select((.scope == "machine") and ((.id | type) == "string")
                               and (($decisions[.id] // "") | IN("applied", "declined", "not-applicable") | not))]
                     | length) catch 0)
               + (try (gaia_setup_owed($list; $project) | length) catch 0)
               | tostring),
              (.completed_at // "null") ]
          | join(",")' "$SETUP_STATE_FILE" 2>/dev/null)
        setup_pending_count="${setup_read%%,*}"
        setup_completed_at="${setup_read#*,}"
      else
        setup_completed_at=$(jq -r '.completed_at // "null"' "$SETUP_STATE_FILE" 2>/dev/null)
      fi
      case "$setup_pending_count" in
        ''|*[!0-9]*) setup_pending_count=0 ;;
      esac
    fi
    # Empty means no jq, or a state file jq could not read. A damaged file
    # that holds a `completed_at` still counts as complete, as
    # setup-question-inject.sh reads it.
    if [ -n "$setup_completed_at" ]; then
      [ "$setup_completed_at" = "null" ] || setup_complete="true"
    elif grep -q '"completed_at"[[:space:]]*:[[:space:]]*"[^"]' "$SETUP_STATE_FILE" 2>/dev/null; then
      setup_complete="true"
    fi
  fi
  # gaia:maintainer-only:start
  # GAIA's own source repo never runs /setup-gaia: its setup state, when it
  # has one, records no choices, and a fresh clone has none at all. Treat setup
  # as complete with nothing pending. `.gaia/cli/src`, the CLI's TypeScript
  # source, is release-excluded, so no adopter machine has it. The release
  # tarball strips this block.
  if [ -d "$state_root/.gaia/cli/src" ]; then
    setup_complete="true"
    setup_pending_count=0
  fi
  # gaia:maintainer-only:end
}
