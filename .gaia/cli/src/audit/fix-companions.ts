/**
 * The release companions a fix may change past its findings' own files: the
 * CHANGELOG.md entry it made false, and the release manifest's ship answer for
 * a file it adds or the dropped entry of a shipped file it deletes.
 */
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {FixAbandoned} from './fix-abandoned.js';
import {readHead} from './fix-head.js';
import {listTrackedChanges} from './fix-session.js';
import type {FlowContext} from './state.js';
import {git, isRecord, showAt} from './step-helpers.js';
import {listUntrackedPaths} from './tree-check.js';

const CHANGELOG = 'CHANGELOG.md';

/**
 * The release manifest lists shipped paths, so it names many files without
 * calling any: only the companion rule or a finding opens it.
 */
export const MANIFEST = '.gaia/manifest.json';

const parseManifest = (
  text: string
):
  | undefined
  | {files: Record<string, unknown>; rest: Record<string, unknown>} => {
  try {
    const parsed: unknown = JSON.parse(text);

    if (!isRecord(parsed) || !isRecord(parsed.files)) return undefined;

    const {files, ...rest} = parsed;

    // The release command restamps `generated` on every write.
    return {
      files,
      rest: Object.fromEntries(
        Object.entries(rest).filter(([key]) => key !== 'generated')
      ),
    };
  } catch {
    return undefined;
  }
};

const readTree = (context: FlowContext, file: string): string | undefined =>
  context.effects.readFile(path.join(context.root, file)) ?? undefined;

/** Whether the fix creates `file` or deletes it from HEAD. */
export const isAddedOrDeleted = (context: FlowContext, file: string): boolean =>
  (readHead(context, file) === undefined) !==
  (readTree(context, file) === undefined);

// A region lists every shipped file that carries it, so a file the fix adds
// or deletes moves in or out of its `paths` when the manifest is regenerated.
// Those paths are left out of the comparison; any other region change stays in.
const withoutMovedRegionPaths = (
  rest: Record<string, unknown>,
  isMoved: (file: string) => boolean
): Record<string, unknown> =>
  Array.isArray(rest.regions) ?
    {
      ...rest,
      regions: rest.regions.map((region: unknown) =>
        isRecord(region) && Array.isArray(region.paths) ?
          {
            ...region,
            paths: region.paths.filter(
              (file: unknown) => typeof file !== 'string' || !isMoved(file)
            ),
          }
        : region
      ),
    }
  : rest;

// Whether the manifest only gained answers for files the fix creates and lost
// the entries of shipped files it deletes, every other entry unchanged.
const isFileSetAnswer = (context: FlowContext): boolean => {
  const before = parseManifest(readHead(context, MANIFEST) ?? '');
  const after = parseManifest(readTree(context, MANIFEST) ?? '');

  if (before === undefined || after === undefined) return false;

  // Each file is read once, however many of the checks below ask about it.
  const presence = new Map<string, {inHead: boolean; inTree: boolean}>();

  const presenceOf = (file: string): {inHead: boolean; inTree: boolean} => {
    const known = presence.get(file);

    if (known) return known;

    const found = {
      inHead: readHead(context, file) !== undefined,
      inTree: readTree(context, file) !== undefined,
    };

    presence.set(file, found);

    return found;
  };
  const isAdded = (file: string): boolean =>
    !presenceOf(file).inHead && presenceOf(file).inTree;
  const isDeleted = (file: string): boolean =>
    presenceOf(file).inHead && !presenceOf(file).inTree;
  const isMoved = (file: string): boolean =>
    presenceOf(file).inHead !== presenceOf(file).inTree;

  return (
    isDeepStrictEqual(
      withoutMovedRegionPaths(before.rest, isMoved),
      withoutMovedRegionPaths(after.rest, isMoved)
    ) &&
    Object.entries(before.files).every(([file, answer]) =>
      file in after.files ?
        isDeepStrictEqual(after.files[file], answer)
      : isDeleted(file)
    ) &&
    Object.keys(after.files)
      .filter((file) => !(file in before.files))
      .every(isAdded)
  );
};

/** Whether `file` is a companion this fix may change without a budget. */
export const isCompanion = (context: FlowContext, file: string): boolean =>
  file === CHANGELOG ||
  (file === MANIFEST && context.isMaintainerRepo && isFileSetAnswer(context));

