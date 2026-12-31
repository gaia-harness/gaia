/** What each narrowed review of a recorded run was shown. */
import {realEffects} from '../audit/effects.js';
import {ownMergeDiffSince} from '../audit/follow-up.js';
import {
  generatedAttributeArguments,
  parseGeneratedPaths,
  scopeDiffArguments,
  showsBinary,
} from '../audit/review-scope.js';
import type {FlowContext} from '../audit/state.js';
import {branchChangesSince} from '../audit/tier-paths.js';
import type {NarrowPlan} from '../audit/tier.js';
import {execGaiaGit, execGaiaGitRaw} from '../util/git-env.js';
import type {MeasuredRun} from './run-table.js';
import type {LineRange, ReviewScopeTape, Tape} from './tape.js';

const NEW_SIDE_HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

// git's exit status for an option it does not know.
const UNKNOWN_OPTION_EXIT = 129;

/**
 * Runs a git call that reads attributes from a named revision, which a git
 * older than 2.41 rejects as an unknown option.
 */
const attributeSourceGit = (args: string[], root: string): string => {
  try {
    return execGaiaGitRaw(args, root);
  } catch (error) {
    if ((error as {status?: unknown}).status === UNKNOWN_OPTION_EXIT) {
      throw new Error(
        'this git rejects the attribute-source options a recording needs; upgrade to git 2.41 or newer',
        {cause: error}
      );
    }

    throw error;
  }
};

/**
 * The new-side lines of each of `paths` a scoped review shows between `from`
 * and `to`, from a diff with the driver's own arguments. A file the driver lists
 * as generated, by name only, is given no lines. Undefined when a file it shows
 * reads as binary: the driver then widens the review to the whole branch.
 */
const scopeRanges = (
  {attributesFile, root}: {attributesFile: string; root: string},
  {
    base,
    from,
    paths,
    to,
  }: {base: string; from: string; paths: readonly string[]; to: string}
): Record<string, LineRange[]> | undefined => {
  const generated = parseGeneratedPaths(
    attributeSourceGit(generatedAttributeArguments(base, paths), root)
  );
  const diffs = paths.map((file) => ({
    diff: attributeSourceGit(
      scopeDiffArguments({attributesFile, from, paths: [file], to}),
      root
    ),
    file,
  }));

  if (diffs.some(({diff, file}) => !generated.has(file) && showsBinary(diff))) {
    return undefined;
  }

  return Object.fromEntries(
    diffs.map(({diff, file}) => [
      file,
      generated.has(file) ?
        []
      : diff.split('\n').flatMap((line): LineRange[] => {
          const match = NEW_SIDE_HUNK.exec(line);

          if (match === null) return [];

          const first = Number(match[1]);
          const count = match[2] === undefined ? 1 : Number(match[2]);

          return [[first, first + Math.max(count, 1) - 1]];
        }),
    ])
  );
};

const scopeTape = (
  from: string,
  ranges: Record<string, LineRange[]> | undefined
): ReviewScopeTape =>
  ranges === undefined ? {from, isWidened: true, ranges: {}} : {from, ranges};

type Span = {from: string; paths: string[]};

/**
 * The diffs up to `head` that hold the lines a narrowed pull request review
 * shows, as `narrowToDelta` (pr-review-bundle.ts) picks them, read with `head`
 * checked out. No diff when the driver finds no path to narrow to, or cannot
 * list them: it then reviews the whole pull request.
 */
const prReviewSpans = (
  {base, root}: {base: string; root: string},
  {from, head}: {from: string; head: string}
): Span[] => {
  execGaiaGit(['checkout', '-q', '--detach', '-f', head], root);

  const context = {base, effects: realEffects, root} as unknown as FlowContext;
  const paths = branchChangesSince(context, from);
  const also =
    paths === undefined ? undefined : (
      ownMergeDiffSince(context, from, {isChangelogKept: true, shown: paths})
    );

  if (paths === undefined || also === undefined) return [];

  const {conflicted, from: ownMerge, paths: alsoPaths} = also;

  return [
    // The driver diffs a conflicted file only from git's own merge.
    {
      from,
      paths: paths.filter(
        (file) => !alsoPaths.includes(file) || !conflicted.includes(file)
      ),
    },
    {from: ownMerge, paths: alsoPaths},
  ].filter((span) => span.paths.length > 0);
};

/**
 * The scope of each review `run` narrowed under `plan`: its first review, the
 * specialist review of a run that escalated, and its pull request review,
 * which the driver keeps whole once the run holds a security finding. Leaves
 * `root` checked out at the last head it read.
 */
export const reviewScopes = (
  roots: {attributesFile: string; root: string},
  plan: NarrowPlan,
  {hasSecurity, run}: {hasSecurity: boolean; run: MeasuredRun}
): NonNullable<Tape['scopes']> => {
  const {ancestor, paths, prReviewedHead} = plan;
  const {base, escalatedHead, head, prReviewHead} = run;
  const reviewedTo = (to: string): ReviewScopeTape =>
    scopeTape(ancestor, scopeRanges(roots, {base, from: ancestor, paths, to}));

  const prReview = (from: string, to: string): ReviewScopeTape => {
    const spans =
      hasSecurity ?
        []
      : prReviewSpans({base, root: roots.root}, {from, head: to});
    const ranges: Record<string, LineRange[]> = {};

    for (const span of spans) {
      const shown = scopeRanges(roots, {...span, base, to});

      if (shown === undefined) return scopeTape(from, undefined);

      for (const [file, lines] of Object.entries(shown)) {
        ranges[file] = [...(ranges[file] ?? []), ...lines];
      }
    }

    return scopeTape(from, spans.length === 0 ? undefined : ranges);
  };

  return {
    ...(escalatedHead === undefined ?
      {}
    : {escalated: reviewedTo(escalatedHead)}),
    ...(prReviewHead === undefined || prReviewedHead === undefined ?
      {}
    : {prReview: prReview(prReviewedHead, prReviewHead)}),
    review: reviewedTo(head),
  };
};
