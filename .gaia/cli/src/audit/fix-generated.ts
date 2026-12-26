/**
 * The CLI bundles a fix's commit carries: in the maintainer repository
 * `.gitattributes` marks the bundles the pre-commit hook rebuilds from their
 * source `linguist-generated`.
 */
import path from 'node:path';
import {FixAbandoned} from './fix-abandoned.js';
import {parseGeneratedPaths} from './review-scope.js';
import type {FlowContext} from './state.js';
import {git} from './step-helpers.js';

/**
 * The `linguist-generated` paths among `paths`; undefined when git cannot read
 * their attributes.
 */
export const generatedPaths = (
  context: FlowContext,
  paths: readonly string[]
): string[] | undefined => {
  if (paths.length === 0) return [];

  const looked = git(
    context,
    'check-attr',
    '-z',
    'linguist-generated',
    '--',
    ...paths
  );

  if (looked.exitCode !== 0) return undefined;

  const generated = parseGeneratedPaths(looked.stdout);

  return paths.filter((file) => generated.has(file));
};

/** Whether `file` is `linguist-generated`; abandons the fix when git cannot say. */
export const isGeneratedPath = (
  context: FlowContext,
  file: string
): boolean => {
  const found = generatedPaths(context, [file]);

  if (found === undefined) {
    const reason = 'git could not read which changed files are generated';

    throw new FixAbandoned(`fix budget: ${reason}`, reason);
  }

  return found.length > 0;
};

// The inputs the pre-commit hook (`.gaia/scripts/cli-autobundle.sh`) rebuilds
// the bundles for, so a delta that leaves them alone commits the bundles HEAD
// holds.
const CLI_BUNDLE_INPUT_PATTERN =
  /^(?:\.gaia\/cli\/(?:src\/|package\.json$|tsconfig[^/]*\.json$)|pnpm-lock\.yaml$)/;

export const CLI_FOLDER = '.gaia/cli';

/** Whether a change to `file` makes the CLI bundles rebuild. */
export const isCliBundleInput = (file: string): boolean =>
  CLI_BUNDLE_INPUT_PATTERN.test(file);

/**
 * Whether a change to one of `sources` rebuilds `bundle`: from the `src/`
 * folder beside it, or, for a CLI bundle, from any of the CLI's build inputs.
 */
export const isRebuiltBy = (
  bundle: string,
  sources: readonly string[]
): boolean => {
  const folder = path.posix.dirname(bundle);

  return sources.some(
    (source) =>
      source.startsWith(`${folder}/src/`) ||
      (folder === CLI_FOLDER && isCliBundleInput(source))
  );
};
