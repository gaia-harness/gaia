#!/usr/bin/env bash
# GAIA worktree shared-state symlink hook.
#
# A linked worktree's whole .gaia/local is ONE symlink to the main checkout's
# own .gaia/local, so nothing under it diverges per-worktree: the registry's
# per-tree entries (worthiness-ledger/, forensics/)
# address themselves under a subdirectory keyed by gaia_tree_key
# (.gaia/scripts/main-root-lib.sh) so they stay private to the tree that
# wrote them even though the physical directory is now shared. Also symlinks
# any gitignored checkout-root .env / .env.* files (excluding the committed
# .env.example), so neither diverges per-worktree either:
#
#   <worktree>/.gaia/local -> <main>/.gaia/local
#   <worktree>/.notebook -> <main>/.notebook
#   <worktree>/.env, <worktree>/.env.* -> <main>/.env, <main>/.env.*
#   <worktree>/<pkg>/.env, <worktree>/<pkg>/.env.* -> <main>/<pkg>/.env, <main>/<pkg>/.env.*
#
# `<pkg>` is every package the registry (.gaia/packages.json, or the built-in
# default `web` at `apps/web`) names, so an app that lives in a package directory keeps
# its secrets reachable from a worktree. A package directory the worktree's
# branch does not have is skipped rather than created.
#
# Behavior:
#   - Idempotent: re-running on an already-linked worktree is a no-op.
#   - A pre-existing plain .gaia/local (file or directory) is moved to
#     .gaia/local.bak.<timestamp> first; nothing under it is inspected or merged.
#     The notebook link behaves the same, with .notebook.bak.<timestamp>.
#   - The notebook link is made only when the main checkout's .gitignore
#     ignores .notebook; otherwise it is skipped and one line names the
#     missing .gitignore line.
#   - Merges Edit and Read allow rules for the linked state paths into the
#     main checkout's .claude/settings.local.json when git ignores that file
#     (see grant_state_permissions below).
#   - No-op when invoked from the main checkout (not a linked worktree).
#   - Always exits 0; a broken hook MUST NOT break worktree creation.
#     Failures (e.g. Windows symlink permission errors) log to stderr.
#
# DO NOT add `set -e`; each path is independent and one failure must not
# abort the rest of the operations.

# Frozen log labels:
#   linked: <abs-path>
#   already-linked: <abs-path>
#   linked-after-backup: <abs-path> (backup: <abs-backup-path>)
#   skipped: .notebook is not gitignored in <abs-main-root>; add a .notebook line to its .gitignore
#   allowed: <abs-settings-path>
#   already-allowed: <abs-settings-path>
#   skipped: .claude/settings.local.json is not gitignored in <abs-main-root>; add it to its .gitignore
#   skipped: <abs-settings-path> is a symlink; left untouched, add the allow rules to its target
#   skipped: the autonomy switch is live; <abs-settings-path> gets its allow rules at a later provisioning
#   uncovered: <abs-worktree-root> is outside <abs-main-root>/.claude/worktrees; its link spelling gets no allow rule
#   failed: <abs-path>: <reason>
#   failed: <abs-registry-path>: <gaia-packages message>   (root-only linking continues)
#   not a linked worktree
#   not a git repo

log() {
  printf '%s\n' "$1" >&2
}

script_directory="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$script_directory/main-root-lib.sh"

# ---------- detect worktree vs main checkout ----------
# gaia_resolve_main_root is the one canonical main-root derivation; this hook
# no longer re-derives it from git-common-dir by hand.
main_root="$(gaia_resolve_main_root)" || {
  log "not a git repo"
  exit 0
}

# The other half of the same comparison, from the same resolver: its contract
# prints the acting tree's root in the physical form gaia_resolve_main_root
# prints, so a symlinked checkout path can never read differently between the
# two sides of the test below.
current_root="$(gaia_resolve_tree_root 2>/dev/null)"
if [ -z "$current_root" ]; then
  log "not a git repo"
  exit 0
fi

if [ "$main_root" = "$current_root" ]; then
  log "not a linked worktree"
  exit 0
fi

worktree_root="$current_root"
timestamp="$(date +%Y%m%d-%H%M%S)"

# ---------- ensure the main-side target exists (so the symlink doesn't dangle) ----------
mkdir -p "$main_root/.gaia/local" 2>/dev/null

