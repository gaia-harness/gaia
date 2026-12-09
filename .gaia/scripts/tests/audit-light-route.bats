#!/usr/bin/env bats
# Tests for .gaia/scripts/audit-light-route.sh, the deterministic router that
# answers the audit driver's route question (`--first-dispatch`): light when the
# branch's whole own delta is small and quick-shaped, full otherwise. Every case
# runs in a light sandbox (a scratch repository carrying copies of this
# checkout's audit machinery) and asserts the exact `<route>\t<reason>` line.
# Every Light fixture has a one-change Full twin, so a router that printed a
# constant would fail one side of each pair.
#
# Assertion style: bash-3.2-safe per .claude/rules/bats-assertions.md.

bats_require_minimum_version 1.5.0

setup_file() {
  command -v jq >/dev/null 2>&1 || skip "jq not available"
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=.gaia/scripts/tests/helpers/light-sandbox.sh
  . "$REPO_ROOT/.gaia/scripts/tests/helpers/light-sandbox.sh"
  lsb_build_templates plain maintainer
  # The card component (and its story) on main with the branch cut after them,
  # built once: the tests copy these instead of rebuilding.
  (
    BATS_TEST_TMPDIR="$LSB_TEMPLATE_ROOT/mb-component"
    mkdir -p "$BATS_TEST_TMPDIR"
    lsb_init && lsb_main_base_begin \
      && lsb_commit "$MB_COMPONENT" "$(mb_component_text)" && lsb_main_base_end || exit 1
    cp "$LSB_TEMPLATE_ROOT/plain/slug" "$BATS_TEST_TMPDIR/slug"
  ) || return 1
  (
    BATS_TEST_TMPDIR="$LSB_TEMPLATE_ROOT/mb-paths"
    mkdir -p "$BATS_TEST_TMPDIR"
    mb_paths_base || exit 1
    cp "$LSB_TEMPLATE_ROOT/plain/slug" "$BATS_TEST_TMPDIR/slug"
  ) || return 1
  (
    BATS_TEST_TMPDIR="$LSB_TEMPLATE_ROOT/mb-pair"
    mkdir -p "$BATS_TEST_TMPDIR"
    lsb_init && lsb_main_base_begin \
      && lsb_commit "$MB_COMPONENT" "$(mb_component_text)" \
      && lsb_commit "$MB_STORY" "$(mb_story_text)" && lsb_main_base_end || exit 1
    cp "$LSB_TEMPLATE_ROOT/plain/slug" "$BATS_TEST_TMPDIR/slug"
  ) || return 1
}

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  # shellcheck source=.gaia/scripts/tests/helpers/light-sandbox.sh
  . "$REPO_ROOT/.gaia/scripts/tests/helpers/light-sandbox.sh"
  . "$REPO_ROOT/.gaia/tests/helpers/path.sh"
  command -v jq >/dev/null 2>&1 || skip "jq not available"
  FRONTEND="code-audit-frontend"
}

teardown() {
  chmod -R u+rwx "$BATS_TEST_TMPDIR" 2>/dev/null || true
}

# expect_route <route> <reason>: the last `run` printed exactly that line.
expect_route() {
  [ "$status" -eq 0 ] || { printf 'status %s, output: %s\n' "$status" "$output" >&2; return 1; }
  [ "$output" = "$(printf '%s\t%s' "$1" "$2")" ] || { printf 'want %s %s, got: %s\n' "$1" "$2" "$output" >&2; return 1; }
}

# first_dispatch_route [extra args]: run the sandbox's router the way the
# audit driver does.
first_dispatch_route() {
  run bash "$LSB_ROOT/.gaia/scripts/audit-light-route.sh" --root "$LSB_ROOT" --first-dispatch "$@"
}

# reset_sandbox_to <sha>: put a sandbox back on <sha> with no local state.
reset_sandbox_to() {
  lsb_git reset -q --hard "$1" && lsb_git clean -fdq || return 1
  rm -rf "$LSB_ROOT/.gaia/local" && mkdir -p "$LSB_ROOT/.gaia/local/audit" || return 1
  _lsb_set_head
}

# set_roster_member_key <member> <key> <value>: set a light key on one member,
# replacing the line when the member already carries the key and otherwise
# adding it right after the member's name line, then commit.
set_roster_member_key() {
  local roster="$LSB_ROOT/.gaia/audit-ci.yml" present
  present="$(awk -v member="$1" -v key="$2" '
    $0 ~ ("^  - name: " member "$") { inside = 1; next }
    /^  - name:/ { inside = 0 }
    inside && $0 ~ ("^    " key ":") { found = 1 }
    END { print found + 0 }' "$roster")"
  if [ "$present" = "1" ]; then
    awk -v member="$1" -v key="$2" -v line="    $2: $3" '
      $0 ~ ("^  - name: " member "$") { inside = 1; print; next }
      /^  - name:/ { inside = 0 }
      inside && $0 ~ ("^    " key ":") { print line; next }
      { print }' "$roster" >"$roster.new"
  else
    awk -v member="$1" -v line="    $2: $3" '{ print } $0 ~ ("^  - name: " member "$") { print line }' "$roster" >"$roster.new"
  fi
  mv "$roster.new" "$roster"
  lsb_git add -A && lsb_git commit -q -m "roster $1 $2"
}

