#!/usr/bin/env bats
# Pins for `.claude/agents/audit-loop-unit.md`, the off-thread audit
# orchestrator the PR Merge Workflow main thread dispatches, and for the
# roster glob that routes a change to that file to a reviewing member.
#
# Prose-to-prose checks: each literal below is something the unit acts on (a
# deny prefix it classifies, a stop it writes, a thing it must never do).
#
# Assertion style: .claude/rules/bats-assertions.md.

# The pinned literals carry backticks as literal Markdown.
# shellcheck disable=SC2016

setup() {
  ROOT="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  AGENT="$ROOT/.claude/agents/audit-loop-unit.md"
}

# has_literal <file> <literal>: rc 0 when the fixed string is present.
has_literal() {
  grep -qF -- "$2" "$1"
}

# assert_pinned <literal>: present in the real file.
assert_pinned() {
  has_literal "$AGENT" "$1" || { echo "missing: $1" >&2; return 1; }
}

# frontmatter_names_agent <file>: rc 0 when the frontmatter carries the agent's
# name and the opus model.
frontmatter_names_agent() {
  local close frontmatter_file="$BATS_TEST_TMPDIR/fm-check.txt"
  close="$(awk 'NR>1 && /^---$/ {print NR; exit}' "$1")"
  [ -n "$close" ] || return 1
  sed -n "2,$((close - 1))p" "$1" >"$frontmatter_file"
  grep -qx 'name: audit-loop-unit' "$frontmatter_file" || return 1
  grep -qx 'model: opus' "$frontmatter_file" || return 1
  return 0
}

# frontmatter_tools_are_allowlist <file>: rc 0 when the frontmatter carries the
# exact tools line the unit runs under (a missing line would grant every tool
# and re-load every deferred schema into the unit's first call).
frontmatter_tools_are_allowlist() {
  local close frontmatter_file="$BATS_TEST_TMPDIR/tools-check.txt"
  close="$(awk 'NR>1 && /^---$/ {print NR; exit}' "$1")"
  [ -n "$close" ] || return 1
  sed -n "2,$((close - 1))p" "$1" >"$frontmatter_file"
  grep -qx 'tools: Agent, Bash, Monitor, Read, SendMessage, Write' "$frontmatter_file"
}

@test "agent frontmatter: name equals the filename stem and model is opus" {
  [ "$(sed -n '1p' "$AGENT")" = '---' ]
  local close
  close="$(awk 'NR>1 && /^---$/ {print NR; exit}' "$AGENT")"
  [ -n "$close" ]
  sed -n "2,$((close - 1))p" "$AGENT" >"$BATS_TEST_TMPDIR/fm.txt"
  frontmatter_names_agent "$AGENT"
  grep -q '^description: ' "$BATS_TEST_TMPDIR/fm.txt"
  frontmatter_tools_are_allowlist "$AGENT"
  [ "$(basename "$AGENT" .md)" = "audit-loop-unit" ]
  # The body after the frontmatter is non-empty.
  [ "$(sed -n "$((close + 1)),\$p" "$AGENT" | grep -c '[^[:space:]]')" -gt 0 ]
}

@test "agent names every stop_reason value" {
  local reason
  for reason in clean window-end checkpoint-deny dispositions-check-failed \
    needs-human member-wave-dirty failure; do
    assert_pinned "\`$reason\`"
  done
}

@test "UAT-007: the baseline's dirty refusal maps to member-wave-dirty, naming the wave's members and paths, with no commit" {
  assert_pinned 'The baseline refuses a tree the member wave left dirty (exit 4; stdout is `member-wave-dirty` then one `dirty <path>` line per path).'
  assert_pinned 'Stop `member-wave-dirty` with a `stop_detail` that names the members dispatched in the wave and the dirty paths, commit nothing, and edit nothing'
  assert_pinned 'the stop is attributed to the wave, not to one member.'
}

@test "agent maps each deny prefix to its stop_reason" {
  assert_pinned '| `BLOCKED: audit checkpoint` | `checkpoint-deny` |'
  assert_pinned '| `BLOCKED: audit window` | `window-end` |'
  assert_pinned '| `BLOCKED: audit dispositions` | `dispositions-check-failed`'
  assert_pinned '| any other `BLOCKED:` | `failure` |'
}

