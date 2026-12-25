#!/usr/bin/env bash
# 13-shell-member-routing.sh
#
# Proves the shipped path classes label shell correctly on the release-scrubbed
# ADOPTER shape, where the maintainer classes are stripped. The staged bundle
# becomes a git repository with a bare origin, so the staged
# resolve-audit-members.sh and the staged path classifier resolve a base;
# every case runs on its own branch cut from main.
#
# Assertions, in order:
#   1. An adopter-authored shell script and bats suite changed on an ordinary
#      branch are labeled `audited`, by the resolver and the classifier.
#   2. A release-applying branch (VERSION bumped) that edits an owned
#      .gaia/scripts file, an owned hook and an owned .github/audit script,
#      adds a script only the head manifest lists, and deletes a script only
#      the base manifest lists: each changed path's armed label equals the
#      label it gets from the staged classes with the releaseSkip globs taken
#      out of `audited` and no owner-read globs, the owned .gaia/scripts file and hook are unlabeled,
#      and the resolver prints exactly the labels left. A control branch
#      without the VERSION bump that adds .gaia/scripts/my-tool.sh is audited.
#   3. A new hook and an adopter-authored composite-action script on an
#      ordinary branch are audited, the action script never `app`.
#   4. A release branch that changes an adopter script and an owned
#      .gaia/scripts file is audited, and the release-armed classifier
#      clears only the owned file.
#   5. Hand-editing an owned hook on an ordinary branch is audited; the same
#      edit on a branch that also bumps VERSION prints no label.
#   2b. Guard can fail (run on the assertion 2 branch): with releaseSkip
#      emptied in a scratch classes copy, the owned hook is audited again, so
#      the label comparison is not vacuous.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
source "$HERE/lib/lib.sh"

require_command jq "jq required for manifest edits"
require_command rsync "rsync required for staging build"

REPOSITORY="$(mktemp -d -t gaia-dist-shell-routing-XXXXXX)"
ORIGIN="$(mktemp -d -t gaia-dist-shell-routing-origin-XXXXXX)"
SCRATCH="$(mktemp -d -t gaia-dist-shell-routing-scratch-XXXXXX)"
trap 'rm -rf "$REPOSITORY" "$ORIGIN" "$SCRATCH"' EXIT

"$HERE/lib/build-staging.sh" "$REPOSITORY" \
  || { fail "build-staging failed"; exit 1; }

MANIFEST=".gaia/manifest.json"

# pick_owned PATTERN EXCLUDE: first owned manifest path matching the anchored
# extended-regex PATTERN and not the EXCLUDE one, chosen by class so no file
# name is hard-coded.
pick_owned() {
  jq -r '.files | to_entries[] | select(.value == "owned") | .key' "$REPOSITORY/$MANIFEST" \
    | grep -E "$1" | grep -vE "$2" | sort | head -n 1
}

# Files the resolver itself runs from, or that the audit machinery reads,
# are never edited or deleted so the edits cannot disturb the run.
MACHINERY='audit|resolve|scope|manifest|provision'
OWNED_SCRIPT="$(pick_owned '^\.gaia/scripts/[^/]+\.sh$' "$MACHINERY")"
OWNED_HOOK="$(pick_owned '^\.claude/hooks/[^/]+\.sh$' "$MACHINERY")"
DELETED_SCRIPT="$(pick_owned '^\.gaia/scripts/[^/]+\.sh$' "$MACHINERY|$(basename "${OWNED_SCRIPT:-none}")")"
OWNED_AUDIT_SCRIPT="$(pick_owned '^\.github/audit/[^/]+\.sh$' 'zzz-no-exclusion')"
for picked in "$OWNED_SCRIPT" "$OWNED_HOOK" "$DELETED_SCRIPT" "$OWNED_AUDIT_SCRIPT"; do
  [ -n "$picked" ] || { fail "the staged manifest lacks an owned shell file of an expected class"; exit 1; }
