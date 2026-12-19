/**
 * Calibration's cases: ordinary runs over text whose answers are known. Two
 * judge claims an older pass settled, at the commits it judged them; one reads
 * today's main; one is planted.
 */
import {z} from 'zod';
import path from 'node:path';
import type {Effects} from '../audit/effects.js';
import {succeeded} from '../audit/step-helpers.js';
import {BATCH_WORDS, chunkFiles} from './batches.js';
import {
  PLANTED_CLAIMS,
  PLANTED_RULES,
  PLANTED_SCRIPTS,
} from './fixtures/planted.js';
import {groupBy} from './group-by.js';
import {ledgerFolder} from './ledger-store.js';
import {seededRandom, shuffled} from './random.js';
import {judgedTree, readRun, writeRun, writeStart} from './run-record.js';
import type {StartPlan} from './run-record.js';
import {readJson, readSpend, writeJson} from './run-store.js';
import {isProse, stratumOf} from './scope.js';
import {surfaceOf} from './settle.js';
import {chunksOf, recheckId} from './start.js';
import type {SweepContext} from './sweep-context.js';
import {openTree} from './tree.js';
import type {Tree} from './tree.js';
import {claimKindSchema} from './types.js';
import type {Chunk, Claim} from './types.js';
import {carryWindows} from './usage.js';
import {addWorktree, currentMain, git, removeWorktree} from './worktrees.js';

export const OLD_CASES = ['old-e', 'old-f'] as const;

/** In the order they run, the cheapest first. */
export const CASES = ['planted', ...OLD_CASES, 'main'] as const;

export type CaseName = (typeof CASES)[number];

type OldCase = (typeof OLD_CASES)[number];

/** The page with two statements known to be false today. */
export const SHARDED_PAGE = 'wiki/decisions/Sharded CI Test Matrix.md';

const CALIBRATION_SEED = 2740;

/**
 * Enough real text to give 20 rewordings to mark: 24,000 words gave 8, and a
 * finding marked "cannot tell" needs another in its place.
 */
const WORDING_WORDS = 90_000;

const COMMENT_RULE = '.claude/rules/code-comments.md';

const placeSchema = z.object({
  line: z.number().int().positive(),
  path: z.string().min(1),
  stratum: z.string().min(1),
});

const sampleSchema = z.object({
  /** One per old pass, in the order of `OLD_CASES`. */
  runs: z
    .array(
      z.object({
        claims: z.array(
          placeSchema.extend({
            claim: z.string().min(1),
            expected: z.literal(['false', 'true']),
            kind: claimKindSchema,
          })
        ),
        commit: z.string().min(1),
        /** Every claim the old pass took from some whole files. */
        extracted: z.array(placeSchema),
      })
    )
    .length(OLD_CASES.length),
});

export type Sample = z.infer<typeof sampleSchema>;

export type SampleRun = Sample['runs'][number];

type Around = Pick<SweepContext, 'effects' | 'mainRoot'>;

/** A judge reads its own folder's path, so nothing in it says what this is. */
export const checksFolder = (mainRoot: string): string =>
  path.join(ledgerFolder(mainRoot), 'checks');

export const caseFolder = (mainRoot: string, name: CaseName): string =>
  path.join(checksFolder(mainRoot), String(CASES.indexOf(name) + 1));

const sampleFile = (mainRoot: string): string =>
  path.join(checksFolder(mainRoot), 'sample.json');

const isFile = (effects: Effects, file: string): boolean =>
  effects.readFile(file) !== undefined;

export const readSample = ({effects, mainRoot}: Around): Sample => {
  const held = readJson(effects, sampleFile(mainRoot));

  if (held === undefined) {
    throw new Error('the first calibrate call takes --sample <file>');
  }

  return held as Sample;
};

/** Keeps a copy, so a later call grades against the sample the cases were made from. */
export const keepSample = ({effects, mainRoot}: Around, file: string): void => {
  if (isFile(effects, sampleFile(mainRoot))) {
    throw new Error('a sample is already in use; call calibrate without it');
  }

  const parsed = sampleSchema.safeParse(readJson(effects, file));

  if (!parsed.success) {
    throw new Error(`${file} is not a sample: ${parsed.error.message}`);
  }

  writeJson(effects, sampleFile(mainRoot), parsed.data);
};

