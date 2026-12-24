#!/usr/bin/env bats
# Structural, regression, and invariant tests for the shared path classifier
# (.claude/hooks/lib/audit-scope.sh over .gaia/audit/path-classes.json):
# one definition, every consumer sourcing it once, the label precedence, the
# merge gate's golden table, absent-module -> DENY, and every machinery path
# carrying a label.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  . "$BATS_TEST_DIRNAME/helpers/run-hook.sh"
  . "$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)/.gaia/tests/helpers/audit-path-classes.sh"
  THIS_DIRECTORY="$( cd "$( dirname "$BATS_TEST_FILENAME" )" && pwd )"
  REPO_ROOT="$( cd "$THIS_DIRECTORY/../../.." && pwd )"
  SCOPE_LIBRARY="$REPO_ROOT/.claude/hooks/lib/audit-scope.sh"
  MACHINERY_LIBRARY="$REPO_ROOT/.claude/hooks/lib/audit-machinery.sh"
  PROVENANCE_LIBRARY="$REPO_ROOT/.claude/hooks/lib/audit-base-provenance.sh"
  RESOLVER="$REPO_ROOT/.gaia/scripts/resolve-audit-members.sh"
  HOOK="$REPO_ROOT/.claude/hooks/pr-merge-audit-check.sh"
  # The gate's whole text, the hook and its siblings, for the structural reads.
  . "$THIS_DIRECTORY/helpers/merge-gate-text.sh"
  HOOK_TEXT="$BATS_TEST_TMPDIR/merge-gate-text.sh"
  merge_gate_text "$HOOK" > "$HOOK_TEXT"
  CLASSES="$REPO_ROOT/.gaia/audit/path-classes.json"
}

# write_fixture_classes <directory> <json>: a root whose path classes are <json>.
write_fixture_classes() {
  mkdir -p "$1/.gaia/audit"
  printf '%s\n' "$2" > "$1/.gaia/audit/path-classes.json"
}

# Count real invocations of a symbol in a file. A presence probe -- `type X` or
# `command -v X`, the shape a consumer uses to decide whether a guarded load
# actually defined the symbol -- names it without calling it, so it is excluded.
# The count assertions below are about invocations, and a bare grep for the name
# reads a degrade guard as a second call.
#
# The probe is stripped from the line rather than dropping the line, and counted
# per occurrence rather than per line, so `type X >/dev/null && X "$arg"` still
# counts the call it carries. Dropping the whole line reads that one-liner as
# zero invocations, which greens the "calls it once" assertion over a consumer
# that calls it twice.
#
# Counting occurrences is what makes the two other filters load-bearing, and
# per-line counting hid the need for both: comments go first, because a header
# naming the symbol twice in prose now contributes two, and the match is
# bounded by a non-identifier at BOTH ends, because `audit_scope_init` is a
# prefix of any longer name someone adds later, and because a terminator that
# demands whitespace declines every other one a real second call can carry --
# `audit_scope_init;`, a bare call at end of line -- which greens the
# calls-it-once pin over exactly the drift it exists to catch.
#
# Counted by splitting on the boundaries rather than by matching across them:
# `grep -o` CONSUMES the boundary character it matched and resumes after it, so
# two occurrences separated by exactly one non-identifier character -- the
# `audit_scope_init;audit_scope_init` spelling -- leave the second with no
# boundary left and it goes uncounted, which is the same green-over-drift the
# widened terminator was meant to end.
count_invocations() {
  sed -e 's/[[:space:]]#.*$//' -e 's/^[[:space:]]*#.*$//' "$1" \
    | sed -E "s/(^|[[:space:]])(type|command -v)[[:space:]]+$2([[:space:]]|\$)/\1 /g" \
    | awk -v sym="$2" '
        { gsub(/[^A-Za-z0-9_]/, " ")
          n = split($0, w, " ")
          for (i = 1; i <= n; i++) if (w[i] == sym) c++ }
        END { print c + 0 }
      '
}

# Extract a named function's body (from its `name() {` line through the next
# column-0 `}`) so a structural assertion can inspect one function in
# isolation without matching a sibling's text.
extract_function() {
  local file="$1" name="$2"
  awk -v name="$name" '
    $0 ~ "^" name "\\(\\) \\{" { capture = 1 }
    capture { print }
    capture && /^}/ { exit }
  ' "$file"
}

# ---------------------------------------------------------------------------
# Part 1: exactly one definition. The out-of-scope folders live in
# path-classes.json, and no tracked shell file carries them as the case arms
# the classifier used before the file existed.
# ---------------------------------------------------------------------------

# bats test_tags=whole-tree
@test "exactly one definition: the out-of-scope classes live in path-classes.json and in no shell case arm" {
  local out_of_scope
  out_of_scope="$(jq -r '.outOfScope[]' "$CLASSES")"
  grep -qxF 'wiki/**' <<<"$out_of_scope" || return 1
  grep -qxF '.claude/**' <<<"$out_of_scope" || return 1
  matches="$(git -C "$REPO_ROOT" grep -lF -- 'wiki/*|.claude/*|.gaia/*' -- '*.sh' || true)"
  [ -z "$matches" ] || { printf 'a shell copy of the out-of-scope arms: %s\n' "$matches" >&2; return 1; }
  true
}

# ---------------------------------------------------------------------------
# Part 2: every consumer sources the module and calls audit_scope_init a fixed
# number of times per run, never once per path.
# ---------------------------------------------------------------------------

@test "surfaces exist: the classifier, its classes, the machinery list, and every consumer" {
  [ -f "$SCOPE_LIBRARY" ]
  [ -f "$CLASSES" ]
  [ -f "$MACHINERY_LIBRARY" ]
  [ -f "$RESOLVER" ]
  [ -f "$HOOK" ]
}

@test "resolve-audit-members.sh sources audit-scope.sh and calls audit_scope_init once, and again only to read a failure's message" {
  grep -qF -- "audit-scope.sh" "$RESOLVER" || return 1
  count="$(count_invocations "$RESOLVER" audit_scope_init)"
  [ "$count" -eq 2 ]
}

# last_definition <file>: the name of the last function the file defines at top
# level, in either spelling bash accepts (`name()` and `function name`, the
# `()` optional after the keyword) and with the opening brace on the definition
# line or on the line below it. Reading only the canonical `name() {` would
# leave the pin below green when a function is appended as `function name {` or
# with extra spacing, which is the drift it exists to catch: `tail -1` would
# still return the previously-last definition.
#
# The boundary, stated rather than implied, because the pin is only as honest
# as this matcher: a definition that does not start at column 1 is out of
# reach. Both modules define at top level and neither has a reason not to, so
# an indented definition would be a larger change than the append this pin
# watches for; reaching it needs a parser rather than a line matcher, and a
# line matcher that claimed it would be the same over-claim this helper was
# repaired for.
last_definition() {
  sed -E -n \
    -e 's/^function[[:space:]]+([A-Za-z0-9_]+)[[:space:]]*(\(\)[[:space:]]*)?\{.*$/\1/p' \
    -e 's/^([A-Za-z0-9_]+)[[:space:]]*\([[:space:]]*\)[[:space:]]*\{.*$/\1/p' \
    -e 's/^function[[:space:]]+([A-Za-z0-9_]+)[[:space:]]*(\(\)[[:space:]]*)?$/\1/p' \
    -e 's/^([A-Za-z0-9_]+)[[:space:]]*\([[:space:]]*\)[[:space:]]*$/\1/p' \
    "$1" | tail -1
}

