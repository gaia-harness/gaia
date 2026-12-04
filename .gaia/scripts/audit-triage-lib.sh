# shellcheck shell=bash
#
# The one definition of an honored triage mark, shared by the dispositions
# check (which grades against it) and the audit loop evaluator (whose default
# stop exempts it), the roster owner lookup both also use for cross-remit
# vetoes, the repair_paths shape test the veto writer and reader share, the
# repo-relative path shape and requirement-quote test the fix verifier
# (audit-fix-verify.sh, which pins this file) and the dispositions check share,
# the settle predicate of a requirement dispute (security_class, the
# verified-dispute reader and requirement_settles), which the dispositions
# check and the checkpoint's dispute list (audit-loop-signals-lib.sh) share,
# and the verified-fix reader a reversal-decided entry is graded against.
# Sourced, never executed; defines variables and functions and runs nothing at
# source time. Bash 3.2 compatible.
#
# A mark is honored when the member that wrote it is a triage member, the
# roster gives that member the entry's path, the entry is security false and
# its severity is not critical. The roster half is a shell lookup
# (_roster_owned_indexes); the rest is the jq fragment below, which reads
# `$triage_members` (pass _TRIAGE_MEMBERS) and expects `.triage` already
# bounded by the roster lookup.

# The members whose sidecar triage mark can be honored. Empty by default, so a
# mark is ignored and the finding is disposed like any other.
_TRIAGE_MEMBERS='[]'
# gaia:maintainer-only:start
# The maintainer members the harness triage threshold governs.
_TRIAGE_MEMBERS='["code-audit-maintainer-shell","code-audit-maintainer-node"]'
# gaia:maintainer-only:end

# shellcheck disable=SC2016
_GAIA_TRIAGE_HONORED_JQ='def triage_honored: .triage == true and .security == false and .severity != "critical" and (.member | IN($triage_members[]));'

# repair_paths shape, for a finding and a vetoes.json key.
_GAIA_REPAIR_PATHS_SHAPED_JQ='def repair_paths_shaped: . == null or (type == "array" and all(.[]; type == "string" and . != ""));'

# Security-class: a severity other than major or minor (Critical, or none
# readable), or a security field that is not boolean false. The rules
# audit-dispositions-check.sh's header lists (critical-not-fix,
# security-not-fix) refuse a non-fix disposition of such a finding, and a
# human's recorded accept or waive is bounded by it too.
# security_flagged is its security half: the finding's security field is not boolean false.
_SECURITY_CLASS_JQ='def security_flagged: .security | if type == "boolean" then . else true end; def security_class: ((.severity | IN("major", "minor")) | not) or security_flagged;'

# requirement_settles($verified), applied to a finding's lookup entry (member,
# finding_class, path, line, severity, security; null when no trusted read
# holds the finding): a later round may dispose its re-raise
# requirement-decided. It holds when the finding is not security-class and
# its key is among $verified, gaia_requirement_verified_disputes's output for
# the round whose fixer disputed it. Needs _SECURITY_CLASS_JQ before it.
# shellcheck disable=SC2016
_GAIA_REQUIREMENT_SETTLES_JQ='def requirement_settles($verified): . != null and (security_class | not)
  and ([.member, .finding_class, .path, .line] as $key | any($verified[]; [.member, .finding_class, .path, .line] == $key));'

# gaia_file_sha256 <file>: the file's hex sha256; rc 1 with no hash tool or an
# unreadable file.
gaia_file_sha256() {
  local digest_output
  if command -v shasum >/dev/null 2>&1; then
    digest_output="$(shasum -a 256 <"$1")" || return 1
  elif command -v sha256sum >/dev/null 2>&1; then
    digest_output="$(sha256sum <"$1")" || return 1
  else
    return 1
  fi
  printf '%s\n' "${digest_output%% *}"
}

