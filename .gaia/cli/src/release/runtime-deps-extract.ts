// subset of .gaia/cli/src/fitness/rules/line-limit.ts#HARNESS_ROOTS
const PATH_PREFIXES = ['.gaia/', '.claude/', '.github/'] as const;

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
 * reduces to the directory holding the family (see `expandPath`), so it is
 * adjudicated against this allowlist as that directory rather than as the
 * longer token its literal spelling would produce.
 *
 *   - `.github/workflows`: named in `.claude/hooks/pr-merge-audit-check-bypass.sh`
 *     as an example in-scope path, alongside `apps/web/app/`, `apps/web/test/`,
 *     `configs`. The directory is release-excluded; the reference is
 *     descriptive, not an invocation.
 *   - `.claude/projects`: Claude Code's own global per-project directory,
 *     `$HOME/.claude/projects`, referenced by `knowledge-inventory.sh` and
 *     `notebook-lib-paths.sh` to locate a project's auto-memory directory. It
 *     lives outside the repo on every machine and structurally can never have
 *     a manifest entry.
 *   - `.claude/settings.local.json`: named by `audit-fix-verify.sh` in its
 *     enforcement-set array, as a path the audit fixer must not edit. It is
 *     compared against a changed-path list, never sourced or executed, and it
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
 *     This module has no inline-ignore channel, so the allowlist is the
 *     documented one.
 *   - `.github/pull_request_template.md` and `.github/PULL_REQUEST_TEMPLATE.md`:
 *     the adopter's own pull request template candidates. The PR review bundle
 *     script probes them only with `git ls-files --error-unmatch` and treats a
 *     missing one as absent; they are never sourced or executed and are
 *     adopter-owned, so they have no manifest entry.
 */
