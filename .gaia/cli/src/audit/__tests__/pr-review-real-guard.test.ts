import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {prReviewPath} from '../bounded-rounds.js';
import type {DetachedSpec, Effects} from '../effects.js';
import {realEffects} from '../effects.js';
import {flowSteps} from '../flow-steps.js';
import {writeReadOnlySettings} from '../isolation.js';
import type {ModelContext} from '../model.js';
import {callModel} from '../model.js';
import {runPrReview} from '../pr-review.js';
import {runReviewPair} from '../review-pair.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import {deferred} from './deferred.js';

// The real guard script and prompts: this suite closes the gap a fake guard
// leaves, where the driver's own call files land in the run folder between
// the snapshot and the compare.
const REPOSITORY = path.resolve(import.meta.dirname, '../../../../..');

let scratch = '';
let savedPath = '';

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'pr-review-real-guard-'));
  savedPath = process.env.PATH ?? '';
});

afterEach(() => {
  process.env.PATH = savedPath;
  rmSync(scratch, {force: true, recursive: true});
});

const git = (root: string, ...args: string[]): void => {
  execFileSync('git', ['-C', root, ...args], {stdio: 'ignore'});
};

/** A fixture repository, a fake `gh`, and the flow context around them. */
const setup = (
  onChild: (spec: DetachedSpec) => {
    exited?: Promise<undefined>;
    result?: string;
  }
): {context: FlowContext; runFolder: string} => {
  const root = path.join(scratch, 'repo');
  const runFolder = path.join(root, '.gaia/local/runs/feat-x');
  const auditFolder = path.join(runFolder, 'audit/t1');
  const bin = path.join(scratch, 'bin');

  mkdirSync(auditFolder, {recursive: true});
  mkdirSync(bin);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  writeFileSync(path.join(root, '.gitignore'), '.gaia/local/\n');
  writeFileSync(path.join(root, 'a.md'), 'a\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  writeFileSync(path.join(auditFolder, 'events.jsonl'), '');
  writeFileSync(path.join(scratch, 'brief.md'), 'the brief');
  // `pr view` answers the base branch; every other call, the statuses.
  writeFileSync(
    path.join(bin, 'gh'),
    '#!/usr/bin/env bash\n[ "${1:-}" = pr ] && { echo main; exit 0; }\nprintf \'[]\'\n'
  );
  chmodSync(path.join(bin, 'gh'), 0o755);
  process.env.PATH = `${bin}:${savedPath}`;

  const effects: Effects = {
    ...realEffects,
    run: (command, args, options) => {
      if (!args[0]?.endsWith('pr-review-bundle.sh')) {
        return realEffects.run(command, args, options);
      }

      mkdirSync(args[args.indexOf('--out') + 1] ?? '', {recursive: true});

      return {exitCode: 0, stderr: '', stdout: ''};
    },
    spawnDetached: (spec) => {
      const {exited, result = ''} = onChild(spec);

      writeFileSync(spec.stdoutFile, JSON.stringify({result, session_id: 's'}));
      writeFileSync(spec.stderrFile, '');

      return {
        exited: (exited ?? Promise.resolve(undefined)).then(() => ({
          code: 0,
          signal: null,
        })),
        pid: 0,
      };
    },
  };
  const model: ModelContext = {
    auditFolder,
    children: new Set(),
    effects,
    machineryRoot: REPOSITORY,
    readOnlySettingsFile: '',
    root,
    writeSettingsFile: '',
  };

  return {
    context: {
      auditFolder,
      base: 'HEAD',
      branch: 'feat/x',
      briefFile: path.join(scratch, 'brief.md'),
      call: async (spec) => callModel(model, {...spec, deadlineSeconds: 60}),
      effects,
      hasRequirements: true,
      isMaintainerRepo: false,
      isUnattendedAutonomy: false,
      machineryRoot: REPOSITORY,
      mainRoot: root,
      pr: 7,
      preAuditHead: 'HEAD',
      root,
      runFolder,
      state: emptyAuditState(),
      temporaryRoot: scratch,
    },
    runFolder,
  };
};

const outputPath = (spec: DetachedSpec): string =>
  /Output: (\S+)/.exec(spec.args[1] ?? '')?.[1] ?? '';

test('the real guard passes the driver its own call files and event row', async () => {
  const {context} = setup((spec) => {
    writeFileSync(outputPath(spec), '[]');

    return {};
  });

  await expect(runPrReview(context)).resolves.toEqual([]);
});

test('the real guard passes a first review that ends beside it with a security finding', async () => {
  const prReviewEnd = deferred();
  const {context} = setup((spec) => {
    const output = outputPath(spec);

    if (output === '') {
      // The PR review ends well after this review has settled.
      setTimeout(() => {
        prReviewEnd.resolve(undefined);
      }, 50);

      return {
        result: JSON.stringify([
          {
            file: 'a.md',
            line: 1,
            security: true,
            severity: 'Major',
            summary: 'a hole',
          },
        ]),
      };
    }

    writeFileSync(output, '[]');

    return {exited: prReviewEnd.promise};
  });

  await expect(
    runReviewPair(context, {label: 'Review', step: 'review'}, 'HEAD...HEAD')
  ).resolves.toMatchObject({
    prReview: [],
    review: [{isSecurity: true, summary: 'a hole'}],
  });
});

test('an untracked file present at the start does not stop the two reviews', async () => {
  const {context} = setup((spec) => {
    const output = outputPath(spec);

    if (output === '') return {result: '[]'};

    writeFileSync(output, '[]');

    return {};
  });

  writeFileSync(path.join(context.root, 'notes.txt'), 'scratch\n');

  await expect(
    runReviewPair(context, {label: 'Review', step: 'review'}, 'HEAD...HEAD')
  ).resolves.toMatchObject({prReview: [], review: []});
});

test('an untracked file does not stop the PR review a rerun after an accepted park starts with', async () => {
  const {context} = setup((spec) => {
    writeFileSync(outputPath(spec), '[]');

    return {};
  });

  writeFileSync(path.join(context.root, 'notes.txt'), 'scratch\n');
  await prReviewPath({context, heldOut: [], steps: flowSteps});

  expect(context.state.hasPrReviewRun).toBe(true);
});

/** Runs the guard hook the audit's own read-only settings register, on `command`. */
const runRegisteredGuard = (
  {auditFolder, root}: FlowContext,
  command: string
): string => {
  const settingsFile = writeReadOnlySettings(realEffects, {
    auditFolder,
    machineryRoot: REPOSITORY,
    mainRoot: root,
    root,
  });
  const {hooks} = JSON.parse(readFileSync(settingsFile, 'utf8')) as {
    hooks: {PreToolUse: {hooks: {command: string}[]}[]};
  };
  const registered = hooks.PreToolUse.flatMap((entry) => entry.hooks).find(
    (hook) => hook.command.includes('audit-code-review-guard.sh')
  );

  return execFileSync('bash', ['-c', registered?.command ?? 'exit 1'], {
    encoding: 'utf8',
    input: JSON.stringify({tool_input: {command}, tool_name: 'Bash'}),
  });
};

const REFUSED = 'git log $HOME';

/** Both reviews at once; `onReview` runs between the PR review's snapshot and its compare. */
const pairWith = async (onReview: (context: FlowContext) => void) => {
  const snapshotted = deferred();
  const reviewed = deferred();
  const {context} = setup((spec) => {
    const output = outputPath(spec);

    if (output === '') {
      const act = async (): Promise<undefined> => {
        await snapshotted.promise;
        onReview(context);
        reviewed.resolve(undefined);

        return undefined;
      };

      return {exited: act(), result: '[]'};
    }

    writeFileSync(output, '[]');
    snapshotted.resolve(undefined);

    return {exited: reviewed.promise};
  });

  // The audit writes the settings before either review starts.
  runRegisteredGuard(context, 'git status');

  return runReviewPair(
    context,
    {label: 'Review', step: 'review'},
    'HEAD...HEAD'
  );
};

describe('while the first review runs beside the PR review', () => {
  test('a git command the real hook refuses it is no change', async () => {
    let answer = '';

    await expect(
      pairWith((context) => {
        answer = runRegisteredGuard(context, REFUSED);
      })
    ).resolves.toMatchObject({prReview: [], review: []});
    expect(answer).toContain('"permissionDecision": "deny"');
  });

  test.each([
    ['another file among the calls', 'calls/other.txt'],
    ['the brief', 'brief.md'],
  ])('a write to %s still stops the run', async (_name, file) => {
    await expect(
      pairWith(({auditFolder}) => {
        writeFileSync(path.join(auditFolder, file), 'x');
      })
    ).rejects.toThrow('the PR reviewer changed the tree');
  });
});

test('a refused command is a change while no call runs beside the PR review', async () => {
  const {context} = setup((spec) => {
    writeFileSync(outputPath(spec), '[]');
    runRegisteredGuard(context, REFUSED);

    return {};
  });

  runRegisteredGuard(context, 'git status');

  await expect(runPrReview(context)).rejects.toThrow(
    'the PR reviewer changed the tree'
  );
});

test('the real guard still stops on a reviewer write to any other run-folder file', async () => {
  const {context, runFolder} = setup((spec) => {
    writeFileSync(outputPath(spec), '[]');
    writeFileSync(path.join(runFolder, 'audit/t1/brief.md'), 'rewritten');

    return {};
  });

  await expect(runPrReview(context)).rejects.toThrow(
    'the PR reviewer changed the tree'
  );
  expect(
    readFileSync(path.join(context.auditFolder, 'events.jsonl'), 'utf8')
  ).toMatch(/changed audit state: .*audit\/t1\/brief\.md/);
});

test('a guard that fails writing only to stderr keeps that text in the local record, not the reason', async () => {
  const {context} = setup(() => ({}));
  const {run} = context.effects;

  context.effects = {
    ...context.effects,
    run: (command, args, options) =>
      args[0]?.endsWith('pr-review-guard.sh') ?
        {exitCode: 126, stderr: 'jq: Permission denied\n', stdout: ''}
      : run(command, args, options),
  };

  await expect(runPrReview(context)).rejects.toMatchObject({
    message: expect.stringContaining('could not be snapshotted') as string,
  });
  expect(
    readFileSync(path.join(context.auditFolder, 'events.jsonl'), 'utf8')
  ).toContain('jq: Permission denied');
});
