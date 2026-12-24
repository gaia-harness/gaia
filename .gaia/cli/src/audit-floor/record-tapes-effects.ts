/**
 * The effects a tape is recorded with: the real ones, with the checkout made
 * ready for the CLI bundle check.
 */
import {z} from 'zod';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../audit/effects.js';
import type {Effects} from '../audit/effects.js';
import {CLI_BUNDLE_CHECK} from '../audit/machinery.js';

const INSTALL_TIMEOUT_SECONDS = 300;

const manifestSchema = z.looseObject({
  scripts: z.looseObject({bundle: z.string()}),
});

/**
 * Makes the bundle command of the head checked out in `root` answer to
 * GAIA_BUNDLE_DIRECTORY when it predates it: the check reads the build from
 * there, so it would fail every such head, a fresh bundle included. The head's
 * own command still builds, in place, and the committed bundles are put back
 * for the check to compare with. Returns the undo.
 */
const adaptBundleCommand = (root: string): (() => void) => {
  const manifestFile = path.join(root, '.gaia/cli/package.json');

  // A head with no CLI has nothing to adapt: its check fails by itself.
  if (!existsSync(manifestFile)) return () => {};

  const text = readFileSync(manifestFile, 'utf8');

  if (text.includes('GAIA_BUNDLE_DIRECTORY')) return () => {};

  const manifest = manifestSchema.parse(JSON.parse(text));

  manifest.scripts.bundle +=
    ' && if [ -n "$GAIA_BUNDLE_DIRECTORY" ]; then mv gaia gaia-maintainer "$GAIA_BUNDLE_DIRECTORY" && git checkout -q -- gaia gaia-maintainer; fi';
  writeFileSync(manifestFile, `${JSON.stringify(manifest, undefined, 2)}\n`);

  return () => {
    writeFileSync(manifestFile, text);
  };
};

/**
 * The real effects, with the CLI's packages installed in `root` before a
 * bundle check runs there: a clone has none, so every check would fail and be
 * taped as a stale bundle.
 */
export const effectsWithPackages = (root: string): Effects => ({
  ...realEffects,
  run: (command, args, options) => {
    if (!args.some((argument) => argument.endsWith(`/${CLI_BUNDLE_CHECK}`))) {
      return realEffects.run(command, args, options);
    }

    const restoreBundleCommand = adaptBundleCommand(root);

    try {
      const installed = realEffects.run(
        'pnpm',
        [
          '-C',
          root,
          '--filter',
          './.gaia/cli',
          'install',
          '--frozen-lockfile',
          '--ignore-scripts',
        ],
        {timeoutSeconds: INSTALL_TIMEOUT_SECONDS}
      );

      if (installed.exitCode !== 0) {
        throw new Error(
          `cannot install the packages the CLI bundle check needs: ${installed.stderr || installed.stdout}`
        );
      }

      return realEffects.run(command, args, options);
    } finally {
      restoreBundleCommand();
    }
  },
});
