#!/usr/bin/env bash
# shellcheck shell=bash
# shellcheck disable=SC2034 # the GAIA_PAYLOAD_AGENT_* globals are this library's output, read by the sourcing hook
#
# payload-agent.sh: reads which agent made a hook call. Sourced,
# never executed; does no work at source time beyond the text below. Bash 3.2
# compatible.
#
#   gaia_payload_agent_read <raw-payload>       bash only (no jq, no subprocess),
#                                               so a hook every tool call pays
#                                               can afford it
#   gaia_payload_from_subagent <raw-payload>    one jq process, for a hook that
#                                               is refusing the call or has seen
#                                               "park" in the command
#
# The harness puts `agent_id` and `agent_type` at the top level of a sub-agent's
# payload (a fork's included, `agent_type` "fork") and neither on the main
# thread's (wiki/concepts/Claude Hooks.md).
#
# gaia_payload_agent_read always returns 0 and sets:
#
#   GAIA_PAYLOAD_AGENT_PRESENT  1 when an `agent_id` key is present, else 0
#   GAIA_PAYLOAD_AGENT_ID       its string value when that has the id shape
#                               (^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$), else ""
#   GAIA_PAYLOAD_AGENT_TYPE     the `agent_type` string value, else ""
#
# So a present key with a value of the wrong type or shape reads as a sub-agent
# with no usable id. A caller that denies on PRESENT fails closed on it; a
# caller that builds a path from the id stands down on "".
#
# Lookalike safety: a key counts only when no backslash precedes its opening
# quote, so `"agent_id"` written inside a string value (a Bash command, which
# JSON escapes as `\"agent_id\"`) never matches. A key nested inside an object
# of tool_input is unescaped and would match, so a caller whose tool input can
# carry object keys confirms with a real parse before acting on these values.
#
# gaia_payload_from_subagent returns 0 only when the payload's top-level
# `agent_id` is a non-empty string. Anything else, a payload jq cannot read
# included, returns non-zero and reads as the main thread, the one that can still
# park a run. So use it to choose who may park and what a refusal says, never to
# decide whether a call that is unsafe for a sub-agent runs. A `claude -p` child
# is a main thread of its own and carries no `agent_id`.
#
# GAIA_SUBAGENT_REPORT is what a refusal in an unattended run tells a sub-agent
# in place of the park command: a park ends the whole run, which is the main
# session's to decide.

[ -n "${GAIA_PAYLOAD_AGENT_SH:-}" ] && return 0
GAIA_PAYLOAD_AGENT_SH=1

GAIA_SUBAGENT_REPORT='You are a sub-agent, so do not park this run, and do not retry this by another tool, command or path. Stop now, and make your final message a report to the agent that started you: what you were doing, what this refusal says, and what needs a human.'

gaia_payload_from_subagent() {
  jq -e '.agent_id | type == "string" and length > 0' >/dev/null 2>&1 <<<"$1"
}

gaia_payload_agent_read() {
  local payload="$1"
  local key_pattern='(^|[^\\])"agent_id"[[:space:]]*:'
  local id_pattern='(^|[^\\])"agent_id"[[:space:]]*:[[:space:]]*"([^"]*)"'
  local type_pattern='(^|[^\\])"agent_type"[[:space:]]*:[[:space:]]*"([^"]*)"'
  local id_shape='^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$'
  local candidate_id
  GAIA_PAYLOAD_AGENT_PRESENT=0
  GAIA_PAYLOAD_AGENT_ID=""
  GAIA_PAYLOAD_AGENT_TYPE=""
  [[ $payload =~ $key_pattern ]] || return 0
  GAIA_PAYLOAD_AGENT_PRESENT=1
  if [[ $payload =~ $id_pattern ]]; then
    candidate_id="${BASH_REMATCH[2]}"
    if [[ $candidate_id =~ $id_shape ]]; then GAIA_PAYLOAD_AGENT_ID="$candidate_id"; fi
  fi
  if [[ $payload =~ $type_pattern ]]; then
    GAIA_PAYLOAD_AGENT_TYPE="${BASH_REMATCH[2]}"
  fi
  return 0
}
