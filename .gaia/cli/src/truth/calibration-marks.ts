/** Picks real rewordings for a person to mark, has them explained, and counts the answers. */
import path from 'node:path';
import {caseContext, checksFolder} from './calibration-cases.js';
import {openCase, percent} from './calibration-grade.js';
import type {Check} from './calibration-grade.js';
import {linesAround, MARKS, pickSpread} from './calibration-page.js';
import type {Finding, Mark} from './calibration-page.js';
import {checkLineOf} from './calibration-run.js';
import type {Stop} from './progress.js';
import {seededRandom, shuffled} from './random.js';
import {readRun} from './run-record.js';
import {readJson, writeJson} from './run-store.js';
import {runBatches} from './runner.js';
import {keptWordings} from './settle.js';
import type {SettledWording} from './settle.js';
import {bySize, toBatches} from './stage-batches.js';
import {answersById, planStage, readPlan} from './stage-plan.js';
import type {SweepContext} from './sweep-context.js';
import type {Wording, WordingContext} from './types.js';
import {gateWordingContexts} from './wording.js';

const FINDINGS_TO_MARK = 20;
const LEAST_KEPT = 0.8;
const BATCH_FINDINGS = 10;
const STAGE = 'wording-context';

type Marks = Readonly<Record<string, Mark>>;

const marksFile = ({mainRoot}: SweepContext): string =>
  path.join(checksFolder(mainRoot), 'marks.json');

const readMarks = (context: SweepContext): Marks =>
  (readJson(context.effects, marksFile(context)) as Marks | undefined) ?? {};

/** The rewordings that survived the meaning check, in an order drawn once. */
const markable = (context: SweepContext): SettledWording[] => {
  const {effects, runFolder} = caseContext(context, 'main');

  return shuffled(
    keptWordings(effects, runFolder),
    seededRandom(readRun(effects, runFolder).seed)
  );
};

type Marking = {
  decided: Mark[];
  picked: SettledWording[];
  unclear: number;
  waiting: SettledWording[];
};

const readMarking = (context: SweepContext): Marking => {
  const {effects, runFolder} = caseContext(context, 'main');
  const byId = new Map(markable(context).map((row) => [row.id, row]));
  const marks = readMarks(context);
  const picked = readPlan<Wording>(effects, runFolder, STAGE).flatMap(
    ({rows}) =>
      rows.flatMap(({id}) => {
        const row = byId.get(id);

        return row === undefined ? [] : [row];
      })
  );
  const given = picked.flatMap(({id}) => marks[id] ?? []);
  const decided = given.filter((mark) => mark !== 'cannot tell');

  return {
    decided,
    picked,
    unclear: given.length - decided.length,
    waiting: picked.filter(({id}) => marks[id] === undefined),
  };
};

/** The findings to show now: explained, and not answered yet. */
export const findingsToShow = (context: SweepContext): Finding[] => {
  const {effects, runFolder} = caseContext(context, 'main');
  const {tree} = openCase(context, 'main');
  const explained = answersById<WordingContext>(effects, runFolder, [STAGE]);

  return readMarking(context).waiting.flatMap((row) => {
    const told = explained.get(row.id);

    return told === undefined ?
        []
      : [{...linesAround(tree, row), context: told, row}];
  });
};

/** Picks enough for `FINDINGS_TO_MARK` decided answers, and has each new one explained. */
export const explainFindings = async (
  context: SweepContext,
  limitUsd: number
): Promise<Stop | undefined> => {
  const own = caseContext(context, 'main');
  const {effects, runFolder} = own;
  const {decided, picked, waiting} = readMarking(context);
  const pickedIds = new Set(picked.map(({id}) => id));
  const added = pickSpread(
    markable(context).filter(({id}) => !pickedIds.has(id)),
    picked,
    Math.max(0, FINDINGS_TO_MARK - decided.length - waiting.length)
  );
  const {tree} = openCase(context, 'main');
  const planned = planStage(effects, runFolder, {
    rows: [...picked, ...added].map(
      ({id, kind, line, new: next, old, path: file, why}): Wording => ({
        id,
        kind,
        line,
        new: next,
        old,
        path: file,
        why,
      })
    ),
    split: bySize(BATCH_FINDINGS),
    stage: STAGE,
  });
  const {stop} = await runBatches(
    {...own, isPastProjection: true, limitUsd, stages: () => []},
    toBatches(planned, STAGE, {
      brief: STAGE,
      gate: (asked, answer) =>
        gateWordingContexts(asked as readonly Wording[], answer),
      model: 'opus',
      root: tree.root,
    })
  );

  return stop;
};

/**
 * The answer lines the page copied, read before anything is paid for. They are
 * refused unless they come from a page of the current check of today's main.
 */
export const readAnswers = (context: SweepContext, file: string): string[] => {
  const page = path.join(checksFolder(context.mainRoot), 'page.html');

  if (context.effects.readFile(page) === undefined) {
    throw new Error(
      "this check of today's main has no page to answer yet; call calibrate without --answers"
    );
  }

  const text = context.effects.readFile(file);

  if (text === undefined) throw new Error(`cannot read ${file}`);

  const [first, ...answers] = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

  if (first !== checkLineOf(context)) {
    throw new Error(
      `${file} does not answer the page of this check; copy the answers again from ${page}`
    );
  }

  if (answers.length === 0) throw new Error(`${file} holds no answers`);

  return answers;
};

/** Keeps the answers `readAnswers` returned, each line an id, then the answer. */
export const recordMarks = (
  context: SweepContext,
  answers: readonly string[]
): void => {
  const known = new Set(readMarking(context).picked.map(({id}) => id));
  const given = answers.map((line): [string, Mark] => {
    const [id = '', ...rest] = line.split(/\s+/);
    const mark = MARKS.find((name) => name === rest.join(' '));

    if (!known.has(id) || mark === undefined) {
      throw new Error(
        `"${line}" is not an answer to a finding on the page; each line after the first is an id and one of ${MARKS.join(', ')}`
      );
    }

    return [id, mark];
  });

  writeJson(context.effects, marksFile(context), {
    ...readMarks(context),
    ...Object.fromEntries(given),
  });
};

/** The one check a person decides: open while findings wait for a mark, failed when none is left and none was decided. */
export const markCheck = (context: SweepContext): Check => {
  const {decided, picked, unclear, waiting} = readMarking(context);
  const kept = decided.filter((mark) => mark === 'keep').length;
  const name = 'word choice, real';
  const asides = [
    `${unclear} marked cannot tell`,
    ...(picked.length < FINDINGS_TO_MARK ?
      [`fewer than ${FINDINGS_TO_MARK} findings to mark`]
    : []),
  ].join(', ');

  const isUsedUp = markable(context).length === picked.length;

  // Nothing left to mark: it fails, since a check with nothing decided proves nothing.
  if (waiting.length === 0 && decided.length === 0 && isUsedUp) {
    const reason =
      picked.length === 0 ?
        'there were no findings to decide'
      : 'every finding was marked cannot tell';

    return {
      detail: `${reason}; ${asides}`,
      isPassed: false,
      name,
    };
  }

  if (waiting.length > 0 || decided.length === 0) {
    return {
      detail: `${waiting.length} findings to mark, ${decided.length} decided; ${asides}`,
      name,
    };
  }

  return {
    detail: `${kept} of ${decided.length} kept (${percent(kept, decided.length)}), at least ${percent(LEAST_KEPT, 1)} wanted; ${asides}`,
    isPassed: kept >= LEAST_KEPT * decided.length,
    name,
  };
};