MB_COMPONENT="apps/web/app/components/card/index.tsx"
MB_STORY="apps/web/app/components/card/tests/index.stories.tsx"
MB_ENGLISH="apps/web/app/languages/en/common.ts"
MB_JAPANESE="apps/web/app/languages/ja/common.ts"

mb_component_text() {
  cat <<'EOF'
import {cn} from 'cn';

const THEME_SCRIPT =
  "(function(){return 1})()";

const Card = () => (
  <div className="flex gap-2">
    <h2 className="text-xl">Title</h2>
    <p>
      Hello world
    </p>
    <span className={cn('px-2', 'py-1')}>Badge</span>
    <section
      className={cn(
        'rounded-md',
        'border'
      )}
    >
      Body
    </section>
    <button className="p-1">Go</button>
    <Button
      className="mt-2 focus-visible:ring-2"
      variant="ghost"
    >
      Save
    </Button>
    <a
      className="underline"
      href={
        '/docs/' +
        'intro'
      }
    >
      Docs
    </a>
  </div>
);

export default Card;
EOF
}

mb_story_text() {
  cat <<'EOF'
import preview from '#.storybook/preview';
import {expect, within} from 'storybook/test';
import Card from '..';

const meta = preview.meta({
  component: Card,
  title: 'Components/Card',
});

export const Default = meta.story({
  args: {
    label: 'Save',
  },
});

export const Interactive = meta.story({
  args: {label: 'Go'},
  parameters: {
    a11y: {test: 'error'},
  },
  play: async ({canvasElement}) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Go')).toBeVisible();
  },
});
EOF
}

# mb_start [--maintainer]: a sandbox whose next commits land on main, before
# the branch is cut. mb_cut cuts the branch at main's tip, so the branch holds
# no commit of its own and the whole range is what the caller commits next.
mb_start() {
  lsb_init "$@" && lsb_main_base_begin
}

mb_cut() {
  lsb_main_base_end
}

# mb_component_base: the card component on main, the branch cut after it.
mb_component_base() {
  lsb_from_template mb-component
}

# mb_pair_base: the card component and its own story on main, branch cut.
mb_pair_base() {
  lsb_from_template mb-pair
}

# mb_line <path> <replace|insert|delete> <line> [text]: edit one line of a
# tracked file and commit it; insert adds <text> after <line>.
mb_line() {
  local edited
  edited="$(MB_TEXT="${4:-}" awk -v operation="$2" -v target="$3" '
    NR == target && operation == "replace" { print ENVIRON["MB_TEXT"]; next }
    NR == target && operation == "delete" { next }
    { print }
    NR == target && operation == "insert" { print ENVIRON["MB_TEXT"] }
  ' "$LSB_ROOT/$1")" || return 1
  lsb_commit "$1" "$edited"
}

# mb_append <path> <text>: append one line to a tracked file and commit it.
mb_append() {
  lsb_commit "$1" "$(cat "$LSB_ROOT/$1")"$'\n'"$2"
}

# Path-class rows: <path>|<base text>|<branch text>|<reason>.
# main carries every base text (the mb-paths template), so one sandbox serves a
# whole table and each row only resets the branch to the merge base.
MB_QUICK_ROWS=(
  'apps/web/app/styles/theme.css|a { color: red; }|a { color: blue; }|quick-path'
  'apps/web/app/routes/_index.tsx|export default function Index() { return null; }|export default function Index() { return 1; }|quick-path'
  'apps/web/app/routes.ts|export default [];|export default [1];|quick-path'
  'apps/web/app/utils/session.server.ts|export const a = 1;|export const a = 2;|quick-path'
  'apps/web/app/services/api.ts|export const a = 1;|export const a = 2;|quick-path'
  'apps/web/app/env.server.ts|export const a = 1;|export const a = 2;|quick-path'
  'apps/web/app/middleware/auth.ts|export const a = 1;|export const a = 2;|quick-path'
)
MB_FLOOR_ROWS=(
  'apps/web/package.json|{}|{"name": "x"}|hard-full'
  'apps/web/.env.example|A=1|A=2|hard-full'
  'apps/web/app/utils/tests/format.test.ts|export const a = 1;|export const a = 2;|hard-full'
  'apps/web/vite.config.ts|export default {};|export default {a: 1};|hard-full'
)
MB_MACHINERY_ROWS=(
  '.claude/rules/example-rule.md|a rule|a rule, changed|machinery'
  '.gaia/scripts/tests/fixtures/audit-quick-corpus.json|{}|{"entries": []}|machinery'
)
MB_MACHINERY_APPEND_PATHS=(
  .claude/hooks/lib/audit-quick-classify-lib.sh
  .gaia/scripts/audit-light-route.sh
  .claude/hooks/lib/audit-light-route-lib.sh
  .gaia/scripts/main-root-lib.sh
)