done

git init -q -b main "$REPOSITORY" || { fail "git init failed"; exit 1; }
git -C "$REPOSITORY" config user.email "test@example.com"
git -C "$REPOSITORY" config user.name "Distribution Test"
git -C "$REPOSITORY" config commit.gpgsign false
git init -q --bare -b main "$ORIGIN" || { fail "bare origin init failed"; exit 1; }
git -C "$REPOSITORY" remote add origin "$ORIGIN"

mkdir -p "$REPOSITORY/scripts" "$REPOSITORY/tests"
printf '#!/usr/bin/env bash\necho deploy\n' > "$REPOSITORY/scripts/deploy.sh"
printf '#!/usr/bin/env bats\n@test "deploys" {\n  [ 1 -eq 1 ]\n}\n' > "$REPOSITORY/tests/deploy.bats"
git -C "$REPOSITORY" add -A >/dev/null
git -C "$REPOSITORY" commit -q -m "baseline" || { fail "baseline commit failed"; exit 1; }
git -C "$REPOSITORY" push -q origin main || { fail "push to origin failed"; exit 1; }
git -C "$REPOSITORY" remote set-head origin main >/dev/null 2>&1 \
  || git -C "$REPOSITORY" fetch -q origin

RESOLVE_LABELS="$REPOSITORY/.gaia/scripts/resolve-audit-members.sh"
CLASSIFIER="$REPOSITORY/.claude/hooks/lib/audit-scope.sh"
CLASSES="$REPOSITORY/.gaia/audit/path-classes.json"
[ -f "$CLASSES" ] || { fail "the staged bundle ships no .gaia/audit/path-classes.json"; exit 1; }
if jq -e 'has("maintainerAudited") or has("maintainerExecutedWiki") or has("maintainerSpecialist")' "$CLASSES" >/dev/null; then
  fail "the staged path classes still hold a maintainer class"; exit 1
fi

start_branch() {
  git -C "$REPOSITORY" checkout -q main
  git -C "$REPOSITORY" checkout -q -b "$1"
}

commit_all() {
  git -C "$REPOSITORY" add -A >/dev/null
  git -C "$REPOSITORY" commit -q -m "$1"
}

append_line() {
  printf '# changed on branch\n' >> "$REPOSITORY/$1"
}

bump_version() {
  printf '2.99.0\n' > "$REPOSITORY/.gaia/VERSION"
}

resolved_labels() {
  bash "$RESOLVE_LABELS" --root "$REPOSITORY"
}

# labels CLASSES_FILE ARM_BASE [OWNER_FILE]: reads paths on stdin, prints
# "<path>\t<label|->" through the staged classifier, with the release context
# armed against ARM_BASE when it is non-empty. An OWNER_FILE replaces both
# owners the classifier reads `audited` globs from.
labels() {
  (
    # shellcheck source=/dev/null
    . "$CLASSIFIER"
    if [ -n "${3:-}" ]; then
      audit_scope_init "$REPOSITORY" "$1" "$3" "$3" 2>/dev/null
    else
      audit_scope_init "$REPOSITORY" "$1" 2>/dev/null
    fi
    [ -z "$2" ] || audit_scope_release_context "$REPOSITORY" "$2"
    audit_labels_for_paths
  )
}

label_of() {
  awk -F'\t' -v wanted="$2" '$1 == wanted { print $2 }' <<<"$1"
}

main_commit() {
  git -C "$REPOSITORY" rev-parse origin/main
}

# Classes copy with the releaseSkip globs taken out of `audited`: with no
# owners (an absent owner adds nothing), what a release-armed owned path falls
# through to, since the armed classifier skips the owner-read globs too.
ABSENT_OWNER="$SCRATCH/absent-owner"
CLASSES_WITHOUT_SKIPPED="$SCRATCH/classes-without-skipped.json"
jq '.audited -= .releaseSkip' "$CLASSES" > "$CLASSES_WITHOUT_SKIPPED"
[ "$(jq '.releaseSkip | length' "$CLASSES")" -gt 0 ] \
  || { fail "the staged path classes name no releaseSkip glob"; exit 1; }

