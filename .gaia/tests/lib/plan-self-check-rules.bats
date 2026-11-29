#!/usr/bin/env bats
#
# .gaia/scripts/spec/plan-verify.sh self-check rules (plan-self-check-lib.sh):
# same-phase file overlap, repo-wide commands in parallel tasks' criteria, and
# cited paths that are absent and not marked new. Each case runs the script
# copied into a git fixture tree, so the paths a task cites exist or not as the
# case needs. The fixture plans carry no ORCHESTRATOR.md, so every run exits 1
# for that reason alone; the cases read the self-check lines, not the status.
#
# Assertion style follows .claude/rules/bats-assertions.md.

# shellcheck disable=SC2016 # fixture text carries literal backticks
bats_require_minimum_version 1.5.0

setup() {
  REPO_ROOT_REAL="$(cd "$BATS_TEST_DIRNAME/../../.." && pwd)"
  TREE="$BATS_TEST_TMPDIR/tree"
  PLAN="$BATS_TEST_TMPDIR/plan"
  mkdir -p "$TREE/.gaia/scripts" "$PLAN"
  cp -R "$REPO_ROOT_REAL/.gaia/scripts/spec" "$TREE/.gaia/scripts/spec"
  cp "$REPO_ROOT_REAL/.gaia/scripts/machine-local-ref-lib.sh" "$REPO_ROOT_REAL/.gaia/scripts/main-root-lib.sh" "$TREE/.gaia/scripts/"
  git -C "$TREE" init -q
  plant apps/web/app/routes/home.tsx
  plant apps/web/app/home.test.ts
  plant plan.md
  plant ORCHESTRATOR.md
  plant "wiki/concepts/GAIA Plan.md"
  printf '{"scripts":{"typecheck":"tsc","lint":"eslint ."}}\n' >"$TREE/package.json"
  FILES='x'
  READ='plan.md'
  CRITERIA='ok'
}

plant() {
  mkdir -p "$(dirname "$TREE/$1")"
  printf 'x\n' >"$TREE/$1"
}

# readme <phase row>...: the README with one task-graph row per argument.
readme() {
  local row
  {
    printf '# Plan\n\n| Phase | Tasks |\n|---|---|\n'
    for row in "$@"; do printf '%s\n' "$row"; done
  } >"$PLAN/README.md"
}

# task <stem>: a task doc from FILES, READ and CRITERIA.
task() {
  printf '# Task\n\n## Files to touch\n\n- %s\n\n## Read first\n\n- %s\n\n## Acceptance criteria\n\n- %s\n' "$FILES" "$READ" "$CRITERIA" >"$PLAN/$1.md"
}

# no_read_first <stem>: a task doc with no Read first section.
no_read_first() {
  printf '# Task\n\n## Files to touch\n\n- %s\n\n## Acceptance criteria\n\n- ok\n' "$FILES" >"$PLAN/$1.md"
}

verify() {
  run bash "$TREE/.gaia/scripts/spec/plan-verify.sh" "$PLAN"
}

# flag_lines: the self-check lines in the last run's output.
flag_lines() {
  grep -F 'self-check:' <<<"$output" || true
}

# other_failures: the count of failure lines the self-check rules did not print.
other_failures() {
  grep -c '^plan-verify:' <<<"$output" || true
}

@test "two tasks of one phase declaring the same lead path fail with the exact same-phase-overlap line, and the same pair across two phases or a one-task phase passes" {
  FILES='`apps/web/app/routes/home.tsx` (edit)'
  readme '| Phase 1 | `task-early` |' '| Phase 2 | `task-api`, `task-ui` |'
  task task-early
  task task-api
  task task-ui
  verify
  [ "$status" -eq 1 ]
  [ "$(flag_lines)" = 'self-check: same-phase-overlap: phase-2 apps/web/app/routes/home.tsx: task-api, task-ui' ]
  readme '| Phase 1 | `task-api` |' '| Phase 2 | `task-ui` |'
  rm "$PLAN/task-early.md"
  verify
  [ -z "$(flag_lines)" ]
  readme '| Phase 1 | `task-api` |'
  rm "$PLAN/task-ui.md"
  verify
  [ -z "$(flag_lines)" ]
}