# mb_paths_base: main carries every row's base text, the branch is cut after.
mb_paths_base() {
  local row path base
  mb_start || return 1
  for row in "${MB_QUICK_ROWS[@]}" "${MB_FLOOR_ROWS[@]}" "${MB_MACHINERY_ROWS[@]}"; do
    IFS='|' read -r path base _ <<<"$row"
    lsb_commit "$path" "$base" || return 1
  done
  mb_cut
}

# mb_reset_to <sha>: put the branch back on the merge base between table rows.
mb_reset_to() {
  lsb_git reset -q --hard "$1" && lsb_git clean -fdq && _lsb_set_head
}

# mb_path_rows <row...>: each row changes one path on the shared sandbox and
# routes full with the row's reason; the failing row is named on stderr.
mb_path_rows() {
  local row path branch reason base_sha="$LSB_HEAD" rows=0
  for row in "$@"; do
    IFS='|' read -r path _ branch reason <<<"$row"
    mb_reset_to "$base_sha" || return 1
    lsb_commit "$path" "$branch" || return 1
    first_dispatch_route
    expect_route full "$reason" || { printf 'row failed: %s\n' "$path" >&2; return 1; }
    rows=$((rows + 1))
  done
  [ "$rows" -eq "$#" ] && [ "$rows" -gt 0 ]
}

# add_hard_full_glob <member> <glob>: add one glob to the member's roster
# light_hard_full list and commit it (call it on main, between the pair).
add_hard_full_glob() {
  local roster="$LSB_ROOT/.gaia/audit-ci.yml"
  awk -v member="$1" -v glob="$2" '
    $0 ~ ("^  - name: " member "$") { inside = 1; print; next }
    /^  - name:/ { inside = 0 }
    { print }
    inside && /^    light_hard_full:$/ { print "      - \"" glob "\"" }
  ' "$roster" >"$roster.new" && mv "$roster.new" "$roster" || return 1
  lsb_git add -A && lsb_git commit -q -m "roster hard-full glob $2"
}

# roster_value <member> <key>: the member's scalar roster value for the key.
roster_value() {
  awk -v member="$1" -v key="$2" '
    $0 ~ ("^  - name: " member "$") { inside = 1; next }
    /^  - name:/ { inside = 0 }
    inside && $0 ~ ("^    " key ":") { sub(/^[^:]*: */, ""); print; exit }
  ' "$LSB_ROOT/.gaia/audit-ci.yml"
}

# numbered_lines <prefix> <count> <word>: <count> lines `<prefix><i> <word>`.
numbered_lines() {
  local line_number=1
  while [ "$line_number" -le "$2" ]; do
    printf '%s%s %s\n' "$1" "$line_number" "$3"
    line_number=$((line_number + 1))
  done
}

# cap_component <count> <word> [extra]: a component of <count> text lines,
# plus one more text line when <extra> is non-empty.
cap_component() {
  printf 'const Card = () => (\n  <p>\n'
  numbered_lines '    line ' "$1" "$2"
  [ -z "${3:-}" ] || printf '    one more line\n'
  printf '  </p>\n);\n\nexport default Card;\n'
}

# cap_locale <word>: a four-key language file.
cap_locale() {
  printf 'export default {\n'
  printf "  a: '%s',\n  b: '%s',\n  c: '%s',\n  d: '%s',\n" "$1" "$1" "$1" "$1"
  printf '};\n'
}

# cap_story <word>: a story whose Default args hold two literals.
cap_story() {
  printf "import preview from '#.storybook/preview';\nimport Card from '..';\n\n"
  printf "const meta = preview.meta({\n  component: Card,\n  title: 'Components/Card',\n});\n\n"
  printf "export const Default = meta.story({\n  args: {\n    label: '%s',\n    title: '%s',\n  },\n});\n" "$1" "$1"
}

# cap_set_base <component-lines>: main holds the old component, story and two
# locale files; the branch is cut after them.
cap_set_base() {
  mb_start || return 1
  lsb_commit "$MB_COMPONENT" "$(cap_component "$1" old)" || return 1
  lsb_commit "$MB_STORY" "$(cap_story old)" || return 1
  lsb_commit "$MB_ENGLISH" "$(cap_locale old)" || return 1
  lsb_commit "$MB_JAPANESE" "$(cap_locale old)" || return 1
  mb_cut
}

