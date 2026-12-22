#!/usr/bin/env bash
# resolve-audit-members.sh: the audit's label resolver.
#
# Turns the current branch's diff into its LABEL SET: the deduped,
# lexically-sorted labels (`app`, `audited`) the path classifier
# (.claude/hooks/lib/audit-scope.sh, reading .gaia/audit/path-classes.json and
# the `audited` globs of its two owners, the protected set and ENFORCEMENT_PATHS)
# gives the changed files. The merge gate (pr-merge-audit-check.sh) reads an
# empty set as out of scope and exactly `app` as a possible chore(deps) bump.
#
# Usage:
#   resolve-audit-members.sh [--root <path>] [--base <ref>]
#     --root <path> The audited working root. Authoritative when supplied, and
#                   validated as a git checkout. Without it the root comes from
#                   the current working directory.
#     --base <ref>  Diff base override. Without it, the base is resolved the
#                   same way pr-merge-audit-check.sh does: the remote default
#                   branch (origin/HEAD, fallback main), then the merge-base of
#                   HEAD with it (fallback: local <default> merge-base).
#     --help | -h   Print this usage and exit.
#
# Output contract:
#   One label per line on stdout, deduped and lexically sorted. EMPTY stdout
#   means the entire diff is out of audit scope.
#
#   Exit 0 covers every ANSWERABLE query, including an empty diff, an
#   unresolvable diff base, and an unknown flag, so consumers can parse stdout
#   unconditionally there. Exit 2 means the query is UNANSWERABLE: the audited
#   root does not resolve, from --root or from cwd, its
#   .gaia/audit/path-classes.json or a present owner file cannot be read, git
#   cannot derive the wiki pages instruction files name, or the
#   classifier libraries in this checkout's .claude/hooks/lib do not load. Nothing lands on stdout
#   and one diagnostic line lands on stderr. A caller must never read a
#   non-zero exit as an empty set: "I could not answer" is not "nothing is in
#   scope", and a gate that conflates them clears a diff nobody read.
#
# Bash 3.2 compatible (macOS default): no associative arrays, no `mapfile`,
# no `${var^^}`. No `cd` into the audited root (per .claude/rules/shell-cwd.md;
# one subshell cd locates this script's own library directory); the repo root
# is resolved via `git rev-parse --show-toplevel` and every git call after it
# is scoped to that root with `git -C`.

set -euo pipefail

# --- Parse arguments ----------------------------------------------------------

BASE_OVERRIDE=""
ROOT_OVERRIDE=""

print_usage() {
  cat <<'USAGE'
Usage: resolve-audit-members.sh [--root <path>] [--base <ref>]
  Emits the audit label set (one label per line, sorted) for the current
  branch's diff. Empty output = entire diff out of scope. Exit 0 on every
  answerable query; exit 2 when the audited root does not resolve, its
  .gaia/audit/path-classes.json or a present owner file cannot be read, git
  cannot derive the wiki pages instruction files name, or the
  classifier libraries in this checkout's .claude/hooks/lib do not load.
USAGE
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --root)
      # `[ -z "$2" ]` is not redundant with the arity check, and the asymmetry
      # with `--base` below is deliberate. `--root "$R"` with R unset (QUOTED,
      # so the word survives) arrives as $#=2 with an empty $2; read as "no
      # override" it would answer from a root the caller never named. The root
      # decides WHICH TREE the answer describes, so a mangled one is
      # unanswerable, not a fallback.
      if [ "$#" -lt 2 ] || [ -z "$2" ]; then
        echo "resolve-audit-members: --root requires a <path> argument" >&2
        exit 2
      fi
      ROOT_OVERRIDE="$2"
      shift 2
      ;;
    --base)
      if [ "$#" -lt 2 ]; then
        echo "resolve-audit-members: --base requires a <ref> argument" >&2
        exit 0
      fi
      BASE_OVERRIDE="$2"
      shift 2
      ;;
    --help|-h)
      print_usage
      exit 0
      ;;
    *)
      echo "resolve-audit-members: unrecognized argument '$1'" >&2
      print_usage >&2
      exit 0
      ;;
  esac
done

# --- Resolve the repo root -----------------------------------------------
#
# --root is authoritative when supplied and is validated here; otherwise the
# root comes from cwd. Either way, a root that does not resolve makes the whole
# query unanswerable, so it fails closed: nothing on stdout, one line on
# stderr, exit 2. Empty stdout is reserved for the real answer "nothing in this
# diff is in audit scope", and the merge gate reads an empty set as out of
# scope.

if [ -n "$ROOT_OVERRIDE" ]; then
  repo_root="$(git -C "$ROOT_OVERRIDE" rev-parse --show-toplevel 2>/dev/null || true)"
  if [ -z "$repo_root" ]; then
    echo "resolve-audit-members: --root '$ROOT_OVERRIDE' is not a git repository" >&2
    exit 2
  fi
else
  repo_root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
  if [ -z "$repo_root" ]; then
    echo "resolve-audit-members: the working directory is not a git repository; pass --root <path>" >&2
    exit 2
  fi
fi