@test "a repo-wide script, eslint or tsc span in a parallel task's criteria fails naming the task and span, while a path-scoped vitest span and a one-task phase's lint span pass" {
  CRITERIA='`pnpm typecheck`, `pnpm exec eslint .` and `pnpm exec tsc --noEmit` pass; `pnpm exec vitest run apps/web/app/home.test.ts` passes; `pnpm -C apps/web exec eslint x.ts` is scoped'
  readme '| Phase 1 | `task-api`, `task-ui` |'
  task task-api
  task task-ui
  verify
  [ "$status" -eq 1 ]
  [ "$(flag_lines | grep -c 'repo-wide-check: task-api ')" -eq 3 ]
  [[ "$output" == *'self-check: repo-wide-check: task-ui `pnpm typecheck`: a repo-wide command in a task of phase-1, which runs 2 tasks'* ]]
  [[ "$output" == *'self-check: repo-wide-check: task-ui `pnpm exec eslint .`'* ]]
  [[ "$output" == *'self-check: repo-wide-check: task-ui `pnpm exec tsc --noEmit`'* ]]
  grep -qF 'vitest' <<<"$(flag_lines)" && return 1
  grep -qF -- '-C apps/web' <<<"$(flag_lines)" && return 1
  CRITERIA='`pnpm lint` passes'
  readme '| Phase 1 | `task-solo` |'
  rm "$PLAN/task-api.md" "$PLAN/task-ui.md"
  task task-solo
  verify
  [ -z "$(flag_lines)" ]
}

@test "a vitest span naming a test file its own task marks (new) is path-scoped and passes, while a span naming an absent unmarked path still fails" {
  readme '| Phase 1 | `task-a`, `task-b` |'
  FILES='src/a.test.ts (new)'
  CRITERIA='`pnpm exec vitest run src/a.test.ts` passes'
  task task-a
  FILES='src/b.test.ts (new)'
  CRITERIA='`pnpm exec vitest run src/b.test.ts` passes'
  task task-b
  verify
  [ -z "$(flag_lines | grep repo-wide)" ]
  CRITERIA='`pnpm exec vitest run src/never-declared.test.ts` passes'
  task task-b
  verify
  [ "$(flag_lines | grep -c repo-wide)" -eq 1 ]
  [[ "$output" == *'self-check: repo-wide-check: task-b `pnpm exec vitest run src/never-declared.test.ts`'* ]]
}

@test "a slashless absent file name is flagged unless marked (new), while a slashless word without a letter-led extension is skipped" {
  readme '| Phase 1 | `task-early` |'
  FILES='a.ts (new), b.ts, e.g. and v1.2'
  task task-early
  verify
  [ "$(flag_lines)" = 'self-check: absent-path: task-early b.ts: absent, and no task doc marks it (new)' ]
}

@test "a slashless prose basename of a file that exists elsewhere in the repository or the plan folder is not flagged, while one that exists nowhere still is" {
  readme '| Phase 1 | `task-early` |'
  plant .claude/agents/planner.md
  printf 'x\n' >"$PLAN/fixes.json"
  FILES='see planner.md, fixes.json and b.ts'
  task task-early
  verify
  [ "$(flag_lines)" = 'self-check: absent-path: task-early b.ts: absent, and no task doc marks it (new)' ]
}

@test "a slashless code identifier or module stem whose extension no file in the repository or the plan folder carries is not flagged, while an absent file name with a carried extension still is" {
  readme '| Phase 1 | `task-early` |'
  plant apps/web/app/entry.client.tsx
  FILES='`apps/web/app/routes/home.tsx` (edit): `console.error(error)`, `process.env`, `import.meta.env.DEV`, `entry.client`, `entry.server`, `env.server` and b.ts'
  task task-early
  verify
  [ "$(flag_lines)" = 'self-check: absent-path: task-early b.ts: absent, and no task doc marks it (new)' ]
}