cap_set_branch() {
  lsb_commit "$MB_COMPONENT" "$(cap_component "$1" new "${2:-}")" || return 1
  lsb_commit "$MB_STORY" "$(cap_story new)" || return 1
  lsb_commit "$MB_ENGLISH" "$(cap_locale new)" || return 1
  lsb_commit "$MB_JAPANESE" "$(cap_locale new)"
}

# --- the light route and its basic twins --------------------------------------

@test "a quick-shaped first dispatch routes light quick-eligible" {
  mb_component_base
  mb_line "$MB_COMPONENT" replace 26 '      Submit'
  first_dispatch_route
  expect_route light quick-eligible
}

@test "twin: a one-line Markdown change in the web app routes full quick-path" {
  lsb_init
  lsb_commit apps/web/app/notes.md "one line"
  first_dispatch_route
  expect_route full quick-path
}

@test "the router persists nothing: no route record, reviewer input or local audit state" {
  mb_component_base
  rm -rf "$LSB_ROOT/.gaia/local"
  mb_line "$MB_COMPONENT" replace 26 '      Submit'
  first_dispatch_route
  expect_route light quick-eligible || return 1
  [ -e "$LSB_ROOT/.gaia/local" ] && return 1
  true
}

# --- degraded, unresolved and usage -----------------------------------------

@test "a missing jq routes full degraded" {
  mb_component_base
  mb_line "$MB_COMPONENT" replace 26 '      Submit'
  PATH="$(path_shim_without jq)" first_dispatch_route
  expect_route full degraded
}

@test "a base reference that cannot be resolved routes full anchor-unresolved: origin's main gone with a local main, both gone" {
  mb_component_base
  mb_line "$MB_COMPONENT" replace 26 '      Submit'
  lsb_git update-ref -d refs/remotes/origin/main
  first_dispatch_route
  expect_route full anchor-unresolved || { printf 'case failed: base ref gone, local main kept\n' >&2; return 1; }
  lsb_git branch -q -D main
  first_dispatch_route
  expect_route full anchor-unresolved
}

@test "usage errors exit 2" {
  lsb_init
  local router="$LSB_ROOT/.gaia/scripts/audit-light-route.sh"
  run bash "$router" --root "$LSB_ROOT"
  [ "$status" -eq 2 ] || return 1
  run bash "$router" --root "$LSB_ROOT" --first-dispatch --member "$FRONTEND"
  [ "$status" -eq 2 ] || return 1
  run bash "$router" --root "$LSB_ROOT" --first-dispatch --check
  [ "$status" -eq 2 ] || return 1
  run bash "$router" --root "$LSB_ROOT" --first-dispatch --base
  [ "$status" -eq 2 ] || return 1
  run bash "$router" --root lsb-repo --first-dispatch
  [ "$status" -eq 2 ] || return 1
  run bash "$router" --root "$LSB_ROOT/apps/web" --first-dispatch
  [ "$status" -eq 2 ] || return 1
  run bash "$router" --first-dispatch
  [ "$status" -eq 2 ]
}

@test "no CI environment variable changes the route: GAIA_LIGHT_ROUTE, GITHUB_ACTIONS with GITHUB_BASE_REF" {
  lsb_init
  lsb_commit apps/web/app/notes.md "one line"
  GAIA_LIGHT_ROUTE=light first_dispatch_route
  expect_route full quick-path || { printf 'case failed: GAIA_LIGHT_ROUTE\n' >&2; return 1; }
  CI=true GITHUB_ACTIONS=true GITHUB_BASE_REF=main first_dispatch_route
  expect_route full quick-path
}

@test "the router and its library name no CI environment variable" {
  run grep -nE 'GITHUB_ACTIONS|GITHUB_BASE_REF|\bCI\b' \
    "$REPO_ROOT/.gaia/scripts/audit-light-route.sh" "$REPO_ROOT/.claude/hooks/lib/audit-light-route-lib.sh"
  [ "$status" -eq 1 ]
}

@test "tracked changes route full dirty-tree: unstaged, staged-only" {
  mb_component_base
  mb_line "$MB_COMPONENT" replace 26 '      Submit'
  printf 'uncommitted\n' >>"$LSB_ROOT/$MB_COMPONENT"
  first_dispatch_route
  expect_route full dirty-tree || { printf 'case failed: unstaged\n' >&2; return 1; }
  lsb_git add "$MB_COMPONENT"
  first_dispatch_route
  expect_route full dirty-tree
}

# --- roster ------------------------------------------------------------------

@test "a frontend member the roster does not opt in routes full not-opted-in" {
  mb_start
  lsb_commit "$MB_COMPONENT" "$(mb_component_text)"
  set_roster_member_key "$FRONTEND" light_review false
  mb_cut
  mb_line "$MB_COMPONENT" replace 26 '      Submit'
  first_dispatch_route
  expect_route full not-opted-in
}

