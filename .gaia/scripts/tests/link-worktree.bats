#!/usr/bin/env bats
#
# SC2010 is intentional file-wide: the *.bak.<timestamp> backup filenames the
# assertions below match are test-created with no special characters, so
# `ls | grep` cannot hit its unsafe-filename failure mode here.
# shellcheck disable=SC2010
#
# Bats suite for .gaia/scripts/link-worktree.sh (SPEC-005 task-link-script).
#
# A linked worktree's whole .gaia/local is ONE symlink to the main checkout's
# own .gaia/local (SPEC-061's cutover); every registry-declared entry lives
# under that one shared directory now, so this suite proves the single
# symlink and its write-through, not a per-path enumeration.
#
# Each test gets a fresh tmp directory containing a main checkout + a linked
# worktree (mirrors the SPEC-004 setupWorktreeSandbox helper, in bash).

setup() {
  # Resolve the script under test relative to this file (repo-root agnostic).
  SCRIPT_DIRECTORY="$(cd "$(dirname "$BATS_TEST_FILENAME")/.." && pwd)"
  SCRIPT="$SCRIPT_DIRECTORY/link-worktree.sh"
  . "$BATS_TEST_DIRNAME/../../tests/hooks/helpers/package-fixture.sh"

  # Canonicalize via `pwd -P` because macOS resolves /var -> /private/var
  # inside `git rev-parse`, and the script reports absolute paths from the
  # canonical form. We compare against those reports byte-for-byte.
  TEMPORARY_ROOT_RAW="$(mktemp -d "${TMPDIR:-/tmp}/gaia-link-wt-XXXXXX")"
  TEMPORARY_ROOT="$(cd "$TEMPORARY_ROOT_RAW" && pwd -P)"
  MAIN="$TEMPORARY_ROOT/main"
  LINKED="$TEMPORARY_ROOT/linked"

  # Git identity for commits inside the sandbox (CI without a configured user).
  export GIT_AUTHOR_NAME="GAIA Test"
  export GIT_AUTHOR_EMAIL="gaia-test@example.com"
  export GIT_COMMITTER_NAME="GAIA Test"
  export GIT_COMMITTER_EMAIL="gaia-test@example.com"

  mkdir -p "$MAIN"
  git -C "$MAIN" init -q
  git -C "$MAIN" commit --allow-empty -q -m "init"
  git -C "$MAIN" worktree add -q "$LINKED" -b "feature/test"
}

teardown() {
  if [ -n "$TEMPORARY_ROOT" ] && [ -d "$TEMPORARY_ROOT" ]; then
    # Clean the linked worktree first so git doesn't complain.
    git -C "$MAIN" worktree remove --force "$LINKED" 2>/dev/null || true
    rm -rf "$TEMPORARY_ROOT"
  fi
  if [ -n "$TEMPORARY_ROOT_RAW" ] && [ "$TEMPORARY_ROOT_RAW" != "$TEMPORARY_ROOT" ] && [ -d "$TEMPORARY_ROOT_RAW" ]; then
    rm -rf "$TEMPORARY_ROOT_RAW"
  fi
}

# Run the script with cwd set to $1.
run_in() {
  ( cd "$1" && bash "$SCRIPT" )
}

# ---------- 1. Fresh worktree, no pre-existing files ----------
@test "fresh worktree: creates the one .gaia/local symlink" {
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ -L "$LINKED/.gaia/local" ]
  [ "$(readlink "$LINKED/.gaia/local")" = "$MAIN/.gaia/local" ]

  # Exactly one "linked:" log line, naming .gaia/local itself -- not a
  # per-entry enumeration.
  linked_lines="$(grep -c '^linked: ' <<<"$output")"
  [ "$linked_lines" -eq 1 ]
  [[ "$output" == *"linked: $LINKED/.gaia/local"* ]] || return 1
}

@test "fresh worktree: .gaia gets exactly one child, local, and it is the symlink" {
  run run_in "$LINKED"
  [ "$status" -eq 0 ]

  entries="$(find "$LINKED/.gaia" -maxdepth 1 -mindepth 1 | sort)"
  [ "$entries" = "$LINKED/.gaia/local" ]
  [ -L "$LINKED/.gaia/local" ]
}

