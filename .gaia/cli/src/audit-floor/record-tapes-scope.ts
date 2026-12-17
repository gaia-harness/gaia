import {
  generatedAttributeArguments,
  parseGeneratedPaths,
  scopeDiffArguments,
  showsBinary,
} from '../audit/review-scope.js';
import type {NarrowPlan} from '../audit/tier.js';
import {execGaiaGitRaw} from '../util/git-env.js';
import type {LineRange} from './tape.js';

const NEW_SIDE_HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * The new-side lines of each path a delta plan's scoped review shows, from
 * the same diff the driver writes into the review's scope. A file the
 * driver lists as generated, by name only, is given no lines. Undefined when
 * a file it shows reads as binary: the driver then widens the review to the
 * whole branch.
 */
export const scopeRanges = (
  {attributesFile, root}: {attributesFile: string; root: string},
  plan: NarrowPlan,
  {base, head}: {base: string; head: string}
): Record<string, LineRange[]> | undefined => {
  const generated = parseGeneratedPaths(
    execGaiaGitRaw(generatedAttributeArguments(base, plan.paths), root)
  );
  const diffs = plan.paths.map((file) => ({
    diff: execGaiaGitRaw(
      scopeDiffArguments({
        attributesFile,
        from: plan.ancestor,
        paths: [file],
        to: head,
      }),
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
