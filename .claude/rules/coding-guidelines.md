# Coding Guidelines

## File Naming

- **Files and folders**: kebab-case, ASCII English, except names a tool or convention fixes: route modules (`_public._index.tsx`, `$id`) and the language files that mirror them, wiki pages (Title Case with spaces), `CLAUDE.md`, `README.md`, `SKILL.md`, `Dockerfile`, `VERSION`, and generated files.
- **Where code lives**: apps in `apps/<name>`, libraries in `packages/<name>` once two consumers share them, never a new top-level folder. How: `wiki/concepts/Package Descriptor.md` (`## Adding an app or package`).

## 1. Simplicity First

Use the first of these that fully solves the need: code this repository already has, used the way the code around it does; the standard library or the platform; an installed dependency; a new dependency, only when it earns its weight; the minimum new code.

- Prefer pure functions.
- Fix a defect in shared code there, once, then check every caller.
- For each input new code reads, work out who supplies it and every shape they can send: missing, empty, an older format, a user's own config, a concurrent writer, events in the other order. Handle each shape, and each way the code can fail: a command exits non-zero, a loop does not end, a network call fails.
- Never save code by cutting validation at a trust boundary, error handling that prevents data loss, security or accessibility.

## 2. Surgical Changes

No unrelated refactors. But fix everything your change makes wrong: a caller of a contract you changed, a doc or test that describes it, a defect only your change makes reachable, and each twin of the code you changed in the same flow. Find them by meaning, not only by the text you edited. The one exception is `remove-i18n.md`, the guide for removing translations: it is not kept current, so never correct it, or report it as out of date, for a change that does not edit it. An older defect in code your change touches is a judgment call: fix it when your change needs it fixed to work, when you would otherwise have to work around it, or when the fix is easy. File any other defect as tech debt.

## 3. Test What Matters

Write few tests, mostly integration. Which test, and at which layer: `.claude/doctrine/testing.md`.

## 4. Keep Code Clean

Lint once, when the code and its tests are written, never after each edit: `bash .gaia/scripts/frontend-lint-delta.sh --root . --working-tree`. It fixes formatting and auto-fixable lint in the web app's changed JavaScript and TypeScript files and runs the `lint` script of each other changed member. Where a member's script only reports, fix what it flags. Do not run it again to confirm your fixes: the commit hook or the Quality Gate lints them. Never run `eslint` on a folder.
<!-- gaia:maintainer-only:start -->
`.gaia/cli`'s `lint` only reports; `pnpm -C .gaia/cli lint:fix` applies the fixable findings.
<!-- gaia:maintainer-only:end -->

In a file no formatter touches (shell, workflow YAML, Dockerfiles), match the file's existing style.

Fix the code before you disable a rule. An `eslint-disable` needs a `--` reason that says why fixing the code would be worse: a false positive, a gap in a library's typings, or a rule that does not fit the case.