# _gaia_fixer_file_verified <run-folder> <round>: rc 0 when fixer-<round>-audit.json
# exists and some verifier-<round>-<a>.json passed with judged.result_sha equal
# to its sha256, so a fixer file edited after its verdict reads as unjudged.
_gaia_fixer_file_verified() {
  local fixer_file="$1/fixer-$2-audit.json" fixer_sha verifier_file judged=false
  local -a verifier_files=()
  [ -f "$fixer_file" ] || return 1
  for verifier_file in "$1"/verifier-"$2"-*.json; do
    [ -f "$verifier_file" ] && verifier_files+=("$verifier_file")
  done
  [ "${#verifier_files[@]}" -gt 0 ] || return 1
  fixer_sha="$(gaia_file_sha256 "$fixer_file")" || return 1
  judged="$(jq -n --arg fixer_sha "$fixer_sha" 'any(inputs; .pass == true and .judged.result_sha == $fixer_sha)' "${verifier_files[@]}" 2>/dev/null)" || judged=false
  [ "$judged" = true ]
}

# gaia_requirement_verified_disputes <run-folder> <round>: the results of
# fixer-<round>-audit.json returned disputed with a `conflicts with
# requirement:` reason and a `requirement` object, as {member, finding_class,
# path, line, requirement}, when some verifier-<round>-<a>.json passed with
# judged.result_sha equal to that file's sha256: the verifier confirmed each
# quote at its line, the key is a fix entry of that round's
# dispositions-<round>.json (a result for a key never handed to the fixer is
# dropped), and the quote still holds in that file's recorded `tree`, read
# with git in its `root` (a quote only the working tree, an untracked or an
# ignored file carries is dropped). [] when either file is absent or unread,
# the dispositions file lacks its root or tree, or no passing verifier judged
# the fixer file as it now reads.
gaia_requirement_verified_disputes() {
  local fixer_file="$1/fixer-$2-audit.json"
  _gaia_fixer_file_verified "$1" "$2" || { printf '[]\n'; return 0; }
  local dispositions_file="$1/dispositions-$2.json"
  [ -f "$dispositions_file" ] || { printf '[]\n'; return 0; }
  local candidates candidate dispositions_root dispositions_tree content_file kept='[]' requirement_path requirement_line requirement_quote
  candidates="$(jq -c --slurpfile dispositions "$dispositions_file" '[($dispositions[0].entries // [])[]? | select(type == "object" and .disposition == "fix")
      | [.member, .finding_class, .path, .line]] as $fix_keys
    | (.results // [])[]? | select(type == "object" and .disposition == "disputed"
      and (.reason | type == "string" and startswith("conflicts with requirement:")) and (.requirement | type == "object")
      and ([.member, .finding_class, .path, .line] as $key | any($fix_keys[]; . == $key)))
    | {member, finding_class, path, line, requirement}' "$fixer_file" 2>/dev/null)" || { printf '[]\n'; return 0; }
  [ -n "$candidates" ] || { printf '[]\n'; return 0; }
  dispositions_root="$(jq -r '.root | strings' "$dispositions_file" 2>/dev/null)" || dispositions_root=''
  dispositions_tree="$(jq -r '.tree | strings' "$dispositions_file" 2>/dev/null)" || dispositions_tree=''
  { [ -n "$dispositions_root" ] && [ -n "$dispositions_tree" ]; } || { printf '[]\n'; return 0; }
  content_file="$(mktemp "${TMPDIR:-/tmp}/audit-verified-requirement.XXXXXX")" || { printf '[]\n'; return 0; }
  while IFS= read -r candidate; do
    requirement_path="$(jq -r '.requirement.path | strings' <<<"$candidate" 2>/dev/null)" || continue
    requirement_line="$(jq -r '.requirement.line | numbers' <<<"$candidate" 2>/dev/null)" || continue
    requirement_quote="$(jq -r '.requirement.quote | strings' <<<"$candidate" 2>/dev/null)" || continue
    [ -n "$requirement_path" ] || continue
    git -C "$dispositions_root" cat-file blob "$dispositions_tree:$requirement_path" >"$content_file" 2>/dev/null || continue
    gaia_requirement_quote_failure "$content_file" "$requirement_line" "$requirement_quote" >/dev/null || continue
    kept="$(jq -c --argjson candidate "$candidate" '. + [$candidate]' <<<"$kept")" || kept='[]'
  done <<<"$candidates"
  rm -f "$content_file"
  printf '%s\n' "$kept"
}