# ---------- helper: link one path ----------
# $1 - relative path (e.g. ".gaia/local/setup-state.json")
# $2 - parent dir on the worktree side that must exist (e.g. ".gaia/local")
link_one() {
  relative_path="$1"
  parent_relative_path="$2"
  link_path="$worktree_root/$relative_path"
  target="$main_root/$relative_path"

  # Ensure the worktree-side parent exists for the symlink we're about to
  # create. (`.gaia/local/` and `.gaia/` may not exist on a fresh worktree.)
  mkdir -p "$worktree_root/$parent_relative_path" 2>/dev/null

  # Already a symlink?
  if [ -L "$link_path" ]; then
    existing="$(readlink "$link_path" 2>/dev/null)"
    if [ "$existing" = "$target" ]; then
      log "already-linked: $link_path"
      return 0
    fi
    # Wrong target; back up the broken/incorrect symlink.
    backup="$link_path.bak.$timestamp"
    if mv "$link_path" "$backup" 2>/dev/null; then
      if ln -s "$target" "$link_path" 2>/dev/null; then
        log "linked-after-backup: $link_path (backup: $backup)"
      else
        log "failed: $link_path: ln -s after backup failed"
      fi
    else
      log "failed: $link_path: mv to backup failed"
    fi
    return 0
  fi

  # Plain file / directory present?
  if [ -e "$link_path" ]; then
    backup="$link_path.bak.$timestamp"
    if mv "$link_path" "$backup" 2>/dev/null; then
      if ln -s "$target" "$link_path" 2>/dev/null; then
        log "linked-after-backup: $link_path (backup: $backup)"
      else
        log "failed: $link_path: ln -s after backup failed"
      fi
    else
      log "failed: $link_path: mv to backup failed"
    fi
    return 0
  fi

  # Missing: create the symlink.
  if ln -s "$target" "$link_path" 2>/dev/null; then
    log "linked: $link_path"
  else
    log "failed: $link_path: ln -s failed (symlink permission?)"
  fi
}

# The one shared path: .gaia/local itself. parent_relative_path is ".gaia" (the parent
# directory that must exist on the worktree side before the symlink lands).
link_one ".gaia/local" ".gaia"

# The notebook root needs its own link: it is a gitignored root folder, empty
# in every linked worktree, so anything written there would vanish with the
# worktree. It is created on main only when git ignores it, because an
# unignored folder would surface as untracked files in the main checkout.
if git -C "$main_root" check-ignore -q .notebook 2>/dev/null; then
  mkdir -p "$main_root/.notebook" 2>/dev/null
  link_one ".notebook" "."
else
  log "skipped: .notebook is not gitignored in $main_root; add a .notebook line to its .gitignore"
fi

# ---------- share gitignored .env / .env.* files ----------
# Vite (`pnpm dev`) and Playwright's dotenv `config()` read .env / .env.* from
# the app's own directory. They are gitignored, so a fresh worktree has none;
# symlink whatever the main checkout holds so the worktree app sees the same
# secrets. .env.example is committed (already present in the worktree) and is
# never linked.

# link_env_files_in <package-path-or-.>: links the env files directly under one
# directory of the main checkout into the same directory of the worktree.
link_env_files_in() {
  local package_path="$1" env_file base prefix=""
  local re='^\.env(\.[A-Za-z0-9_-]+)*$'
  if [ "$package_path" != "." ]; then
    prefix="$package_path/"
    # A branch that predates the package has no such directory; creating one
    # here would leave a stray directory holding only links.
    [ -d "$worktree_root/$package_path" ] || return 0
  fi
  for env_file in "$main_root/$prefix".env "$main_root/$prefix".env.*; do
    [ -e "$env_file" ] || continue
    base="$(basename "$env_file")"
    [ "$base" = ".env.example" ] && continue
    [[ "$base" =~ $re ]] || continue   # as is_dotenv_path in .claude/hooks/lib/sensitive-paths.sh, but case-sensitive
    link_one "$prefix$base" "$package_path"
  done
}

link_env_files() {
  local package_name package_path packages_status=0
  link_env_files_in "."

  # shellcheck disable=SC1091
  if ! source "$script_directory/../../.claude/hooks/lib/gaia-packages.sh" 2>/dev/null; then
    log "failed: $worktree_root/.gaia/packages.json: gaia-packages library is missing; linked root env files only"
    return 0
  fi
  gaia_packages_load "$worktree_root" || packages_status=$?
  if [ "$packages_status" -ne 0 ]; then
    log "failed: $worktree_root/.gaia/packages.json: $GAIA_PACKAGES_ERROR"
    return 0
  fi
  while IFS=$'\t' read -r package_name package_path; do
    [ -n "$package_name" ] || continue
    [ "$package_path" = "." ] && continue
    link_env_files_in "$package_path"
  done <<<"$(gaia_packages_list)"
}

