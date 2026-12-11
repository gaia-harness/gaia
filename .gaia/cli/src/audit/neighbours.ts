/**
 * The neighbours of a range: the prose elsewhere that names the literals its
 * diff touches, listed by the merge base's `prose-neighbours.mjs` for the
 * prose check and the fixer.
 */
import {z} from 'zod';
import path from 'node:path';
import {unofferedPaths} from './fix-guards.js';
import {runBoundedAsync} from './gate.js';
import type {FlowContext} from './state.js';
import {logEvent, timeStage} from './state.js';
import {parseJson} from './step-helpers.js';

const neighboursListSchema = z.object({
  neighbours: z.array(z.unknown()),
  truncated: z.boolean(),
});

const NEIGHBOURS_TIMEOUT_SECONDS = 120;

// Wider than the lister's own defaults: a widely referenced name is the one a
// rename leaves stale in the most places.
const NEIGHBOURS_MAXIMUM_FILES = '100';
const NEIGHBOURS_MAXIMUM_LINES = '2000';

export type Neighbours =
  | {exitCode: number; kind: 'failed'}
  | {file: string; isTruncated: boolean; kind: 'listed'}
  /** The merge base has no lister; the file lists no neighbour. */
  | {file: string; kind: 'missing'}
  | {kind: 'unreadable'};

type Listing = {
  /** The event logged when the lister gives no whole list. */
  failedEvent?: string;
  /** Neighbours in a file this refuses are left out of the written list. */
  keeps?: (file: string) => boolean;
  /** The cost table's stage for the lister's wall time. */
  stage?: string;
  /** Names the written file and the failure event. */
  step: string;
};

const neighbourSchema = z.object({file: z.string()});

/** Writes the neighbours of `range` into the audit folder. */
export const listNeighbours = async (
  context: FlowContext,
  range: string,
  {
    failedEvent = 'prose-neighbours-failed',
    keeps,
    stage = 'Prose neighbours',
    step,
  }: Listing
): Promise<Neighbours> => {
  const file = path.join(context.auditFolder, `${step}-neighbours.json`);
  const lister = path.join(
    context.machineryRoot,
    '.gaia/scripts/prose-neighbours.mjs'
  );

  if (context.effects.readFile(lister) === undefined) {
    context.effects.writeFile(file, '{"neighbours": []}\n');

    return {file, kind: 'missing'};
  }

  const listed = await timeStage(context, stage, async () =>
    runBoundedAsync(context, NEIGHBOURS_TIMEOUT_SECONDS, [
      'node',
      lister,
      '--root',
      context.root,
      '--range',
      range,
      '--max-df',
      NEIGHBOURS_MAXIMUM_FILES,
      '--max-lines',
      NEIGHBOURS_MAXIMUM_LINES,
    ])
  );
  const answer =
    listed.exitCode === 0 ?
      neighboursListSchema.safeParse(parseJson(listed.stdout))
    : undefined;

  if (answer?.success !== true) {
    logEvent(context, {
      exitCode: listed.exitCode,
      kind: failedEvent,
      step,
    });

    return answer === undefined ?
        {exitCode: listed.exitCode, kind: 'failed'}
      : {kind: 'unreadable'};
  }

  const kept =
    keeps === undefined ?
      listed.stdout
    : `${JSON.stringify({
        ...answer.data,
        neighbours: answer.data.neighbours.filter((neighbour) => {
          const named = neighbourSchema.safeParse(neighbour);

          return named.success && keeps(named.data.file);
        }),
      })}\n`;

  context.effects.writeFile(file, kept);

  return {file, isTruncated: answer.data.truncated, kind: 'listed'};
};

/**
 * The fixer's neighbours list: the prose check's own for a prose fix, else the
 * lines naming what the branch changed, less those on a path the fix may not
 * change (`unofferedPaths`), which the fixer would otherwise be told to edit.
 * A code fix goes on without a list, since the prose check reads its commit
 * with one of its own.
 */
export const fixerNeighbours = async (
  context: FlowContext,
  round: number
): Promise<string> => {
  if (context.neighboursFile !== undefined) return context.neighboursFile;

  const limit = unofferedPaths(context);
  const listed = await listNeighbours(context, `${context.base}..HEAD`, {
    failedEvent: 'fixer-neighbours-failed',
    ...(limit === undefined ?
      {}
    : {keeps: (file) => !('unread' in limit) && !limit.isUnoffered(file)}),
    stage: 'Fixer neighbours',
    step: `fix-${round}`,
  });

  return listed.kind === 'listed' ? listed.file : '';
};