export const oldRun = (sample: Sample, name: OldCase): SampleRun =>
  sample.runs[OLD_CASES.indexOf(name)]!;

const NOTHING_TO_READ: StartPlan = {
  extract: [],
  kept: [],
  recheck: [],
  sampled: [],
  wording: [],
};

const wholeFiles = (tree: Tree, files: ReadonlySet<string>): Chunk[] =>
  chunksOf(tree, {files, ranges: []});

const oldPlan = (tree: Tree, {claims, extracted}: SampleRun): StartPlan => {
  const strata = new Map(extracted.map((row) => [row.path, row.stratum]));

  return {
    ...NOTHING_TO_READ,
    extract: chunkFiles(
      [...strata].map(([file, stratum]) => ({
        path: file,
        stratum,
        text: (tree.lines(file) ?? []).join('\n'),
      })),
      BATCH_WORDS
    ),
    // Named one by one: the expected answer must not reach a judge.
    recheck: claims.map(
      ({claim, kind, line, path: file, stratum}, index): Claim => ({
        claim,
        id: recheckId(index),
        kind,
        line,
        path: file,
        stratum,
        surface: surfaceOf(tree, {line, path: file, surface: 'message'}),
      })
    ),
  };
};

/** Prose drawn from each stratum in turn, until it holds enough words. */
const drawnProse = (tree: Tree): Chunk[] => {
  const prose = shuffled(
    chunksOf(tree).filter(({stratum}) => isProse(stratum)),
    seededRandom(CALIBRATION_SEED)
  );
  const byStratum = [...groupBy(prose, ({stratum}) => stratum).values()];
  const longest = Math.max(0, ...byStratum.map(({length}) => length));
  const inTurn = Array.from({length: longest}, (_item, index) =>
    byStratum.flatMap((chunks) => chunks.slice(index, index + 1))
  ).flat();
  const drawn: Chunk[] = [];
  let words = 0;

  for (const chunk of inTurn) {
    if (words >= WORDING_WORDS) break;

    drawn.push(chunk);
    words += chunk.words;
  }

  return drawn;
};

const mainPlan = (tree: Tree): StartPlan => ({
  ...NOTHING_TO_READ,
  extract: wholeFiles(tree, new Set([SHARDED_PAGE])),
  wording: drawnProse(tree),
});

const plantedPlan = (tree: Tree): StartPlan => ({
  ...NOTHING_TO_READ,
  recheck: PLANTED_CLAIMS.map(
    ({claim, kind, path: file, quote, surface}, index): Claim => ({
      claim,
      id: recheckId(index),
      kind,
      line:
        (tree.lines(file) ?? []).findIndex((line) => line.includes(quote)) + 1,
      path: file,
      quote,
      stratum: stratumOf(file) ?? '',
      surface,
    })
  ),
  wording: wholeFiles(tree, new Set(Object.keys(PLANTED_RULES))),
});

const plantedFiles = (
  effects: Effects,
  repoRoot: string
): Record<string, string> => {
  const rule = effects.readFile(path.join(repoRoot, COMMENT_RULE));

  if (rule === undefined) throw new Error(`cannot read ${COMMENT_RULE}`);

  return {
    ...PLANTED_SCRIPTS,
    // The confirm step applies this rule, and reads it in the tree it judges.
    [COMMENT_RULE]: rule,
    ...Object.fromEntries(
      Object.entries(PLANTED_RULES).map(([file, passages]) => [
        file,
        `${['# Rules', ...passages.map(({text}) => text)].join('\n\n')}\n`,
      ])
    ),
  };
};

/** A repository that holds the planted files and nothing else; returns its commit. */
const makePlantedRepository = (
  {effects, repoRoot}: SweepContext,
  root: string
): string => {
  const run = (...args: string[]): string => git(effects, root, args);

  for (const [file, text] of Object.entries(plantedFiles(effects, repoRoot))) {
    const target = path.join(root, file);

    effects.mkdir(path.dirname(target));
    effects.writeFile(target, text);
  }

  run('init', '--quiet');
  run('add', '--all');
  run(
    '-c',
    'user.name=GAIA',
    '-c',
    'user.email=gaia@localhost',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    // A start that was cut off finds its files committed already.
    '--allow-empty',
    '--quiet',
    '--message',
    'Add the scripts and rules'
  );

  return run('rev-parse', 'HEAD');
};