@test "absent unmarked paths, a Create line, a (new) marker on an existing path, the second path of a marked line and a dotdot path fail as stated, while marked paths, a Phase 2 read-first path and a Phase 2 Files to touch path that a Phase 1 task marks (new), note-carrying, main-checkout absolute (main and linked worktree) paths and a doc with no Read first pass" {
  readme '| Phase 1 | `task-early` |' '| Phase 2 | `task-late` |'
  FILES='src/marked.ts (new), src/second.ts and Create `src/created.ts`, `apps/web/app/home.test.ts` (new), ../other/session.ts, src/noted.ts (new; carries `pnpm -C apps/web exec eslint`), `wiki/concepts/GAIA Plan.md`, ORCHESTRATOR.md'
  READ='src/read-only.ts'
  task task-early
  FILES='src/marked.ts'
  READ="src/marked.ts, $TREE/plan.md"
  task task-late
  verify
  [ "$status" -eq 1 ]
  [ "$(flag_lines | grep -c .)" -eq 5 ]
  [[ "$output" == *'self-check: absent-path: task-early src/second.ts: absent, and no task doc marks it (new)'* ]]
  [[ "$output" == *'self-check: absent-path: task-early src/created.ts: absent, and no task doc marks it (new)'* ]]
  [[ "$output" == *'self-check: absent-path: task-early apps/web/app/home.test.ts: marked (new), but it already exists'* ]]
  [[ "$output" == *'self-check: absent-path: task-early ../other/session.ts: outside the repository'* ]]
  [[ "$output" == *'self-check: absent-path: task-early src/read-only.ts: absent, and no task doc marks it (new)'* ]]
  FILES='`apps/web/app/routes/home.tsx`'
  READ="$TREE/plan.md"
  readme '| Phase 1 | `task-early` |'
  no_read_first task-early
  rm "$PLAN/task-late.md"
  verify
  [ -z "$(flag_lines)" ]
  git -C "$TREE" add -A
  git -C "$TREE" -c user.email=a@b -c user.name=n commit -qm base
  git -C "$TREE" worktree add -q "$TREE/linked"
  mkdir -p "$TREE/linked/.gaia/scripts"
  cp -R "$TREE/.gaia/scripts/spec" "$TREE/linked/.gaia/scripts/spec"
  cp "$TREE/.gaia/scripts/main-root-lib.sh" "$TREE/.gaia/scripts/machine-local-ref-lib.sh" "$TREE/linked/.gaia/scripts/"
  task task-early
  run bash "$TREE/linked/.gaia/scripts/spec/plan-verify.sh" "$PLAN"
  [ -z "$(flag_lines)" ]
}

@test "a waiver line with a reason clears only its own flag, an empty reason leaves the flag failing, a later phase's same overlap still fails, and a waiver for no current flag prints the stale line without failing" {
  FILES='`apps/web/app/routes/home.tsx`'
  readme '| Phase 1 | `task-a` |' '| Phase 2 | `task-api`, `task-ui` |' '| Phase 3 | `task-more`, `task-most` |'
  task task-a
  task task-api
  task task-ui
  task task-more
  task task-most
  verify
  [ "$(flag_lines | grep -c same-phase-overlap)" -eq 2 ]
  printf '\n## Audit notes\n\n- self-check waiver: same-phase-overlap phase-2 apps/web/app/routes/home.tsx: both tasks only read it\n' >>"$PLAN/README.md"
  verify
  [ "$(flag_lines)" = 'self-check: same-phase-overlap: phase-3 apps/web/app/routes/home.tsx: task-more, task-most' ]
  readme '| Phase 1 | `task-a` |' '| Phase 2 | `task-api`, `task-ui` |'
  rm "$PLAN/task-more.md" "$PLAN/task-most.md"
  printf '\n## Audit notes\n\n- self-check waiver: same-phase-overlap phase-2 apps/web/app/routes/home.tsx:\n' >>"$PLAN/README.md"
  verify
  [ "$(flag_lines)" = 'self-check: same-phase-overlap: phase-2 apps/web/app/routes/home.tsx: task-api, task-ui' ]
  readme '| Phase 1 | `task-a` |' '| Phase 2 | `task-ui` |'
  rm "$PLAN/task-api.md"
  verify
  local baseline_failures
  baseline_failures="$(other_failures)"
  printf '\n## Audit notes\n\n- self-check waiver: same-phase-overlap phase-9 nowhere.ts: gone\n' >>"$PLAN/README.md"
  verify
  [ "$(flag_lines)" = 'self-check: stale waiver: - self-check waiver: same-phase-overlap phase-9 nowhere.ts: gone' ]
  [ "$(other_failures)" -eq "$baseline_failures" ]
}

@test "a plan whose only problem is a Phase 1 file a Phase 3 test names gets the cross-phase line and no self-check line" {
  plant .gaia/scripts/early.sh
  plant .gaia/tests/lib/early.bats
  printf '.gaia/scripts/early.sh\n' >"$TREE/.gaia/tests/lib/early.bats"
  readme '| Phase 1 | `task-early` |' '| Phase 2 | `task-mid` |' '| Phase 3 | `task-late` |'
  FILES='.gaia/scripts/early.sh'
  task task-early
  FILES='apps/web/app/routes/home.tsx'
  task task-mid
  FILES='.gaia/tests/lib/early.bats'
  task task-late
  verify
  [ "$status" -eq 1 ]
  [[ "$output" == *'a file none of its tasks owns'* ]]
  [ -z "$(flag_lines)" ]
}
