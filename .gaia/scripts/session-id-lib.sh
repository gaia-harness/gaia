# shellcheck shell=bash
#
# The shape check a session id passes before a per-session reading (context,
# effort, rate limits) joins it to a path. Sourcing defines one function and
# runs no external command, so it is safe in the statusline's hot path, under
# `set -u`, and with PATH empty. Bash 3.2 compatible.

# gaia_is_session_id <s>: rc 0 for a UUID-shaped id. Builtins only.
gaia_is_session_id() {
  local regex='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  [[ ${1:-} =~ $regex ]]
}