# ---------- 2. Already-linked worktree (idempotent) ----------
@test "already-linked: re-running is a no-op with no backups" {
  run_in "$LINKED"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]

  [ -L "$LINKED/.gaia/local" ]

  # No backup files anywhere.
  run bash -c "find '$LINKED' -name '*.bak.*' -print"
  [ -z "$output" ]

  # Logged "already-linked".
  run run_in "$LINKED"
  [[ "$output" == *"already-linked: $LINKED/.gaia/local"* ]] || return 1
}

# ---------- 3. Worktree with a pre-existing plain .gaia/local ----------
# bats test_tags=protected
@test "pre-existing plain .gaia/local: backed up whole, then symlinked" {
  # A real (non-symlink) .gaia/local with content, as a worktree used before
  # this cutover would have (per-tree entries as real directories under it).
  mkdir -p "$LINKED/.gaia/local/worthiness-ledger"
  printf 'stale-content' > "$LINKED/.gaia/local/worthiness-ledger/worthiness.jsonl"

  run run_in "$LINKED"
  [ "$status" -eq 0 ]

  [ -L "$LINKED/.gaia/local" ]

  backup_name="$(ls "$LINKED/.gaia/" | grep '^local\.bak\.')"
  [ -n "$backup_name" ]
  [ "$(cat "$LINKED/.gaia/$backup_name/worthiness-ledger/worthiness.jsonl")" = "stale-content" ]

  [[ "$output" == *"linked-after-backup: $LINKED/.gaia/local"* ]] || return 1
}

# ---------- 4. Worktree with broken symlink (target does not exist) ----------
@test "broken .gaia/local symlink: backed up and replaced" {
  mkdir -p "$LINKED/.gaia"
  ln -s "/nonexistent/path/local" "$LINKED/.gaia/local"

  run run_in "$LINKED"
  [ "$status" -eq 0 ]

  # The path is now a symlink to the canonical target.
  [ -L "$LINKED/.gaia/local" ]
  [ "$(readlink "$LINKED/.gaia/local")" = "$MAIN/.gaia/local" ]

  # The broken symlink got renamed to a .bak file (which is itself still a
  # broken symlink; `mv` of a symlink moves the link, not the target).
  backup_name="$(ls "$LINKED/.gaia/" | grep '^local\.bak\.')"
  [ -n "$backup_name" ]
  [ -L "$LINKED/.gaia/$backup_name" ]
  [ "$(readlink "$LINKED/.gaia/$backup_name")" = "/nonexistent/path/local" ]

  [[ "$output" == *"linked-after-backup: $LINKED/.gaia/local"* ]] || return 1
}

# ---------- 5. Main-checkout invocation ----------
@test "main checkout: emits 'not a linked worktree' and creates no .gaia/local" {
  run run_in "$MAIN"
  [ "$status" -eq 0 ]
  [[ "$output" == *"not a linked worktree"* ]] || return 1

  # Nothing created in main by this no-op invocation.
  [ ! -e "$MAIN/.gaia/local" ]
}

# ---------- 6. Main checkout missing .gaia/local ----------
@test "main missing .gaia/local: creates it (a real dir) before symlinking" {
  [ ! -e "$MAIN/.gaia/local" ]

  run run_in "$LINKED"
  [ "$status" -eq 0 ]

  # Main-side target now exists, as a real directory (never a symlink).
  [ -d "$MAIN/.gaia/local" ]
  [ ! -L "$MAIN/.gaia/local" ]

  # The worktree's symlink resolves (no dangling).
  [ -L "$LINKED/.gaia/local" ]
  [ -d "$LINKED/.gaia/local" ]
}

# ---------- 7. Symlink-permission failure (simulated) ----------
@test "ln -s failure: logs failed and exits 0 anyway" {
  # Shadow `ln` with a failing version on PATH.
  fake_bin="$TEMPORARY_ROOT/fake-bin"
  mkdir -p "$fake_bin"
  cat > "$fake_bin/ln" <<'FAKE'
#!/bin/sh
echo "fake ln: permission denied" >&2
exit 1
FAKE
  chmod +x "$fake_bin/ln"

  PATH="$fake_bin:$PATH" run bash -c "cd '$LINKED' && bash '$SCRIPT'"

  [ "$status" -eq 0 ]
  [[ "$output" == *"failed: $LINKED/.gaia/local"* ]] || return 1

  # The symlink was NOT created (since ln was sabotaged).
  [ ! -L "$LINKED/.gaia/local" ]
}