# Classes copy with releaseSkip emptied (assertion 2b).
CLASSES_SKIP_DISABLED="$SCRATCH/classes-skip-disabled.json"
jq '.releaseSkip = []' "$CLASSES" > "$CLASSES_SKIP_DISABLED"

# --- Assertion 1: adopter shell and bats are audited -------------------------
start_branch adopter-shell
append_line scripts/deploy.sh
append_line tests/deploy.bats
commit_all "edit adopter shell"
resolved="$(resolved_labels)"
[ "$resolved" = audited ] \
  || { fail "adopter scripts/deploy.sh and tests/deploy.bats were not labeled audited (got: $resolved)"; exit 1; }
adopter_labels="$(printf '%s\n' scripts/deploy.sh tests/deploy.bats | labels "$CLASSES" "$(main_commit)")"
for expected in scripts/deploy.sh tests/deploy.bats; do
  [ "$(label_of "$adopter_labels" "$expected")" = audited ] \
    || { fail "$expected label is '$(label_of "$adopter_labels" "$expected")', expected audited"; exit 1; }
done

# --- Assertion 2: a release branch clears the owned paths ---------------------
start_branch release-applying
bump_version
append_line "$OWNED_SCRIPT"
append_line "$OWNED_HOOK"
append_line "$OWNED_AUDIT_SCRIPT"
printf '#!/usr/bin/env bash\n' > "$REPOSITORY/.gaia/scripts/new-gaia-tool.sh"
git -C "$REPOSITORY" rm -q "$DELETED_SCRIPT"
jq '.files[".gaia/scripts/new-gaia-tool.sh"] = "owned" | del(.files[$deleted])' --arg deleted "$DELETED_SCRIPT" \
  "$REPOSITORY/$MANIFEST" > "$SCRATCH/head-manifest.json"
cp "$SCRATCH/head-manifest.json" "$REPOSITORY/$MANIFEST"
commit_all "apply a release"
base_commit="$(main_commit)"
release_paths="$OWNED_SCRIPT
$OWNED_HOOK
$OWNED_AUDIT_SCRIPT
.gaia/scripts/new-gaia-tool.sh
$DELETED_SCRIPT"
armed_labels="$(printf '%s\n' "$release_paths" | labels "$CLASSES" "$base_commit")"
reference_labels="$(printf '%s\n' "$release_paths" | labels "$CLASSES_WITHOUT_SKIPPED" "" "$ABSENT_OWNER")"
while IFS= read -r changed_path; do
  armed_label="$(label_of "$armed_labels" "$changed_path")"
  reference_label="$(label_of "$reference_labels" "$changed_path")"
  if [ "$armed_label" != "$reference_label" ]; then
    fail "release branch path $changed_path label '$armed_label' differs from the label without the skipped globs '$reference_label'"; exit 1
  fi
done <<<"$release_paths"
for cleared in "$OWNED_SCRIPT" "$OWNED_HOOK"; do
  [ "$(label_of "$armed_labels" "$cleared")" = - ] \
    || { fail "release branch path $cleared is still labeled '$(label_of "$armed_labels" "$cleared")'"; exit 1; }
done
expected_resolved="$(printf '%s\n' "$armed_labels" | awk -F'\t' '$2 != "-" { print $2 }' | LC_ALL=C sort -u)"
resolved="$(resolved_labels)"
[ "$resolved" = "$expected_resolved" ] \
  || { fail "the release branch resolved '$resolved', the classifier's labels are '$expected_resolved'"; exit 1; }