@test "malformed roster caps route full cap-malformed" {
  local cap rows=0
  for cap in abc 0 -1 '"5"'; do
    rm -rf "$BATS_TEST_TMPDIR/lsb-repo" "$BATS_TEST_TMPDIR/lsb-origin.git"
    mb_start
    set_roster_member_key "$FRONTEND" light_line_cap "$cap"
    mb_cut
    lsb_commit apps/web/app/notes.md "one line"
    first_dispatch_route
    expect_route full cap-malformed || { printf 'cap %s\n' "$cap" >&2; return 1; }
    rows=$((rows + 1))
  done
  [ "$rows" -eq 4 ]
}

# --- the hard-Full floor -----------------------------------------------------

@test "the floor's any-depth globs also cover root-level paths" {
  . "$REPO_ROOT/.claude/hooks/lib/audit-scope.sh"
  . "$REPO_ROOT/.claude/hooks/lib/audit-light-route-lib.sh"
  local path rows=0
  for path in test/setup.ts .playwright/config.ts Dockerfile Dockerfile.dev tests/x.ts package.json CLAUDE.md; do
    light_route_hard_full_rule "$path" "" >/dev/null || { printf 'not hard-full: %s\n' "$path" >&2; return 1; }
    rows=$((rows + 1))
  done
  [ "$rows" -eq 7 ]
  run light_route_hard_full_rule apps/web/app/button.tsx ""
  [ "$status" -eq 1 ]
  [ -z "$output" ]
  run light_route_hard_full_rule apps/web/app/button.tsx "$(printf 'docs/**\napps/web/app/*.tsx')"
  [ "$status" -eq 0 ]
  [ "$output" = "apps/web/app/*.tsx" ]
}

@test "one-line edits to configs, manifests, lockfiles and tests route full hard-full" {
  local path rows=0
  for path in apps/web/vite.config.ts pnpm-lock.yaml package.json apps/web/package.json apps/web/test/setup.ts; do
    rm -rf "$BATS_TEST_TMPDIR/lsb-repo" "$BATS_TEST_TMPDIR/lsb-origin.git"
    lsb_init
    lsb_commit "$path" "one line"
    first_dispatch_route
    expect_route full hard-full || { printf 'path %s\n' "$path" >&2; return 1; }
    rows=$((rows + 1))
  done
  [ "$rows" -eq 5 ]
}

# A hard-Full script split into siblings stays hard-Full only if every sibling
# is too: a sibling no glob reaches lets a small edit to the moved logic route
# light. For each roster member, every exact .sh path in its light_hard_full
# list has its siblings derived from disk by the split naming (<parent>-*.sh,
# or <stem>-*-lib.sh for a -lib.sh parent), and each must match that member's
# hard-Full rule. The red case drops one sibling's line from the member's glob
# list and expects the rule to miss it.
# bats test_tags=whole-tree
@test "every split sibling of an exact light_hard_full script is hard-Full for the same member" {
  . "$REPO_ROOT/.claude/hooks/lib/audit-scope.sh"
  . "$REPO_ROOT/.claude/hooks/lib/audit-light-route-lib.sh"
  local member line globs entry sibling_pattern sibling relative checked="" dropped="" dropped_globs=""
  while IFS= read -r member; do
    globs=""
    while IFS= read -r line; do
      case "$line" in "HARDFULL"$'\t'*) globs="${globs}${line#HARDFULL$'\t'}"$'\n' ;; esac
    done <<<"$(audit_roster_light_config "$REPO_ROOT" "$member")"
    while IFS= read -r entry; do
      case "$entry" in *[\*\?\[]* | "") continue ;; *.sh) ;; *) continue ;; esac
      case "$entry" in
        *-lib.sh) sibling_pattern="${entry%-lib.sh}-*-lib.sh" ;;
        *) sibling_pattern="${entry%.sh}-*.sh" ;;
      esac
      for sibling in "$REPO_ROOT"/$sibling_pattern; do
        [ -f "$sibling" ] || continue
        relative="${sibling#"$REPO_ROOT"/}"
        checked="$checked $relative"
        light_route_hard_full_rule "$relative" "$globs" >/dev/null || { echo "$member: sibling not hard-Full: $relative (of $entry)" >&2; return 1; }
        if [ -z "$dropped" ] && [ "$(light_route_hard_full_rule "$relative" "" 2>/dev/null)" = "" ]; then
          dropped="$relative"
          dropped_globs="$(printf '%s' "$globs" | grep -vxF -- "$relative")"
        fi
      done
    done <<<"$globs"
  done <<<"$(sed -n 's/^  - name: //p' "$REPO_ROOT/.gaia/audit-ci.yml")"
  [ -n "$checked" ]
  [ -n "$dropped" ]
  run light_route_hard_full_rule "$dropped" "$dropped_globs"
  [ "$status" -eq 1 ]
}