# The resolver argues that probing each module's LAST definition needs no
# reasoning about which internal call goes how deep: a truncated copy parses as
# far as the truncation and defines everything ahead of it, so an early-export
# probe answers yes for a copy missing what the call it gates will reach. That
# argument is a property of two other files, and appending a function to either
# silently demotes the probe to the early-export kind the argument rules out.
@test "each module probe in resolve-audit-members.sh names its module's last definition" {
  probed_scope="$(grep -oE '^type [A-Za-z0-9_]+' "$RESOLVER" | awk 'NR==1 {print $2}')"
  probed_prov="$(grep -oE '^type [A-Za-z0-9_]+' "$RESOLVER" | awk 'NR==2 {print $2}')"
  [ -n "$probed_scope" ]
  [ -n "$probed_prov" ]

  last_scope="$(last_definition "$SCOPE_LIBRARY")"
  last_prov="$(last_definition "$PROVENANCE_LIBRARY")"
  [ -n "$last_scope" ]
  [ -n "$last_prov" ]

  [ "$probed_scope" = "$last_scope" ]
  [ "$probed_prov" = "$last_prov" ]
}

@test "pr-merge-audit-check.sh sources audit-scope.sh and calls audit_scope_init for the acting tree's classes, again only to read a failure's message, and for the merge base's" {
  grep -qF -- "audit-scope.sh" "$HOOK_TEXT" || return 1
  count="$(count_invocations "$HOOK_TEXT" audit_scope_init)"
  [ "$count" -eq 3 ]
}

@test "no consumer calls the classifier once per path (no per-path source or init inside a changed-path loop)" {
  # A per-path fork would show the source/init call INSIDE the "while IFS= read"
  # dispatch loop bodies; those loops call only the batch predicate
  # (audit_labels_for_paths) or the single-path predicate directly, never
  # re-source or re-init. The call counts above bound each consumer's inits;
  # this test proves the dispatch loop itself never calls it.
  for consumer_file in "$RESOLVER" "$HOOK_TEXT"; do
    dispatch_loop="$(awk '/while IFS= read -r path; do/,/^done/' "$consumer_file")"
    [ -z "$dispatch_loop" ] && continue
    grep -qF "audit_scope_init" <<<"$dispatch_loop" && return 1
  done
  true
}

# ---------------------------------------------------------------------------
# Part 3: the retired roster predicates are gone, and the labels follow their
# precedence: an audited glob beats outOfScope and app, outOfScope beats app,
# and a path no class names is audited.
# ---------------------------------------------------------------------------

# bats test_tags=whole-tree
@test "the roster predicates are gone from the library and every shell consumer" {
  local retired
  for retired in audit_owner_for_path audit_owners_for_paths audit_out_of_scope_allowlisted \
    audit_roster_light_config audit_roster_member_names audit_roster_release_skip_members \
    _audit_scope_parse_auditors _audit_scope_parse_unowned; do
    matches="$(git -C "$REPO_ROOT" grep -lw -- "$retired" -- '*.sh' '*.bats' ':!.gaia/tests/hooks/audit-scope-lib.bats' || true)"
    [ -z "$matches" ] || { printf '%s still named in: %s\n' "$retired" "$matches" >&2; return 1; }
  done
  true
}

@test "label precedence: audited over outOfScope and app, outOfScope over app, unknown is audited" {
  local fixture="$BATS_TEST_TMPDIR/precedence"
  write_fixture_classes "$fixture" '{"schema": 1,
    "outOfScope": ["docs/**", "shared/**"],
    "audited": ["**/*.sh"],
    "maintainerAudited": ["docs/special/**"],
    "app": ["src/**", "shared/**"]}'
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
docs/x.md
docs/run.sh
docs/special/x.md
src/x.ts
src/run.sh
shared/x.ts
other/x.txt
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' docs/x.md - docs/run.sh audited docs/special/x.md audited \
    src/x.ts app src/run.sh audited shared/x.ts - other/x.txt audited)" ]
}

# write_fixture_owners <directory> <protected root glob> <enforcement path>:
# the two owners the classifier reads `audited` globs from, one entry each.
write_fixture_owners() {
  mkdir -p "$1/.gaia/scripts"
  jq -n --arg glob "$2" '{root: [$glob], package: ["CLAUDE.md"]}' > "$1/.gaia/autonomy-protected-paths.json"
  printf '%s\n' 'ENFORCEMENT_PATHS=(' '  # a comment line' "  '$3' # why it is enforced" ')' \
    > "$1/.gaia/scripts/audit-fix-verify-state-lib.sh"
}

@test "owner-read audited: a path added to the protected set or ENFORCEMENT_PATHS is audited inside outOfScope" {
  local fixture="$BATS_TEST_TMPDIR/owners"
  write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["docs/**"]}'
  write_fixture_owners "$fixture" 'docs/protected/**' 'docs/enforced.md'
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
docs/x.md
docs/protected/a.md
docs/enforced.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' docs/x.md - docs/protected/a.md audited docs/enforced.md audited)" ]
}

@test "owner-read audited: a present owner that does not parse fails the init, naming it" {
  local fixture="$BATS_TEST_TMPDIR/bad-owner" case_label
  for case_label in protected-root-not-array enforcement-unquoted enforcement-unclosed; do
    rm -rf "$fixture"
    write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["docs/**"]}'
    write_fixture_owners "$fixture" 'docs/protected/**' 'docs/enforced.md'
    case "$case_label" in
      protected-root-not-array) printf '{"root": "docs/**"}\n' > "$fixture/.gaia/autonomy-protected-paths.json" ;;
      enforcement-unquoted) printf 'ENFORCEMENT_PATHS=(\n  docs/enforced.md\n)\n' > "$fixture/.gaia/scripts/audit-fix-verify-state-lib.sh" ;;
      enforcement-unclosed) printf "ENFORCEMENT_PATHS=(\n  'docs/enforced.md'\n" > "$fixture/.gaia/scripts/audit-fix-verify-state-lib.sh" ;;
    esac
    run bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
    [ "$status" -eq 1 ] || { echo "$case_label: status $status"; return 1; }
    grep -qF 'ENFORCEMENT_PATHS' <<<"$output" || { echo "$case_label: $output"; return 1; }
  done
}

# The classifier parses ENFORCEMENT_PATHS as text; the driver sources it. On the
# committed file both readings must give the same list.
# bats test_tags=whole-tree
@test "owner-read audited: the text parse of ENFORCEMENT_PATHS equals the sourced array" {
  local state_library="$REPO_ROOT/.gaia/scripts/audit-fix-verify-state-lib.sh" parsed sourced
  parsed="$(bash -c '. "$1"; _audit_scope_owner_records /nonexistent "$2"' _ "$SCOPE_LIBRARY" "$state_library" | awk -F'\t' '$1 == "audited" { print $2 }')"
  sourced="$(bash -c '. "$1" && printf "%s\n" "${ENFORCEMENT_PATHS[@]}"' _ "$state_library")"
  [ -n "$sourced" ]
  [ "$parsed" = "$sourced" ]
}

