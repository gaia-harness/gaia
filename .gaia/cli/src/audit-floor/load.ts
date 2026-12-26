/** Reads a folder of run tapes and a label file, validated. */
import {z} from 'zod';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {scopeRuleSchema} from './replay.js';
import type {ScopeRule} from './replay.js';
import {labelFileSchema} from './score.js';
import type {LabelRow} from './score.js';
import {
  contentDigest,
  MACHINERY_DIGESTS_FILE,
  machineryDigestsSchema,
  runTapeSchema,
  TAPE_SUFFIX,
} from './tape.js';
import type {MachineryDigests, RunTape} from './tape.js';

/**
 * Every tape in `folder`, in name order. Tapes are stored gzipped
 * because they hold raw recorded git output, whose text the repository's
 * whole-tree prose guards would otherwise read as live references.
 */
export const loadTapes = (folder: string): RunTape[] =>
  readdirSync(folder)
    .filter((name) => name.endsWith(TAPE_SUFFIX))
    .toSorted((first, second) => first.localeCompare(second))
    .map((name) =>
      runTapeSchema.parse(
        JSON.parse(
          gunzipSync(readFileSync(path.join(folder, name))).toString('utf8')
        )
      )
    );

/** The label rows in `file`. */
export const loadLabels = (file: string): LabelRow[] =>
  labelFileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));

/**
 * The rows each scope rule is already known, and accepted, to drop: a row's id,
 * or its id with the reason a person accepted the drop.
 */
const baselineSchema = z.record(
  scopeRuleSchema,
  z.array(
    z.union([
      z.string(),
      z
        .strictObject({id: z.string(), reason: z.string().min(1)})
        .transform(({id}) => id),
    ])
  )
);

/** The ids of the accepted drops in `file`, by rule. */
export const loadBaseline = (file: string): Record<ScopeRule, string[]> =>
  baselineSchema.parse(JSON.parse(readFileSync(file, 'utf8')));

/**
 * Where a rule's drops differ from the accepted ones: rows it drops that are
 * not accepted, and accepted rows it no longer drops, which would hide a later
 * regression on the same row.
 */
export const baselineDifference = (
  dropped: readonly string[],
  accepted: readonly string[]
): {noLongerDropped: string[]; notAccepted: string[]} => ({
  noLongerDropped: accepted.filter((id) => !dropped.includes(id)),
  notAccepted: dropped.filter((id) => !accepted.includes(id)),
});

/** `file`'s digest in the `root` checkout, or null where it is absent. */
export const checkoutDigest = (root: string, file: string): null | string => {
  const filePath = path.join(root, file);

  return existsSync(filePath) ? contentDigest(readFileSync(filePath)) : null;
};

/**
 * The taped machinery files whose content in the `machinery` checkout differs
 * from the digest recorded beside the tapes: each one's taped answers may no
 * longer be what the checkout's scripts would say.
 */
export const machineryDrift = (
  recorded: MachineryDigests,
  machinery: string
): string[] =>
  Object.entries(recorded.files)
    .filter(([file, digest]) => checkoutDigest(machinery, file) !== digest)
    .map(([file]) => file);

/**
 * How many of the inline scripts the tier plan now runs (`asked`, as digests)
 * the tapes were not recorded under: each changed or new script's taped
 * answers may no longer be what it would say.
 */
export const inlineScriptDrift = (
  recorded: MachineryDigests,
  asked: readonly string[]
): number =>
  asked.filter((digest) => !recorded.scripts.includes(digest)).length;

/** The machinery digests recorded beside the tapes in `folder`. */
export const loadMachineryDigests = (folder: string): MachineryDigests =>
  machineryDigestsSchema.parse(
    JSON.parse(readFileSync(path.join(folder, MACHINERY_DIGESTS_FILE), 'utf8'))
  );
