/** A real repository and the real tool over it, with every model call answered here. */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {realEffects} from '../audit/effects.js';
import type {DetachedSpec, Effects} from '../audit/effects.js';
import {execGaiaGit} from '../util/git-env.js';
import {newMainCheckout} from '../util/main-checkout-fixture.js';
import type {Chunk, Claim, FoundWording, WordingToCheck} from './types.js';
import {createTruthCommand} from './index.js';

const SCRIPT = [
  '#!/usr/bin/env bash',
  '# Exits 1 when the lookup fails.',
  'lookup || exit 2',
  'echo "The lookup found three results."',
];

export const GUIDE = [
  '# Guide',
  '',
  'The script exits 1 when the lookup fails.',
  '',
  'In order to run it, you must first make sure that you run it from the root.',
];

/** The repository of the test that is running. */
export const repo = {remote: '', root: ''};

export const git = (...args: string[]): string => execGaiaGit(args, repo.root);

export const write = (file: string, lines: readonly string[]): void => {
  mkdirSync(path.dirname(path.join(repo.root, file)), {recursive: true});
  writeFileSync(path.join(repo.root, file), `${lines.join('\n')}\n`);
};

export const commitToMain = (): string => {
  git('add', '-A');
  git('commit', '-q', '-m', 'change');
  git('push', '-q', 'origin', 'HEAD:main');

  return git('rev-parse', 'HEAD');
};

/** Makes the repository and its files, for the caller to add to and commit. */
export const makeRepo = (): void => {
  repo.root = realpathSync(newMainCheckout('truth-stages-'));
  repo.remote = `${repo.root}-remote.git`;
  execGaiaGit(['init', '-q', '--bare', repo.remote], repo.root);
  git('remote', 'add', 'origin', repo.remote);
  write('.gitignore', ['.notebook/']);
  write('.gaia/scripts/lookup.sh', SCRIPT);
  write('wiki/concepts/Guide.md', GUIDE);

  const briefs = path.join(import.meta.dirname, 'briefs');

  for (const brief of readdirSync(briefs)) {
    write(`.gaia/cli/src/truth/briefs/${brief}`, [
      readFileSync(path.join(briefs, brief), 'utf8'),
    ]);
  }
};

export const setUpRepo = (): void => {
  makeRepo();
  commitToMain();
};

export const removeRepo = (): void => {
  rmSync(repo.root, {force: true, recursive: true});
  rmSync(repo.remote, {force: true, recursive: true});
};

const CITED = {
  citations: [{end: 3, path: '.gaia/scripts/lookup.sh', start: 3}],
  searches: [],
};

/** What the model says the text claims: every line that names an exit or a count. */
export const extract = (rows: readonly Chunk[], tree: string) =>
  rows.map(({end, path: file, start}) => ({
    claims: readFileSync(path.join(tree, file), 'utf8')
      .split('\n')
      .flatMap((text, index) =>
        (
          index + 1 >= start &&
          index + 1 <= end &&
          !file.includes('/briefs/') &&
          /[Ee]xits|results/.test(text)
        ) ?
          [
            {
              claim: text,
              kind: text.includes('results') ? 'count' : 'exit-code',
              line: index + 1,
              quote: text,
              surface: 'message',
            },
          ]
        : []
      ),
    end,
    path: file,
    start,
  }));

const isExitOne = ({claim}: Claim): boolean => claim.includes('xits 1 ');

export const judge = (rows: readonly Claim[]) =>
  rows.map((row) => ({
    ...CITED,
    evidence: `${row.id}: lookup.sh:3 says exit 2`,
    id: row.id,
    truth: 'it exits 2',
    verdict: isExitOne(row) ? 'false' : 'true',
  }));

export const rejudge = (rows: readonly Claim[]) =>
  rows.map(({id}) => ({
    ...CITED,
    id,
    reason: `${id}: lookup.sh:3 says exit 2`,
    truth: 'it exits 2',
    verdict: 'hold',
  }));

const confirm = (rows: readonly Claim[], tree: string) =>
  rejudge(rows).map((row, index) => {
    const {line, path: file} = rows[index]!;
    const old =
      readFileSync(path.join(tree, file), 'utf8').split('\n')[line - 1] ?? '';

    return {
      ...row,
      action: 'correct',
      action_reason: 'callers read it',
      new: old.replace('xits 1 ', 'xits 2 '),
      old,
      script_check: 'yes',
      script_compares: 'the stated exit code against the exit on line 3',
    };
  });

export const WORDY =
  'In order to run it, you must first make sure that you run it';

export const reword = (rows: readonly Chunk[]): FoundWording[] =>
  rows
    .filter(({path: file}) => file.endsWith('Guide.md'))
    .map(({path: file}) => ({
      kind: 'shorter',
      line: 5,
      new: 'Run it',
      old: WORDY,
      path: file,
      why: 'fewer words',
    }));

export const checkWording = (rows: readonly WordingToCheck[]) =>
  rows.map(({claims, id}) => ({
    facts: claims.map((claim) => ({
      claim_id: claim.id,
      fact: claim.claim,
      kept_by: 'Run it',
    })),
    id,
    loss: 'nothing',
    reason: 'the same instruction',
    verdict: 'keep',
  }));

