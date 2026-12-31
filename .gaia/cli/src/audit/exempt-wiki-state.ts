/**
 * The proof `gaia audit exempt` has for the wiki's state file, which every
 * completed wiki sync or consolidate changes beside its pages.
 */
import {COMMIT_ID} from './arguments.js';
import {isRecord, parseJson} from './step-helpers.js';

const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

const isDate = (value: string): boolean =>
  DATE.test(value) && !Number.isNaN(Date.parse(value));

const isBump = (key: string, before: unknown, after: unknown): boolean => {
  const kind = /^last_(?:consolidated|evaluated)_(at|sha)$/.exec(key)?.[1];

  if (kind === undefined) return false;

  return [before, after].every(
    (value) =>
      typeof value === 'string' &&
      (kind === 'at' ? isDate(value) : COMMIT_ID.test(value))
  );
};

/**
 * Whether the state file differs only in the last evaluated and consolidated
 * commits and dates, each still a commit id or a date.
 */
export const isWikiStateBump = (
  before: string | undefined,
  after: string | undefined
): boolean => {
  const [old, current] = [before, after].map((text) => parseJson(text ?? ''));

  if (!isRecord(old) || !isRecord(current)) return false;

  const keys = Object.keys(old);

  return (
    keys.length === Object.keys(current).length &&
    keys.every(
      (key) =>
        Object.hasOwn(current, key) &&
        (JSON.stringify(old[key]) === JSON.stringify(current[key]) ||
          isBump(key, old[key], current[key]))
    )
  );
};
