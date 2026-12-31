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
// both as an empty class. `?` and `[` are refused, as the shell reader refuses
// them: git's `:(glob)` pathspec and picomatch read them as wildcards, the
// shell glob compiler as literals.
const classGlob = z
  .string()
  .min(1)
  .refine((value) => !/[?[]/.test(value), 'holds ? or [');
const globs = z.preprocess(
  (value) => (value === false ? null : value),
  z.array(classGlob).nullish()
);

// A `$comment` or `_`-prefixed key is an adopter's note, never a class.
const withoutNotes = (value: unknown): unknown =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ?
    Object.fromEntries(
      Object.entries(value).filter(
        ([key]) => key !== '$comment' && !key.startsWith('_')
      )
    )
  : value;

/** Every key path-classes.json may hold besides notes. */
// sanctioned copy of .claude/hooks/lib/audit-scope.sh#_AUDIT_SCOPE_CLASS_KEYS
export const PATH_CLASS_KEYS = [
  'app',
  'audited',
  'executedWiki',
  'instruction',
  'lightHardFull',
  'maintainerAudited',
  'maintainerExecutedWiki',
  'maintainerSpecialist',
  'outOfScope',
  'releaseSkip',
  'schema',
  'specialist',
] as const;

const pathClassesShape = {
  app: globs,
  audited: globs,
  executedWiki: globs,
  instruction: globs,
  lightHardFull: globs,
  maintainerAudited: globs,
  maintainerExecutedWiki: globs,
  maintainerSpecialist: globs,
  outOfScope: globs,
  releaseSkip: globs,
  schema: z.literal(1),
  specialist: globs,
} satisfies Record<(typeof PATH_CLASS_KEYS)[number], z.ZodType>;

// The release strips the `maintainer*` keys, which name GAIA's own source.
// Every class the shell reader (`audit-scope.sh`) refuses when malformed is
// checked here too, so the preflight refuses before any model call. Both
// readers refuse a key outside PATH_CLASS_KEYS, since a misspelled class would
// drop its globs silently. Stricter than the shell reader on purpose: it
// ignores a `releaseSkip` glob that no `audited` glob spells, and the globs an
// adopter meant to add then do nothing.
const pathClassesSchema = z.preprocess(
  withoutNotes,
  z
    .strictObject(pathClassesShape)
    .superRefine(({audited, releaseSkip}, context) => {
      for (const glob of releaseSkip ?? []) {
        if (!(audited ?? []).includes(glob)) {
          context.addIssue({
            code: 'custom',
            message: `${glob} is not an audited glob, so it would be ignored`,
            path: ['releaseSkip'],
          });
        }
      }
    })
);

const legacySignalSchema = z.object({
  maintainerPaths: globs,
  paths: z.array(z.string().min(1)),
  schema: z.literal(1),
});

export type PathClassesResult =
  {classes: PathClasses; ok: true} | {message: string; ok: false};

type PathClasses = {
  /** The paths audited wherever they are; undefined from a legacy file. */
  audited?: readonly string[];
  /**
   * The wiki pages whose steps Claude executes; undefined when the file has no
   * such list, so no page can be told to be off it.
   */
  executedWiki?: readonly string[];
  /** The instruction files Claude reads and follows; empty from a legacy file. */
  instruction: readonly string[];
  /** Read from a legacy signal file: only the specialist globs are known. */
  isLegacy: boolean;
  specialist: readonly string[];
};

const invalid = (file: string, detail: string): PathClassesResult => ({
  message: `${file} at the merge base is not valid (${detail}); fix it on the base branch, or run the specialist audit with --specialist, which runs without a valid one by reviewing the whole branch`,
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
        instruction: [],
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
    classes: {instruction: [], isLegacy: true, specialist: []},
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

  const {
    audited,
    executedWiki,
    instruction,
    maintainerAudited,
    maintainerExecutedWiki,
    maintainerSpecialist,
    specialist,
  } = parsed.data;

  return {
    classes: {
      audited: [...(audited ?? []), ...(maintainerAudited ?? [])],
      ...(executedWiki ?
        {executedWiki: [...executedWiki, ...(maintainerExecutedWiki ?? [])]}
      : {}),
      instruction: instruction ?? [],
      isLegacy: false,
      specialist: [...(specialist ?? []), ...(maintainerSpecialist ?? [])],
    },
    ok: true,
  };
};

/** A matcher for `patterns`; matches nothing when there are none. */
export const globMatcher = (
  patterns: readonly string[]
): ((file: string) => boolean) =>
  patterns.length === 0 ? () => false : picomatch([...patterns], {dot: true});

/** The paths `from..to` changed, or undefined when git cannot list them. */
export const changedPaths = (
  context: Pick<FlowContext, 'effects' | 'root'>,
  range: string
): string[] | undefined => {
  const diff = git(
    context,
    ...gitZArgs('diff', ['--name-only', '--no-renames', range])
  );

  return diff.exitCode === 0 ? splitZStream(diff.stdout) : undefined;
};
