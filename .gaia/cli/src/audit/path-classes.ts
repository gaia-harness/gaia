/**
 * The driver's one path-class definition, `.gaia/audit/path-classes.json`,
 * read from the merge base's copy so a branch cannot reclassify its own paths.
 * Protected and enforcement paths are not in it: they are read from their own
 * owners (`protectedPathStatus`, `tryReadEnforcementPaths`).
 */
import picomatch from 'picomatch';
import {z} from 'zod';
import path from 'node:path';
import {gitZArgs, splitZStream} from '../util/git-z.js';
import type {Effects} from './effects.js';
import type {FlowContext} from './state.js';
import {git} from './step-helpers.js';

export const PATH_CLASSES_FILE = '.gaia/audit/path-classes.json';

// The specialist signal's files before path-classes.json absorbed them. A
// merge base older than it has only one of these, and reading nothing would
// silently drop every configured path from the offer.
export const LEGACY_SIGNAL_FILES = [
  '.gaia/audit/specialist-audit-signal.json',
  '.gaia/audit/full-audit-signal.json',
] as const;

// Nullish, and `false` read as null, since the shell reader's jq `//` takes
// both as an empty class.
const globs = z.preprocess(
  (value) => (value === false ? null : value),
  z.array(z.string().min(1)).nullish()
);

// The release strips the `maintainer*` keys, which name GAIA's own source.
// Every class the shell reader (`audit-scope.sh`) refuses when malformed is
// checked here too, so the preflight refuses before any model call.
const pathClassesSchema = z.object({
  app: globs,
  audited: globs,
  lightHardFull: globs,
  maintainerAudited: globs,
  maintainerSpecialist: globs,
  outOfScope: globs,
  releaseSkip: globs,
  schema: z.literal(1),
  specialist: globs,
});

const legacySignalSchema = z.object({
  maintainerPaths: globs,
  paths: z.array(z.string().min(1)),
  schema: z.literal(1),
});

export type PathClassesResult =
  {classes: PathClasses; ok: true} | {message: string; ok: false};

type PathClasses = {
  /** Read from a legacy signal file: only the specialist globs are known. */
  isLegacy: boolean;
  specialist: readonly string[];
};

const invalid = (file: string, detail: string): PathClassesResult => ({
  message: `${file} at the merge base is not valid (${detail}); fix it on the base branch, or run the specialist audit with --specialist, which does not read it`,
  ok: false,
});

/** The first schema issue with the key it is at. */
const schemaDetail = (error: z.ZodError): string => {
  const [issue] = error.issues;

  if (issue === undefined) return 'bad schema';

  return issue.path.length === 0 ?
      issue.message
    : `${issue.path.join('.')}: ${issue.message}`;
};

const parseJson = (
  file: string,
  text: string
): {json: unknown; ok: true} | {ok: false; result: PathClassesResult} => {
  try {
    return {json: JSON.parse(text), ok: true};
  } catch (error) {
    return {
      ok: false,
      result: invalid(
        file,
        error instanceof Error ? error.message : 'bad JSON'
      ),
    };
  }
};

const readLegacy = (
  effects: Effects,
  machineryRoot: string
): PathClassesResult => {
  const legacy = LEGACY_SIGNAL_FILES.map((file) => ({
    file,
    text: effects.readFile(path.join(machineryRoot, file)),
  })).find((candidate) => candidate.text !== undefined);

  if (legacy?.text !== undefined) {
    const {file, text} = legacy;
    const parsedJson = parseJson(file, text);

    if (!parsedJson.ok) return parsedJson.result;

    const parsed = legacySignalSchema.safeParse(parsedJson.json);

    if (!parsed.success) {
      return invalid(file, schemaDetail(parsed.error));
    }

    return {
      classes: {
        isLegacy: true,
        specialist: [
          ...parsed.data.paths,
          ...(parsed.data.maintainerPaths ?? []),
        ],
      },
      ok: true,
    };
  }

  return {
    classes: {isLegacy: true, specialist: []},
    ok: true,
  };
};

/** The merge base's path classes, or why they cannot be read. */
export const readPathClasses = (
  effects: Effects,
  machineryRoot: string
): PathClassesResult => {
  const text = effects.readFile(path.join(machineryRoot, PATH_CLASSES_FILE));

  if (text === undefined) return readLegacy(effects, machineryRoot);

  const parsedJson = parseJson(PATH_CLASSES_FILE, text);

  if (!parsedJson.ok) return parsedJson.result;

  const parsed = pathClassesSchema.safeParse(parsedJson.json);

  if (!parsed.success) {
    return invalid(PATH_CLASSES_FILE, schemaDetail(parsed.error));
  }

  return {
    classes: {
      isLegacy: false,
      specialist: [
        ...(parsed.data.specialist ?? []),
        ...(parsed.data.maintainerSpecialist ?? []),
      ],
    },
    ok: true,
  };
};

/** A matcher for `patterns`; matches nothing when there are none. */
export const globMatcher = (
  patterns: readonly string[]
): ((file: string) => boolean) =>
  patterns.length === 0 ? () => false : picomatch([...patterns], {dot: true});

// A symlink's blob is its target and a submodule's is a commit, so comparing
// their text proves nothing.
const LINK_MODES = new Set(['120000', '160000']);

/**
 * The paths whose text the prose-only proof cannot judge: a changed file mode
 * (an added or deleted file has no mode to change), or a symlink or submodule
 * on either side. Undefined when git cannot list them.
 */
export const unprovableModePaths = (
  context: FlowContext,
  range: string
): ReadonlySet<string> | undefined => {
  const diff = git(
    context,
    ...gitZArgs('diff', ['--raw', '--no-renames', range])
  );

  if (diff.exitCode !== 0) return undefined;

  // Each record is `:<old mode> <new mode> <old> <new> <status>` then its path.
  const records = splitZStream(diff.stdout);
  const changed = new Set<string>();

  for (let index = 0; index + 1 < records.length; index += 2) {
    const [before = '', after = ''] = (records[index] ?? '')
      .slice(1)
      .split(' ');

    const isModeChange =
      before !== after && before !== '000000' && after !== '000000';

    if (isModeChange || LINK_MODES.has(before) || LINK_MODES.has(after)) {
      changed.add(records[index + 1] ?? '');
    }
  }

  return changed;
};

/** The paths `from..to` changed, or undefined when git cannot list them. */
export const changedPaths = (
  context: FlowContext,
  range: string
): string[] | undefined => {
  const diff = git(
    context,
    ...gitZArgs('diff', ['--name-only', '--no-renames', range])
  );

  return diff.exitCode === 0 ? splitZStream(diff.stdout) : undefined;
};
