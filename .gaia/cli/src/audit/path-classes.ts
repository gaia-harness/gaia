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
import {protectedPathStatus} from './fix-commit.js';
import {tryReadEnforcementPaths} from './fix-routing.js';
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

const globs = z.array(z.string().min(1)).optional();

// The release strips the `maintainer*` keys, which name GAIA's own source.
const pathClassesSchema = z.object({
  instruction: globs,
  maintainerSpecialist: globs,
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
  /** Globs of instruction prose, before the wiki pages it names. */
  instruction: readonly string[];
  /** Read from a legacy signal file: only the specialist globs are known. */
  isLegacy: boolean;
  specialist: readonly string[];
};

const invalid = (file: string, detail: string): PathClassesResult => ({
  message: `${file} at the merge base is not valid (${detail}); fix it on the base branch, or run the specialist audit with --specialist, which does not read it`,
  ok: false,
});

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
      return invalid(file, parsed.error.issues[0]?.message ?? 'bad schema');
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
    return invalid(
      PATH_CLASSES_FILE,
      parsed.error.issues[0]?.message ?? 'bad schema'
    );
  }

  return {
    classes: {
      instruction: parsed.data.instruction ?? [],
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

// A wiki page path as instruction prose names it: folders, then a file name
// that may hold spaces and parenthesized words, ending in `.md`. A parenthesized
// part holds no `/`, so a match cannot run on into a second path. Matched here
// and not by `git grep`, since a git built without PCRE refuses `-P`.
const WIKI_PAGE_REFERENCE =
  /wiki\/(?:[\w.-]+\/)*[\w.-](?:[^\n`"'()[\]<>|*]|\([^\n`"'()/]*\))*?\.md/g;

/**
 * Every wiki page an instruction file names by path, at HEAD: instruction
 * prose is the instruction globs plus these. A pointer a branch adds only
 * widens the class. Undefined when git cannot read the instruction files.
 */
const instructionWikiPages = (
  context: FlowContext,
  instructionGlobs: readonly string[]
): ReadonlySet<string> | undefined => {
  if (instructionGlobs.length === 0) return new Set<string>();

  const result = git(
    context,
    'grep',
    '-h',
    '-F',
    '-e',
    'wiki/',
    'HEAD',
    '--',
    ...instructionGlobs.map((glob) => `:(glob)${glob}`)
  );

  // Exit 1 is "no match".
  if (result.exitCode > 1) return undefined;

  return new Set(result.stdout.match(WIKI_PAGE_REFERENCE));
};

/**
 * Whether a file is instruction prose: an `instruction` glob or a wiki page an
 * instruction file names. Unreadable classes or instruction files make every
 * file instruction prose, so nothing is proven prose only.
 */
export const instructionProseFor = (
  context: FlowContext,
  classes: PathClassesResult
): ((file: string) => boolean) => {
  if (!classes.ok) return () => true;

  const {instruction} = classes.classes;
  const matches = globMatcher(instruction);
  const wikiPages = instructionWikiPages(context, instruction);

  if (wikiPages === undefined) return () => true;

  return (file) => matches(file) || wikiPages.has(file);
};

/**
 * The paths whose file mode `git diff` shows as changed (an added or deleted
 * file has no mode to change), or undefined when git cannot list them.
 */
export const modeChangedPaths = (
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

    if (before !== after && before !== '000000' && after !== '000000') {
      changed.add(records[index + 1] ?? '');
    }
  }

  return changed;
};

/**
 * Why `files` need the full audit, none when they do not: each protected or
 * enforcement path, and any path whose class could not be read (fail closed).
 */
export const fullAuditReasons = (
  context: FlowContext,
  files: readonly string[]
): string[] => {
  const enforcement = tryReadEnforcementPaths(context);

  if (enforcement === undefined) {
    return ['the enforcement paths could not be read'];
  }

  const enforced = new Set(enforcement);

  return files.flatMap((file) => {
    if (enforced.has(file)) return [`${file} is an enforcement path`];

    const status = protectedPathStatus(context, file);

    if (status === 'protected') return [`${file} is protected`];

    return status === 'unknown' ?
        [`whether ${file} is protected could not be read`]
      : [];
  });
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