@test "a rename into or out of a hard-Full path routes full hard-full, by its destination and by its source" {
  lsb_init
  mkdir -p "$LSB_ROOT/apps/web/app/tests"
  lsb_git mv apps/web/app/seed.md apps/web/app/tests/seed.md
  lsb_git commit -q -m rename
  first_dispatch_route
  expect_route full hard-full || { printf 'case failed: rename into\n' >&2; return 1; }
  rm -rf "$BATS_TEST_TMPDIR/lsb-repo" "$BATS_TEST_TMPDIR/lsb-origin.git"
  mb_start
  lsb_commit apps/web/app/tests/helper.md "helper"
  mb_cut
  lsb_git mv apps/web/app/tests/helper.md apps/web/app/helper.md
  lsb_git commit -q -m rename
  first_dispatch_route
  expect_route full hard-full
}

# --- special rows and paths --------------------------------------------------

@test "a special row at an owned path routes full special-file: mode change, symlink" {
  local base_sha
  mb_component_base
  base_sha="$LSB_HEAD"
  chmod +x "$LSB_ROOT/$MB_COMPONENT"
  lsb_git -c core.fileMode=true add -A && lsb_git commit -q -m mode
  [ "$(lsb_git ls-files -s "$MB_COMPONENT" | cut -c1-6)" = "100755" ] || return 1
  first_dispatch_route
  expect_route full special-file || { printf 'case failed: mode change\n' >&2; return 1; }
  mb_reset_to "$base_sha" || return 1
  rm -f "$LSB_ROOT/$MB_COMPONENT"
  ln -s ../ui/chip.tsx "$LSB_ROOT/$MB_COMPONENT"
  lsb_git add -A && lsb_git commit -q -m symlink
  first_dispatch_route
  expect_route full special-file
}

@test "a deleted path holding a newline routes full unclassifiable-path" {
  mb_start
  printf 'x\n' >"$LSB_ROOT/apps/web/app/a
b.md"
  lsb_git add -A && lsb_git commit -q -m newline
  mb_cut
  lsb_git rm -q "apps/web/app/a
b.md"
  lsb_git commit -q -m remove
  first_dispatch_route
  expect_route full unclassifiable-path
}

@test "twin: the same deletion of a path holding a space is classified, not unclassifiable-path" {
  mb_start
  printf 'x\n' >"$LSB_ROOT/apps/web/app/a b.md"
  lsb_git add -A && lsb_git commit -q -m space
  mb_cut
  lsb_git rm -q "apps/web/app/a b.md"
  lsb_git commit -q -m remove
  first_dispatch_route
  [ "$status" -eq 0 ] || return 1
  [ "${output%%$'\t'*}" = "full" ] || return 1
  [ "$output" = "$(printf 'full\tunclassifiable-path')" ] && return 1
  true
}

@test "a non-global machinery path routes full machinery" {
  lsb_init
  lsb_commit .claude/hooks/lib/repo-scope.sh "# helper"
  first_dispatch_route
  expect_route full machinery
}

@test "merge-base machinery: a one-line change to each machinery path routes full: classifier library, quick corpus, router, route library, a rules path, a .gaia path" {
  local base_sha path
  lsb_from_template mb-paths
  base_sha="$LSB_HEAD"
  mb_path_rows "${MB_MACHINERY_ROWS[@]}"
  for path in "${MB_MACHINERY_APPEND_PATHS[@]}"; do
    mb_reset_to "$base_sha" || return 1
    mb_append "$path" '# touched'
    first_dispatch_route
    expect_route full machinery || { printf 'row failed: %s\n' "$path" >&2; return 1; }
  done
}

@test "a sandbox stripped on main: the corpus is not machinery and the classifier library still is" {
  mb_start
  lsb_strip_maintainer_only
  mb_cut
  run bash -c '. "$1/.claude/hooks/lib/audit-machinery.sh"; printf "%s\n%s\n" .gaia/scripts/tests/fixtures/audit-quick-corpus.json .claude/hooks/lib/audit-quick-classify-lib.sh | audit_machinery_flags' _ "$LSB_ROOT"
  [ "$status" -eq 0 ]
  [ "${lines[0]}" = "$(printf '.gaia/scripts/tests/fixtures/audit-quick-corpus.json\t0')" ]
  [ "${lines[1]}" = "$(printf '.claude/hooks/lib/audit-quick-classify-lib.sh\t1')" ]
}

@test "twin: an unstripped sandbox flags the corpus as machinery" {
  mb_start && mb_cut
  run bash -c '. "$1/.claude/hooks/lib/audit-machinery.sh"; printf "%s\n" .gaia/scripts/tests/fixtures/audit-quick-corpus.json | audit_machinery_flags' _ "$LSB_ROOT"
  [ "${lines[0]}" = "$(printf '.gaia/scripts/tests/fixtures/audit-quick-corpus.json\t1')" ]
}

