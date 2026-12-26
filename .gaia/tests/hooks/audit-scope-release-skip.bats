#!/usr/bin/env bats
# The path classifier's release-change skip: an `audited` glob that is also in
# `releaseSkip` claims no manifest-`owned` file on a branch that changes
# .gaia/VERSION, and labels as before everywhere else.
#
# Fixtures come from .gaia/tests/helpers/release-skip-fixture.sh (its header
# names the classes and the branch kinds). Every case builds its repository in
# $BATS_TEST_TMPDIR; the lone-classifier case copies the library under test there too.
#
# Run under bash 5 (.claude/rules/bats-assertions.md):
#   bash .gaia/scripts/bats5.sh .gaia/tests/hooks/audit-scope-release-skip.bats
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  LIBRARY_DIRECTORY="$REPO_ROOT/.claude/hooks/lib"
  RESOLVER="$REPO_ROOT/.gaia/scripts/resolve-audit-members.sh"
  . "$REPO_ROOT/.gaia/tests/helpers/release-skip-fixture.sh"
  command -v jq >/dev/null 2>&1 || skip "jq required"
  FIXTURE="$BATS_TEST_TMPDIR/fixture"
  release_skip_init "$FIXTURE"
  CLASSES="$FIXTURE/.gaia/audit/path-classes.json"
  WITHOUT_SKIP="$BATS_TEST_TMPDIR/without-skip.json"
  release_skip_classes "$WITHOUT_SKIP" without-skip
}

# labels_with <library-directory> <root> <classes> <head> <merge-base-or-empty> <path>...:
# "<path>\t<label>" lines with the context armed against main.
labels_with() {
  bash -c '
    library="$1" root="$2" classes="$3" head="$4" merge_base="$5"; shift 5
    [ -z "${INNER_PATH:-}" ] || PATH="$INNER_PATH"
    . "$library/audit-scope.sh" || exit 9
    audit_scope_init "$root" "$classes" || exit 9
    audit_scope_release_context "$root" main "$head" "$merge_base"
    printf "%s\n" "$@" | audit_labels_for_paths
  ' _ "$@"
}

# label_of <path>: the label with the real library, the fixture classes, HEAD.
label_of() {
  labels_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$CLASSES" HEAD "" "$1" | cut -f2
}

# label_without_skip <path>: the label with releaseSkip emptied.
label_without_skip() {
  labels_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$WITHOUT_SKIP" HEAD "" "$1" | cut -f2
}

# state_with <library-directory> <root> <classes> [<head> [<merge-base>]]
state_with() {
  bash -c '
    [ -z "${INNER_PATH:-}" ] || PATH="$INNER_PATH"
    . "$1/audit-scope.sh" || exit 9
    audit_scope_init "$2" "$3" || exit 9
    audit_scope_release_context "$2" main "${4:-HEAD}" "${5:-}"
    audit_scope_release_context_state
  ' _ "$@"
}

resolve_labels() {
  "$RESOLVER" --root "$FIXTURE" --base "$(git -C "$FIXTURE" merge-base main HEAD)"
}

lines_of() {
  printf '%s\n' "$@"
}

# ---------- what enables the skip ----------------------------------------------

@test "the skip is enabled only by an audited glob that releaseSkip also names" {
  local classes="$BATS_TEST_TMPDIR/classes.json" row skip expected
  for row in \
    '["**/*.sh"]|disarmed not-requested' \
    '["**/*.py"]|disarmed no-release-skip' \
    '[]|disarmed no-release-skip'; do
    skip="${row%%|*}"
    expected="${row#*|}"
    printf '{"schema": 1, "audited": ["**/*.sh"], "releaseSkip": %s}\n' "$skip" > "$classes"
    run bash -c '. "$1"; audit_scope_init "$2" "$3" && audit_scope_release_context_state' _ "$LIBRARY_DIRECTORY/audit-scope.sh" "$FIXTURE" "$classes"
    [ "$status" -eq 0 ] || { echo "$skip: status $status"; return 1; }
    [ "$output" = "$expected" ] || { echo "$skip: got '$output', expected '$expected'"; return 1; }
  done
}

# ---------- release branch ---------------------------------------------------

