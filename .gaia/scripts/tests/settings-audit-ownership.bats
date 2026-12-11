#!/usr/bin/env bats
# A pull request that changes only .claude/settings.json is audited on an
# adopter tree: the shipped classifier labels the file `audited`, read from the
# protected set, on an ordinary branch and on a GAIA update branch.
#
# The sandbox strips every maintainer-only block and the path classes'
# maintainer keys, as a release does (the keys are read from the release
# scrub's json-strip entry, never retyped). In this repository a maintainer
# class could claim the file first, so unstripped classes would never show the
# adopter behavior under test. The sandbox carries this checkout's real
# settings file and manifest; the manifest classes the settings file `shared`,
# which is what the release skip leaves alone.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

SETTINGS=".claude/settings.json"
CLASSES=".gaia/audit/path-classes.json"

setup() {
  command -v jq >/dev/null 2>&1 || skip "jq not available"
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=.gaia/scripts/tests/helpers/light-sandbox.sh
  . "$REPO_ROOT/.gaia/scripts/tests/helpers/light-sandbox.sh"
}

teardown() {
  chmod -R u+rwx "$BATS_TEST_TMPDIR" 2>/dev/null || true
}

# scrubbed_class_keys: the keys the release scrub's json-strip entry for the
# path classes removes, one per line.
scrubbed_class_keys() {
  awk -v target="\"$CLASSES\"" '
    /^  - type:/ { strip = ($0 ~ /json-strip/); names = 0; keys = 0; next }
    strip && /^    paths:/ { keys = 0; listing = "paths"; next }
    strip && /^    keys:/ { listing = "keys"; next }
    strip && /^      - / {
      value = $0; sub(/^      - /, "", value)
      if (listing == "paths" && value == target) names = 1
      else if (listing == "keys" && names) { gsub(/"/, "", value); print value }
    }
  ' "$REPO_ROOT/.gaia/release-scrub.yml"
}

# strip_class_keys: remove the scrubbed keys from the sandbox's path classes
# and commit, as a release would.
strip_class_keys() {
  local keys
  keys="$(scrubbed_class_keys | jq -R . | jq -s .)" || return 1
  [ "$(jq length <<<"$keys")" -gt 0 ] || { printf 'the release scrub strips no path-class key\n' >&2; return 1; }
  jq --argjson keys "$keys" 'delpaths([$keys[] | [.]])' "$LSB_ROOT/$CLASSES" >"$LSB_ROOT/$CLASSES.next" || return 1
  mv "$LSB_ROOT/$CLASSES.next" "$LSB_ROOT/$CLASSES" || return 1
  lsb_git add -- "$CLASSES" && lsb_git commit -q -m "strip maintainer classes" || return 1
  _lsb_set_head
}

# build_base: the scrubbed adopter sandbox with the settings file, the manifest
# and one adopter shell script on main, and the branch cut at main's tip.
build_base() {
  # shellcheck disable=SC2119
  lsb_init || return 1
  lsb_main_base_begin || return 1
  cp "$REPO_ROOT/.claude/settings.json" "$LSB_ROOT/.claude/settings.json" || return 1
  cp "$REPO_ROOT/.gaia/manifest.json" "$LSB_ROOT/.gaia/manifest.json" || return 1
  lsb_git add -- .claude/settings.json .gaia/manifest.json && lsb_git commit -q -m "settings and manifest" || return 1
  lsb_strip_maintainer_only || return 1
  strip_class_keys || return 1
  if jq -e 'has("maintainerAudited")' "$LSB_ROOT/$CLASSES" >/dev/null; then
    printf 'the scrubbed path classes still hold the maintainer audited class\n' >&2
    return 1
  fi
  jq -e --arg settings "$SETTINGS" '.root | index($settings)' "$LSB_ROOT/.gaia/autonomy-protected-paths.json" >/dev/null || {
    printf 'the protected set the classifier reads lost the settings path\n' >&2
    return 1
  }
  lsb_commit scripts/deploy.sh "$(printf '#!/usr/bin/env bash\necho one\necho two\necho three')" || return 1
  lsb_main_base_end
}

# commit_settings_change <marker>: rewrite the settings file with jq, commit.
commit_settings_change() {
  jq --arg marker "$1" '.permissions.deny += ["Bash(settings-probe-" + $marker + ":*)"]' \
    "$LSB_ROOT/$SETTINGS" >"$LSB_ROOT/$SETTINGS.next" || return 1
  mv "$LSB_ROOT/$SETTINGS.next" "$LSB_ROOT/$SETTINGS" || return 1
  lsb_git add -- "$SETTINGS" && lsb_git commit -q -m "change settings" || return 1
  _lsb_set_head
}

raise_version() {
  printf '99.0.0\n' >"$LSB_ROOT/.gaia/VERSION" || return 1
  lsb_git add -- .gaia/VERSION && lsb_git commit -q -m "update gaia" || return 1
  _lsb_set_head
}

resolved_labels() {
  bash "$LSB_ROOT/.gaia/scripts/resolve-audit-members.sh" --root "$LSB_ROOT"
}

# labels <arm-base-or-empty>: "<path>\t<label|->" for the paths on stdin,
# through the sandbox classifier with the release context armed against the
# base when one is given.
labels() {
  (
    # shellcheck source=/dev/null
    . "$LSB_ROOT/.claude/hooks/lib/audit-scope.sh"
    audit_scope_init "$LSB_ROOT" 2>/dev/null
    [ -z "$1" ] || audit_scope_release_context "$LSB_ROOT" "$1"
    audit_labels_for_paths
  )
}

label_of() {
  awk -F'\t' -v wanted="$2" '$1 == wanted { print $2 }' <<<"$1"
}

@test "a settings-only change is audited on an ordinary branch and on a GAIA update branch" {
  build_base
  commit_settings_change one
  [ "$(lsb_git diff --name-only origin/main...HEAD)" = "$SETTINGS" ]
  run resolved_labels
  [ "$status" -eq 0 ]
  [ "$output" = audited ] || { echo "ordinary branch: labels '$output'"; return 1; }

  raise_version
  run resolved_labels
  [ "$status" -eq 0 ]
  [ "$output" = audited ] || { echo "update branch: labels '$output'"; return 1; }

  # The update branch skip is armed: it clears an owned hook edited on the
  # branch, while the shared-class settings file stays audited.
  local owned_hook base_commit armed
  owned_hook="$(jq -r '.files | to_entries[] | select(.value == "owned") | .key' "$LSB_ROOT/.gaia/manifest.json" \
    | grep -E '^\.claude/hooks/[^/]+\.sh$' | grep -vE 'audit|resolve|scope|roster|manifest|provision' | sort | head -n 1)"
  [ -n "$owned_hook" ]
  [ -f "$LSB_ROOT/$owned_hook" ]
  printf '# changed on branch\n' >>"$LSB_ROOT/$owned_hook"
  lsb_git add -- "$owned_hook" && lsb_git commit -q -m "edit an owned hook"
  base_commit="$(lsb_git rev-parse origin/main)"
  armed="$(printf '%s\n%s\n' "$owned_hook" "$SETTINGS" | labels "$base_commit")"
  [ "$(label_of "$armed" "$owned_hook")" = - ]
  [ "$(label_of "$armed" "$SETTINGS")" = audited ]
}