@test "agent classifies the marker as a substring after the harness prefix" {
  assert_pinned 'PreToolUse:Agent hook error: BLOCKED: audit'
  assert_pinned 'A nested Agent call that errors with no `BLOCKED:` anywhere is `failure`.'
}

@test "agent stops needs-human naming the Agent tool, the Claude Code minimum and the upgrade step when the Agent tool is absent" {
  assert_pinned 'Absent: write the unit file with `stop_reason: "needs-human"` and a `stop_detail` that names the missing Agent tool, the Claude Code minimum from `wiki/concepts/Toolchain Floors.md` (`## Claude Code`), and the upgrade step (`claude update`, then relaunch the session), and return.'
}

@test "agent reads the closing field and runs the closing round with no fixer" {
  assert_pinned '## Closing round'
  assert_pinned "The window's fourth field is \`closing\`."
  assert_pinned 'Run no fixer in it.'
  assert_pinned 'stops the unit `needs-human`, naming the finding, before any fixer runs.'
  assert_pinned 'a Critical or security-class finding this branch authored'
  assert_pinned 'Then, outside a closing round, baseline, fixer'
  # A closing round never pushes, so the After-the-push bullet does not
  # reach it: the closing paragraph carries the PR-body and filing steps.
  local closing
  closing="$(awk '/^## Closing round$/ {inside_closing_section=1; next} /^## / {inside_closing_section=0} inside_closing_section' "$AGENT")"
  [ -n "$closing" ]
  local needle
  for needle in 'audit-pr-sections-publish.sh --root <root> --run-folder <run> --pr <N>' 'through `.gaia/scripts/file-tech-debt.sh`' 'run `check-outcomes`' 'A dirty tree after the closing wave stops the unit `member-wave-dirty`'; do
    grep -qF -- "$needle" <<<"$closing" || { echo "not under Closing round: $needle" >&2; return 1; }
  done
  # The retired stop and the retired self-repair clause are gone.
  grep -qF -- 'stops the unit `needs-human`, naming the paths' <<<"$closing" && return 1
  grep -qiF -- 'self-heal' "$AGENT" && return 1
  true
}

@test "UAT-007: the closing round maps a dirty tree after its wave to member-wave-dirty" {
  assert_pinned 'A dirty tree after the closing wave stops the unit `member-wave-dirty`, naming the wave'"'"'s members and the dirty paths'
}

# record_flags_accepted <agent>: rc 0 when the agent names the record script in
# at least one command span and every flag after the script name in a span is
# one the script's argument loop accepts.
record_flags_accepted() {
  local accepted span flag spans=0
  accepted="$(grep -E '^[[:space:]]+--pr\|' "$ROOT/.gaia/scripts/audit-loop-record.sh" | head -1 | tr -d ' )' | tr '|' '\n' | grep -E '^--')"
  [ -n "$accepted" ] || { echo "no accepted flags read from the script" >&2; return 1; }
  while IFS= read -r span; do
    [ -n "$span" ] || continue
    spans=$((spans + 1))
    span="${span#*audit-loop-record.sh}"
    for flag in $(printf '%s' "$span" | grep -oE -- '--[a-z-]+'); do
      grep -qxF -- "$flag" <<<"$accepted" || { echo "not accepted: $flag" >&2; return 1; }
    done
  done < <(grep -oE '`[^`]*audit-loop-record\.sh[^`]*`' "$1")
  [ "$spans" -ge 3 ]
}

@test "every command span naming the record script carries only flags it accepts, and states it takes no root flag" {
  record_flags_accepted "$AGENT"
  assert_pinned '`audit-loop-record.sh` takes no root flag; its header owns the flag set.'
  assert_pinned '`audit-loop-eval.sh record-values --root <root> | audit-loop-record.sh --pr <N> --values-json -`'
}

