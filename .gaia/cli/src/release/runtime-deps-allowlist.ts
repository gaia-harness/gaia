/**
 * Path tokens referenced inside shipped scripts that are NOT runtime
 * dependencies, so they must not be reported as leaks. Two categories:
 * descriptive prose (an in-scope directory named as an example in
 * operator-facing error/help text), and path constants the script feeds to
 * git plumbing (`git diff`, `git cat-file`) rather than sourcing or invoking,
 * which resolve to a benign "absent" branch when the file is not installed.
 *
 * Entries are exact, fully-qualified tokens (the trimmed output of
 * `extractPathRefs`). Exact-match is deliberate: allowlisting
 * `.github/workflows` does NOT suppress a genuine leak to a file under it,
 * `.github/workflows/foo.yml` is a distinct, longer token that still flags.
 * This is the documented channel for false-positives, add the exact token
 * plus a justification rather than reword the reference.
 *
 * A reference carrying a shell pattern is the one qualification on that: it
 * reduces to the directory holding the family (see `expandPath` in
 * `runtime-deps-extract.ts`), so it is adjudicated against this allowlist as
 * that directory rather than as the longer token its literal spelling would
 * produce.
 *
 *   - `.github/workflows`: the bare directory token, for operator-facing text
 *     that names the directory as an example path. Only some of its files are release-excluded.
 *   - `.claude/commands`: the folder for a project's own command files, where
 *     GAIA ships none. `update-gaia-references-lib.sh` matches it as a case
 *     pattern on the path an update removes, and never opens it.
 *   - `.claude/projects`: Claude Code's own global per-project directory,
 *     `$HOME/.claude/projects`, referenced by `knowledge-inventory.sh` and
 *     `notebook-lib-paths.sh` to locate a project's auto-memory directory. It
 *     lives outside the repo on every machine and structurally can never have
 *     a manifest entry.
 *   - `.claude/settings.local.json`: named by
 *     `audit-fix-verify-state-lib.sh` in its `ENFORCEMENT_PATHS` array, as a
 *     path the audit fixer must not edit. It is compared against a changed-path list, never sourced or executed, and it
 *     is per-machine and gitignored, so it can never have a manifest entry.
 *   - The retired root-layout move list in `.gaia/scripts/precommit-packages.sh`
 *     (`is_retired_source`). It names locations that no longer exist at the
 *     root after the frontend move, as case patterns compared against staged
 *     paths, never sourced or executed, so a missing target is the intended
 *     state. Each retired location is listed as its own token because the
 *     allowlist matches exactly.
 *   - `.claude/skills/react-doctor`: the per-machine, gitignored skill
 *     directory `install-react-doctor.sh` renders into. The script writes it,
 *     never sources or executes it, and it can have no manifest entry.
 *     The runtime-deps scan has no inline-ignore channel, so the allowlist is
 *     the documented one.
 *   - `.claude/skills/gaia-usage`: the name the mod had up to 2.5.1.
 *     `check-settings-drift.sh` asks git whether the removal of a package's copy
 *     is staged, and never opens it.
 *   - `.github/pull_request_template.md` and `.github/PULL_REQUEST_TEMPLATE.md`:
 *     the adopter's own pull request template candidates. The PR review bundle
 *     script probes them only with `git ls-files --error-unmatch` and treats a
 *     missing one as absent; they are never sourced or executed and are
 *     adopter-owned, so they have no manifest entry.
 */
export const PROSE_PATH_ALLOWLIST: ReadonlySet<string> = new Set([
  '.claude/commands',
  '.claude/instructions/add-locale.md',
  '.claude/instructions/remove-i18n.md',
  '.claude/projects',
  '.claude/rules/accessibility.md',
  '.claude/rules/api-service.md',
  '.claude/rules/design-baseline.md',
  '.claude/rules/i18n.md',
  '.claude/rules/playwright.md',
  '.claude/rules/react-router-docs.md',
  '.claude/rules/routes.md',
  '.claude/rules/state-pattern.md',
  '.claude/rules/storybook.md',
  '.claude/rules/tailwind.md',
  '.claude/settings.local.json',
  '.claude/skills/a11y-fixes',
  '.claude/skills/eslint-fixes',
  '.claude/skills/gaia-react-perf',
  '.claude/skills/gaia-usage',
  '.claude/skills/new-component',
  '.claude/skills/new-hook',
  '.claude/skills/new-route',
  '.claude/skills/new-service',
  '.claude/skills/playwright-cli',
  '.claude/skills/react-code',
  '.claude/skills/react-doctor',
  '.claude/skills/skeleton-loaders',
  '.claude/skills/tailwind',
  '.claude/skills/typescript',
  '.gaia/packages',
  '.github/PULL_REQUEST_TEMPLATE.md',
  '.github/pull_request_template.md',
  '.github/workflows',
]);