# One fixture holds every row: the release rows run on the release branch, the
# audit-only row on its own branch cut from main.
@test "release branch drops the audited label from shipped shell" {
  local row path
  release_skip_branch "$FIXTURE" release
  for row in resolver labels audit-only; do
    echo "case: $row"
    case "$row" in
      resolver)
        run resolve_labels
        [ "$status" -eq 0 ]
        [ "$output" = app ]
        ;;
      labels)
        [ "$(state_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$CLASSES")" = "armed 5" ]
        # A skipped shipped file falls through to the classes it is in.
        for path in .gaia/scripts/gaia-tool.sh .claude/hooks/gaia-guard.sh .gaia/scripts/gaia-new.sh .gaia/scripts/gaia-retired.sh; do
          [ "$(label_of "$path")" = - ] || { echo "$path: $(label_of "$path")" >&2; return 1; }
          [ "$(label_without_skip "$path")" = audited ] || { echo "$path without skip: $(label_without_skip "$path")" >&2; return 1; }
        done
        [ "$(label_of .github/audit/gaia-audit.sh)" = app ]
        # A path in no manifest keeps the audited label on the same armed branch.
        [ "$(label_of scripts/unlisted.sh)" = audited ]
        ;;
      audit-only)
        # A release branch touching only an owned .github/audit script.
        git -C "$FIXTURE" checkout -q -b audit-only main
        printf '1.1.0\n' > "$FIXTURE/.gaia/VERSION"
        printf 'echo updated\n' > "$FIXTURE/.github/audit/gaia-audit.sh"
        git -C "$FIXTURE" commit -qam "update the shipped audit script"
        run resolve_labels
        [ "$status" -eq 0 ]
        [ "$output" = app ]
        ;;
    esac
  done
}

@test "in GAIA's own repository a version bump still audits the shipped hooks and scripts" {
  local path
  release_skip_branch "$FIXTURE" release
  for path in .gaia/scripts/gaia-tool.sh .claude/hooks/gaia-guard.sh; do
    echo "case: $path"
    [ "$(labels_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$REPO_ROOT/.gaia/audit/path-classes.json" HEAD "" "$path" | cut -f2)" = audited ]
  done
}

# The subjects are every hook and shell script GAIA's manifest ships, and the
# classes are GAIA's own. The release branch carries the real manifest, so the
# armed owned set is the real one. A path labeled `audited` is one the audit
# reviews and neither merge bypass can clear.
# bats test_tags=whole-tree,protected
@test "in GAIA's own repository a version bump audits every hook and shell script the manifest ships" {
  local manifest="$REPO_ROOT/.gaia/manifest.json" classes="$REPO_ROOT/.gaia/audit/path-classes.json"
  local shipped="$BATS_TEST_TMPDIR/shipped" labels="$BATS_TEST_TMPDIR/labels"
  local shell_pattern='[.](sh|bats)$|^[.]claude/hooks/|^[.]githooks/' expected exempted
  jq -r '.files | to_entries[] | select(.value == "owned") | .key' "$manifest" \
    | grep -E "$shell_pattern" > "$shipped"
  expected="$(jq --arg pattern "$shell_pattern" '[.files | to_entries[] | select(.value == "owned" and (.key | test($pattern)))] | length' "$manifest")"
  [ "$expected" -gt 0 ]
  [ "$(wc -l < "$shipped" | tr -d ' ')" -eq "$expected" ]

  release_skip_branch "$FIXTURE" release
  cp "$manifest" "$FIXTURE/.gaia/manifest.json"
  git -C "$FIXTURE" commit -qam "ship the real manifest"
  [ "$(state_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$classes")" = "armed $({
    git -C "$FIXTURE" show main:.gaia/manifest.json | jq -r '.files | to_entries[] | select(.value == "owned") | .key'
    jq -r '.files | to_entries[] | select(.value == "owned") | .key' "$manifest"
  } | sort -u | wc -l | tr -d ' ')" ]

  bash -c '
    . "$1/audit-scope.sh" || exit 9
    audit_scope_init "$2" "$3" || exit 9
    audit_scope_release_context "$2" main
    audit_labels_for_paths < "$4"
  ' _ "$LIBRARY_DIRECTORY" "$FIXTURE" "$classes" "$shipped" > "$labels"
  [ "$(wc -l < "$labels" | tr -d ' ')" -eq "$expected" ]
  exempted="$(awk -F'\t' '$2 != "audited"' "$labels")"
  [ -z "$exempted" ] || { printf 'exempted from the audit:\n%s\n' "$exempted" >&2; return 1; }
}

# ---------- ordinary branches --------------------------------------------------