const plantedRepository = (mainRoot: string): string =>
  path.join(caseFolder(mainRoot, 'planted'), 'repo');

/** The case as a run the sweep's own stages can take. */
export const caseContext = (
  context: SweepContext,
  name: CaseName
): SweepContext => ({
  ...context,
  mainRoot:
    name === 'planted' ? plantedRepository(context.mainRoot) : context.mainRoot,
  runFolder: caseFolder(context.mainRoot, name),
});

const commitOf = (context: SweepContext, name: CaseName): string => {
  const {effects, mainRoot} = context;

  if (name === 'planted') {
    return makePlantedRepository(context, plantedRepository(mainRoot));
  }

  return name === 'main' ?
      currentMain(effects, mainRoot)
    : oldRun(readSample(context), name).commit;
};

const planOf = (
  context: SweepContext,
  name: CaseName,
  tree: Tree
): StartPlan => {
  if (name === 'planted') return plantedPlan(tree);

  return name === 'main' ?
      mainPlan(tree)
    : oldPlan(tree, oldRun(readSample(context), name));
};

/** Makes a case the first time, and puts its worktree back when it is gone. */
export const prepareCase = (
  context: SweepContext,
  name: CaseName,
  capUsd: number
): SweepContext => {
  const {effects} = context;
  const own = caseContext(context, name);
  const {mainRoot, runFolder} = own;
  const isMade = isFile(effects, path.join(runFolder, 'run.json'));
  const commit =
    isMade ? readRun(effects, runFolder).commit : commitOf(context, name);

  effects.mkdir(runFolder);
  addWorktree(effects, {commit, folder: judgedTree(runFolder), mainRoot});

  if (!isMade) {
    const tree = openTree(effects, judgedTree(runFolder));

    writeStart(effects, runFolder, planOf(context, name, tree));
    // Last, so a cut-off start is made again.
    writeRun(effects, runFolder, {
      capUsd,
      commit,
      // The old text is confirmed as it was judged, not as main has it now.
      confirmCommit: commit,
      findingUsd: capUsd,
      id: name,
      isJudgingExtracted: name === 'main',
      isLookingTwice: true,
      mode: 'calibration',
      seed: CALIBRATION_SEED,
      settlingUsd: capUsd,
    });
  }

  return own;
};

/**
 * Moves the case on today's main, and all that was written from it, to a folder
 * of its own beside it, so the next call makes the case again. The report goes
 * first: without one the case is not finished, and is resumed instead.
 */
export const setMainAside = (context: SweepContext): string => {
  const {effects, mainRoot, runFolder} = caseContext(context, 'main');
  const report = path.join(checksFolder(mainRoot), 'report.md');

  if (!isFile(effects, report)) {
    throw new Error(
      'calibration has not finished since its last start; call calibrate without --again-main'
    );
  }

  const answered = ['page.html', 'marks.json']
    .map((name) => path.join(checksFolder(mainRoot), name))
    .filter((file) => isFile(effects, file));
  let number = 1;

  while (isFile(effects, path.join(`${runFolder}-${number}`, 'run.json')))
    number += 1;

  const aside = `${runFolder}-${number}`;

  removeWorktree(effects, {folder: judgedTree(runFolder), mainRoot});
  succeeded('mv', effects.run('mv', [report, ...answered, runFolder]));
  succeeded('mv', effects.run('mv', [runFolder, aside]));
  // The newest count of the plan's usage is this case's, not the one before it.
  carryWindows(effects, {
    from: aside,
    spentUsd: readSpend(effects, aside).totalUsd,
    to: runFolder,
  });

  return aside;
};

export const removeCaseTrees = (context: SweepContext): void => {
  for (const name of CASES) {
    const {effects, mainRoot, runFolder} = caseContext(context, name);

    removeWorktree(effects, {folder: judgedTree(runFolder), mainRoot});
  }
};
