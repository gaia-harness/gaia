import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  createWorkspace,
  removeWorkspace,
  restoreUnexpectedChanges,
} from './copies.js';
import type {WritePlan} from './plan.js';
import {writeSetOf} from './plan.js';
import type {PreCodemodFacts, Repairs, Ts} from './repairs/index.js';
import {
  exactFilesGlob,
  findMswMigrateBin,
  runCsfFactoriesCodemod,
  runMswMigrate,
} from './tools.js';
import type {CommandRunner} from './types.js';

export type ConversionContext = {
  packageDir: string;
  plan: WritePlan;
  repairs: Repairs;
  runCommand: CommandRunner;
  storybookVersion: string;
  ts: Ts;
};

export type ConversionOutcome =
  | {
      /** Write-set files (package-relative) whose bytes now differ from before. */
      changed: string[];
      kind: 'done';
      notes: string[];
      /** By story file: the factory-built exports it could not inline. */
      refusedExports: ReadonlyMap<string, readonly string[]>;
      repairFailures: string[];
      /** Package-relative files outside the write set that were restored. */
      unexpected: string[];
    }
  | {kind: 'codemod-failed'; reason: string};

const readOriginal = (packageDir: string, relative: string): string =>
  readFileSync(path.join(packageDir, relative), 'utf8');

type StoryRepair = {output: string; relative: string};

const repairStories = (
  context: ConversionContext,
  workDir: string,
  facts: ReadonlyMap<string, PreCodemodFacts>
): {
  failures: string[];
  notes: string[];
  refusedExports: Map<string, readonly string[]>;
  repaired: StoryRepair[];
} => {
  const refusedExports = new Map<string, readonly string[]>();
  const repaired: StoryRepair[] = [];
  const failures: string[] = [];
  const notes: string[] = [];

  context.plan.stories.forEach((relative) => {
    const absolute = path.join(context.packageDir, relative);
    const fileFacts = facts.get(relative);

    try {
      if (fileFacts === undefined) throw new Error('no pre-codemod facts');
      const result = context.repairs.repairStoryFile(
        context.ts,
        readFileSync(path.join(workDir, relative), 'utf8'),
        readOriginal(context.packageDir, relative),
        fileFacts,
        absolute
      );

      repaired.push({output: result.source, relative});

      if (result.refusedExports) {
        refusedExports.set(relative, result.refusedExports);
      }
      result.notes.forEach((note) => notes.push(`${relative}: ${note}`));
    } catch (error: unknown) {
      failures.push(relative);
      notes.push(
        `${relative}: could not be converted (${error instanceof Error ? error.message : String(error)}); it was left unchanged.`
      );
    }
  });

  return {failures, notes, refusedExports, repaired};
};

/**
 * Runs the third-party tools against copies and brings back only the write
 * set. The adopter tree is touched at write-set paths only; anything else a
 * tool changed is restored from the pre-run copy.
 */
export const convert = (context: ConversionContext): ConversionOutcome => {
  const {packageDir, plan, repairs, runCommand, storybookVersion, ts} = context;
  const workspace = createWorkspace(packageDir);

  try {
    const facts = new Map<string, PreCodemodFacts>();

    plan.stories.forEach((relative) => {
      facts.set(
        relative,
        repairs.capturePreCodemodFacts(
          ts,
          readOriginal(packageDir, relative),
          path.join(packageDir, relative)
        )
      );
    });

    const notes: string[] = [];

    // A re-run with no story left to convert has only config edits pending:
    // skip the third-party tools, which would receive an empty glob.
    if (plan.stories.length > 0) {
      const glob = exactFilesGlob(plan.stories);
      const codemod = runCsfFactoriesCodemod(runCommand, {
        glob,
        storybookVersion,
        workDir: workspace.workDir,
      });

      if (!codemod.ok) return {kind: 'codemod-failed', reason: codemod.reason};

      const mswBin = findMswMigrateBin(workspace.workDir);

      if (mswBin !== undefined) {
        notes.push(
          ...runMswMigrate(runCommand, {
            binPath: mswBin,
            glob,
            workDir: workspace.workDir,
          })
        );
      }
    }

    const stories = repairStories(context, workspace.workDir, facts);

    stories.repaired.forEach((entry) => {
      writeFileSync(path.join(packageDir, entry.relative), entry.output);
    });
    plan.configEdits.forEach((edit) => {
      writeFileSync(path.join(packageDir, edit.relative), edit.text);
    });

    const writeSet = writeSetOf(plan);
    const written = [
      ...stories.repaired.map((entry) => entry.relative),
      ...plan.configEdits.map((edit) => edit.relative),
    ];

    // Formatting only ever sees files this run wrote; its exit code is not a
    // verdict (unfixable lint is the verification step's finding).
    // With no file operands ESLint would fix the whole package, so an empty
    // list skips the call.
    if (written.length > 0) {
      runCommand(
        'pnpm',
        ['-C', packageDir, 'exec', 'eslint', '--fix', ...written],
        {cwd: packageDir}
      );
    }

    const unexpected = restoreUnexpectedChanges(
      packageDir,
      workspace,
      new Set(writeSet)
    );
    const changed = writeSet.filter(
      (relative) =>
        !readFileSync(path.join(packageDir, relative)).equals(
          readFileSync(path.join(workspace.beforeDir, relative))
        )
    );

    return {
      changed,
      kind: 'done',
      notes: [...notes, ...stories.notes],
      refusedExports: stories.refusedExports,
      repairFailures: stories.failures,
      unexpected,
    };
  } finally {
    removeWorkspace(workspace);
  }
};