# --- Assertion 2b (on the same branch): the comparison can fail ----
disabled_labels="$(printf '%s\n' "$release_paths" | labels "$CLASSES_SKIP_DISABLED" "$base_commit")"
if [ "$(label_of "$disabled_labels" "$OWNED_HOOK")" != audited ]; then
  fail "guard-can-fail: with releaseSkip emptied the owned hook is not audited, so the label comparison above proves nothing"; exit 1
fi

# Control: no VERSION bump, a new .gaia/scripts file is audited.
start_branch ordinary-control
printf '#!/usr/bin/env bash\n' > "$REPOSITORY/.gaia/scripts/my-tool.sh"
commit_all "add an adopter tool under .gaia/scripts"
resolved="$(resolved_labels)"
[ "$resolved" = audited ] \
  || { fail "control branch adding .gaia/scripts/my-tool.sh was not labeled audited (got: $resolved)"; exit 1; }
control_label="$(label_of "$(printf '.gaia/scripts/my-tool.sh\n' | labels "$CLASSES" "$(main_commit)")" ".gaia/scripts/my-tool.sh")"
[ "$control_label" = audited ] \
  || { fail "control path .gaia/scripts/my-tool.sh label is '$control_label', expected audited"; exit 1; }

# --- Assertion 3: new hook and composite-action script ----------------------
start_branch new-hook-and-action
mkdir -p "$REPOSITORY/.github/actions/setup"
printf '#!/usr/bin/env bash\n' > "$REPOSITORY/.claude/hooks/my-guard.sh"
printf '#!/usr/bin/env bash\n' > "$REPOSITORY/.github/actions/setup/run.sh"
commit_all "add a hook and a composite-action script"
resolved="$(resolved_labels)"
[ "$resolved" = audited ] \
  || { fail "a new hook and action script were not labeled audited (got: $resolved)"; exit 1; }
hook_action_labels="$(printf '%s\n' ".claude/hooks/my-guard.sh" ".github/actions/setup/run.sh" | labels "$CLASSES" "$(main_commit)")"
for adopter_path in .claude/hooks/my-guard.sh .github/actions/setup/run.sh; do
  [ "$(label_of "$hook_action_labels" "$adopter_path")" = audited ] \
    || { fail "$adopter_path label is '$(label_of "$hook_action_labels" "$adopter_path")', expected audited"; exit 1; }
done

# --- Assertion 4: mixed release branch clears only the owned script ---------
start_branch release-mixed
bump_version
append_line scripts/deploy.sh
append_line "$OWNED_SCRIPT"
commit_all "release plus adopter edit"
resolved="$(resolved_labels)"
[ "$resolved" = audited ] \
  || { fail "mixed release branch was not labeled audited (got: $resolved)"; exit 1; }
mixed_labels="$(printf '%s\n' scripts/deploy.sh "$OWNED_SCRIPT" | labels "$CLASSES" "$(main_commit)")"
[ "$(label_of "$mixed_labels" scripts/deploy.sh)" = audited ] \
  || { fail "scripts/deploy.sh on the mixed release branch is not audited"; exit 1; }
[ "$(label_of "$mixed_labels" "$OWNED_SCRIPT")" = - ] \
  || { fail "$OWNED_SCRIPT on the mixed release branch is still labeled"; exit 1; }

# --- Assertion 5: hand-editing an owned hook ---------------------------------
start_branch hand-edit-hook
append_line "$OWNED_HOOK"
commit_all "hand-edit an owned hook"
resolved="$(resolved_labels)"
[ "$resolved" = audited ] \
  || { fail "hand-editing $OWNED_HOOK on an ordinary branch was not labeled audited (got: $resolved)"; exit 1; }
start_branch hand-edit-hook-release
bump_version
append_line "$OWNED_HOOK"
commit_all "the same edit on a release branch"
resolved="$(resolved_labels)"
[ -z "$resolved" ] \
  || { fail "the same hook edit on a VERSION-bumping branch was labeled (got: $resolved)"; exit 1; }

pass "shell path labels hold on the staged adopter bundle, release skip included"
