#!/usr/bin/env bash
# Create a tmp git repo seeded with a notebook and its catalog, for testing the
# scripts that read and write it. Prints the repo path on stdout (and the linked
# worktree path on a second line when --worktree or --worktree-bare is given).
#
# Inside the tmp repo:
#   - git init (main), test identity, commit.gpgsign false, a .gitignore that
#     carries .gaia/local, .gaia/local.bak.*, .notebook and .notebook.bak.*,
#     and one initial commit
#   - copies (NOT symlinks) of the notebook scripts, the main-root,
#     branch-name, audit-loop-state, audit-key and exclusive-lock libraries,
#     the ledger lock, plus usage.sh with every library
#     it sources (through helpers/usage-gate.sh) and an empty
#     .gaia/local/telemetry/usage.jsonl. Whatever exists at call time is
#     copied, so the helper keeps working while those scripts change; a missing
#     source is named on stderr and skipped.
#   - .notebook/catalog.json = {"version":1,"move_complete":{...},"items":[...]}
#
# Sourcing this file defines seed_close_row (from usage-gate.sh) and does
# nothing else.
#
# Seed flags (repeatable, order-independent). Each appends one catalog row,
# written directly as JSON. created_at and status_changed_at carry a fixed old
# stamp unless an --at <iso> flag came right before the seed flag; --at applies
# to the next seed flag only.
#   --at <iso>                       stamp for the next seed flag
#   --seed-row '<json-object>'       the object, appended verbatim
#   --seed-research <slug> <status>  row plus .notebook/research/<slug>/README.md
#   --seed-research-folder-only <slug>  folder with README.md, no row
#   --seed-research-loose <name>     regular file directly under research/
#
# Shape flags:
#   --no-catalog   write no catalog and create no .notebook directory (a fresh
#                  adopter repo); incompatible with the seed flags
#   --worktree <name>       real linked worktree at <repo>-<name> (second
#                           stdout line) with .notebook and .gaia/local symlinks
#                           into the repo
#   --worktree-bare <name>  the same linked worktree with neither link

_helper_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=usage-gate.sh
. "${_helper_directory}/usage-gate.sh"

if [ "${BASH_SOURCE[0]}" != "$0" ]; then
  return 0
fi

set -euo pipefail

UNIT_SEPARATOR=$'\x1f'
OLD_STAMP="2026-01-01T00:00:00Z"

real_repo="$(git -C "$_helper_directory" rev-parse --show-toplevel)"
real_scripts="${real_repo}/.gaia/scripts"

# Inside bats the repo goes in $BATS_TEST_TMPDIR, which bats removes after each
# test, so a suite with no teardown leaks nothing.
repository_directory="$(mktemp -d "${BATS_TEST_TMPDIR:-${TMPDIR:-/tmp}}/gaia-notebook-test-XXXXXX")"
repository_directory="$(cd "$repository_directory" && pwd -P)"
cd "$repository_directory"

git init --quiet --initial-branch=main
git config user.email "test@example.com"
git config user.name "Test"
git config commit.gpgsign false

printf '.gaia/local\n.gaia/local.bak.*\n.notebook\n.notebook.bak.*\n' > .gitignore

mkdir -p .gaia/local/cache .gaia/local/telemetry