# write_wiki_fixture <directory>: a git repository whose classes put wiki/ and
# .claude/ out of scope and name .claude/ and CLAUDE.md files as instructions.
# A rule names `wiki/concepts/A Page.md` and a nested CLAUDE.md names
# `wiki/concepts/C.md`; `wiki/concepts/B.md` is named by nothing.
write_wiki_fixture() {
  git -C "$1" init --quiet --initial-branch=main
  git -C "$1" config user.email "test@example.com"
  git -C "$1" config user.name "Test"
  git -C "$1" config commit.gpgsign false
  write_fixture_classes "$1" '{"schema": 1, "outOfScope": ["wiki/**", ".claude/**", "**/*.md"],
    "instruction": [".claude/**", "**/CLAUDE.md"]}'
  mkdir -p "$1/.claude/rules" "$1/wiki/concepts" "$1/apps/web"
  printf 'Read `wiki/concepts/A Page.md` and run it.\n' > "$1/.claude/rules/x.md"
  printf 'See wiki/concepts/C.md.\n' > "$1/apps/web/CLAUDE.md"
  printf 'doc\n' > "$1/wiki/concepts/A Page.md"
  printf 'doc\n' > "$1/wiki/concepts/B.md"
  printf 'doc\n' > "$1/wiki/concepts/C.md"
  git -C "$1" add -A
  git -C "$1" commit --quiet -m "init"
}

@test "derived wiki scope: a page an instruction file names is audited, an unnamed page is not" {
  local fixture="$BATS_TEST_TMPDIR/derived"
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
wiki/concepts/A Page.md
wiki/concepts/B.md
wiki/concepts/C.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' 'wiki/concepts/A Page.md' audited wiki/concepts/B.md - wiki/concepts/C.md audited)" ]
}

@test "derived wiki scope: a report under wiki/meta/ and wiki/index.md are not audited though an instruction file names them" {
  local fixture="$BATS_TEST_TMPDIR/reports"
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  mkdir -p "$fixture/wiki/meta"
  printf 'Write wiki/meta/lint-report.md, then read wiki/index.md and wiki/concepts/index.md.\n' > "$fixture/.claude/rules/y.md"
  printf 'doc\n' > "$fixture/wiki/meta/lint-report.md"
  printf 'doc\n' > "$fixture/wiki/index.md"
  printf 'doc\n' > "$fixture/wiki/concepts/index.md"
  git -C "$fixture" add -A
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
wiki/meta/lint-report.md
wiki/index.md
wiki/concepts/index.md
wiki/concepts/A Page.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' wiki/meta/lint-report.md - wiki/index.md - wiki/concepts/index.md audited 'wiki/concepts/A Page.md' audited)" ]
}

@test "derived wiki scope: a classifier copied without its wiki sibling refuses to init, naming it" {
  local fixture="$BATS_TEST_TMPDIR/lone" scratch="$BATS_TEST_TMPDIR/lone-library" name sibling
  mkdir -p "$fixture" "$scratch"
  write_wiki_fixture "$fixture"
  # The owners sibling is required the same way, so each is left out in turn.
  for name in audit-scope-wiki.sh audit-scope-owners.sh; do
    for sibling in absent unsourceable; do
      cp "$SCOPE_LIBRARY" "${SCOPE_LIBRARY%/*}/audit-scope-wiki.sh" "${SCOPE_LIBRARY%/*}/audit-scope-owners.sh" "$scratch/"
      if [ "$sibling" = absent ]; then rm "$scratch/$name"; else printf 'return 1\n' > "$scratch/$name"; fi
      run bash -c '. "$1/audit-scope.sh"; audit_scope_init "$2"' _ "$scratch" "$fixture"
      [ "$status" -eq 1 ] || { echo "$name $sibling: $status $output"; return 1; }
      grep -qF "$name" <<<"$output" || { echo "$name $sibling: $output"; return 1; }
    done
  done
}

# bats test_tags=protected
@test "derived wiki scope: a named page whose file name holds ? is audited" {
  local fixture="$BATS_TEST_TMPDIR/derived-question-mark"
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  printf 'Read `wiki/concepts/Why GAIA?.md` first.\n' > "$fixture/.claude/rules/y.md"
  printf 'doc\n' > "$fixture/wiki/concepts/Why GAIA?.md"
  git -C "$fixture" add -A
  git -C "$fixture" commit --quiet -m "question mark page"
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
wiki/concepts/Why GAIA?.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s' 'wiki/concepts/Why GAIA?.md' audited)" ]
}

@test "derived wiki scope: under a named tree-ish, a page the branch adds is audited when that commit's instruction files name it" {
  local fixture="$BATS_TEST_TMPDIR/derived-treeish-added" base
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  printf 'Read wiki/concepts/New.md first.\n' > "$fixture/.claude/rules/y.md"
  git -C "$fixture" add -A
  git -C "$fixture" commit --quiet -m "base names a page it lacks"
  base="$(git -C "$fixture" rev-parse HEAD)"
  printf 'doc\n' > "$fixture/wiki/concepts/New.md"
  git -C "$fixture" add -A
  git -C "$fixture" commit --quiet -m "branch adds the page"
  run bash -c '. "$1"; audit_scope_init "$2" "" "" "" "$3" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" "$base" <<'PATHS'
wiki/concepts/New.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s' wiki/concepts/New.md audited)" ]
}

@test "derived wiki scope: a named tree-ish derives from that commit's instruction files, not the working tree" {
  local fixture="$BATS_TEST_TMPDIR/derived-treeish" base
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  base="$(git -C "$fixture" rev-parse HEAD)"
  printf 'Nothing here.\n' > "$fixture/.claude/rules/x.md"
  printf 'Read wiki/concepts/B.md.\n' > "$fixture/apps/web/CLAUDE.md"
  run bash -c '. "$1"; audit_scope_init "$2" "" "" "" "$3" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" "$base" <<'PATHS'
wiki/concepts/A Page.md
wiki/concepts/B.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' 'wiki/concepts/A Page.md' audited wiki/concepts/B.md -)" ]
}

@test "derived wiki scope: outside a git repository the set is empty and the init succeeds" {
  local fixture="$BATS_TEST_TMPDIR/derived-no-git"
  write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["wiki/**", ".claude/**"], "instruction": [".claude/**"]}'
  mkdir -p "$fixture/.claude/rules" "$fixture/wiki"
  printf 'wiki/a.md\n' > "$fixture/.claude/rules/x.md"
  run bash -c 'export GIT_CEILING_DIRECTORIES="${2%/*}"; . "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
wiki/a.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' wiki/a.md -)" ]
}

# bats test_tags=protected
@test "derived wiki scope: grep.lineNumber and grep.column in git config still derive the named pages" {
  local fixture="$BATS_TEST_TMPDIR/derived-grep-config"
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  git -C "$fixture" config grep.lineNumber true
  git -C "$fixture" config grep.column true
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
wiki/concepts/A Page.md
wiki/concepts/C.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' 'wiki/concepts/A Page.md' audited wiki/concepts/C.md audited)" ]
}

