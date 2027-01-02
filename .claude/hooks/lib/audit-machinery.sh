#!/usr/bin/env bash
# audit-machinery.sh: the shell side's machinery path list for the audit.
# Sourced, never executed; does no work at source time.
#
# Generating rule: every file whose bytes can change what the audit reviews,
# who reviews it, where its record lands, or whether the merge gate believes
# that record. Listing this set here is documentation of intent, not
# enforcement, a bad actor who can rewrite the working tree can rewrite this
# guard too, so treat AUDIT_MACHINERY_PATHS as a naming aid for the router
# and for review, never as a security boundary on its own.
#
# The audit driver keeps a separate list under its own rule, the files it loads
# from the merge base. The two are not copies of one set, and nothing keeps
# them in step: a path added to one is not added to the other. Entries ending
# in `/**` are
# directory prefixes (every tracked file under them is machinery); an entry
# carrying any other `*` is a pattern whose `*` stays inside one path segment;
# every other entry is an exact path.
#
# Bash 3.2 compatible (macOS default). Never `cd`.

AUDIT_MACHINERY_PATHS="$(cat <<'EOF'
.gaia/audit/path-classes.json
.claude/hooks/lib/audit-scope.sh
.claude/hooks/lib/audit-machinery.sh
# main-root-lib.sh decides WHERE the merge gate looks for its record
# (pr-merge-audit-check.sh resolves its store root through it), and
# audit-key-lib.sh encodes a branch name into the slug a file name can carry.
.gaia/scripts/main-root-lib.sh
.gaia/scripts/audit-key-lib.sh
.gaia/scripts/resolve-audit-members.sh
.claude/hooks/pr-merge-audit-check.sh
.claude/hooks/pr-merge-audit-check-approval.sh
.claude/hooks/pr-merge-audit-check-binding.sh
.claude/hooks/pr-merge-audit-check-bypass.sh
.claude/hooks/pr-merge-audit-check-github.sh
.claude/hooks/pr-merge-audit-check-review.sh
.claude/hooks/pr-merge-audit-check-unattended.sh
# The PR review gate reads the driver's record to decide whether a reviewed
# pull request may merge or a wiki chain finish queues auto-merge, and sources
# the merge gate's record check.
.gaia/scripts/pr-review-gate.sh
.claude/hooks/lib/**
.gaia/scripts/audit-noop-detect.sh
# The light-review router decides whether a change gets the full review.
.gaia/scripts/audit-light-route.sh
.gaia/scripts/link-worktree.sh
.github/audit/**
.claude/agents/audit-refuter.md
.gaia/scripts/audit-frontend-oracles.sh
# The headless review child, its permissions and bounds, and its read guard.
.gaia/scripts/audit-code-review-child.sh
.gaia/scripts/audit-code-review-guard.sh
# gaia:maintainer-only:start
.claude/maintainers/**
.gaia/scripts/release-bookkeeping-check.sh
.gaia/scripts/tests/fixtures/audit-quick-corpus.json
# gaia:maintainer-only:end
.claude/rules/**
.gaia/VERSION
EOF
)"

# _audit_machinery_pattern_matches <pattern> <path>: a `case` pattern's `*`
# also matches `/`, so equal slash counts are what keep each `*` inside one
# segment (`.claude/agents/review-*.md` must not reach a file one directory
# down). A `#` comment line never matches: no tracked path starts with `#`.
_audit_machinery_pattern_matches() {
  local pattern="$1" path="$2" pattern_slashes path_slashes
  pattern_slashes="${pattern//[!\/]/}"
  path_slashes="${path//[!\/]/}"
  # shellcheck disable=SC2254 # the unquoted pattern is the point: it globs.
  case "$path" in
    $pattern) [ "$path_slashes" = "$pattern_slashes" ] ;;
    *) return 1 ;;
  esac
}

# audit_path_is_machinery <path> -> exit 0 iff the path is in the set above.
audit_path_is_machinery() {
  local path="$1" entry prefix

  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    case "$entry" in
      *"/**")
        prefix="${entry%\*\*}"
        case "$path" in
          "$prefix"*) return 0 ;;
        esac
        ;;
      *"*"*)
        _audit_machinery_pattern_matches "$entry" "$path" && return 0
        ;;
      *)
        [ "$path" = "$entry" ] && return 0
        ;;
    esac
  done <<EOF
$AUDIT_MACHINERY_PATHS
EOF

  return 1
}

# audit_machinery_flags: BATCH classifier for a path list.
# Reads newline-delimited paths on stdin; prints "<path>\t<0|1>" per NON-EMPTY
# input line (1 = machinery). It parses the AUDIT_MACHINERY_PATHS heredoc into
# shell arrays ONCE, then tests each path against those arrays, so a caller
# classifying every tracked file does not re-read the heredoc once per path the
# way audit_path_is_machinery does. The membership semantics are byte-identical
# to audit_path_is_machinery (exact match, a `/**` directory-prefix match, or a
# one-segment `*` pattern);
# empty input lines are skipped, symmetric with audit_labels_for_paths, so the
# digest walk can align this output line-for-line with that classifier's.
audit_machinery_flags() {
  local entry path prefix hit i ne np
  local exact=() prefixes=() patterns=() npat

  # Parse the heredoc ONCE into exact-path and directory-prefix arrays.
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    case "$entry" in
      *"/**") prefixes[${#prefixes[@]}]="${entry%\*\*}" ;;
      *"*"*)  patterns[${#patterns[@]}]="$entry" ;;
      *)      exact[${#exact[@]}]="$entry" ;;
    esac
  done <<EOF
$AUDIT_MACHINERY_PATHS
EOF

  ne=${#exact[@]}
  np=${#prefixes[@]}
  npat=${#patterns[@]}

  while IFS= read -r path; do
    [ -n "$path" ] || continue
    hit=0
    i=0
    while [ "$i" -lt "$ne" ]; do
      if [ "$path" = "${exact[$i]}" ]; then hit=1; break; fi
      i=$((i + 1))
    done
    if [ "$hit" -eq 0 ]; then
      i=0
      while [ "$i" -lt "$np" ]; do
        prefix="${prefixes[$i]}"
        case "$path" in
          "$prefix"*) hit=1; break ;;
        esac
        i=$((i + 1))
      done
    fi
    if [ "$hit" -eq 0 ]; then
      i=0
      while [ "$i" -lt "$npat" ]; do
        if _audit_machinery_pattern_matches "${patterns[$i]}" "$path"; then hit=1; break; fi
        i=$((i + 1))
      done
    fi
    printf '%s\t%d\n' "$path" "$hit"
  done
}