# ---------- 8. Non-git cwd ----------
@test "not a git repo: logs and exits 0" {
  nogit="$TEMPORARY_ROOT/nogit"
  mkdir -p "$nogit"

  run run_in "$nogit"
  [ "$status" -eq 0 ]
  [[ "$output" == *"not a git repo"* ]] || return 1
}

# ---------- 9. Write-through: a per-tree-keyed write from the worktree ----------
# lands in the main checkout, because .gaia/local is now the SAME physical
# directory reached from either side, not a per-entry symlink into it.
@test "write-through: a keyed worthiness-ledger write on the worktree side lands in the main checkout" {
  run run_in "$LINKED"
  [ "$status" -eq 0 ]

  [ -L "$LINKED/.gaia/local" ]
  [ "$(readlink "$LINKED/.gaia/local")" = "$MAIN/.gaia/local" ]

  mkdir -p "$LINKED/.gaia/local/worthiness-ledger/deadbeefdeadbeef"
  printf '%s\n' '{"total":42}' >> "$LINKED/.gaia/local/worthiness-ledger/deadbeefdeadbeef/worthiness.jsonl"
  [ -f "$MAIN/.gaia/local/worthiness-ledger/deadbeefdeadbeef/worthiness.jsonl" ]
  [ "$(cat "$MAIN/.gaia/local/worthiness-ledger/deadbeefdeadbeef/worthiness.jsonl")" = '{"total":42}' ]
}

# ---------- 9b. Codify decline ledger durability (write-through to main) ----------
@test "codify declines: a decline written on the worktree side lands in the main checkout" {
  run run_in "$LINKED"
  [ "$status" -eq 0 ]

  mkdir -p "$LINKED/.gaia/local/codify"
  printf '%s\n' '{"version":1,"declines":[{"finding_class":"x"}]}' > "$LINKED/.gaia/local/codify/declines.json"
  [ -f "$MAIN/.gaia/local/codify/declines.json" ]
  [ "$(cat "$MAIN/.gaia/local/codify/declines.json")" = '{"version":1,"declines":[{"finding_class":"x"}]}' ]
}

@test "env files: fresh worktree shares .env and .env.local, skips .env.example" {
  printf 'ENV_VAR=main' > "$MAIN/.env"
  printf 'LOCAL_VAR=local' > "$MAIN/.env.local"
  printf 'EXAMPLE_VAR=example' > "$MAIN/.env.example"

  run run_in "$LINKED"
  [ "$status" -eq 0 ]

  [ -L "$LINKED/.env" ]
  [ -L "$LINKED/.env.local" ]
  [ "$(readlink "$LINKED/.env")" = "$MAIN/.env" ]
  [ "$(readlink "$LINKED/.env.local")" = "$MAIN/.env.local" ]

  # .env.example is committed and already present as a plain file; never linked.
  [ ! -L "$LINKED/.env.example" ]

  # Content reads through the symlink.
  [ "$(cat "$LINKED/.env")" = "ENV_VAR=main" ]
}

@test "env files: no env files in main means no env symlinks, still exit 0" {
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ ! -L "$LINKED/.env" ]

  # The one .gaia/local symlink still exists (no regression from the env addition).
  [ -L "$LINKED/.gaia/local" ]
}

@test "env files: idempotent re-run logs already-linked with no backups" {
  printf 'ENV_VAR=main' > "$MAIN/.env"
  run_in "$LINKED"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  grep -qF -- "already-linked: $LINKED/.env" <<<"$output" || return 1

  run bash -c "find '$LINKED' -maxdepth 1 -name '.env.bak.*' -print"
  [ -z "$output" ]
}

@test "env files: pre-existing plain .env in worktree is backed up then linked" {
  printf 'ENV_VAR=main' > "$MAIN/.env"
  printf 'STRAY_VAR=stray' > "$LINKED/.env"

  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ -L "$LINKED/.env" ]

  backup_name="$(ls -a "$LINKED" | grep '^\.env\.bak\.')"
  [ -n "$backup_name" ]
  [ "$(cat "$LINKED/$backup_name")" = "STRAY_VAR=stray" ]

  grep -qF -- "linked-after-backup: $LINKED/.env" <<<"$output" || return 1
}

# ---------- 14. Runtime read-through: writes to main .env are visible via the symlink ----------
@test "env files: a write to main .env is visible via the worktree symlink" {
  printf 'ENV_VAR=main' > "$MAIN/.env"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]

  printf '\nAPPENDED_VAR=appended\n' >> "$MAIN/.env"
  grep -qF -- "APPENDED_VAR=appended" "$LINKED/.env" || return 1
}

