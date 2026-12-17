/**
 * `gaia scaffold component <name>` handler.
 *
 * Replaces the prose-only `new-component` skill with deterministic file
 * emission. Produces two files under
 * `app/components/<kebab>/` matching the project's component convention
 * (`app/components/theme-switch/`, etc.).
 *
 * The name is kebab (`price-tag`) or PascalCase (`PriceBadge`). The export is
 * the PascalCase form and the folder is its lodash-style kebab form, the same
 * transform the linter's filename-match rule applies.
 *
 * Output shape (default invocation, `gaia scaffold component foo-bar`):
 *
 *   app/components/foo-bar/index.tsx
 *   app/components/foo-bar/tests/index.stories.tsx
 *
 * The story is the component's test: its play story renders the component in
 * Chromium and asserts on it, and the accessibility check runs on every story.
 *
 * `--parent` may name an existing folder under `app/components` or
 * `app/pages/<path>`. `app/components/ui` and everything under it is refused:
 * shadcn owns that folder.
 *
 * The retired `--no-story` flag is refused: a component without a story has
 * no test.
 *
 * The `--props "name:type,name:type"` flag emits a Props type alias and
 * annotates the destructured parameter with it (`({a, b}: NameProps) =>`);
 * without the flag the component takes no parameters. Each entry must be `name:type`; malformed
 * pairs are rejected with exit 1 and empty entries are ignored. Only depth-0 commas separate
 * props, so comma-bearing types (`Record<K, V>`, `(a, b) => void`, tuples) are
 * supported within a single entry.
 *
 * The handler uses the shared scaffold utilities (`writeAndRecord`,
 * `templatePath`, `renderTemplate`) so behavior matches the other
 * scaffolders shipped in Phase 2.
 */
import {existsSync, statSync} from 'node:fs';
import path from 'node:path';
import {EXIT_CODES} from '../exit.js';
import {structuredError} from '../stderr.js';
import {toPackageRelative} from '../util/package-target.js';
import {
  kebabToPascal,
  parseFlags,
  PASCAL_CASE_PATTERN,
  toKebabCase,
} from './component-flags.js';
import {renderComponentFile, renderStoryFile} from './component-render.js';
import type {RenderFileOptions} from './component-render.js';
import {writeAndRecord} from './fs.js';
import {resolveScaffoldTarget, splitPackageFlag} from './resolve-target.js';
import type {ScaffoldResult} from './types.js';

const APP_SEGMENT = 'app';
const COMPONENTS_SEGMENT = 'components';
const PAGES_SEGMENT = 'pages';
const UI_SEGMENT = 'ui';

const HELP_TEXT = `Usage: gaia scaffold component <name> [flags]

  <name>              kebab-case (price-tag) or PascalCase (PriceBadge); the
                      folder is the kebab form of the PascalCase export name
  --parent <dir>      Existing parent dir under app/components/ or app/pages/<path>
                      (default: app/components/), relative to the frontend
                      package. components/ui is refused: shadcn owns it.
  --props "a:string,b:number"
                      Typed props rendered as a Props type alias.
                      Comma-bearing types (Record<K, V>, (a, b) => void,
                      tuples) are supported; only top-level commas split props.
  --json              Emit ScaffoldResult JSON on stdout
`;

const HELP_TOKENS = new Set(['--help', '-h', 'help']);

type ParentCheck = {message: string; ok: false} | {ok: true; parent: string};

/**
 * Normalize a package-relative parent and refuse any that is not under
 * `app/components` (excluding `ui`) or `app/pages/<path>`.
 */