@test "a sandbox stripped on main before the branch is cut still routes a quick-shaped first dispatch light quick-eligible" {
  mb_start --maintainer
  lsb_commit "$MB_COMPONENT" "$(mb_component_text)"
  lsb_strip_maintainer_only
  mb_cut
  mb_line "$MB_COMPONENT" replace 26 '      Submit'
  first_dispatch_route
  expect_route light quick-eligible
}

@test "an in-scope ownerless path routes full ownerless" {
  mb_start && mb_cut
  lsb_commit tools/sw.js "self.x = 1"
  first_dispatch_route
  expect_route full ownerless
}

@test "twin: the same edit under an owned path routes full quick-path" {
  mb_start && mb_cut
  lsb_commit apps/web/app/sw.js "self.x = 1"
  first_dispatch_route
  expect_route full quick-path
}

@test "a branch with no commit of its own routes full no-delta" {
  mb_start && mb_cut
  first_dispatch_route
  expect_route full no-delta
}

@test "a commit touching only paths outside the frontend member's selection routes full no-delta" {
  mb_start && mb_cut
  lsb_commit wiki/notes.md "outside"
  first_dispatch_route
  expect_route full no-delta
}

# --- the branch's own change since the merge base ------------------------------

@test "content only the base brought raises no reason, and the same content on the branch does: hard-full" {
  mb_component_base
  lsb_catchup_init
  lsb_catchup_base_commit apps/web/app/probe.test.ts "export const probe = 1;"
  lsb_catch_up
  lsb_catchup_branch_commit "$MB_COMPONENT" "$(awk 'NR == 26 { print "      Submit"; next } { print }' "$LSB_ROOT/$MB_COMPONENT")"
  first_dispatch_route
  expect_route light quick-eligible || { printf 'case failed: base-only\n' >&2; return 1; }
  lsb_catchup_branch_commit apps/web/app/probe-branch.test.ts "export const probe = 1;"
  first_dispatch_route
  expect_route full hard-full
}

# stub_git_without_merge_base: a git that answers merge-tree the way one below
# the floor does, refusing --merge-base and leaving it out of its usage.
stub_git_without_merge_base() {
  local stub_directory="$BATS_TEST_TMPDIR/old-git" real_git
  real_git="$(command -v git)"
  mkdir -p "$stub_directory"
  cat >"$stub_directory/git" <<EOF
#!/usr/bin/env bash
case " \$* " in
  *" merge-tree -h "*)
    printf 'usage: git merge-tree [--write-tree] [<options>] <branch1> <branch2>\n' >&2
    exit 129
    ;;
  *" merge-tree "*" --merge-base="*)
    printf 'error: unknown option\n' >&2
    exit 129
    ;;
esac
exec "$real_git" "\$@"
EOF
  chmod +x "$stub_directory/git"
  PATH="$stub_directory:$PATH"
}

@test "a git without merge-tree --merge-base routes full git-too-old, not unclassifiable-path" {
  mb_component_base
  mb_line "$MB_COMPONENT" replace 26 '      Submit'
  stub_git_without_merge_base
  first_dispatch_route
  expect_route full git-too-old
}

# --- the classifier stages, through the router --------------------------------

@test "a classifier that returns 2 routes full unclassifiable-path" {
  mb_start
  lsb_commit "$MB_COMPONENT" "$(mb_component_text)"
  mb_append .claude/hooks/lib/audit-quick-classify-lib.sh 'quick_classify_paths() { return 2; }'
  mb_cut
  mb_line "$MB_COMPONENT" replace 26 '      Submit'
  first_dispatch_route
  expect_route full unclassifiable-path
}

@test "twin: the same sandbox with the classifier library intact routes light" {
  mb_start
  lsb_commit "$MB_COMPONENT" "$(mb_component_text)"
  mb_append .claude/hooks/lib/audit-quick-classify-lib.sh '# a comment line'
  mb_cut
  mb_line "$MB_COMPONENT" replace 26 '      Submit'
  first_dispatch_route
  expect_route light quick-eligible
}

@test "quick-path: each non-allowlisted frontend path class routes full: stylesheet, route module, routes.ts, .server file, service, env.server, middleware" {
  lsb_from_template mb-paths
  mb_path_rows "${MB_QUICK_ROWS[@]}"
}

@test "hard-full: each floor path routes full: manifest, env example, non-paired test, config file" {
  lsb_from_template mb-paths
  mb_path_rows "${MB_FLOOR_ROWS[@]}"
}