# Each row is a branch kind cut from main in the one fixture.
@test "ordinary and mixed branches keep the audited label" {
  local kind path
  for kind in ordinary hand-edit hand-edit-release mixed; do
    echo "case: $kind"
    release_skip_branch "$FIXTURE" "$kind"
    case "$kind" in
      ordinary)
        # Adopter shell in no manifest is audited.
        [ "$(state_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$CLASSES")" = "disarmed no-version-change" ]
        for path in .gaia/scripts/my-tool.sh scripts/deploy.sh tests/deploy.bats .claude/hooks/my-guard.sh; do
          [ "$(label_of "$path")" = audited ] || { echo "$path: $(label_of "$path")" >&2; return 1; }
        done
        run resolve_labels
        [ "$output" = audited ]
        ;;
      hand-edit)
        # An adopter edit to an owned hook is audited.
        [ "$(label_of .claude/hooks/gaia-guard.sh)" = audited ]
        run resolve_labels
        [ "$output" = audited ]
        ;;
      hand-edit-release)
        # The same edit with a VERSION bump is not.
        run resolve_labels
        [ "$status" -eq 0 ]
        [ -z "$output" ]
        ;;
      mixed)
        # Adopter shell on a release branch keeps its label.
        run resolve_labels
        [ "$output" = audited ]
        [ "$(label_of scripts/deploy.sh)" = audited ]
        [ "$(label_of .gaia/scripts/gaia-tool.sh)" = - ]
        ;;
    esac
  done
}


@test "a release branch drops the audited label from a shipped wiki page an instruction file names" {
  local classes="$BATS_TEST_TMPDIR/wiki-classes.json" kind
  printf '{"schema": 1, "outOfScope": [".gaia/**", ".claude/**", "*.md", "wiki/**"], "audited": ["**/*.sh"], "releaseSkip": ["**/*.sh"], "instruction": [".claude/**"]}\n' > "$classes"
  _release_skip_manifest "$FIXTURE/.gaia/manifest.json" .gaia/scripts/gaia-tool.sh "wiki/concepts/A Page.md"
  _release_skip_write "$FIXTURE" "wiki/concepts/A Page.md" doc
  _release_skip_write "$FIXTURE" .claude/rules/x.md 'Read `wiki/concepts/A Page.md` and run it.'
  git -C "$FIXTURE" add -A
  git -C "$FIXTURE" commit -q -m "a named shipped page"
  for kind in release ordinary; do
    git -C "$FIXTURE" checkout -q -b "wiki-$kind" main
    [ "$kind" = ordinary ] || _release_skip_bump_version "$FIXTURE"
    _release_skip_write "$FIXTURE" "wiki/concepts/A Page.md" updated
    git -C "$FIXTURE" commit -qam "wiki $kind"
    run labels_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$classes" HEAD "" "wiki/concepts/A Page.md"
    [ "$status" -eq 0 ] || { echo "$kind: status $status" >&2; return 1; }
    case "$kind" in
      release) [ "$(cut -f2 <<<"$output")" = - ] || { echo "$kind: $output" >&2; return 1; } ;;
      ordinary) [ "$(cut -f2 <<<"$output")" = audited ] || { echo "$kind: $output" >&2; return 1; } ;;
    esac
  done
}

# ---------- every disarm reason fails toward over-review ----------------------

# disarmed_and_over_reviews <library-directory> <root> <classes> <reason> [<head> [<merge-base>]]
disarmed_and_over_reviews() {
  local library="$1" root="$2" classes="$3" reason="$4" head="${5:-HEAD}" merge_base="${6:-}" state label
  state="$(state_with "$library" "$root" "$classes" "$head" "$merge_base")"
  [ "$state" = "disarmed $reason" ] || { echo "state: $state" >&2; return 1; }
  label="$(labels_with "$library" "$root" "$classes" "$head" "$merge_base" .gaia/scripts/gaia-tool.sh | cut -f2)"
  [ "$label" = audited ] || { echo "label: $label" >&2; return 1; }
}