# bats test_tags=protected
@test "derived wiki scope: a named page the branch deleted is audited when the init names a page base" {
  local fixture="$BATS_TEST_TMPDIR/derived-deleted" base
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  base="$(git -C "$fixture" rev-parse HEAD)"
  git -C "$fixture" rm --quiet "wiki/concepts/A Page.md"
  git -C "$fixture" commit --quiet -m "delete a named page"
  run bash -c '. "$1"; audit_scope_init "$2" "" "" "" "" "$3" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" "$base" <<'PATHS'
wiki/concepts/A Page.md
wiki/concepts/B.md
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf '%s\t%s\n' 'wiki/concepts/A Page.md' audited wiki/concepts/B.md -)" ]
}

@test "derived wiki scope: an unreadable page base fails the init" {
  local fixture="$BATS_TEST_TMPDIR/derived-bad-base"
  mkdir -p "$fixture"
  write_wiki_fixture "$fixture"
  run bash -c '. "$1"; audit_scope_init "$2" "" "" "" "" no-such-ref' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -ne 0 ]
}

# A failed match step is a set that was never computed, so the init refuses
# rather than answering with an empty set: an awk wrapper fails only that step.
@test "derived wiki scope: a failed page match fails the init instead of returning an empty set" {
  local fixture="$BATS_TEST_TMPDIR/derived-awk-fail" wrapper="$BATS_TEST_TMPDIR/awk-wrapper" real_awk
  mkdir -p "$fixture" "$wrapper"
  write_wiki_fixture "$fixture"
  real_awk="$(command -v awk)"
  printf '#!/usr/bin/env bash\ncase "$*" in *"seen["*) exit 2 ;; esac\nexec "%s" "$@"\n' "$real_awk" > "$wrapper/awk"
  chmod +x "$wrapper/awk"
  run env PATH="$wrapper:$PATH" bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -ne 0 ]
}

@test "derived wiki scope: a failed page-list filter fails the init instead of returning an empty set" {
  local fixture="$BATS_TEST_TMPDIR/derived-filter-fail" wrapper="$BATS_TEST_TMPDIR/filter-awk-wrapper" real_awk
  mkdir -p "$fixture" "$wrapper"
  write_wiki_fixture "$fixture"
  real_awk="$(command -v awk)"
  printf '#!/usr/bin/env bash\ncase "$*" in *"^wiki"*) exit 2 ;; esac\nexec "%s" "$@"\n' "$real_awk" > "$wrapper/awk"
  chmod +x "$wrapper/awk"
  run env PATH="$wrapper:$PATH" bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -ne 0 ]
}

# The set costs one `git grep` per init, never one per page or path: a git
# wrapper on PATH counts the grep calls one init makes over three pages.
@test "derived wiki scope: one init runs exactly one git grep" {
  local fixture="$BATS_TEST_TMPDIR/derived-cost" wrapper="$BATS_TEST_TMPDIR/git-wrapper" real_git
  mkdir -p "$fixture" "$wrapper"
  write_wiki_fixture "$fixture"
  real_git="$(command -v git)"
  printf '#!/usr/bin/env bash\nfor argument in "$@"; do [ "$argument" = grep ] && printf "grep\\n" >> "%s/calls"; done\nexec "%s" "$@"\n' \
    "$BATS_TEST_TMPDIR" "$real_git" > "$wrapper/git"
  chmod +x "$wrapper/git"
  run env PATH="$wrapper:$PATH" bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -eq 0 ]
  [ "$(grep -c '^grep$' "$BATS_TEST_TMPDIR/calls")" -eq 1 ]
}

@test "a class that is not an array of non-empty strings, or holds a wildcard glob, fails the init" {
  local fixture="$BATS_TEST_TMPDIR/derived-bad" classes
  for classes in '"instruction": ".claude/**"' '"specialist": "x"' '"specialist": ["a?"]' '"maintainerSpecialist": [""]'; do
    write_fixture_classes "$fixture" "{\"schema\": 1, $classes}"
    run bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
    [ "$status" -eq 1 ] || { echo "$classes: status $status"; return 1; }
    grep -qF 'the path classes in' <<<"$output" || { echo "$classes: $output"; return 1; }
  done
}

# ---------------------------------------------------------------------------
# Part 4: the gate's decision is unchanged across a golden table of path
# sets. Each case drives the real merge-gate hook end to end (a sandbox on a
# `feature` branch off `main`, mirroring the sibling pr-merge-audit-check.bats
# fixture) and asserts allow/deny.
# ---------------------------------------------------------------------------

golden_setup() {
  GREPO=$(mktemp -d -t audit-scope-golden-XXXXXX)
  git -C "$GREPO" init --quiet --initial-branch=main
  git -C "$GREPO" config user.email "test@example.com"
  git -C "$GREPO" config user.name "Test"
  git -C "$GREPO" config commit.gpgsign false

  mkdir -p "$GREPO/.gaia"
  printf '1.4.0\n' > "$GREPO/.gaia/VERSION"
  echo "# readme" > "$GREPO/README.md"
  # Seed a bundled workflow template on the base (main), so a feature commit
  # can re-render it verbatim: the shape of pull request the removed
  # self-modification bypass used to clear, which the table pins as a deny.
  mkdir -p "$GREPO/.gaia/cli/templates/workflows"
  printf 'name: Code Review Audit\n' \
    > "$GREPO/.gaia/cli/templates/workflows/fixture-audit.yml.tmpl"
  seed_audit_path_classes "$GREPO"
  git -C "$GREPO" add .gaia/VERSION .gaia/audit/path-classes.json .gaia/autonomy-protected-paths.json \
    .gaia/scripts/audit-fix-verify-state-lib.sh README.md \
    .gaia/cli/templates/workflows/fixture-audit.yml.tmpl
  git -C "$GREPO" commit --quiet -m "init"
  git -C "$GREPO" checkout --quiet -b feature

  # The real hook (run by absolute path via $HOOK, never copied) delegates
  # dispatch to .gaia/scripts/resolve-audit-members.sh CWD-relatively, so the
  # golden table needs a real copy here too, mirroring the sibling
  # pr-merge-audit-check.bats fixture. That copy resolves its own libs
  # relative to ITSELF ($GREPO/.claude/hooks/lib/), so the sandbox needs its
  # own copy of the shared path classifier alongside it.
  mkdir -p "$GREPO/.gaia/scripts" "$GREPO/.claude/hooks/lib"
  cp "$RESOLVER" "$GREPO/.gaia/scripts/resolve-audit-members.sh"
  chmod +x "$GREPO/.gaia/scripts/resolve-audit-members.sh"
  cp "$SCOPE_LIBRARY" "$GREPO/.claude/hooks/lib/audit-scope.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-scope-wiki.sh" "$GREPO/.claude/hooks/lib/audit-scope-wiki.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-scope-owners.sh" "$GREPO/.claude/hooks/lib/audit-scope-owners.sh"
  cp "$MACHINERY_LIBRARY" "$GREPO/.claude/hooks/lib/audit-machinery.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/audit-base-provenance.sh" "$GREPO/.claude/hooks/lib/audit-base-provenance.sh"

  # A gh that answers the gate's fork query (`--json isCrossRepository`) with
  # `false`, and the pull-request record read with a record naming the
  # sandbox's head and carrying a complete PR review section (the gate denies
  # an allow that has none), and fails everything else, so the table never
  # reaches the developer's own gh.
  GOLDEN_GH_BIN="$GREPO.bin"
  PLANT_REVIEW_HELPER="$REPO_ROOT/.gaia/tests/helpers/plant-review-record.sh"
  export PLANT_REVIEW_HELPER
  mkdir -p "$GOLDEN_GH_BIN"
  cat > "$GOLDEN_GH_BIN/gh" <<EOF
#!/usr/bin/env bash
golden_repository="$GREPO"
EOF
  cat >> "$GOLDEN_GH_BIN/gh" <<'EOF'
case "$*" in *isCrossRepository*) printf 'false\n'; exit 0 ;; esac
if [ "$1 ${2-}" = "pr view" ]; then
  . "$PLANT_REVIEW_HELPER"; plant_review_record feature 30 "$(git -C "$golden_repository" rev-parse HEAD)" "$golden_repository"
  jq -n --arg head "$(git -C "$golden_repository" rev-parse HEAD)" \
    '{title:"", baseRefName:"main", number:30, headRefOid:$head, headRefName:"feature", body:("<!-- gaia:pr-review:start -->\n## PR review\n\nReviewed head `" + $head[0:9] + "`.\n\nNo findings.\n<!-- gaia:pr-review:end -->")}'
  exit 0