@test "quick-file-status: an added or a deleted component routes full" {
  local base_sha
  mb_component_base
  base_sha="$LSB_HEAD"
  lsb_commit apps/web/app/components/badge/index.tsx 'const Badge = () => <div className="p-1">Hi</div>;'
  first_dispatch_route
  expect_route full quick-file-status || { printf 'case failed: added component\n' >&2; return 1; }
  reset_sandbox_to "$base_sha" || return 1
  lsb_remove "$MB_COMPONENT"
  first_dispatch_route
  expect_route full quick-file-status
}

@test "quick-element: an added capitalized element routes full" {
  mb_component_base
  mb_line "$MB_COMPONENT" insert 10 '      <Icon />'
  first_dispatch_route
  expect_route full quick-element
}

@test "quick-story-play: a changed story assertion routes full" {
  mb_pair_base
  mb_line "$MB_COMPONENT" replace 10 '      Hello there'
  mb_line "$MB_STORY" replace 23 "    await expect(canvas.getByText('Run')).toBeVisible();"
  first_dispatch_route
  expect_route full quick-story-play
}

@test "twin: a story args edit beside its changed component routes light quick-eligible: the own-story carve-out" {
  mb_pair_base
  mb_line "$MB_COMPONENT" replace 10 '      Hello there'
  mb_line "$MB_STORY" replace 17 "  args: {label: 'Run'},"
  first_dispatch_route
  expect_route light quick-eligible
}

# --- the cap -----------------------------------------------------------------

@test "over-cap: the quick cap is min(40, roster cap): 40 light and 41 full at the roster's 50, 30 light and 31 full at a roster cap of 30" {
  local base_sha
  cap_set_base 10
  [ "$(roster_value "$FRONTEND" light_line_cap)" = "50" ] || return 1
  base_sha="$LSB_HEAD"
  cap_set_branch 10
  first_dispatch_route
  expect_route light quick-eligible || { printf 'case failed: 40 lines at the roster cap of 50\n' >&2; return 1; }
  reset_sandbox_to "$base_sha" || return 1
  cap_set_branch 10 extra
  first_dispatch_route
  expect_route full over-cap || { printf 'case failed: 41 lines at the roster cap of 50\n' >&2; return 1; }
  rm -rf "$BATS_TEST_TMPDIR/lsb-repo" "$BATS_TEST_TMPDIR/lsb-origin.git"
  mb_start
  lsb_commit "$MB_COMPONENT" "$(cap_component 15 old)"
  set_roster_member_key "$FRONTEND" light_line_cap 30
  mb_cut
  base_sha="$LSB_HEAD"
  lsb_commit "$MB_COMPONENT" "$(cap_component 15 new extra)"
  first_dispatch_route
  expect_route full over-cap || { printf 'case failed: 31 lines at a roster cap of 30\n' >&2; return 1; }
  reset_sandbox_to "$base_sha" || return 1
  lsb_commit "$MB_COMPONENT" "$(cap_component 15 new)"
  first_dispatch_route
  expect_route light quick-eligible
}

# --- the own-story carve-out ---------------------------------------------------

@test "hard-full: a paired story whose component did not change routes full" {
  mb_pair_base
  mb_line "$MB_STORY" replace 17 "  args: {label: 'Run'},"
  first_dispatch_route
  expect_route full hard-full
}

@test "hard-full: an adopter-added glob that matches the paired story still fires" {
  mb_start
  lsb_commit "$MB_COMPONENT" "$(mb_component_text)"
  lsb_commit "$MB_STORY" "$(mb_story_text)"
  add_hard_full_glob "$FRONTEND" "apps/web/app/components/card/tests/**"
  mb_cut
  mb_line "$MB_COMPONENT" replace 10 '      Hello there'
  mb_line "$MB_STORY" replace 17 "  args: {label: 'Run'},"
  first_dispatch_route
  expect_route full hard-full
}

@test "hard-full: a story beside a sibling whose class is not component gets no carve-out" {
  local sibling="apps/web/app/styles/inline-link.tsx" story="apps/web/app/styles/tests/inline-link.stories.tsx"
  mb_start
  lsb_commit "$sibling" 'export const InlineLink = () => <a className="underline">x</a>;'
  lsb_commit "$story" "export const Default = {args: {label: 'a'}};"
  mb_cut
  lsb_commit "$sibling" 'export const InlineLink = () => <a className="underline-offset-2">x</a>;'
  lsb_commit "$story" "export const Default = {args: {label: 'b'}};"
  first_dispatch_route
  expect_route full hard-full
}

# --- the shared sandbox helper --------------------------------------------

@test "lsb_init refuses outside a bats per-test temp directory" {
  run env -u BATS_TEST_TMPDIR bash -c '. "$1"; lsb_init' _ "$REPO_ROOT/.gaia/scripts/tests/helpers/light-sandbox.sh"
  [ "$status" -ne 0 ]
  grep -qF 'BATS_TEST_TMPDIR is unset' <<<"$output"
}