// The 1-based line span of `## [Unreleased]` in `text`, heading included.
const unreleasedSpan = (
  text: string
): undefined | {first: number; last: number} => {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.startsWith('## [Unreleased]'));

  if (start === -1) return undefined;

  const next = lines.findIndex(
    (line, index) => index > start && line.startsWith('## [')
  );

  return {first: start + 1, last: next === -1 ? lines.length : next};
};

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/;

// A bullet (`-`, `*` or `+`) or a heading opens an entry; any other line
// continues one, so a rewording may wrap. A new entry written as a numbered
// item or a bare paragraph is not caught.
const ENTRY_OPENER = /^\s*(?:[-*+]|#+)\s/;

// Whether any hunk leaves more entries than it found. Counted per hunk, so an
// entry removed elsewhere does not pay for a new one.
const addsEntry = (diff: string): boolean =>
  diff
    .split(/^@@ /m)
    .slice(1)
    .some((hunk) => {
      const lines = hunk.split('\n').slice(1);
      const openers = (sign: string): number =>
        lines.filter(
          (line) => line.startsWith(sign) && ENTRY_OPENER.test(line.slice(1))
        ).length;

      return openers('+') > openers('-');
    });

/**
 * Abandons the fix when it changed CHANGELOG.md outside `## [Unreleased]`,
 * added an entry to it, or created the file: the fixer may correct the entry its own
 * change made false, never a released section, and never write a new entry.
 */
export const changelogScopeCheck = (
  context: FlowContext
): FixAbandoned | undefined => {
  const untracked = listUntrackedPaths(context);
  const tracked = listTrackedChanges(context);

  // Without both listings, an unchecked CHANGELOG.md edit would commit.
  if (untracked === undefined || tracked === undefined) {
    return new FixAbandoned(
      'changelog: git could not list what the fix changed',
      'git could not list what the fix changed, so any CHANGELOG.md edit it made could not be checked'
    );
  }

  if (untracked.includes(CHANGELOG)) {
    return new FixAbandoned(
      'changelog: the fix created CHANGELOG.md',
      'a fix created CHANGELOG.md, which has no Unreleased section to edit'
    );
  }

  if (!tracked.includes(CHANGELOG)) return undefined;

  const span = unreleasedSpan(showAt(context, 'HEAD', CHANGELOG) ?? '');
  // A user's `color.ui` or `diff.external` would hide every hunk header.
  const diff = git(
    context,
    'diff',
    '-U0',
    '--no-color',
    '--no-ext-diff',
    'HEAD',
    '--',
    CHANGELOG
  );

  // A failed diff lists no hunk, which would read as nothing outside.
  if (diff.exitCode !== 0) {
    return new FixAbandoned(
      `changelog: the diff failed: ${diff.stderr.trim().slice(-300)}`,
      'the fix to CHANGELOG.md could not be checked'
    );
  }

  const hunks = diff.stdout.split('\n').flatMap((line) => {
    const hunk = HUNK.exec(line);

    return hunk === null ?
        []
      : [
          {
            removed: hunk[2] === undefined ? 1 : Number(hunk[2]),
            start: Number(hunk[1]),
          },
        ];
  });

  // Output with no header to read is unchecked, not clean.
  if (hunks.length === 0 && diff.stdout.trim() !== '') {
    return new FixAbandoned(
      'changelog: the diff held no hunk header',
      'the fix to CHANGELOG.md could not be checked'
    );
  }

  if (addsEntry(diff.stdout)) {
    return new FixAbandoned(
      'changelog: an added entry',
      'a fix added an entry to CHANGELOG.md'
    );
  }

  // A change must leave the heading itself alone. A pure insertion goes in
  // after `start`, so it may follow the heading.
  const isInside = hunks.every(
    ({removed, start}) =>
      span !== undefined &&
      (removed === 0 ?
        start >= span.first && start <= span.last
      : start > span.first && start + removed - 1 <= span.last)
  );

  return isInside ? undefined : (
      new FixAbandoned(
        'changelog: an edit outside ## [Unreleased]',
        'a fix edited CHANGELOG.md outside its Unreleased section'
      )
    );
};