const PROSE_PATH_ALLOWLIST: ReadonlySet<string> = new Set([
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

const PATH_BODY_CHAR = /[\w./-]/;

/**
 * Characters that OPEN a shell pattern: glob metacharacters, brace expansion,
 * and variable interpolation. All are absent from `PATH_BODY_CHAR`, so an
 * expansion that reaches one has hit a pattern rather than the end of a path
 * token, and everything accumulated so far is a prefix of a family of names,
 * not a name.
 *
 * `]` and `}` are deliberately absent. They only ever close a pattern, so a
 * token halting on one is complete rather than truncated, and reducing it the
 * way `consumeStep` reduces a truncated token would discard a real reference.
 *
 * The halting character alone decides, with no check that what precedes it
 * looks incomplete, so a whole path abutting one of these with no separator
 * (prose ending in a question mark, an unescaped regex end-anchor) reduces to
 * its directory too. That direction loses a leak rather than inventing one,
 * which is why the set stays this narrow; no occurrence of the shape exists in
 * the shipped corpus. Narrowing it further means demanding the fragment's last
 * segment carry no recognized file extension.
 */
const PATH_TRUNCATING_METACHAR = /[$*?[{]/;

/**
 * A path-constant occurrence found in a shipped script.
 */
export type PathRef = {
  filePath: string;
  line: number;
  path: string;
};

const stripCommentSuffix = (line: string): string => {
  // Conservative: strip only line-leading `#` comments. Mid-line `#` is
  // ambiguous in shell (could be inside a string, a parameter expansion,
  // or a glob), so we leave those intact and accept that some prose-y
  // mid-line comments may produce occurrences. The rest of the pipeline
  // tolerates extra occurrences as long as they resolve to shipped paths.
  if (/^\s*#/.test(line)) return '';

  return line;
};

/**
 * Expands the path token starting at `start`, and reports whether the
 * expansion halted part-way through a basename because it ran into a shell
 * pattern.
 *
 * A pattern opening at a directory boundary (`.claude/hooks/*.sh`) leaves a
 * whole directory token, which `isShippedPath` resolves against the shipped
 * directories; that idiom is in the tree. A pattern opening mid-basename
 * (`.claude/agents/code-audit-*.md`) leaves a fragment that names nothing on
 * disk, so `consumeStep` reduces it to the directory it sits in and both shapes
 * are adjudicated as the same kind of token.
 */
const expandPath = (
  line: string,
  start: number
): {truncated: boolean; value: string} => {
  let end = start;

  while (end < line.length && PATH_BODY_CHAR.test(line.charAt(end))) {
    end += 1;
  }

  const value = line.slice(start, end);

  return {
    truncated:
      end < line.length &&
      PATH_TRUNCATING_METACHAR.test(line.charAt(end)) &&
      !value.endsWith('/'),
    value,
  };
};

const isVariableExpansionContext = (line: string, found: number): boolean => {
  let cursor = found - 1;

  while (cursor >= 0) {
    const character = line.charAt(cursor);

    if (character === '$') return true;

    if (!(
      character === '/' ||
      character === '{' ||
      character === '}' ||
      PATH_BODY_CHAR.test(character)
    )) {
      return false;
    }

    cursor -= 1;
  }

  return false;
};

// Trim trailing dots/slashes, which are likely not part of the intended path
// token. A bounded loop rather than a trailing-quantifier regex (`/[./]+$/`),
// which a static ReDoS check flags as backtracking-prone regardless of this
// pattern's actual (linear) cost.
const trimTrailingDotsSlashes = (candidate: string): string => {
  let trimmed = candidate;

  while (
    trimmed.length > 0 &&
    (trimmed.endsWith('.') || trimmed.endsWith('/'))
  ) {
    trimmed = trimmed.slice(0, -1);
  }

  return trimmed;
};

type PrefixScanArgs = {
  // Threaded rather than read from module scope so a test can bypass the
  // allowlist and assert exactly which occurrences an entry suppresses. An
  // entry only earns its place while something still extracts without it, and
  // a test that cannot see the unsuppressed set cannot tell a live entry from
  // a dead one.
  allowlist: ReadonlySet<string>;
  filePath: string;
  lineNumber: number;
  prefix: string;
  stripped: string;
};

/**
 * Handles a single `indexOf` hit for `prefix` at position `found`: decides
 * whether it's a genuine rooted-path occurrence (returning a `PathRef`) or a
 * substring of a larger absolute path (`ref: null`), and returns the cursor
 * position to resume scanning from.
 */
const consumeStep = (
  args: PrefixScanArgs & {found: number}
): {nextCursor: number; ref: null | PathRef} => {
  const {allowlist, filePath, found, lineNumber, prefix, stripped} = args;

  // Substring-vs-rooted-path discrimination. A `.gaia/` preceded by a
  // path-body char usually means we're inside a larger absolute path
  // (`/var/log/.gaia/...`); skip. The exception is shell variable
  // expansion (`$PROJECT_ROOT/.gaia/...`), where the static portion is
  // the project-relative path we care about.
  const leading = found === 0 ? '' : stripped.charAt(found - 1);
  const isSubstring =
    leading.length > 0 &&
    PATH_BODY_CHAR.test(leading) &&
    !isVariableExpansionContext(stripped, found);

  if (isSubstring) return {nextCursor: found + 1, ref: null};

  const {truncated, value} = expandPath(stripped, found);
  const nextCursor = found + value.length;
  // A fragment left by a pattern that opens mid-basename names a family, not a
  // file, so ask the question one level up: does the directory holding that
  // family ship? That is the same question a pattern opening at a directory
  // boundary already asks, and it keeps the answer honest in both directions.
  // A family under a shipped directory resolves, and one under a
  // release-excluded directory is still the leak this scan exists to catch.
  const candidate =
    truncated ? value.slice(0, value.lastIndexOf('/') + 1) : value;

  // Skip pure-prefix matches (`.gaia/` with no body).
  if (candidate.length <= prefix.length) return {nextCursor, ref: null};

  const trimmed = trimTrailingDotsSlashes(candidate);

  if (trimmed.length <= prefix.length || allowlist.has(trimmed)) {
    return {nextCursor, ref: null};
  }

  return {nextCursor, ref: {filePath, line: lineNumber, path: trimmed}};
};

/**
 * Finds every rooted-path occurrence of `prefix` in a single
 * (comment-stripped) line, applying the substring-vs-rooted-path and
 * variable-expansion discrimination, and returns one `PathRef` per genuine
 * occurrence.
 */
const collectPrefixRefs = (args: PrefixScanArgs): PathRef[] => {
  const {prefix, stripped} = args;
  const refs: PathRef[] = [];
  let cursor = 0;

  while (cursor <= stripped.length - prefix.length) {
    const found = stripped.indexOf(prefix, cursor);

    if (found === -1) break;

    const {nextCursor, ref} = consumeStep({...args, found});

    if (ref !== null) refs.push(ref);
    cursor = nextCursor;
  }

  return refs;
};

export const extractPathRefs = (
  filePath: string,
  source: string,
  allowlist: ReadonlySet<string> = PROSE_PATH_ALLOWLIST
): readonly PathRef[] => {
  const refs: PathRef[] = [];

  for (const [index, line] of source.split('\n').entries()) {
    const stripped = stripCommentSuffix(line);

    if (stripped.length > 0) {
      for (const prefix of PATH_PREFIXES) {
        refs.push(
          ...collectPrefixRefs({
            allowlist,
            filePath,
            lineNumber: index + 1,
            prefix,
            stripped,
          })
        );
      }
    }
  }

  return refs;
};