@test "env files: editor cruft under .env.* glob is rejected by the regex guard" {
  printf 'ENV_VAR=main' > "$MAIN/.env"
  printf 'STRAY_CRUFT=1' > "$MAIN/.env.local~"

  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ -L "$LINKED/.env" ]

  # The cruft is NOT linked: fails if the regex guard is dropped and the shell
  # links the raw glob match.
  [ ! -L "$LINKED/.env.local~" ]
}

# ---------- Package env files (the registry's packages, built-in default `web`) ----------

# write_literal_descriptor <path> <name>: a minimal valid descriptor, written
# literally so a fixture never copies the live file.
write_literal_descriptor() {
  cat > "$1" <<JSON
{
  "schemaVersion": 1,
  "name": "$2",
  "globs": {
    "unitTests": ["app/**/*.test.ts"],
    "strictCandidates": ["app/utils/**"],
    "emergentTests": ["app/**/*.test.tsx"],
    "preCommitSource": ["app/**"],
    "doctorConfigs": ["doctor.config.*"],
    "dependencyManifests": ["package.json"]
  },
  "wiki": {"sourcePaths": ["app/"], "inventoryPaths": [], "flowPaths": []}
}
JSON
}

@test "package env files: apps/web/.env and apps/web/.env.local are linked, apps/web/.env.example is not" {
  mkdir -p "$MAIN/apps/web" "$LINKED/apps/web"
  printf 'ENV_VAR=main' > "$MAIN/apps/web/.env"
  printf 'LOCAL_VAR=local' > "$MAIN/apps/web/.env.local"
  printf 'EXAMPLE_VAR=example' > "$MAIN/apps/web/.env.example"
  printf 'EXAMPLE_VAR=example' > "$LINKED/apps/web/.env.example"
  write_builtin_descriptor "$LINKED"

  run run_in "$LINKED"
  [ "$status" -eq 0 ]

  [ -L "$LINKED/apps/web/.env" ]
  [ -L "$LINKED/apps/web/.env.local" ]
  [ "$(readlink "$LINKED/apps/web/.env")" = "$MAIN/apps/web/.env" ]
  [ "$(readlink "$LINKED/apps/web/.env.local")" = "$MAIN/apps/web/.env.local" ]
  [ ! -L "$LINKED/apps/web/.env.example" ]
  [ "$(cat "$LINKED/apps/web/.env")" = "ENV_VAR=main" ]
}

@test "package env files: root and package env files are both linked in one run" {
  mkdir -p "$MAIN/apps/web" "$LINKED/apps/web"
  printf 'ROOT_VAR=root' > "$MAIN/.env"
  printf 'PKG_VAR=pkg' > "$MAIN/apps/web/.env"
  write_builtin_descriptor "$LINKED"

  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ "$(readlink "$LINKED/.env")" = "$MAIN/.env" ]
  [ "$(readlink "$LINKED/apps/web/.env")" = "$MAIN/apps/web/.env" ]
}

@test "package env files: a re-run is idempotent with no backups" {
  mkdir -p "$MAIN/apps/web" "$LINKED/apps/web"
  printf 'PKG_VAR=pkg' > "$MAIN/apps/web/.env"
  write_builtin_descriptor "$LINKED"
  run_in "$LINKED"

  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  grep -qF -- "already-linked: $LINKED/apps/web/.env" <<<"$output" || return 1
  run bash -c "find '$LINKED/apps/web' -name '*.bak.*' -print"
  [ -z "$output" ]
}

@test "package env files: a worktree whose branch has no package directory, so no descriptor, logs it and gets none created" {
  mkdir -p "$MAIN/apps/web"
  printf 'PKG_VAR=pkg' > "$MAIN/apps/web/.env"
  [ ! -e "$LINKED/apps/web" ]

  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ ! -e "$LINKED/apps/web" ] || return 1
  grep -qF -- "gaia-packages: apps/web/gaia.package.json is missing" <<<"$output"
}

@test "package env files: a registry path other than frontend is linked too" {
  mkdir -p "$LINKED/.gaia" "$MAIN/apps/web" "$LINKED/apps/web"
  printf '[{"name":"web","path":"apps/web"}]\n' > "$LINKED/.gaia/packages.json"
  write_literal_descriptor "$LINKED/apps/web/gaia.package.json" web
  printf 'WEB_VAR=web' > "$MAIN/apps/web/.env"

  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ "$(readlink "$LINKED/apps/web/.env")" = "$MAIN/apps/web/.env" ]
}