# gaia_reversal_verified_fixes <run-folder> <round>: the identity keys
# [member, finding_class, path, line] of the fix entries of
# dispositions-<round>.json that fixer-<round>-audit.json returned fixed, when
# a passing verifier judged that fixer file as it now reads
# (_gaia_fixer_file_verified). A later round's reversal-decided entry with
# reverses_round <round> must match one of these on member, finding_class and
# path, at a line within the veto re-report tolerance of it. [] when a file is absent
# or unread, or no passing verifier judged the fixer file.
gaia_reversal_verified_fixes() {
  local kept
  _gaia_fixer_file_verified "$1" "$2" || { printf '[]\n'; return 0; }
  [ -f "$1/dispositions-$2.json" ] || { printf '[]\n'; return 0; }
  kept="$(jq -c --slurpfile dispositions "$1/dispositions-$2.json" '[($dispositions[0].entries // [])[]? | select(type == "object" and .disposition == "fix")
      | [.member, .finding_class, .path, .line]] as $fix_keys
    | [(.results // [])[]? | select(type == "object" and .disposition == "fixed")
      | [.member, .finding_class, .path, .line] | select(. as $key | any($fix_keys[]; . == $key))] | unique' "$1/fixer-$2-audit.json" 2>/dev/null)" || kept='[]'
  printf '%s\n' "${kept:-[]}"
}

# A path spelled the way git reports a changed file: non-empty, no leading /
# or ./, and no `.`, `..` or empty segment.
_GAIA_REPO_RELATIVE_PATH_JQ='def repo_relative_path: type == "string" and . != "" and (test("^/|//|/$|(^|/)\\.\\.?(/|$)") | not);'

# gaia_requirement_quote_failure <content-file> <line> <quote>: rc 0 when
# <line> is a positive integer naming a line of <content-file> and <quote> is
# an exact substring of that line that, trimmed, holds at least
# _GAIA_REQUIREMENT_QUOTE_MINIMUM_CHARACTERS characters and
# _GAIA_REQUIREMENT_QUOTE_MINIMUM_WORDS whitespace-separated words. Otherwise
# prints what failed on one line and returns 1. A requirement line ends at its
# newline; a final line without one still counts.
# The minimum keeps a fragment that occurs in almost any line ("the", "is
# required") from verifying, and with it from settling a finding: the quote has
# to carry the requirement's own words.
_GAIA_REQUIREMENT_QUOTE_MINIMUM_CHARACTERS=20
_GAIA_REQUIREMENT_QUOTE_MINIMUM_WORDS=3
gaia_requirement_quote_failure() {
  local content_file="$1" line="$2" quote="$3" line_count line_text trimmed_quote
  local -a quote_words=()
  [[ "$line" =~ ^[1-9][0-9]{0,8}$ ]] || { printf 'line %s is not a positive integer\n' "$line"; return 1; }
  trimmed_quote="${quote#"${quote%%[![:space:]]*}"}"
  trimmed_quote="${trimmed_quote%"${trimmed_quote##*[![:space:]]}"}"
  read -r -a quote_words <<<"$trimmed_quote" || true
  if [ "${#trimmed_quote}" -lt "$_GAIA_REQUIREMENT_QUOTE_MINIMUM_CHARACTERS" ] || [ "${#quote_words[@]}" -lt "$_GAIA_REQUIREMENT_QUOTE_MINIMUM_WORDS" ]; then
    printf 'the quote is shorter than the minimum of %s characters and %s words\n' \
      "$_GAIA_REQUIREMENT_QUOTE_MINIMUM_CHARACTERS" "$_GAIA_REQUIREMENT_QUOTE_MINIMUM_WORDS"
    return 1
  fi
  [ -f "$content_file" ] && [ -r "$content_file" ] || { printf 'the file is missing or unreadable\n'; return 1; }
  line_count="$(awk 'END { print NR }' "$content_file")" || { printf 'the file is unreadable\n'; return 1; }
  [ "$line" -le "$line_count" ] || { printf 'line %s is past the end of the file (%s lines)\n' "$line" "$line_count"; return 1; }
  line_text="$(awk -v wanted="$line" 'NR == wanted { print; exit }' "$content_file")" || { printf 'the file is unreadable\n'; return 1; }
  case "$line_text" in
    *"$quote"*) return 0 ;;
  esac
  printf 'the quote is not on line %s\n' "$line"
  return 1
}