const checkParent = (rawParent: string): ParentCheck => {
  const normalized = path.posix.normalize(rawParent);
  const parent =
    normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
  const segments = parent.split('/');
  const [root, area, child] = segments;

  if (root !== APP_SEGMENT) {
    return {
      message: `--parent must be under app/components or app/pages (got: "${rawParent}")`,
      ok: false,
    };
  }

  if (area === COMPONENTS_SEGMENT && child === UI_SEGMENT) {
    return {
      message: `--parent "${rawParent}" is under components/ui: shadcn owns components/ui, so scaffold the component elsewhere`,
      ok: false,
    };
  }

  const underComponents = area === COMPONENTS_SEGMENT;
  const underPage = area === PAGES_SEGMENT && segments.length > 2;

  if (!underComponents && !underPage) {
    return {
      message: `--parent must be under app/components or app/pages/<path> (got: "${rawParent}")`,
      ok: false,
    };
  }

  return {ok: true, parent};
};

type RunOptions = {
  /** Directory the command runs in; defaults to `process.cwd()`. The package root comes from the registry. */
  cwd?: string;
  /** Returns true if `absPath` is an existing directory. Default uses fs. */
  isDirectory?: (absPath: string) => boolean;
};

const defaultIsDirectory = (absPath: string): boolean =>
  existsSync(absPath) && statSync(absPath).isDirectory();

const printHumanResult = (
  result: ScaffoldResult,
  componentName: string
): void => {
  const lines = [`Scaffolded component ${componentName}.`];

  if (result.written.length > 0) {
    lines.push('Written:');
    for (const filePath of result.written) lines.push(`  ${filePath}`);
  }

  if (result.skipped.length > 0) {
    lines.push('Skipped (unchanged):');
    for (const filePath of result.skipped) lines.push(`  ${filePath}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
};

export const run = (
  argv: readonly string[],
  options: RunOptions = {}
): number => {
  const subcommand = argv.at(0);

  if (subcommand !== undefined && HELP_TOKENS.has(subcommand)) {
    process.stdout.write(HELP_TEXT);

    return EXIT_CODES.OK;
  }

  const split = splitPackageFlag(argv, 'scaffold component');

  if (split === undefined) return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  const parsed = parseFlags(split.argv);

  if (!parsed.ok) {
    structuredError({
      code: 'invalid_arguments',
      message: parsed.message,
      subcommand: 'scaffold component',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const {flags} = parsed;
  const target = resolveScaffoldTarget(
    options.cwd ?? process.cwd(),
    'scaffold component',
    split.packageName
  );

  if (target === undefined) return EXIT_CODES.CONFIG_INVALID;
  const isDirectory = options.isDirectory ?? defaultIsDirectory;
  const checked = checkParent(
    toPackageRelative(flags.parent, target.packagePath)
  );

  if (!checked.ok) {
    structuredError({
      code: 'invalid_parent',
      message: checked.message,
      subcommand: 'scaffold component',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const {parent} = checked;
  const parentAbs = path.resolve(target.packageDir, parent);

  if (!isDirectory(parentAbs)) {
    structuredError({
      code: 'parent_not_found',
      message: `parent dir does not exist: ${flags.parent}`,
      path: parentAbs,
      subcommand: 'scaffold component',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  const componentName =
    PASCAL_CASE_PATTERN.test(flags.name) ?
      flags.name
    : kebabToPascal(flags.name);
  const folder = toKebabCase(componentName);
  const componentDir = path.join(parentAbs, folder);
  const indexPath = path.join(componentDir, 'index.tsx');
  const testsDir = path.join(componentDir, 'tests');
  const storyPath = path.join(testsDir, 'index.stories.tsx');

  const result: ScaffoldResult = {edited: [], skipped: [], written: []};

  const renderOptions: RenderFileOptions = {
    componentName,
    folder,
    parent,
    props: flags.props,
  };

  try {
    writeAndRecord(indexPath, renderComponentFile(renderOptions), result);
    writeAndRecord(storyPath, renderStoryFile(renderOptions), result);
  } catch (error) {
    structuredError({
      code: 'write_failed',
      message: error instanceof Error ? error.message : String(error),
      subcommand: 'scaffold component',
    });

    return EXIT_CODES.UNKNOWN_SUBCOMMAND;
  }

  if (flags.json) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } else {
    printHumanResult(result, componentName);
  }

  return EXIT_CODES.OK;
};
