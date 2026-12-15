/** Reads a folder of run tapes and a label file, validated. */
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {labelFileSchema} from './replay.js';
import type {LabelRow} from './replay.js';
import {
  contentDigest,
  MACHINERY_DIGESTS_FILE,
  machineryDigestsSchema,
  runTapeSchema,
} from './tape.js';
import type {MachineryDigests, RunTape} from './tape.js';

/**
 * Every `*.json.gz` tape in `folder`, in name order. Tapes are stored gzipped
 * because they hold raw recorded git output, whose text the repository's
 * whole-tree prose guards would otherwise read as live references.
 */
export const loadTapes = (folder: string): RunTape[] =>
  readdirSync(folder)
    .filter((name) => name.endsWith('.json.gz'))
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