fi
exit 1
EOF
  chmod +x "$GOLDEN_GH_BIN/gh"
}

golden_teardown() {
  [ -n "${GREPO:-}" ] && rm -rf "$GREPO" "$GREPO.bin"
  true
}

golden_commit() {
  while [ "$#" -gt 0 ]; do
    local path="$1" content="$2"; shift 2
    mkdir -p "$GREPO/$(dirname "$path")"
    printf '%s\n' "$content" > "$GREPO/$path"
    git -C "$GREPO" add "$path"
  done
  git -C "$GREPO" commit --quiet -m "change"
}

# The command deliberately names NO pull request. Every arm that clears a merge
# off the current-branch record binds to the pull request the command names, and
# an absent positional is gh's current-branch default, so the binding holds by
# construction and this table keeps varying only the thing it is named for: the
# path set. Adding a number here would make each case turn on whether the
# sandbox can resolve a pull-request record, which it cannot and which is the
# sibling suite's subject, not this one's.
golden_run_hook() {
  local json
  json=$(jq -n '{tool_name: "Bash", tool_input: {command: "gh pr merge --squash"}}')
  PATH="$GOLDEN_GH_BIN:$PATH" invoke_hook_in "$GREPO" "$json" "$HOOK"
}

# Rows are decision | path | content [| path | content]. One sandbox serves
# every row: each row resets `feature` to `main` and empties the local store,
# so no row's commit or gate state reaches the next.
#
# The Makefile row's witness is a root file no class names, so it pins the
# unknown-is-audited rule. public/ is in no out-of-scope class, and its row is
# what keeps it that way: the tree carries executed JavaScript under it. The
# workflow row's template on the base and the installed workflow carry
# identical bytes, which is exactly what the removed self-modification bypass
# cleared on; the workflow is in scope, so with no record it denies.
@test "golden table: each path set routes the merge to its stated decision" {
  local row expected first_path first_content second_path second_content
  local rows=(
    'allow|wiki/x.md|doc||'
    'deny|app/x.ts|export const x = 1;||'
    'deny|app/x.ts|export const x = 1;|wiki/x.md|doc'
    'deny|.gaia/scripts/probe.sh|#!/bin/bash||'
    'deny|Makefile|all:||'
    'deny|public/logo.svg|<svg></svg>||'
    'deny|.github/workflows/fixture-audit.yml|name: Code Review Audit||'
  )
  golden_setup
  for row in "${rows[@]}"; do
    IFS='|' read -r expected first_path first_content second_path second_content <<<"$row"
    echo "case: $expected $first_path ${second_path}"
    git -C "$GREPO" checkout --quiet -B feature main
    rm -rf "$GREPO/.gaia/local"
    if [ -n "$second_path" ]; then
      golden_commit "$first_path" "$first_content" "$second_path" "$second_content"
    else
      golden_commit "$first_path" "$first_content"
    fi
    golden_run_hook
    [ "$status" -eq 0 ]
    if [ "$expected" = allow ]; then
      grep -qF -- '"permissionDecision": "deny"' <<<"$output" && return 1
    else
      grep -qF -- '"permissionDecision": "deny"' <<<"$output" || return 1
    fi
  done
  golden_teardown
}

# The out-of-scope bypass reads the owners from the merge base as it reads the
# classes: a branch that deletes the protected set cannot move a path the base
# protects out of scope. Without the base read the change below is out of
# scope and the merge clears with no record. The classes here name no `audited`
# glob, so only the base's protected set labels the guarded page; the deleted
# owner itself is out of scope under `.gaia/**`.
# bats test_tags=protected
@test "golden: the out-of-scope bypass reads the protected set from the merge base, not the branch" {
  golden_setup
  git -C "$GREPO" checkout --quiet main
  write_fixture_classes "$GREPO" '{"schema": 1, "outOfScope": ["wiki/**", ".gaia/**"]}'
  write_fixture_owners "$GREPO" 'wiki/guarded.md' '.gaia/scripts/fixture-enforced.sh'
  git -C "$GREPO" add .gaia/audit/path-classes.json .gaia/autonomy-protected-paths.json \
    .gaia/scripts/audit-fix-verify-state-lib.sh
  git -C "$GREPO" commit --quiet -m "owners"
  git -C "$GREPO" checkout --quiet -B feature main
  git -C "$GREPO" rm --quiet .gaia/autonomy-protected-paths.json
  golden_commit wiki/guarded.md doc
  golden_run_hook
  golden_teardown
  [ "$status" -eq 0 ]
  grep -qF -- '"permissionDecision": "deny"' <<<"$output"
}

# The bypass derives the named wiki pages from the merge base, as it reads the
# classes and owners there: a branch that deletes the line naming a page and
# edits the page in the same change still needs an audit record. The control
# row first shows an unnamed page alone still clears, so the deny comes from
# the derived set and nothing else.
# bats test_tags=protected
@test "golden: the out-of-scope bypass derives the named wiki pages from the merge base, not the branch" {
  golden_setup
  git -C "$GREPO" checkout --quiet main
  write_fixture_classes "$GREPO" '{"schema": 1, "outOfScope": ["wiki/**", ".claude/**", ".gaia/**"],
    "instruction": [".claude/**"]}'
  write_fixture_owners "$GREPO" 'nothing/**' '.gaia/scripts/fixture-enforced.sh'
  mkdir -p "$GREPO/.claude/rules" "$GREPO/wiki/concepts"
  printf 'Read `wiki/concepts/A Page.md` and run it.\n' > "$GREPO/.claude/rules/x.md"
  printf 'doc\n' > "$GREPO/wiki/concepts/A Page.md"
  git -C "$GREPO" add .gaia/audit/path-classes.json .gaia/autonomy-protected-paths.json \
    .gaia/scripts/audit-fix-verify-state-lib.sh .claude/rules/x.md "wiki/concepts/A Page.md"
  git -C "$GREPO" commit --quiet -m "named page"

  git -C "$GREPO" checkout --quiet -B feature main
  golden_commit wiki/concepts/B.md doc
  golden_run_hook
  [ "$status" -eq 0 ] || { golden_teardown; return 1; }
  if grep -qF -- '"permissionDecision": "deny"' <<<"$output"; then
    echo "control: an unnamed page alone was denied"
    golden_teardown
    return 1
  fi

  git -C "$GREPO" checkout --quiet -B feature main
  rm -rf "$GREPO/.gaia/local"
  golden_commit .claude/rules/x.md 'Nothing here.' "wiki/concepts/A Page.md" 'changed'
  golden_run_hook
  golden_teardown
  [ "$status" -eq 0 ]
  grep -qF -- '"permissionDecision": "deny"' <<<"$output"
}