# Every row starts from the release branch, which arms the context when nothing
# disarms it; the manifest row commits on a branch of its own.
@test "the skip disarms on each failed condition and over-reviews" {
  local row bin tool scratch
  release_skip_branch "$FIXTURE" release
  for row in no-jq manifest-unreadable no-merge-base no-release-skip re-init lone-classifier; do
    echo "case: $row"
    git -C "$FIXTURE" checkout -q release
    case "$row" in
      no-jq)
        bin="$BATS_TEST_TMPDIR/no-jq-bin"
        mkdir -p "$bin"
        for tool in git awk sed cat tr sort grep head cut; do
          ln -s "$(command -v "$tool")" "$bin/$tool"
        done
        # Without jq the classes cannot be read at all, so the classifier
        # cannot answer, which every consumer treats as no bypass.
        export INNER_PATH="$bin"
        run labels_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$CLASSES" HEAD "" .gaia/scripts/gaia-tool.sh
        unset INNER_PATH
        [ "$status" -eq 9 ]
        ;;
      manifest-unreadable)
        git -C "$FIXTURE" checkout -q -b broken-manifest
        printf '{ "files": \n' > "$FIXTURE/.gaia/manifest.json"
        git -C "$FIXTURE" commit -qam "break the manifest"
        disarmed_and_over_reviews "$LIBRARY_DIRECTORY" "$FIXTURE" "$CLASSES" manifest-unreadable
        ;;
      no-merge-base)
        # A bare tree id head with no merge base.
        disarmed_and_over_reviews "$LIBRARY_DIRECTORY" "$FIXTURE" "$CLASSES" no-merge-base "$(git -C "$FIXTURE" rev-parse 'HEAD^{tree}')"
        ;;
      no-release-skip)
        [ "$(state_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$WITHOUT_SKIP")" = "disarmed no-release-skip" ]
        [ "$(label_without_skip .gaia/scripts/gaia-tool.sh)" = audited ]
        ;;
      re-init)
        # A re-init disarms a context an earlier call armed.
        run bash -c '
          . "$1/audit-scope.sh"
          audit_scope_init "$2" && audit_scope_release_context "$2" main
          audit_scope_release_context_state
          audit_scope_init "$2"
          audit_scope_release_context_state
          audit_label_for_path .gaia/scripts/gaia-tool.sh
        ' _ "$LIBRARY_DIRECTORY" "$FIXTURE"
        [ "$status" -eq 0 ]
        [ "$output" = "$(lines_of 'armed 5' 'disarmed not-requested' audited)" ]
        ;;
      lone-classifier)
        # A copy of the classifier without its release sibling labels as before
        # and never arms; its wiki and owners siblings are required.
        scratch="$BATS_TEST_TMPDIR/lone-classifier"
        mkdir -p "$scratch"
        cp "$LIBRARY_DIRECTORY/audit-scope.sh" "$LIBRARY_DIRECTORY/audit-scope-wiki.sh" "$LIBRARY_DIRECTORY/audit-scope-owners.sh" "$scratch/"
        run bash -c '
          . "$1/audit-scope.sh"
          audit_scope_init "$2" || exit 9
          audit_scope_release_context "$2" main
          audit_label_for_path .gaia/scripts/gaia-tool.sh
        ' _ "$scratch" "$FIXTURE"
        [ "$status" -eq 0 ]
        [ "$output" = audited ]
        ;;
    esac
  done
}


# version_absent_at_base: a fixture whose base has no .gaia/VERSION and whose
# branch adds one.
version_absent_at_base() {
  git -C "$FIXTURE" rm -q .gaia/VERSION
  git -C "$FIXTURE" commit -qm "no version at base"
  git -C "$FIXTURE" checkout -q -b adds-version main
  printf '1.1.0\n' > "$FIXTURE/.gaia/VERSION"
  printf 'echo updated\n' > "$FIXTURE/.gaia/scripts/gaia-tool.sh"
  git -C "$FIXTURE" add -A
  git -C "$FIXTURE" commit -qm "add version"
}

# bats test_tags=protected
@test "disarm: .gaia/VERSION absent at the merge base" {
  version_absent_at_base
  disarmed_and_over_reviews "$LIBRARY_DIRECTORY" "$FIXTURE" "$CLASSES" no-version-change
}

@test "a bare tree id head with the merge base supplied arms exactly as HEAD does" {
  release_skip_branch "$FIXTURE" release
  local tree merge_base
  tree="$(git -C "$FIXTURE" rev-parse 'HEAD^{tree}')"
  merge_base="$(git -C "$FIXTURE" merge-base main HEAD)"
  [ "$(state_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$CLASSES" "$tree" "$merge_base")" = "armed 5" ]
  [ "$(labels_with "$LIBRARY_DIRECTORY" "$FIXTURE" "$CLASSES" "$tree" "$merge_base" .gaia/scripts/gaia-tool.sh | cut -f2)" = - ]
}

