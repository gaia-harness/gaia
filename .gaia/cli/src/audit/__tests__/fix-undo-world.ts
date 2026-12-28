/** The files, fixer answers and gate step of the undone-fix tests. */
import type {ProcessResult} from '../../util/run-process.js';
import type {Finding} from '../state.js';
import {ok} from './fake-effects.js';
import {writeResult} from './fix-round-repo.js';
import type {ScriptedCall} from './fix-world.js';
import {finding} from './fix-world.js';
import {git, write} from './gate-manifest-repo.js';

export type {ScriptedCall} from './fix-world.js';

export {
  git,
  REAL_CLI_TIMEOUT_MILLISECONDS,
  write,
} from './gate-manifest-repo.js';

export const KEPT = 'app/a.ts';

export const BROKEN = 'app/b.ts';

export const ORIGINAL = 'export {};\n';

export const FIXED = 'export const fixed = 1;\n';

export const BREAKS = 'export const breaks = 1;\n';

export const broken = (overrides: Partial<Finding> = {}): Finding =>
  finding({file: BROKEN, id: 'review#2', line: 1, ...overrides});

/** The gate's harness step, which fails while app/b.ts holds the breaking fix. */
export const failsWhileBroken = (root: string): ProcessResult =>
  git(root, 'diff', 'HEAD', '--', BROKEN).includes('breaks') ?
    {exitCode: 1, stderr: 'app/b.ts breaks a check\n', stdout: ''}
  : ok();

export const fixedEntry = (id: string, file: string) => ({
  changed_paths: [file],
  disposition: 'fixed',
  finding_class: `defect/${id}`,
});

export const undoneEntry = (id: string) => ({
  changed_paths: [],
  disposition: 'cannot_fix',
  finding_class: `defect/${id}`,
  reason: 'gate: it breaks a check',
});

export type Edit = {
  entries: readonly Record<string, unknown>[];
  files: Readonly<Record<string, string>>;
};

/** A fixer call that writes `files` and reports `entries`. */
export const edits =
  (root: string, {entries, files}: Edit): ScriptedCall =>
  (spec) => {
    for (const [file, text] of Object.entries(files)) write(root, file, text);

    writeResult(
      spec.prompt,
      Object.entries(files).flatMap(([file, text]) =>
        text === ORIGINAL ? [] : [file]
      ),
      {entries, ids: []}
    );

    return undefined;
  };

// A long file, so two findings in it get a hunk each.
export const longFile = (changed: Readonly<Record<number, string>>): string =>
  Array.from({length: 40}, (_line, index) => {
    const original = `export const line${index + 1} = 0;`;

    return `${changed[index + 1] ?? original}\n`;
  }).join('');
