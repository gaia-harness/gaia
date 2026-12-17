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

// Loose, so a filtered list keeps every field the lister wrote.
const listingSchema = z.looseObject({neighbours: z.array(z.unknown())});

const neighboursListSchema = listingSchema.extend({truncated: z.boolean()});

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
  /** The stage name the lister's wall time is logged under (`stage-time` event). */
  stage?: string;
  /** Names the written file and the failure event. */
  step: string;
};

const neighbourSchema = z.object({
  file: z.string(),
  literals: z.array(z.string()).catch([]),
});

const neighbourFile = (neighbour: unknown): string | undefined =>
  neighbourSchema.safeParse(neighbour).data?.file;

/**
 * The files a neighbours listing's `text` holds a line in, each with the
 * literals those lines name; none when it does not parse.
 */
export const listedFiles = (text: string): Map<string, string[]> => {
  const listing = listingSchema.safeParse(parseJson(text));
  const files = new Map<string, string[]>();

  for (const neighbour of listing.success ? listing.data.neighbours : []) {
    const parsed = neighbourSchema.safeParse(neighbour);

    if (parsed.success) {
      const {file, literals} = parsed.data;

      // A blank literal matches almost any text.
      files.set(file, [
        ...(files.get(file) ?? []),
        ...literals.filter((literal) => literal.trim() !== ''),
      ]);
    }
  }

  return files;
};

/** The listing's text with only the neighbours in a file `keeps` accepts. */
const keptListing = (
  listing: z.infer<typeof listingSchema>,
  keeps: (file: string) => boolean
): string =>
  `${JSON.stringify({
    ...listing,
    neighbours: listing.neighbours.filter((neighbour) => {
      const file = neighbourFile(neighbour);

      return file !== undefined && keeps(file);
    }),
  })}\n`;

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

  context.effects.writeFile(
    file,
    keeps === undefined ? listed.stdout : keptListing(answer.data, keeps)
  );

  return {file, isTruncated: answer.data.truncated, kind: 'listed'};
};

/**
 * The fixer's neighbours list: the prose check's own for a prose fix, else the
 * lines naming what the branch changed. Either is less those on a path the fix
 * may not change (`unofferedPaths`), which the fixer would otherwise be told to
 * edit. A code fix goes on without a list when the lister gives none, since the
 * prose check reads its commit with one of its own.
 */
export const fixerNeighbours = async (
  context: FlowContext,
  round: number
): Promise<string> => {
  const limit = unofferedPaths(context);
  const keeps =
    limit === undefined ? undefined : (
      (file: string): boolean =>
        !('unread' in limit) && !limit.isUnoffered(file)
    );
  const step = `fix-${round}`;
  const {auditFolder, base, effects, neighboursFile} = context;

  if (neighboursFile !== undefined) {
    if (keeps === undefined) return neighboursFile;

    const listing = listingSchema.safeParse(
      parseJson(effects.readFile(neighboursFile) ?? '')
    );

    if (!listing.success) return '';

    const file = path.join(auditFolder, `${step}-neighbours.json`);

    effects.writeFile(file, keptListing(listing.data, keeps));

    return file;
  }

  const listed = await listNeighbours(context, `${base}..HEAD`, {
    failedEvent: 'fixer-neighbours-failed',
    keeps,
    stage: 'Fixer neighbours',
    step,
  });

  return listed.kind === 'listed' ? listed.file : '';
};