# --- Load the shared path classifier -----------------------------------------
#
# Resolved from this script's OWN on-disk location, never cwd, never
# $repo_root: the bats suites run this script with cwd inside a sandbox that
# has no .claude/ at all. Absent or unreadable module: the query is
# unanswerable, so it exits 2 like every other unanswerable query. An empty
# exit 0 here would read as "out of scope".
# Bracketed in `set +e` because errexit is armed above: a module that is present
# but unparseable abandons the shell AT the load, so an `-f` test ahead of it
# proves nothing and the exit below is never reached. Testing what the
# modules DEFINE routes absent and unparseable to the same exit.
library_load_failed() {
  echo "resolve-audit-members: cannot load the path classifier from this checkout's .claude/hooks/lib; restore it (it ships with the framework)" >&2
  exit 2
}
_library_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.claude/hooks/lib" 2>/dev/null && pwd)" || true
if [ -z "$_library_directory" ]; then
  library_load_failed
fi
set +e
# shellcheck source=/dev/null
[ -f "$_library_directory/audit-scope.sh" ] && . "$_library_directory/audit-scope.sh" 2>/dev/null
# shellcheck source=/dev/null
[ -f "$_library_directory/audit-base-provenance.sh" ] && . "$_library_directory/audit-base-provenance.sh" 2>/dev/null
set -e
# Probe each module's LAST definition, not the first symbol this script calls.
# A truncated copy parses as far as the truncation and defines every function
# ahead of it, so a probe of an early export answers yes for a copy missing what
# the call it gates will itself reach, and the run then dies at that inner call
# instead of taking the unanswerable exit. The last definition is the one probe
# that needs no reasoning about which internal call goes how deep.
type audit_labels_for_paths >/dev/null 2>&1 || library_load_failed
type audit_local_base_reference >/dev/null 2>&1 || library_load_failed

# --- Resolve the diff base + changed files -----------------------------------

# The base is the repository's advertised DEFAULT branch, deliberately, and not
# the branch this pull request merges into. A base below the pull request's own
# fork point only adds files, and an extra file can only add a label, which is
# the fail-closed direction: it can only take a bypass away.
#
# The anchor is supplied to the shared resolver as an explicit `default-branch`
# argument here, rather than being implicit in a private merge-base chain, so
# a narrowing to `pr-record` shows up as a diff to this literal rather than as
# a silent change in behavior.
resolve_base() {
  local provenance provenance_trust provenance_anchor provenance_base
  provenance="$(audit_resolve_base_provenance "$repo_root" default-branch "$BASE_OVERRIDE")" || provenance=""
  # shellcheck disable=SC2034 # trust and anchor are part of the pinned three-field idiom; this consumer's answer never changes with either
  IFS=$'\t' read -r provenance_trust provenance_anchor provenance_base <<< "$provenance" || true
  printf '%s' "$provenance_base"
}

base="$(resolve_base)"

# The page base is the merge base, the tree the three-dot diff below compares
# against, so a wiki page an instruction file names that this branch deleted or
# renamed away still gets its `audited` label. A `--base` ref is taken as given
# above, and its tip may have lost the page too. The refusal stays one stderr
# line: audit_scope_init's own reason (a key that is not a class, say), read by
# a second run only on failure, names the file and the fix, so it replaces the
# generic line below.
page_base="$base"
[ -z "$base" ] || page_base="$(git -C "$repo_root" merge-base "$base" HEAD 2>/dev/null)" || page_base="$base"
if ! audit_scope_init "$repo_root" "" "" "" "" "$page_base" 2>/dev/null; then
  scope_reason="$(audit_scope_init "$repo_root" "" "" "" "" "$page_base" 2>&1 >/dev/null | head -n 1)" || true
  [ -z "$scope_reason" ] || { echo "resolve-audit-members: ${scope_reason#audit-scope: }" >&2; exit 2; }
  echo "resolve-audit-members: cannot read ${repo_root}/.gaia/audit/path-classes.json, the protected set (${repo_root}/.gaia/autonomy-protected-paths.json) or ENFORCEMENT_PATHS (${repo_root}/.gaia/scripts/audit-fix-verify-state-lib.sh); restore them from the copy GAIA ships (jq is required)" >&2
  exit 2
fi

[ -n "$base" ] || exit 0

# Armed against the same base the diff below reads. The merge gate arms against
# the base its pull request record names, so on a pull request stacked on another
# branch the two can drop release-skipped labels differently.
audit_scope_release_context "$repo_root" "$base"

# `-z`, because this list decides the labels and a quoted path fails open
# otherwise: under git's default core.quotePath, `diff --name-only` C-quotes a
# path carrying non-ASCII or control bytes, with the quotes as literal
# characters, and the quoted token can match a class its real path does not.
# `core.quotePath=false` still quotes a path holding a quote, a backslash or a
# control byte, so `-z` it is; the `tr` turns the NUL-terminated output back
# into the newline-delimited list the classifier reads. A path containing a
# literal newline is still split in two by that `tr`; each half is an unknown
# path, which the classifier labels `audited`.
#
# `--no-renames`, because under rename detection a move lists only its new
# path: moving app/x.ts to a root-level .md would leave the removed source
# unlabeled.
changed="$(git -C "$repo_root" diff --name-only -z --no-renames "${base}...HEAD" 2>/dev/null | tr '\0' '\n' || true)"
[ -n "$changed" ] || exit 0

# --- Batch-classify every changed path, collect unique labels -------------

printf '%s\n' "$changed" | audit_labels_for_paths \
  | awk -F'\t' '$2 != "-" { print $2 }' \
  | LC_ALL=C sort -u
