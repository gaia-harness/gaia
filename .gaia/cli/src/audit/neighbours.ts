/**
 * The neighbours of a range: the prose elsewhere that names the literals its
 * diff touches, listed by the merge base's `prose-neighbours.mjs` for the
 * prose check and the fixer.
 */
import {z} from 'zod';
import path from 'node:path';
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

/** Writes the neighbours of `range` into the audit folder. */
export const listNeighbours = async (
  context: FlowContext,
  range: string,
  step: string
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

  const listed = await timeStage(context, 'Prose neighbours', async () =>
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
      kind: 'prose-neighbours-failed',
      step,
    });

    return answer === undefined ?
        {exitCode: listed.exitCode, kind: 'failed'}
      : {kind: 'unreadable'};
  }

  context.effects.writeFile(file, listed.stdout);

  return {file, isTruncated: answer.data.truncated, kind: 'listed'};
};