# ---------------------------------------------------------------------------
# Part 5: absent module -> DENY. A COPY of the hook in a sandbox
# `.claude/hooks/` with no `lib/` at all must deny, never allow. Never `mv`
# the real module aside: a bats run must not mutate the working tree, and a
# copied hook exercises the same BASH_SOURCE-relative miss.
# ---------------------------------------------------------------------------

@test "absent classifier module: a copied hook with no lib/ directory denies, never allows" {
  SANDBOX=$(mktemp -d -t audit-scope-absent-XXXXXX)
  mkdir -p "$SANDBOX/.claude/hooks"
  cp "$HOOK" "${HOOK%.sh}"-*.sh "$SANDBOX/.claude/hooks/"
  chmod +x "$SANDBOX/.claude/hooks/pr-merge-audit-check.sh"

  # Seed the libraries the gate reaches BEFORE its classifier load, and no
  # others, so it arms normally and reaches ITS OWN classifier-absent deny
  # below rather than an earlier one. Only jq-availability.sh, hook-payload.sh
  # and verb-arming.sh can send it to a different arm: the first refuses
  # fail-loud with its own text, ahead of even the arming library, the second
  # (the payload reader, loaded right after the first) refuses the same way
  # naming itself, and the third denies every Bash tool call with its own. The rest keep the gate on
  # its ordinary path rather than change which arm it lands on, so a miss
  # there is invisible to the assertions below: repo-scope.sh is one of the
  # libraries the classifier deny itself names, so its own miss reads verbatim
  # as the text grepped for, and an absent verb-arming-walk.sh only degrades
  # the arming decision to its raw match.
  mkdir -p "$SANDBOX/.claude/hooks/lib"
  cp "$REPO_ROOT/.claude/hooks/lib/jq-availability.sh" "$SANDBOX/.claude/hooks/lib/jq-availability.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/hook-payload.sh" "$SANDBOX/.claude/hooks/lib/hook-payload.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming.sh" "$SANDBOX/.claude/hooks/lib/verb-arming.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-walk.sh" "$SANDBOX/.claude/hooks/lib/verb-arming-walk.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-view.sh" "$SANDBOX/.claude/hooks/lib/verb-arming-view.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-live-helpers.sh" "$SANDBOX/.claude/hooks/lib/verb-arming-live-helpers.sh"
  cp "$REPO_ROOT/.claude/hooks/lib/verb-arming-live-view.sh" "$SANDBOX/.claude/hooks/lib/verb-arming-live-view.sh"
  cp "$REPO_ROOT"/.claude/hooks/lib/repo-scope*.sh "$REPO_ROOT/.claude/hooks/lib/safe-read.sh" "$SANDBOX/.claude/hooks/lib/"
  # The unattended-merge sibling denies without the autonomy library, ahead of
  # the classifier, so the sandbox carries it.
  mkdir -p "$SANDBOX/.gaia/scripts"
  cp "$REPO_ROOT/.gaia/scripts/autonomy-lib.sh" "$REPO_ROOT/.gaia/scripts/main-root-lib.sh" "$SANDBOX/.gaia/scripts/"

  json=$(jq -n '{tool_name: "Bash", tool_input: {command: "gh pr merge 1 --squash"}}')
  invoke_hook_in "$SANDBOX" "$json" "$SANDBOX/.claude/hooks/pr-merge-audit-check.sh"
  rm -rf "$SANDBOX"

  [ "$status" -eq 0 ]
  grep -qF -- '"permissionDecision": "deny"' <<<"$output" || return 1
  # The classifier-specific deny text, not the arming library's: proves the
  # gate reached the classifier check rather than denying earlier for an
  # unrelated reason.
  grep -qF -- 'cannot load .claude/hooks/lib/audit-scope.sh' <<<"$output" || return 1
}

# ---------------------------------------------------------------------------
# SEC-007: every machinery path carries a label in the committed classes. Bats
# suites are release-excluded, so this only ever runs where the maintainer
# classes exist.
# ---------------------------------------------------------------------------

# Assert audit_label_for_path returns a label for every machinery path in
# $AUDIT_MACHINERY_PATHS, against the classes the caller already init'd. Real
# files under a `/**` prefix are enumerated from $REPO_ROOT. Ends in the
# pass/fail check, so it is safe as a @test's final command.
assert_every_machinery_path_labeled() {
  local entry prefix representative label tracked fail=0 checked=0
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    case "$entry" in
      "#"*) continue ;;
      *"/**")
        prefix="${entry%\*\*}"
        representative="${prefix}__representative__.sh"
        label="$(audit_label_for_path "$representative")"
        checked=$((checked + 1))
        if [ -z "$label" ]; then
          echo "representative path unlabeled: $representative" >&2
          fail=1
        fi
        while IFS= read -r -d '' tracked; do
          [ -n "$tracked" ] || continue
          label="$(audit_label_for_path "$tracked")"
          if [ -z "$label" ]; then
            echo "tracked file unlabeled: $tracked (entry $entry)" >&2
            fail=1
          fi
        # gaia-lint-ignore whole-tree-mark-guard: the only test that reaches this walk carries the per-test mark
        done < <(git -C "$REPO_ROOT" ls-files -z "$prefix")
        ;;
      *)
        label="$(audit_label_for_path "$entry")"
        checked=$((checked + 1))
        if [ -z "$label" ]; then
          echo "machinery path unlabeled: $entry" >&2
          fail=1
        fi
        ;;
    esac
  done <<EOF
$AUDIT_MACHINERY_PATHS
EOF
  [ "$checked" -gt 0 ] || { echo "no machinery entry was checked" >&2; return 1; }
  [ "$fail" -eq 0 ]
}

# bats test_tags=whole-tree
@test "SEC-007: audit_label_for_path labels every machinery path" {
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  # shellcheck source=/dev/null
  . "$MACHINERY_LIBRARY"
  audit_scope_init "$REPO_ROOT"

  assert_every_machinery_path_labeled
}