@test "package env files: a malformed registry logs the gaia-packages message, still links root env files, exits 0" {
  mkdir -p "$MAIN/apps/web" "$LINKED/apps/web" "$LINKED/.gaia"
  printf 'ROOT_VAR=root' > "$MAIN/.env"
  printf 'PKG_VAR=pkg' > "$MAIN/apps/web/.env"
  printf 'not json' > "$LINKED/.gaia/packages.json"

  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ -L "$LINKED/.env" ] || return 1
  [ ! -e "$LINKED/apps/web/.env" ] || return 1
  grep -qF -- "failed: $LINKED/.gaia/packages.json: gaia-packages: .gaia/packages.json is malformed" <<<"$output"
}

# ---------- notebook root link ----------
# The notebook link is made only when the main checkout's .gitignore ignores
# .notebook, so these fixtures write that line first.

@test "notebook: a linked worktree gets .notebook linked to main's, and main's is created" {
  printf '.notebook\n' >"$MAIN/.gitignore"
  [ ! -e "$MAIN/.notebook" ]
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ -d "$MAIN/.notebook" ]
  [ -L "$LINKED/.notebook" ]
  [ "$(readlink "$LINKED/.notebook")" = "$MAIN/.notebook" ]
  [[ "$output" == *"linked: $LINKED/.notebook"* ]] || return 1
}

@test "notebook: a write through the worktree link lands in main" {
  printf '.notebook\n' >"$MAIN/.gitignore"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  mkdir -p "$LINKED/.notebook/research/x"
  printf 'note\n' >"$LINKED/.notebook/research/x/a.md"
  [ "$(cat "$MAIN/.notebook/research/x/a.md")" = "note" ]
}

@test "notebook: .notebook missing from the main .gitignore creates neither the link nor main's folder, and the log names the line" {
  printf 'node_modules\n' >"$MAIN/.gitignore"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ ! -e "$MAIN/.notebook" ]
  [ ! -e "$LINKED/.notebook" ]
  [ ! -L "$LINKED/.notebook" ]
  [[ "$output" == *"add a .notebook line to its .gitignore"* ]] || return 1
  [ -L "$LINKED/.gaia/local" ]
}

@test "notebook: a pre-existing plain worktree .notebook is backed up to .notebook.bak.<ts> and replaced by the link" {
  printf '.notebook\n' >"$MAIN/.gitignore"
  mkdir -p "$LINKED/.notebook"
  printf 'stale\n' >"$LINKED/.notebook/keep.md"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ -L "$LINKED/.notebook" ]
  [ "$(readlink "$LINKED/.notebook")" = "$MAIN/.notebook" ]
  backup="$(ls -A "$LINKED" | grep '^\.notebook\.bak\.' | head -1)"
  [ -n "$backup" ]
  [ "$(cat "$LINKED/$backup/keep.md")" = "stale" ]
  [[ "$output" == *"linked-after-backup: $LINKED/.notebook"* ]] || return 1
}

@test "notebook: a second run reports already-linked" {
  printf '.notebook\n' >"$MAIN/.gitignore"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [[ "$output" == *"already-linked: $LINKED/.notebook"* ]] || return 1
  count="$(ls -A "$LINKED" | grep -c '^\.notebook\.bak\.' || true)"
  [ "$count" -eq 0 ]
}

@test "notebook: a main-checkout run creates no .notebook" {
  printf '.notebook\n' >"$MAIN/.gitignore"
  run run_in "$MAIN"
  [ "$status" -eq 0 ]
  [ ! -e "$MAIN/.notebook" ]
}

# ---------- state allow rules in the main checkout's settings.local.json ----------
# Claude Code prompts for a path that resolves through a worktree link to the
# main checkout unless an allow rule matches both spellings, so the linker
# merges Edit and Read rules for each linked state path into the main
# checkout's local settings. The file is the user's: these prove it is merged,
# never rewritten, and left alone when it is not GAIA's to change.