# _roster_owned_indexes <audited-root> <scripts-directory> <lookup>: the JSON
# array of lookup indexes whose triage-marked allowlisted entry the roster
# gives to that same member. The roster library lives with the hooks, two
# levels above <scripts-directory>; it is sourced only when a candidate
# exists, and an absent library or unreadable roster honors nothing. Call it
# in a command substitution: the roster library's globals stay in that
# subshell. rc 3 on a jq failure.
_roster_owned_indexes() {
  local root="$1" candidates index member path owned="[]" library="$2/../../.claude/hooks/lib/audit-scope.sh"
  candidates="$(printf '%s' "$3" | jq -r --argjson triage_members "$_TRIAGE_MEMBERS" \
    'to_entries[] | select(.value.triage == true and (.value.member | IN($triage_members[])) and (.value.path | type) == "string")
     | "\(.key)\t\(.value.member)\t\(.value.path)"')" || return 3
  if [ -n "$candidates" ] && [ -f "$library" ]; then
    # shellcheck source=/dev/null
    . "$library" 2>/dev/null
    # No release context is armed: only the triage members write these marks, and a release-skip member never triages.
    if type audit_owner_for_path >/dev/null 2>&1 && audit_scope_init "$root" 2>/dev/null; then
      while IFS=$'\t' read -r index member path; do
        [ -n "$path" ] || continue
        [ "$(audit_owner_for_path "$path")" = "$member" ] || continue
        owned="$(jq -n -c --argjson owned "$owned" --argjson index "$index" '$owned + [$index]')" || return 3
      done <<<"$candidates"
    fi
  fi
  printf '%s\n' "$owned"
}

# _roster_owners <audited-root> <scripts-directory> <paths-json-array>:
# {"<path>": "<member>"} for each path the roster gives to a member, by
# audit_owner_for_path, which shares its classifier with the batch
# resolve-audit-members.sh dispatches by. The release context is armed against
# the same default-branch base that resolver reads, so a release-skipped owner
# is never named on an update branch where it is never dispatched; a base that
# cannot be resolved leaves it disarmed. Given any path, an absent library or
# unreadable roster prints {} and returns 1. Call it in a command substitution,
# as _roster_owned_indexes.
_roster_owners() {
  local library="$2/../../.claude/hooks/lib/audit-scope.sh" provenance_library="$2/../../.claude/hooks/lib/audit-base-provenance.sh"
  local paths path owner answer="{}" provenance release_base
  paths="$(printf '%s' "$3" | jq -r '.[]? | strings' 2>/dev/null)" || paths=""
  if [ -n "$paths" ]; then
    [ -f "$library" ] || { printf '{}\n'; return 1; }
    # shellcheck source=/dev/null
    . "$library" 2>/dev/null
    if ! type audit_owner_for_path >/dev/null 2>&1 || ! audit_scope_init "$1" 2>/dev/null; then printf '{}\n'; return 1; fi
    if [ -f "$provenance_library" ]; then
      # shellcheck source=/dev/null
      . "$provenance_library" 2>/dev/null
      provenance="$(audit_resolve_base_provenance "$1" default-branch "" 2>/dev/null)" || provenance=""
      release_base="${provenance##*$'\t'}"
      [ -z "$release_base" ] || audit_scope_release_context "$1" "$release_base"
    fi
    while IFS= read -r path; do
      owner="$(audit_owner_for_path "$path")"
      [ -n "$path" ] && [ -n "$owner" ] || continue
      answer="$(jq -n -c --argjson answer "$answer" --arg path "$path" --arg owner "$owner" '$answer + {($path): $owner}')" || { printf '{}\n'; return 1; }
    done <<<"$paths"
  fi
  printf '%s\n' "$answer"
}