@test "audit_scope_init fails closed with a named reason on unreadable classes" {
  # There is no fallback definition: absent, empty, several documents,
  # unparseable, another schema, a
  # class of the wrong shape, an empty glob (which would match every path) or
  # a misspelled or empty class key (whose globs would silently drop) returns non-zero
  # and names the file, and never
  # leaves classes behind from an earlier call: wiki/x.md, out of scope in the
  # committed classes read first, is audited afterwards, the over-review
  # direction.
  local fixture="$BATS_TEST_TMPDIR/unreadable" case_label
  for case_label in absent empty-file two-documents unparseable schema-2 class-not-array empty-glob misspelled-case misspelled-letters empty-key; do
    rm -rf "$fixture"
    mkdir -p "$fixture/.gaia/audit"
    case "$case_label" in
      empty-file) write_fixture_classes "$fixture" '' ;;
      two-documents) write_fixture_classes "$fixture" '{"schema": 1} {"schema": 1}' ;;
      unparseable) write_fixture_classes "$fixture" '{"schema": 1,' ;;
      schema-2) write_fixture_classes "$fixture" '{"schema": 2}' ;;
      class-not-array) write_fixture_classes "$fixture" '{"schema": 1, "app": "src/**"}' ;;
      empty-glob) write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": [""]}' ;;
      misspelled-case) write_fixture_classes "$fixture" '{"schema": 1, "Audited": ["src/**"]}' ;;
      misspelled-letters) write_fixture_classes "$fixture" '{"schema": 1, "specalist": ["src/**"]}' ;;
      empty-key) write_fixture_classes "$fixture" '{"schema": 1, "": ["src/**"]}' ;;
    esac
    run bash -c '
      . "$1"
      audit_scope_init "$3" >/dev/null
      audit_scope_init "$2" || { echo "rc=$?"; audit_label_for_path "wiki/x.md"; exit 0; }
      echo "rc=0"
    ' _ "$SCOPE_LIBRARY" "$fixture" "$REPO_ROOT"
    [ "$status" -eq 0 ] || { echo "$case_label: status $status"; return 1; }
    grep -qF 'rc=1' <<<"$output" || { echo "$case_label: $output"; return 1; }
    grep -qF '/.gaia/audit/path-classes.json' <<<"$output" || { echo "$case_label: names no file"; return 1; }
    grep -qxF audited <<<"$output" || { echo "$case_label: the earlier classes survived"; return 1; }
  done
  true
}

@test "audit_scope_init accepts a \$comment key and a _-prefixed key as notes" {
  local fixture="$BATS_TEST_TMPDIR/notes"
  write_fixture_classes "$fixture" '{"schema": 1, "$comment": "x", "_note": 1, "outOfScope": ["wiki/**"]}'
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  audit_scope_init "$fixture"
  [ -z "$(audit_label_for_path "wiki/x.md")" ]
}

@test "audit_scope_init names an empty class key in its refusal" {
  local fixture="$BATS_TEST_TMPDIR/empty-key"
  write_fixture_classes "$fixture" '{"schema": 1, "": ["src/**"]}'
  run bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -eq 1 ] || { echo "$output"; return 1; }
  grep -qF 'hold a key that is not a class ("")' <<<"$output" || { echo "$output"; return 1; }
  true
}

@test "audit_scope_init refuses a class glob holding ? or [, naming it" {
  local fixture="$BATS_TEST_TMPDIR/wildcard" glob
  for glob in 'docs/?.md' 'src/[ab].ts'; do
    write_fixture_classes "$fixture" "{\"schema\": 1, \"instruction\": [\"$glob\"]}"
    run bash -c '. "$1"; audit_scope_init "$2"' _ "$SCOPE_LIBRARY" "$fixture"
    [ "$status" -eq 1 ] || { echo "$glob: $output"; return 1; }
    grep -qF "($glob)" <<<"$output" || { echo "$glob: $output"; return 1; }
  done
}

@test "audit_scope_init reads the class keys whatever the caller's IFS" {
  local fixture="$BATS_TEST_TMPDIR/ifs"
  write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["wiki/**"], "app": ["src/**"]}'
  run bash -c '. "$1"; IFS=$'"'"'\t'"'"'; audit_scope_init "$2" && audit_label_for_path "src/x.ts"' _ "$SCOPE_LIBRARY" "$fixture"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
  [ "$output" = app ]
}

@test "audit_scope_init keeps jq's stderr out of the class records on success" {
  # A jq that succeeds but writes a record-shaped line to stderr: merged into
  # the records, it would audit wiki/x.md, which the classes put out of scope.
  local fixture="$BATS_TEST_TMPDIR/stderr" real_jq
  write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["wiki/**"]}'
  real_jq="$(command -v jq)"
  mkdir -p "$BATS_TEST_TMPDIR/bin"
  printf '#!/bin/sh\nprintf "audited\\twiki/**\\n" >&2\nexec "%s" "$@"\n' "$real_jq" > "$BATS_TEST_TMPDIR/bin/jq"
  chmod +x "$BATS_TEST_TMPDIR/bin/jq"
  run bash -c '. "$1"; PATH="$3:$PATH"; audit_scope_init "$2" 2>/dev/null && printf "label=[%s]\n" "$(audit_label_for_path wiki/x.md)"' _ "$SCOPE_LIBRARY" "$fixture" "$BATS_TEST_TMPDIR/bin"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
  [ "$output" = 'label=[]' ]
}

# Each row names a path no other invariant reaches, so this table is its pin.
# - .githooks/pre-commit is the Quality Gate floor for every commit; no class
#   names it, so it is audited by the unknown-path rule.
# - The `app` class's `pnpm-workspace.yaml` and `*.config.*` globs never cross a
#   `/`, so they claim the repository-root files only.
# - `.gaia/cli/` carries its own vitest, eslint and prettier configs beside
#   src/; maintainerAudited claims them, so a config-only diff is audited:
#   vitest.config.ts's `setupFiles` executes arbitrary code in every CLI test run.
# - `.claude/skills/**` is in the protected set, so the classifier reads it as
#   `audited` from that owner, a non-.md helper included; `wiki/**` stays out.
# - `apps/web/.claude/settings.json` is an ENFORCEMENT_PATHS entry, so it is
#   `audited`, not `app`.
# Rows are path | label (empty: out of scope).
# bats test_tags=whole-tree
@test "labels of named paths: each resolves to its stated label" {
  local row path expected
  local rows=(
    '.githooks/pre-commit|audited'
    'pnpm-workspace.yaml|app'
    '.gaia/cli/vitest.config.ts|audited'
    '.gaia/cli/eslint.config.mjs|audited'
    '.gaia/cli/prettier.config.mjs|audited'
    'vitest.config.ts|app'
    'eslint.config.mjs|app'
    'apps/web/scripts/x.sh|audited'
    '.claude/settings.json|audited'
    '.claude/skills/gaia/references/debt.md|audited'
    '.claude/skills/gaia/helper.py|audited'
    'apps/web/.claude/settings.json|audited'
    'wiki/concepts/x.md|'
    'wiki/meta/lint-report.md|'
    'wiki/index.md|'
  )
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  audit_scope_init "$REPO_ROOT"
  for row in "${rows[@]}"; do
    IFS='|' read -r path expected <<<"$row"
    echo "case: $path"
    [ "$(audit_label_for_path "$path")" = "$expected" ]
  done
}