expected_state_rules() {
  local path
  for path in "$@"; do
    printf 'Edit(/%s/%s/**)\nRead(/%s/%s/**)\n' "$MAIN" "$path" "$MAIN" "$path"
    printf 'Edit(/%s/.claude/worktrees/*/%s/**)\nRead(/%s/.claude/worktrees/*/%s/**)\n' "$MAIN" "$path" "$MAIN" "$path"
  done
}

@test "state rules: a gitignored, missing settings.local.json is created with exactly the rules for each linked path" {
  printf '.notebook\n.claude/settings.local.json\n' >"$MAIN/.gitignore"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [[ "$output" == *"allowed: $MAIN/.claude/settings.local.json"* ]] || return 1
  [ "$(jq -r '.permissions.allow[]' "$MAIN/.claude/settings.local.json" | sort)" = "$(expected_state_rules .gaia/local .notebook | sort)" ]
  [ "$(jq -r '.permissions.allow | length' "$MAIN/.claude/settings.local.json")" -eq 8 ]
}

@test "state rules: an unlinked .notebook gets no rule" {
  printf '.claude/settings.local.json\n' >"$MAIN/.gitignore"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ "$(jq -r '.permissions.allow[]' "$MAIN/.claude/settings.local.json" | sort)" = "$(expected_state_rules .gaia/local | sort)" ]
}

@test "state rules: existing keys and allow entries are kept and a re-run adds no duplicate" {
  printf '.claude/settings.local.json\n' >"$MAIN/.gitignore"
  mkdir -p "$MAIN/.claude"
  local settings="$MAIN/.claude/settings.local.json"
  printf '{"skillOverrides":{"x":"off"},"permissions":{"allow":["Bash(ls:*)"],"deny":["Read(./secret)"]},"sandbox":{"enabled":false}}\n' >"$settings"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ "$(jq -c '.skillOverrides' "$settings")" = '{"x":"off"}' ]
  [ "$(jq -c '.sandbox' "$settings")" = '{"enabled":false}' ]
  [ "$(jq -c '.permissions.deny' "$settings")" = '["Read(./secret)"]' ]
  [ "$(jq -r '.permissions.allow[0]' "$settings")" = 'Bash(ls:*)' ]
  [ "$(jq -r '.permissions.allow | length' "$settings")" -eq 5 ]
  before="$(cat "$settings")"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [[ "$output" == *"already-allowed: $settings"* ]] || return 1
  [ "$(cat "$settings")" = "$before" ]
}

@test "state rules: a malformed, non-object or non-array-allow settings.local.json is left untouched with a failed line" {
  printf '.claude/settings.local.json\n' >"$MAIN/.gitignore"
  mkdir -p "$MAIN/.claude"
  local settings="$MAIN/.claude/settings.local.json" content
  for content in '{"permissions": ' '["not", "an", "object"]' '{"permissions":{"allow":"Bash(ls:*)"}}'; do
    printf '%s\n' "$content" >"$settings"
    run run_in "$LINKED"
    [ "$status" -eq 0 ]
    [ "$(cat "$settings")" = "$content" ] || return 1
    [[ "$output" == *"failed: $settings: not a JSON object with an array permissions.allow; left untouched"* ]] || return 1
    [ -L "$LINKED/.gaia/local" ] || return 1
  done
  [ -z "$(ls -A "$MAIN/.claude" | grep -v '^settings\.local\.json$')" ]
}

# A tracked file, because git never ignores a tracked path, whatever the
# user's global git ignore (where Claude Code adds settings.local.json) says.
@test "state rules: a tracked settings.local.json is left unchanged with a skipped line" {
  mkdir -p "$MAIN/.claude"
  printf '{}\n' >"$MAIN/.claude/settings.local.json"
  git -C "$MAIN" add -f .claude/settings.local.json
  git -C "$MAIN" commit -q -m "track local settings"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ "$(cat "$MAIN/.claude/settings.local.json")" = '{}' ]
  [[ "$output" == *"skipped: .claude/settings.local.json is not gitignored in $MAIN"* ]] || return 1
}

@test "state rules: a symlinked settings.local.json is left a symlink with a skipped line" {
  printf '.claude/settings.local.json\n' >"$MAIN/.gitignore"
  mkdir -p "$MAIN/.claude"
  printf '{}\n' >"$MAIN/dotfiles-settings.json"
  ln -s "$MAIN/dotfiles-settings.json" "$MAIN/.claude/settings.local.json"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ -L "$MAIN/.claude/settings.local.json" ]
  [ "$(cat "$MAIN/dotfiles-settings.json")" = '{}' ]
  [[ "$output" == *"skipped: $MAIN/.claude/settings.local.json is a symlink"* ]] || return 1
}