# unit_command_lines <file>...: every inline code span naming a script (`.sh`)
# and every fenced-block line, one per line: the command lines the unit runs.
unit_command_lines() {
  local file
  for file in "$@"; do
    grep -oE '`[^`]+`' -- "$file" | grep -F '.sh'
    awk '/^[[:space:]]*```/ { inside = !inside; next } inside' "$file"
  done
}

# has_bare_shell_eval <file>: rc 0 when a line carries `eval` as a whole word.
# Claude Code's worktree isolation refuses any command line holding that word,
# quoted or not, while a hyphenated name such as audit-loop-eval.sh passes, so
# letters, digits, `_`, `.` and `-` count as word characters and quotes do not.
has_bare_shell_eval() {
  grep -qE '(^|[^[:alnum:]_.-])eval([^[:alnum:]_.-]|$)' -- "$1"
}

@test "no command line the unit runs carries the word worktree isolation refuses" {
  local procedure="$ROOT/wiki/concepts/Audit Round Procedure.md"
  local command_lines_file="$BATS_TEST_TMPDIR/unit-command-lines.txt"
  unit_command_lines "$AGENT" "$procedure" >"$command_lines_file"
  # The derivation reaches the default stop's evaluator call.
  grep -qF 'audit-loop-eval.sh evaluate-round --root <root> --round <r>' -- "$command_lines_file" || return 1
  has_bare_shell_eval "$command_lines_file" && { grep -nE '(^|[^[:alnum:]_.-])eval([^[:alnum:]_.-]|$)' -- "$command_lines_file" >&2; return 1; }
  true
}

@test "a closing round stops only on an unsatisfied vetoed key, and the veto bullet skips a satisfied one" {
  assert_pinned 'a key in `Vetoes:` that `audit-loop-eval.sh veto-state --root <root> --round <r>` lists unsatisfied'
  assert_pinned 'and that `audit-loop-eval.sh veto-state --root <root> --round <r>` lists unsatisfied is disposed `fix`'
  assert_pinned 'A satisfied key needs no synthetic entry.'
}

@test "the unit file carries accepted_residual_count as a run-wide, informational, never-summed count" {
  assert_pinned '`accepted_residual_count` (integer: `.total` of `bash <root>/.gaia/scripts/audit-dispositions-check.sh residual-count --root <root> --run-folder <run>` when the unit ends)'
  assert_pinned 'a run-wide total, informational, and never summed across unit files: the main thread reads `residual-count` itself'
  assert_pinned 'It is a count, so it carries no finding detail.'
}

@test "the unit carries the member's grade and audience into the filed finding and never sets either itself" {
  assert_pinned 'keep the sidecar'"'"'s `grade` as the member wrote it and never add one yourself'
  assert_pinned 'every filed finding also needs the sidecar'"'"'s `audience`: keep it as the member wrote it and never add one yourself'
}

@test "the unit writes the PR-body sections only through the publisher, at --root" {
  # A bare pr-sections render left the unit to splice the output into the
  # body by hand, inside the rounds span the record rewrites.
  grep -qF -- 'audit-dispositions-check.sh pr-sections' "$AGENT" && return 1
  assert_pinned 'audit-pr-sections-publish.sh --root <root> --run-folder <run> --pr <N>'
}

@test "agent names the window check, the ENFORCEMENT_PATHS rule and the stop" {
  assert_pinned 'audit-loop-eval.sh unit-window --root <root>'
  assert_pinned 'Never set `enforcement_paths_allowed`.'
  assert_pinned 'A finding that needs an ENFORCEMENT_PATHS edit means no commit for the round: stop `needs-human` and name the path.'
}

@test "agent drafts a vetoed enforcement-path repair and stops for the human with it uncommitted" {
  assert_pinned 'A `fix` entry for a key in `Vetoes:` whose path, or one of whose `repair_paths`, is in the `ENFORCEMENT_PATHS` list of `.gaia/scripts/audit-fix-verify-state-lib.sh` gets `"enforcement_draft": true` and goes to the fixer first'
  assert_pinned 'every error it lists is `enforcement-path` on an `enforcement_draft` entry'"'"'s path or one of its `repair_paths`, send no continuation, run no gate and make no commit: leave the fixer'"'"'s edits in the tree and stop `needs-human`'
  assert_pinned '`enforcement-draft <member> <finding_class> <path>:<line>`'
}