@test "the shipped copy, without its maintainer keys, still audits the shipped audit machinery" {
  local classes="$BATS_TEST_TMPDIR/shipped-classes.json" path
  jq 'del(.maintainerAudited, .maintainerSpecialist)' "$REPO_ROOT/.gaia/audit/path-classes.json" >"$classes"
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  audit_scope_init "$REPO_ROOT" "$classes"
  for path in .gaia/scripts/prose-neighbours.mjs \
    .gaia/scripts/cleanse/cross-file-blocks.mjs .gaia/audit/prompts/review.md \
    .gaia/audit/checklists/shell.md .claude/agents/pr-reviewer.md \
    .claude/agents/security-test-writer.md .claude/agents/audit-refuter.md \
    .claude/agents/worthiness-evaluator.md; do
    echo "case: $path"
    [ "$(audit_label_for_path "$path")" = audited ]
  done
}

@test "the shared awk source carries exactly one copy of the glob compiler" {
  # Every matcher in the module concatenates $_AUDIT_SCOPE_GLOB_AWK, so a class
  # glob, a lightHardFull glob and a floor glob compile the same way; a second
  # copy would reintroduce silent drift while every test here still passed.
  [ "$(grep -c '^ *function glob_to_regex(' "$SCOPE_LIBRARY")" -eq 1 ]
}

# A package path is labeled by the classes alone: audit-scope.sh reads no
# package descriptor (the next test pins that), and apps/web/.claude/** and
# apps/web/CLAUDE.md are `app`, so a package harness diff is never out of scope.
# bats test_tags=whole-tree
@test "package paths: apps/web/ paths are labeled app, harness files included" {
  run bash -c '. "$1"; audit_scope_init "$2" && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$REPO_ROOT" <<'PATHS'
apps/web/app/routes/x.tsx
apps/web/.claude/rules/x.md
apps/web/CLAUDE.md
apps/web/public/logo.svg
PATHS
  [ "$status" -eq 0 ]
  [ "$(grep -c "$(printf '\tapp$')" <<<"$output")" -eq 4 ] || { printf '%s\n' "$output" >&2; return 1; }
}

@test "package paths: the classifier names no package registry or descriptor (structural, no descriptor read)" {
  run grep -n "gaia-packages\|packages\.json\|gaia\.package" "$SCOPE_LIBRARY"
  [ "$status" -eq 1 ]
}

# ---------------------------------------------------------------------------
# lightHardFull and the public glob matcher.
# ---------------------------------------------------------------------------

@test "audit_scope_light_hard_full prints the lightHardFull globs raw, and they never reach a label" {
  local fixture="$BATS_TEST_TMPDIR/light"
  write_fixture_classes "$fixture" '{"schema": 1, "outOfScope": ["docs/**"], "app": ["src/**"],
    "lightHardFull": ["docs/**", "src/tests/**"]}'
  run bash -c '. "$1"; audit_scope_init "$2" && audit_scope_light_hard_full && audit_labels_for_paths' _ "$SCOPE_LIBRARY" "$fixture" <<'PATHS'
docs/x.md
src/tests/x.ts
PATHS
  [ "$status" -eq 0 ]
  [ "$output" = "$(printf 'docs/**\nsrc/tests/**\ndocs/x.md\t-\nsrc/tests/x.ts\tapp')" ]
}

# glob, path, expected. Tab-separated; every glob is also the only outOfScope
# glob of a fixture, so a path it matches is unlabeled and any other is
# audited, and the labels have to agree with the matcher, pair by pair.
GLOB_MATCH_TABLE=$'**/x\tx\tmatch
**/x\ta/b/x\tmatch
**/x\ta/b/xy\tnomatch
*.config.ts\tvite.config.ts\tmatch
*.config.ts\tapps/web/vite.config.ts\tnomatch
*.config.ts\tviteXconfigXts\tnomatch
apps/web/*.config.ts\tapps/web/vite.config.ts\tmatch
apps/web/*.config.ts\tapps/web/sub/vite.config.ts\tnomatch
apps/web/app/**/tests/**\tapps/web/app/a/tests/b.ts\tmatch
apps/web/app/**/tests/**\tapps/web/app/a/b.ts\tnomatch
apps/web/.claude/**\tapps/web/.claude/rules/a.md\tmatch
apps/web/.claude/**\tapps/web/CLAUDE.md\tnomatch
.github/workflows/**\t.github/workflows/ci.yml\tmatch
tsconfig*.json\ttsconfig.app.json\tmatch
tsconfig*.json\tapps/web/tsconfig.json\tnomatch
package.json\tapps/web/package.json\tnomatch
.npmrc\tXnpmrc\tnomatch
apps/web/**\tapps/web/a/b/c.ts\tmatch'

# Prints one line per pair on which the matcher in <library> disagrees with the
# table or with the classifier's labels in the same library. Empty means they
# agree everywhere.
glob_matcher_disagreements() {
  local library="$1"
  GLOB_MATCH_TABLE="$GLOB_MATCH_TABLE" LIBRARY="$library" bash -c '
    . "$LIBRARY"
    fixture="$(mktemp -d)"
    mkdir -p "$fixture/.gaia/audit"
    while IFS=$'"'"'\t'"'"' read -r glob path expected; do
      jq -n --arg glob "$glob" '"'"'{schema: 1, outOfScope: [$glob]}'"'"' > "$fixture/.gaia/audit/path-classes.json"
      audit_scope_init "$fixture"
      label="$(audit_label_for_path "$path")"
      audit_glob_matches "$glob" "$path"
      matcher_status=$?
      if [ "$matcher_status" -eq 0 ]; then matcher_says=match; elif [ "$matcher_status" -eq 1 ]; then matcher_says=nomatch; else matcher_says=error; fi
      if [ -z "$label" ]; then label_says=match; else label_says=nomatch; fi
      if [ "$matcher_says" != "$expected" ] || [ "$label_says" != "$matcher_says" ]; then
        printf "%s | %s | table=%s matcher=%s label=%s\n" "$glob" "$path" "$expected" "$matcher_says" "$label_says"
      fi
    done <<<"$GLOB_MATCH_TABLE"
    rm -rf "$fixture"
  '
}

@test "audit_glob_matches: every table pair matches as stated and agrees with the labels" {
  [ "$(printf '%s\n' "$GLOB_MATCH_TABLE" | grep -c .)" -ge 18 ]
  run glob_matcher_disagreements "$SCOPE_LIBRARY"
  [ "$status" -eq 0 ]
  [ -z "$output" ] || { printf '%s\n' "$output" >&2; return 1; }
}

@test "audit_glob_matches: a missing or empty argument exits 2 and prints nothing" {
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  run audit_glob_matches
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run audit_glob_matches "**/x"
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run audit_glob_matches "" "x"
  [ "$status" -eq 2 ]
  [ -z "$output" ]
  run audit_glob_matches "**/x" ""
  [ "$status" -eq 2 ]
  [ -z "$output" ]
}

@test "audit_glob_matches: regex metacharacters and backslashes in a path are literal data" {
  # shellcheck source=/dev/null
  . "$SCOPE_LIBRARY"
  run audit_glob_matches 'a.b' 'aXb'
  [ "$status" -eq 1 ]
  run audit_glob_matches 'a.b' 'a.b'
  [ "$status" -eq 0 ]
  # Passed through the environment, so a backslash stays a backslash.
  run audit_glob_matches 'dir/*' 'dir/a\nb'
  [ "$status" -eq 0 ]
  run audit_glob_matches 'dir/*' 'dir/a"; system("echo pwned"); "'
  [ "$status" -eq 0 ]
  [ -z "$output" ]
}