@test "state rules: a dangling symlinked settings.local.json is skipped and its target is not created" {
  printf '.claude/settings.local.json\n' >"$MAIN/.gitignore"
  mkdir -p "$MAIN/.claude"
  ln -s "$MAIN/not-yet.json" "$MAIN/.claude/settings.local.json"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ -L "$MAIN/.claude/settings.local.json" ]
  [ ! -e "$MAIN/not-yet.json" ]
  [[ "$output" == *"skipped: $MAIN/.claude/settings.local.json is a symlink"* ]] || return 1
}

@test "state rules: a worktree outside <main>/.claude/worktrees logs that its link spelling gets no allow rule" {
  printf '.claude/settings.local.json\n' >"$MAIN/.gitignore"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [[ "$output" == *"uncovered: $LINKED is outside $MAIN/.claude/worktrees; its link spelling gets no allow rule"* ]] || return 1
}

@test "state rules: under a live autonomy switch the protected settings.local.json is not written" {
  printf '.claude/settings.local.json\n' >"$MAIN/.gitignore"
  mkdir -p "$MAIN/.claude" "$MAIN/.gaia/local/protected"
  local settings="$MAIN/.claude/settings.local.json"
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$MAIN/.gaia/local/protected/autonomy.json"

  echo "case: a missing file is not created"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ ! -e "$settings" ]
  [[ "$output" == *"skipped: the autonomy switch is live; $settings gets its allow rules at a later provisioning"* ]] || return 1

  echo "case: a file lacking the rules is left as it was"
  printf '{}\n' >"$settings"
  run run_in "$LINKED"
  [ "$status" -eq 0 ]
  [ "$(cat "$settings")" = '{}' ]
}

# bats test_tags=protected
@test "state rules: a live autonomy switch leaves settings.local.json byte-identical from every starting state" {
  printf '.notebook\n.claude/settings.local.json\n' >"$MAIN/.gitignore"
  mkdir -p "$MAIN/.claude" "$MAIN/.gaia/local/protected"
  local settings="$MAIN/.claude/settings.local.json" before="$TEMPORARY_ROOT/settings-before.json" case_name
  jq -n '{enabled: true, expires_at: (now + 3600 | todate), may_merge: false}' >"$MAIN/.gaia/local/protected/autonomy.json"

  for case_name in missing empty-object user-entries-without-rules one-rule-of-eight all-eight-rules; do
    echo "case: $case_name"
    rm -f "$settings" "$before"
    case "$case_name" in
      missing) ;;
      empty-object) printf '{}\n' >"$settings" ;;
      user-entries-without-rules)
        printf '{"permissions":{"allow":["Bash(ls:*)"],"deny":["Read(./secret)"]}}\n' >"$settings"
        ;;
      one-rule-of-eight)
        printf '{"permissions":{"allow":["Edit(/%s/.gaia/local/**)"]}}\n' "$MAIN" >"$settings"
        ;;
      all-eight-rules)
        expected_state_rules .gaia/local .notebook |
          jq -R . | jq -sc '{permissions: {allow: .}}' >"$settings"
        ;;
    esac
    [ ! -e "$settings" ] || cp "$settings" "$before"

    run run_in "$LINKED"
    [ "$status" -eq 0 ]
    [ -L "$LINKED/.gaia/local" ] || return 1

    if [ "$case_name" = missing ]; then
      [ ! -e "$settings" ] || return 1
      [ ! -L "$settings" ] || return 1
      [ -z "$(ls -A "$MAIN/.claude")" ] || return 1
    else
      cmp "$before" "$settings" || return 1
      [ "$(ls -A "$MAIN/.claude")" = settings.local.json ] || return 1
    fi

    # The refusal is named whenever rules are lacking, which also shows the
    # fixture's switch reads as live.
    if [ "$case_name" != all-eight-rules ]; then
      grep -qF -- "skipped: the autonomy switch is live; $settings gets its allow rules at a later provisioning" <<<"$output" || return 1
    fi
  done
}

@test "state rules: a main-checkout run writes no settings" {
  printf '.claude/settings.local.json\n' >"$MAIN/.gitignore"
  run run_in "$MAIN"
  [ "$status" -eq 0 ]
  [ ! -e "$MAIN/.claude/settings.local.json" ]
}