@test "agent forbids merging, posting a status, CHANGELOG edits and vetoes.json" {
  assert_pinned 'Never run `gh pr merge`'
  assert_pinned 'Never run `post-audit-status.sh`'
  assert_pinned 'Never edit `CHANGELOG.md`.'
  assert_pinned 'never write `vetoes.json`'
  # Each prohibition sits under the Never heading, not elsewhere.
  local never
  never="$(awk '/^## Never$/ {inside_never_section=1; next} /^## / {inside_never_section=0} inside_never_section' "$AGENT")"
  [ -n "$never" ]
  local needle
  for needle in 'gh pr merge' 'post-audit-status.sh' 'CHANGELOG.md' 'vetoes.json'; do
    grep -qF -- "$needle" <<<"$never" || { echo "not under Never: $needle" >&2; return 1; }
  done
}

@test "the light mark carries the reviewer dispatch time and the latency formula" {
  assert_pinned '--reviewer-dispatched-at <the time the first wait step printed>'
  assert_pinned '`reviewer_dispatched_at`'
  assert_pinned '`marked_at - reviewer_dispatched_at - reviewer_duration_ms`'
  assert_pinned 'A reply that arrives before any wait step marks without the flag'
}

@test "the digest call and its fail-closed sentence are unchanged" {
  assert_pinned 'bash <root>/.gaia/scripts/audit-member-digest.sh --root <root> --member <m> --ref <the HEAD tree captured for this wave>'
  assert_pinned 'A non-zero exit or empty output means dispatch the member as before.'
}

# dispatch_time_names_are_scoped <file>: rc 0 when the file spells no
# --dispatched-at flag and every bare dispatched_at word is the rounds[] shape
# sentence (the one line that also names record_published).
dispatch_time_names_are_scoped() {
  grep -qF -- '--dispatched-at' "$1" && return 1
  local bare_lines
  bare_lines="$(grep -E '(^|[^A-Za-z_])dispatched_at' "$1" || true)"
  [ -n "$bare_lines" ] || return 1
  [ "$(printf '%s\n' "$bare_lines" | wc -l | tr -d ' ')" = 1 ] || return 1
  grep -qF -- 'record_published' <<<"$bare_lines"
}

@test "the unit names no --dispatched-at flag and no bare dispatched_at outside the rounds shape sentence" {
  dispatch_time_names_are_scoped "$AGENT"
}

@test "roster: a change to the agent file routes to the shell member only" {
  local sandbox_repository="$BATS_TEST_TMPDIR/sb"
  mkdir -p "$sandbox_repository/.gaia" "$sandbox_repository/.claude/agents"
  git -C "$sandbox_repository" init -q -b main
  cp "$ROOT/.gaia/audit-ci.yml" "$sandbox_repository/.gaia/audit-ci.yml"
  printf 'x\n' >"$sandbox_repository/README.md"
  git -C "$sandbox_repository" add -A
  git -C "$sandbox_repository" -c user.email=t@t -c user.name=t commit -qm base
  git -C "$sandbox_repository" checkout -q -b feat
  printf 'y\n' >"$sandbox_repository/.claude/agents/audit-loop-unit.md"
  git -C "$sandbox_repository" add -A
  git -C "$sandbox_repository" -c user.email=t@t -c user.name=t commit -qm change

  run bash "$ROOT/.gaia/scripts/resolve-audit-members.sh" --root "$sandbox_repository" --base main
  [ "$status" -eq 0 ]
  [ "$output" = "code-audit-maintainer-shell" ]
  grep -qF 'audit-loop-unit' <<<"$output" && return 1
  true
}

# bats test_tags=whole-tree
@test "roster verifier passes on the real roster" {
  run bash "$ROOT/.gaia/scripts/verify-audit-roster.sh"
  [ "$status" -eq 0 ]
}

