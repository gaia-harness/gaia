/**
 * A restarted fixer never saw the result an earlier successful call wrote, so
 * that result is folded into the result file after each fixer call that
 * follows the restart, whether or not the call wrote one.
 */
import type {FixSession} from './fix-session.js';
import {
  git,
  isRecord,
  parseJson,
  trackedChanges,
  untrackedPaths,
} from './step-helpers.js';

const items = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

const itself = (item: unknown): unknown => item;

// The class alone, as `applyDispositions` matches: any looser key would keep
// an earlier entry that then overrides the later call's own.
const findingKey = (entry: unknown): unknown =>
  isRecord(entry) ? entry.finding_class : '';

/** `later`, then each of `earlier` whose key `later` lacks. */
const union = (
  later: unknown,
  earlier: readonly unknown[],
  key: (item: unknown) => unknown
): unknown[] => {
  const seen = new Set(items(later).map((item) => key(item)));

  return [...items(later), ...earlier.filter((item) => !seen.has(key(item)))];
};

export const readResultRecord = (
  session: FixSession
): Record<string, unknown> | undefined => {
  const raw = parseJson(
    session.context.effects.readFile(session.resultFile) ?? ''
  );

  return isRecord(raw) ? raw : undefined;
};

/** Writes the result file as its own content plus what only `earlier` holds. */
export const carryResult = (
  session: FixSession,
  earlier: Record<string, unknown>
): void => {
  const later = readResultRecord(session) ?? {};
  // A path the later call undid matches nothing, and `git add` refuses a list
  // holding one.
  const changed = new Set([
    ...trackedChanges(session.context),
    ...untrackedPaths(session.context),
  ]);
  const stillChanged = (paths: unknown): unknown[] =>
    items(paths).filter(
      (file) => typeof file === 'string' && changed.has(file)
    );
  // Only a path HEAD holds and the tree no longer changes is still reverted;
  // any other would make the verifier or `git add` refuse the result again.
  const stillReverted = items(earlier.reverted_paths).filter(
    (file) =>
      typeof file === 'string' &&
      !changed.has(file) &&
      git(session.context, 'cat-file', '-e', `HEAD:${file}`).exitCode === 0
  );
  const earlierEntries = items(earlier.results).map((entry) =>
    isRecord(entry) ?
      {...entry, changed_paths: stillChanged(entry.changed_paths)}
    : entry
  );

  session.context.effects.writeFile(
    session.resultFile,
    `${JSON.stringify({
      ...earlier,
      ...later,
      changed_paths: union(
        later.changed_paths,
        stillChanged(earlier.changed_paths),
        itself
      ),
      results: union(later.results, earlierEntries, findingKey),
      reverted_paths: union(later.reverted_paths, stillReverted, itself),
      security_behaviors: union(
        later.security_behaviors,
        items(earlier.security_behaviors),
        (item) => (isRecord(item) ? item.behavior : item)
      ),
    })}\n`
  );
};