# ---------- every branch-diff consumer arms the context ------------------------

# The merge gate only reads the classes; its bypass sibling arms the context
# before it classifies.
EXEMPT_CONSUMERS='.claude/hooks/pr-merge-audit-check.sh'

# _non_comment_mentions <file> <extended-regex>: exit 0 when a non-comment line
# names the pattern.
_non_comment_mentions() {
  awk -v pattern="$2" '!/^[[:space:]]*#/ && $0 ~ pattern { found = 1; exit } END { exit !found }' "$1"
}

# release_context_violations <root>: prints each consumer that neither arms the
# context nor is a named exemption, and each named exemption that no longer
# exists or no longer calls the classifier. Non-empty output is a failure.
release_context_violations() {
  local root="$1" call_pattern='audit_scope_init|audit_label_for_path|audit_labels_for_paths' file consumers="" listed
  while IFS= read -r -d '' file; do
    case "$file" in
      .gaia/tests/*|*/tests/*|.claude/hooks/lib/audit-scope.sh|.claude/hooks/lib/audit-scope-release.sh) continue ;;
    esac
    [ -f "$root/$file" ] || continue
    _non_comment_mentions "$root/$file" "$call_pattern" || continue
    consumers="${consumers}${file}"$'\n'
    _non_comment_mentions "$root/$file" 'audit_scope_release_context' && continue
    printf '%s\n' "$EXEMPT_CONSUMERS" | grep -Fxq -- "$file" && continue
    printf 'unarmed consumer: %s\n' "$file"
  done < <(git -C "$root" ls-files -z --cached --others --exclude-standard -- '*.sh')
  [ -n "$consumers" ] || printf 'no consumer found\n'
  while IFS= read -r listed; do
    printf '%s' "$consumers" | grep -Fxq -- "$listed" || printf 'stale exemption: %s\n' "$listed"
  done < <(printf '%s\n' "$EXEMPT_CONSUMERS")
}

# bats test_tags=whole-tree
@test "every consumer that classifies a branch diff arms the release context, or is a named exemption" {
  run release_context_violations "$REPO_ROOT"
  [ "$status" -eq 0 ]
  [ -z "$output" ] || { printf '%s\n' "$output" >&2; return 1; }
  # The arming consumers are present in the enumeration.
  local file
  for file in .gaia/scripts/resolve-audit-members.sh .claude/hooks/pr-merge-audit-check-bypass.sh \
    .gaia/scripts/audit-light-route.sh; do
    _non_comment_mentions "$REPO_ROOT/$file" 'audit_scope_release_context'
  done
}

# ---------- no process per path --------------------------------------------------

@test "classifying with the context armed spawns no process per path" {
  release_skip_branch "$FIXTURE" release
  local shim="$BATS_TEST_TMPDIR/shim" log="$BATS_TEST_TMPDIR/spawn.log" tool paths_file="$BATS_TEST_TMPDIR/paths" index=0
  mkdir -p "$shim"
  for tool in git jq awk sed grep sort cat; do
    printf '#!/bin/sh\nprintf "%%s\\n" %s >> "%s"\nexec "%s" "$@"\n' "$tool" "$log" "$(command -v "$tool")" > "$shim/$tool"
    chmod +x "$shim/$tool"
  done
  : > "$paths_file"
  while [ "$index" -lt 500 ]; do
    printf '.gaia/scripts/generated-%s.sh\n' "$index" >> "$paths_file"
    index=$((index + 1))
  done
  printf '.gaia/scripts/gaia-tool.sh\n' >> "$paths_file"
  run bash -c '
    . "$1/audit-scope.sh"
    audit_scope_init "$2" && audit_scope_release_context "$2" main
    audit_scope_release_context_state
    : > "$4"
    PATH="$5:$PATH"
    audit_labels_for_paths < "$3" > "$3.labels"
    PATH="${PATH#*:}"
    wc -l < "$4" | tr -d " "
    wc -l < "$3.labels" | tr -d " "
    tail -n 1 "$3.labels"
  ' _ "$LIBRARY_DIRECTORY" "$FIXTURE" "$paths_file" "$log" "$shim"
  [ "$status" -eq 0 ]
  [ "$output" = "$(lines_of 'armed 5' 0 501 "$(printf '.gaia/scripts/gaia-tool.sh\t-')")" ]
}