# The recorder literals the unit runs, one per instruction.
MEMBER_RECORD_COMMAND='[ -f <root>/.gaia/scripts/audit-dispatch-cost.sh ] && bash <root>/.gaia/scripts/audit-dispatch-cost.sh record --root <root> --kind member --member <m> --agent-id <id> || true; [ -f <root>/.gaia/scripts/audit-light-telemetry.sh ] && bash <root>/.gaia/scripts/audit-light-telemetry.sh member-result --root <root> --member <m> || true'
LIGHT_RECORD_PREFIX='[ -f <root>/.gaia/scripts/audit-dispatch-cost.sh ] && bash <root>/.gaia/scripts/audit-dispatch-cost.sh record --root <root> --kind light_reviewer --member <m> --agent-id <id> 2>/dev/null || true;'
NOT_DISPATCHED_PREFIX='[ -f <root>/.gaia/scripts/audit-dispatch-cost.sh ] && bash <root>/.gaia/scripts/audit-dispatch-cost.sh record --root <root> --kind member --state not_dispatched --reason already_cleared --member <m> 2>/dev/null || true;'

# in_maintainer_block <file> <literal>: rc 0 when a line carrying the literal
# sits between a maintainer-only start line and the next end line.
in_maintainer_block() {
  awk -v needle="$2" '
    /gaia:maintainer-only:start/ { inside_block = 1; next }
    /gaia:maintainer-only:end/ { inside_block = 0; next }
    inside_block && index($0, needle) { found = 1 }
    END { exit found ? 0 : 1 }
  ' "$1"
}

# shares_block_with <file> <first literal> <second literal>: rc 0 when one
# maintainer-only block carries both.
shares_block_with() {
  awk -v first="$2" -v second="$3" '
    /gaia:maintainer-only:start/ { inside_block = 1; saw_first = 0; saw_second = 0; next }
    /gaia:maintainer-only:end/ { inside_block = 0; next }
    inside_block && index($0, first) { saw_first = 1 }
    inside_block && index($0, second) { saw_second = 1 }
    inside_block && saw_first && saw_second { found = 1 }
    END { exit found ? 0 : 1 }
  ' "$1"
}

@test "the unit records each member dispatch cost with the agentId its launch returned" {
  assert_pinned "$MEMBER_RECORD_COMMAND"
  assert_pinned '`agentId`'
}

@test "the unit records each light reviewer dispatch cost in the same command as the mark" {
  assert_pinned "$LIGHT_RECORD_PREFIX"
}

@test "the unit records members it skips as already cleared, and a light-cleared member gets no such record" {
  assert_pinned "$NOT_DISPATCHED_PREFIX"
  assert_pinned 'A member a light reviewer clears is not one of them'
}

@test "the recorder literals sit inside maintainer-only blocks, and the member one shares a block with member-result" {
  in_maintainer_block "$AGENT" "$MEMBER_RECORD_COMMAND"
  in_maintainer_block "$AGENT" "$LIGHT_RECORD_PREFIX"
  in_maintainer_block "$AGENT" "$NOT_DISPATCHED_PREFIX"
  shares_block_with "$AGENT" "$MEMBER_RECORD_COMMAND" 'audit-light-telemetry.sh member-result'
}

# bats test_tags=whole-tree
@test "the release scrub strips the recorder instructions and keeps the step-3 mark" {
  local mark_literal='--reviewer-dispatched-at <the time the first wait step printed>'
  local staging_directory="$BATS_TEST_TMPDIR/staging"
  mkdir -p "$staging_directory/.claude/agents"
  cp "$AGENT" "$staging_directory/.claude/agents/audit-loop-unit.md"
  run bash -c 'cd "$1" && "$1/.gaia/cli/gaia-maintainer" release scrub "$2" --config "$1/.gaia/release-scrub.yml"' _ "$ROOT" "$staging_directory"
  [ "$status" -eq 0 ]
  grep -qF -- 'audit-dispatch-cost' "$staging_directory/.claude/agents/audit-loop-unit.md" && return 1
  grep -qF -- "$mark_literal" "$staging_directory/.claude/agents/audit-loop-unit.md"
}