link_env_files

# ---------- allow GAIA's own state through the links ----------
# Claude Code checks a path that goes through a symlink twice, as requested and
# as resolved, and prompts (auto mode included) when the resolved file is
# outside the working directories unless an allow rule matches both. After
# EnterWorktree the main checkout's .gaia/local and .notebook are outside them,
# and permissions.additionalDirectories does not carry over, so every GAIA
# pre-clear, mkdir or cp through a worktree link would prompt. Edit and Read
# allow rules naming both spellings clear it, for subagents too. They go in the
# main checkout's .claude/settings.local.json, the local settings file Claude
# Code reads inside worktrees, because they carry this machine's absolute path.
# The file is the user's: rules are merged in, never rewritten, and a file that
# is not a JSON object with an array permissions.allow is left untouched. Hook
# denies still apply over them.
grant_state_permissions() {
  local settings_file="$main_root/.claude/settings.local.json" rules temporary_file
  local state_paths=(".gaia/local")
  [ -L "$worktree_root/.notebook" ] && state_paths+=(".notebook")

  if ! git -C "$main_root" check-ignore -q .claude/settings.local.json 2>/dev/null; then
    log "skipped: .claude/settings.local.json is not gitignored in $main_root; add it to its .gitignore"
    return 0
  fi
  if ! command -v jq >/dev/null 2>&1; then
    log "failed: $settings_file: jq not found"
    return 0
  fi

  rules="$(printf '%s\n' "${state_paths[@]}" | jq -R --arg main "$main_root" '
      [$main + "/" + ., $main + "/.claude/worktrees/*/" + .]' | jq -s '
      [add[] as $path | ("Edit", "Read") | "\(.)(/\($path)/**)"]')" || {
    log "failed: $settings_file: could not build the allow rules"
    return 0
  }

  if [ -L "$settings_file" ]; then
    log "skipped: $settings_file is a symlink; left untouched, add the allow rules to its target"
    return 0
  fi

  case "$worktree_root" in
    "$main_root/.claude/worktrees/"*) ;;
    *) log "uncovered: $worktree_root is outside $main_root/.claude/worktrees; its link spelling gets no allow rule" ;;
  esac

  # That file is in the autonomy protected set: while the switch is live the
  # sweep would restore it and park the run, so rules it lacks wait.
  # shellcheck disable=SC1091
  if source "$script_directory/autonomy-lib.sh" 2>/dev/null && autonomy_active "$main_root" &&
    ! jq -e --argjson rules "$rules" '($rules - (.permissions.allow // [])) == []' "$settings_file" >/dev/null 2>&1; then
    log "skipped: the autonomy switch is live; $settings_file gets its allow rules at a later provisioning"
    return 0
  fi

  if [ ! -e "$settings_file" ]; then
    mkdir -p "$main_root/.claude" 2>/dev/null
    printf '{}\n' >"$settings_file" 2>/dev/null || {
      log "failed: $settings_file: could not create it"
      return 0
    }
  fi

  if ! jq -e 'type == "object"
      and ((.permissions // {}) | type == "object")
      and ((.permissions.allow // []) | type == "array")' "$settings_file" >/dev/null 2>&1; then
    log "failed: $settings_file: not a JSON object with an array permissions.allow; left untouched"
    return 0
  fi

  if jq -e --argjson rules "$rules" '($rules - (.permissions.allow // [])) == []' "$settings_file" >/dev/null 2>&1; then
    log "already-allowed: $settings_file"
    return 0
  fi

  temporary_file="$(mktemp "$settings_file.XXXXXX" 2>/dev/null)" || {
    log "failed: $settings_file: could not create a temporary file"
    return 0
  }
  if jq --argjson rules "$rules" '
      .permissions = ((.permissions // {})
        | .allow = ((.allow // []) + ($rules - (.allow // []))))' \
      "$settings_file" >"$temporary_file" 2>/dev/null &&
    mv "$temporary_file" "$settings_file" 2>/dev/null; then
    log "allowed: $settings_file"
  else
    rm -f "$temporary_file"
    log "failed: $settings_file: could not write the allow rules"
  fi
}

grant_state_permissions

exit 0