# Copy (not symlink) so each script's ${BASH_SOURCE[0]}-relative sourcing
# resolves inside this tmp repo.
copy_scripts() {
  local source_directory="$1" destination_directory="$2" source_file copied=0
  mkdir -p "$destination_directory"
  for source_file in "$source_directory"/*.sh; do
    [ -f "$source_file" ] || continue
    cp "$source_file" "$destination_directory/$(basename "$source_file")"
    chmod +x "$destination_directory/$(basename "$source_file")"
    copied=1
  done
  if [ "$copied" -eq 0 ]; then
    echo "tmp-notebook-repo.sh: skipped copy of ${source_directory#"${real_repo}/"}/*.sh: no scripts found" >&2
  fi
}

copy_one() {
  local relative_path="$1" optional="${2:-required}"
  if [ -f "${real_repo}/${relative_path}" ]; then
    mkdir -p "$(dirname "$relative_path")"
    cp "${real_repo}/${relative_path}" "$relative_path"
    chmod +x "$relative_path"
  elif [ "$optional" = required ]; then
    echo "tmp-notebook-repo.sh: skipped copy of ${relative_path}: not found" >&2
  fi
}

if [ -d "${real_scripts}/notebook" ]; then
  copy_scripts "${real_scripts}/notebook" .gaia/scripts/notebook
else
  echo "tmp-notebook-repo.sh: skipped copy of .gaia/scripts/notebook: directory not found" >&2
fi
for script_name in main-root-lib.sh branch-name-lib.sh audit-loop-state-lib.sh audit-key-lib.sh exclusive-lock-lib.sh branch-authorship-lib.sh with-ledger-lock.sh; do
  copy_one ".gaia/scripts/${script_name}"
done

copy_usage_gate "$real_repo" "$repository_directory"
: > .gaia/local/telemetry/usage.jsonl

rows_file="$(mktemp)"
trap 'rm -f "$rows_file"' EXIT
no_catalog=false
seeded=false
pending_stamp=""
worktree_requests=()

# Append one research catalog row. Arguments: id status subject. Consumes
# pending_stamp.
append_row() {
  local id="$1" status="$2" subject="$3" stamp
  stamp="${pending_stamp:-$OLD_STAMP}"
  pending_stamp=""
  jq -cn --arg id "$id" --arg status "$status" --arg subject "$subject" --arg stamp "$stamp" '
    {kind: "research", id: $id, path: ("research/" + $id), status: $status,
     subject: $subject, created_at: $stamp, status_changed_at: $stamp}' >> "$rows_file"
  seeded=true
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --at)
      pending_stamp="$2"; shift 2
      ;;
    --seed-row)
      if ! printf '%s' "$2" | jq -e 'type == "object"' >/dev/null 2>&1; then
        echo "tmp-notebook-repo.sh: --seed-row needs a JSON object" >&2
        exit 1
      fi
      printf '%s' "$2" | jq -c . >> "$rows_file"
      seeded=true
      shift 2
      ;;
    --seed-research)
      append_row "$2" "$3" "$2"
      mkdir -p ".notebook/research/$2"
      printf '# %s\n\nResearch body.\n' "$2" > ".notebook/research/$2/README.md"
      shift 3
      ;;
    --seed-research-folder-only)
      mkdir -p ".notebook/research/$2"
      printf '# %s\n\nResearch body.\n' "$2" > ".notebook/research/$2/README.md"
      seeded=true
      shift 2
      ;;
    --seed-research-loose)
      mkdir -p .notebook/research
      printf 'loose file\n' > ".notebook/research/$2"
      seeded=true
      shift 2
      ;;
    --no-catalog)
      no_catalog=true; shift
      ;;
    --worktree)
      worktree_requests+=("linked${UNIT_SEPARATOR}$2"); shift 2
      ;;
    --worktree-bare)
      worktree_requests+=("bare${UNIT_SEPARATOR}$2"); shift 2
      ;;
    *)
      echo "tmp-notebook-repo.sh: unknown arg: $1" >&2
      exit 1
      ;;
  esac
done

if [ "$no_catalog" = true ]; then
  if [ "$seeded" = true ]; then
    echo "tmp-notebook-repo.sh: --no-catalog cannot combine with a seed flag" >&2
    exit 1
  fi
  rm -rf .notebook
else
  mkdir -p .notebook
  jq -n --arg stamp "$OLD_STAMP" --slurpfile rows "$rows_file" \
    '{version: 1, move_complete: {at: $stamp}, items: $rows}' > .notebook/catalog.json
fi

git add -A
git commit --quiet -m "init"

echo "$repository_directory"

for worktree_request in ${worktree_requests[@]+"${worktree_requests[@]}"}; do
  IFS="$UNIT_SEPARATOR" read -r worktree_mode worktree_name <<< "$worktree_request"
  worktree_directory="${repository_directory}-${worktree_name}"
  git worktree add --quiet -b "wt-${worktree_name}" "$worktree_directory"
  if [ "$worktree_mode" = linked ]; then
    [ -e "${repository_directory}/.notebook" ] && ln -s "${repository_directory}/.notebook" "${worktree_directory}/.notebook"
    ln -s "${repository_directory}/.gaia/local" "${worktree_directory}/.gaia/local"
  fi
  echo "$worktree_directory"
done
