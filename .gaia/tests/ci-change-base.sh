#!/usr/bin/env bash
# Decides which two commits a CI job compares to pick what it tests, for the
# maintainer workflows that select from a change (audit-ci-tests.yml,
# cli-tests.yml). The change is what differs between the commit an earlier green
# run of the same check tested and the commit under test, or, without a usable
# one, the whole pull request.
#
# Usage: ci-change-base.sh <github-output-file>
#
# Environment:
#   TESTED_COMMIT       what `.github/audit/resolve-check-base.sh --print
#                       tested` printed; empty when it named no commit
#   MERGE_COMMIT        the commit under test (github.sha), checked out with its
#                       first parent
#   EVENT_NAME          github.event_name; only a pull_request narrows
#
# Appends to the output file:
#   tested=<sha>  the earlier commit, or empty for the whole pull request
#   base=<rev>    the left side of the diff the change selector reads
# and prints the base and the reason.
#
# The earlier commit is a merge commit no branch holds any more, so it is fetched
# by its sha, one commit deep. A fetch or a diff that fails falls back to the
# whole pull request: a commit that cannot be compared never reads as "nothing
# changed". The branch's own history is not needed, because the two trees are
# compared directly. The change therefore holds what the base branch gained since
# too, so the caller drops whatever the whole pull request does not select.
#
# Exit 0 decided, 2 usage error or an output file it cannot write.
set -uo pipefail

output_file="${1:-}"
if [ -z "$output_file" ] || [ -z "${MERGE_COMMIT:-}" ] || [ -z "${EVENT_NAME:-}" ]; then
  printf 'usage: MERGE_COMMIT=<sha> EVENT_NAME=<event> [TESTED_COMMIT=<sha>] ci-change-base.sh <github-output-file>\n' >&2
  exit 2
fi
tested="${TESTED_COMMIT:-}"

decide() {
  printf 'tested=%s\nbase=%s\n' "$1" "$2" >>"$output_file" || exit 2
  printf 'ci-change-base: %s\n' "$3"
  exit 0
}

compare_whole_pull_request() {
  decide "" "$MERGE_COMMIT^1" "comparing the whole pull request with $MERGE_COMMIT^1: $1"
}

if [ "$EVENT_NAME" != pull_request ]; then
  decide "" "$MERGE_COMMIT^1" "testing everything: a $EVENT_NAME run does not select from a change"
fi
if [ -z "$tested" ]; then
  compare_whole_pull_request "no commit of an earlier green run was given; the log of the step that looks it up says why (for Audit CI Tests, in the Release bookkeeping check job)"
fi
if ! [[ "$tested" =~ ^[0-9a-f]{40}$ ]]; then
  compare_whole_pull_request "the earlier run recorded no usable commit"
fi
# A stock Mac ships no `timeout`, and the suites run this script there.
time_limit=()
if command -v timeout >/dev/null 2>&1; then
  time_limit=(timeout 60)
fi
if ! git cat-file -e "$tested^{commit}" 2>/dev/null \
  && ! ${time_limit[@]+"${time_limit[@]}"} git fetch --quiet --no-tags --depth=1 origin "$tested"; then
  compare_whole_pull_request "the earlier green commit $tested could not be fetched"
fi
if ! git diff --name-only --no-renames -z "$tested" "$MERGE_COMMIT" >/dev/null; then
  compare_whole_pull_request "the change since the earlier green commit $tested could not be read"
fi
decide "$tested" "$tested" "comparing with $tested, the commit the last green run of this check tested"
