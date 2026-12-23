#!/usr/bin/env bats
#
# Doc-conformance suite for the single-carrier rule in `/gaia-debt`'s playbook
# (.claude/skills/gaia/references/debt.md): the PR body is the only place a
# `Closes #N` may live, because it is the only carrier the drop path can
# correct.
#
# What it guards. A squash merge concatenates the branch's commit bodies into
# the merge commit message and GitHub parses closing keywords out of that
# message, so a trailer written into a commit closes its issue no matter what
# the PR body says. A member dropped from a batch after its commits exist
# therefore closes as `COMPLETED` with nothing fixed, silently: the issue
# leaves the backlog, leaves the count, and a closed issue is indistinguishable
# from a fixed one.
#
# Four invariants, one per failure route:
#   1. the commit step forbids a closing keyword in any commit message, and
#      says why (the squash concatenation), so the rule is not folklore;
#   2. a drop after the commits are written rewrites those commit messages,
#      not just the PR body;
#   3. the post-merge block verifies the set of issues the merge actually
#      closed against the set the run intended to close, which is what turns a
#      silent wrong outcome into a visible one;
#   4. the three screens (security, staleness, design) run before any branch
#      exists, so a member one of them takes out has no commit to correct.
#
# Section-scoped, not whole-file: every assertion runs over the body of the one
# section that owns the invariant, so a phrase surviving somewhere else in the
# file cannot green a section that dropped it. Extraction terminates on the
# next same-or-shallower heading, so an H2's H3 children stay inside it and an
# H3's H3 siblings do not.
#
# The same hazard reappears WITHIN a section, and two needles here are chosen
# against it: a bare `fixes` is satisfied by unrelated prose in the section
# that owns the keyword rule, and a bare `Closes #N` by a second occurrence in
# the section that owns the drop path. Each needle below is pinned to text only
# its own clause can produce; prove any new one by deleting the clause it
# guards and watching the test go red.
#
# Extraction constraint: the terminator arm matches a `#`-prefixed line with no
# fence tracking, so a shell comment at column 0 inside a fenced block would
# read as an H1 and truncate the haystack early. No section read here carries
# one. The error direction is over-strict (a truncated haystack fails, it never
# passes falsely), so adding such a fenced example is a deliberate choice that
# reds this suite rather than a silent hole.
#
# Assertion style: .claude/rules/bats-assertions.md.

setup() {
  REPO_ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  DEBT_MD="$REPO_ROOT/.claude/skills/gaia/references/debt.md"
}

# extract_section <heading-line-prefix>
# Prints the body of the first section whose heading line starts with the given
# literal prefix (heading included), up to but excluding the next heading of
# the same or a shallower level. Prints nothing when no heading matches, which
# fails the non-empty assertion each test opens with rather than passing
# vacuously over an empty haystack.
extract_section() {
  awk -v want="$1" '
    !found && index($0, want) == 1 {
      found = 1
      match($0, /^#+/)
      level = RLENGTH
      print
      next
    }
    found && /^#+ / {
      match($0, /^#+/)
      if (RLENGTH <= level) exit
    }
    found { print }
  ' "$DEBT_MD"
}

# --- 1. the commit step forbids a closing keyword ---------------------------

@test "the commit step forbids a closing keyword in any commit message" {
  section="$(extract_section '## Resolve the selected unit')"
  [ -n "$section" ]
  grep -Eiq "closing keyword" <<<"$section" || { echo "case: forbids a closing keyword" >&2; return 1; }
  grep -Eiq "no commit message" <<<"$section" || { echo "case: forbids it in any commit message" >&2; return 1; }
  # `Closes` is not the only spelling GitHub acts on; the needle is the pair as
  # written, since a bare `fixes` is satisfied by "Implement all fixes".
  grep -qF -- '(`Closes`, `Fixes`, `Resolves`)' <<<"$section" || { echo "case: names the alternate spellings" >&2; return 1; }
  grep -qF -- "the squash merge would close that issue whatever the pull request says" <<<"$section" || { echo "case: says why" >&2; return 1; }
}

@test "the pull request body carries one closing line for each member" {
  section="$(extract_section '## Resolve the selected unit')"
  [ -n "$section" ]
  grep -qF -- 'with one `Closes #N` line for each member' <<<"$section"
}

# --- 2. the drop path reaches the commit messages ---------------------------

@test "the drop path rewrites the commit messages, not only the PR body" {
  section="$(extract_section '### Dropping a member after its commits are written')"
  [ -n "$section" ]
  grep -qF -- "reword any commit that closes it, then force-push" <<<"$section"
}

@test "the drop path also corrects the PR body and releases the claim" {
  # Pins the correction step, not the bare `Closes #N` token: the section's
  # closing paragraph carries that token too, so a token needle greens even
  # with the correction step deleted, which is the outcome this invariant
  # exists to prevent.
  section="$(extract_section '### Dropping a member after its commits are written')"
  [ -n "$section" ]
  grep -qF -- "line from the pull request body" <<<"$section"
  grep -qF -- "Release its claim" <<<"$section"
}

# --- 3. the post-merge close-set check --------------------------------------

@test "the post-merge block verifies the closed set against the intended set" {
  section="$(extract_section '## Drive the PR to merge')"
  [ -n "$section" ]
  grep -qF -- 'line must be `CLOSED`' <<<"$section"
  grep -qF -- "must be \`OPEN\`" <<<"$section"
  grep -qF -- "gh issue reopen" <<<"$section"
}

# --- 4. the three screens run before any commit exists ----------------------

@test "the three fix-time screens run over every member before any branch exists" {
  section="$(extract_section '## Fix-time security screen')"
  [ -n "$section" ]
  grep -qF -- "The three screens run in this order, over every member, before any branch exists." <<<"$section"
  # The playbook is followed top to bottom, so the order of its sections is the order of the run.
  local heading line previous=0
  for heading in '## Fix-time security screen' '## Fix-time staleness screen' '## Fix-time design screen' '## Pre-flight isolation' '## Resolve the selected unit'; do
    line="$(awk -v want="$heading" 'index($0, want) == 1 { print NR; exit }' "$DEBT_MD")"
    [ -n "$line" ] || { echo "case: $heading has no section" >&2; return 1; }
    [ "$line" -gt "$previous" ] || { echo "case: $heading is out of order" >&2; return 1; }
    previous=$line
  done
}
