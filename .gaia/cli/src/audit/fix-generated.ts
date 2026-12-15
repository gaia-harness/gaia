/**
 * The CLI bundles a fix's commit carries: in the maintainer repository
 * `.gitattributes` marks the bundles the pre-commit hook rebuilds from their
 * source `linguist-generated`.
 */
import path from 'node:path';
import type {FlowContext} from './state.js';
import {git} from './step-helpers.js';

/**
 * The `linguist-generated` paths among `paths`. A failed lookup lists none, so
 * a generated file must pass the ordinary budget, which fails toward a park.
 */
export const generatedPaths = (
  context: FlowContext,
  paths: readonly string[]
): string[] => {
  if (paths.length === 0) return [];

  const looked = git(
    context,
    'check-attr',
    '-z',
    'linguist-generated',
    '--',
    ...paths
  );

  if (looked.exitCode !== 0) return [];

  const fields = looked.stdout.split('\0');

  // A bare `linguist-generated` prints `set`; `linguist-generated=true`
  // prints `true`.
  return paths.filter((file) =>
    fields.some(
      (field, index) =>
        index % 3 === 0 &&
        field === file &&
        ['set', 'true'].includes(fields[index + 2] ?? '')
    )
  );
};

/** Whether a change to one of `sources` rebuilds `bundle`, from the `src/` folder beside it. */
export const isRebuiltBy = (
  bundle: string,
  sources: readonly string[]
): boolean =>
  sources.some((source) =>
    source.startsWith(`${path.posix.dirname(bundle)}/src/`)
  );