export type Call = {
  brief: string;
  model: string;
  prompt: string;
  root: string;
  rows: unknown[];
};

const ANSWERS: Record<string, (rows: never, tree: string) => unknown> = {
  confirm,
  extract,
  judge,
  rejudge,
  wording: reword,
  'wording-check': checkWording,
};

const BRIEF_TITLES: readonly (readonly [string, string])[] = [
  ['# Extract claims', 'extract'],
  ['# Judge claims', 'judge'],
  ['# Judge doubtful claims again', 'rejudge'],
  ['# Confirm falses', 'confirm'],
  ['# Find wording', 'wording'],
  ['# Check rewordings', 'wording-check'],
  ['# Explain rewordings', 'wording-context'],
];

// A week just begun, so no test comes near its limit.
const USAGE = 'seven_day\t1\t4102444800\tlive\tFri 00:00\n';

const isTreeRead = (command: string, args: readonly string[]): boolean =>
  command === 'git' &&
  path.basename(args[1] ?? '') === 'tree' &&
  ['branch', 'rev-parse', 'status'].includes(args[2] ?? '');

/**
 * Answers the git reads that tell whether a judged tree changed (branch, HEAD,
 * HEAD's tree, status) from the first of each. A run makes them before and after
 * every model call, eight processes a call, which slows a loaded machine past a
 * test's time limit. Each is made once more just before `git worktree remove`
 * takes its tree, or else by `verify`, so a command that changes the tree it
 * judges still fails its test.
 */
const heldTreeReads = () => {
  const held = new Map<string, ReturnType<Effects['run']>>();
  const changed: string[] = [];

  // With no folder, every held read is made again.
  const readAgain = (folder?: string): void => {
    for (const [key, {stdout}] of held) {
      const args = JSON.parse(key) as string[];

      if (folder === undefined || args[1] === folder) {
        if (realEffects.run('git', args).stdout !== stdout) {
          changed.push(`git ${args.join(' ')}`);
        }

        held.delete(key);
      }
    }
  };

  return {
    run: (...[command, args, options]: Parameters<Effects['run']>) => {
      if (!isTreeRead(command, args)) {
        if (args[2] === 'worktree' && args[3] === 'remove') {
          readAgain(args.at(-1));
        }

        return realEffects.run(command, args, options);
      }

      const key = JSON.stringify(args);
      const result = held.get(key) ?? realEffects.run(command, args, options);

      held.set(key, result);

      return result;
    },
    verify: (): void => {
      readAgain();

      if (changed.length > 0) {
        throw new Error(
          `the command changed its tree: ${changed.splice(0).join(', ')}`
        );
      }
    },
  };
};

/**
 * `answers` replaces the default model answers, by brief; an `Error` fails the
 * call. `onRun` answers a command in place of the real one. Set
 * `isTreeChanged` when an answer changes the judged tree, so git reads it each time.
 */
export const world = ({
  answers = {},
  costUsd = 0.1,
  isTreeChanged = false,
  onRun,
}: {
  answers?: Partial<typeof ANSWERS>;
  costUsd?: number;
  isTreeChanged?: boolean;
  onRun?: (command: string) => ReturnType<Effects['run']> | undefined;
} = {}) => {
  const calls: Call[] = [];
  const treeReads = heldTreeReads();
  const effects: Effects = {
    ...realEffects,
    run: (command, args, options) =>
      onRun?.(command) ??
      (command === 'bash' ?
        {
          exitCode: 0,
          stderr: '',
          stdout: args.includes('windows') ? USAGE : '',
        }
      : isTreeChanged ? realEffects.run(command, args, options)
      : treeReads.run(command, args, options)),
    spawnDetached: (spec: DetachedSpec) => {
      const folder = path.dirname(spec.stdoutFile);
      const rows = JSON.parse(
        readFileSync(path.join(folder, 'in.json'), 'utf8')
      ) as unknown[];
      const prompt = spec.args[1] ?? '';
      const brief =
        BRIEF_TITLES.find(([title]) => prompt.startsWith(title))?.[1] ?? '';
      const answer = (answers[brief] ?? ANSWERS[brief])?.(
        rows as never,
        spec.cwd
      );

      calls.push({
        brief,
        model: spec.args[spec.args.indexOf('--model') + 1] ?? '',
        prompt,
        root: spec.cwd,
        rows,
      });
      writeFileSync(path.join(folder, 'out.json'), JSON.stringify(answer));
      writeFileSync(
        spec.stdoutFile,
        JSON.stringify({
          is_error: answer instanceof Error,
          result: answer instanceof Error ? answer.message : 'done',
          total_cost_usd: costUsd,
        })
      );

      return {exited: Promise.resolve({code: 0, signal: null}), pid: 1};
    },
  };

  const truth = async (line: string, cwd = repo.root): Promise<number> => {
    const exitCode = await createTruthCommand(
      effects,
      () => cwd
    )(line.split(' '));

    treeReads.verify();

    return exitCode;
  };

  return {calls, truth};
};
