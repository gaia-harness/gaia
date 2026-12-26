import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execGaiaGit} from '../../util/git-env.js';
import {AuditStop, unfinishedPark} from '../audit-stop.js';
import type {RunCheckScript} from '../check-sandbox.js';
import {checkAnswers} from '../check-sandbox.js';
import {realEffects} from '../effects.js';
import type {CallResult} from '../model.js';
import type {
  CheckEdit,
  CheckResults,
  PreexistingProof,
} from '../preexisting-check.js';
import {
  applyCheckEdits,
  isProvenPreexisting,
  provePreexisting,
} from '../preexisting-check.js';
import {recordPreexisting} from '../preexisting-settle.js';
import {stageOf} from '../progress.js';
import {recordDirectory} from '../record.js';
import type {FlowContext} from '../state.js';
import {callResult} from './challenge-fixtures.js';
import {fakeEffects} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const PROMPT = '.gaia/audit/prompts/preexisting-check.md';

// The stand-in behavior: `limit` returns 3 where 5 is wanted.
const WRONG = 'exports.limit = () => 3;\n';
const CHECK = {
  edits: [{file: 'limit.cjs', find: '=> 3', replace: '=> 5'}],
  method: 'calls limit()',
  script: '# harmless',
};

let folder: string;

const git = (...args: string[]): string =>
  execGaiaGit(
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    path.join(folder, 'repo')
  );

const commit = (files: Record<string, string>): string => {
  for (const [file, text] of Object.entries(files)) {
    writeFileSync(path.join(folder, 'repo', file), text);
  }

  git('add', '-A');
  git('commit', '-qm', 'change', '--no-gpg-sign', '--no-verify');

  return git('rev-parse', 'HEAD');
};

const contextAt = (
  base: string,
  call: FlowContext['call'] = async () => callResult({structured: CHECK})
): FlowContext =>
  flowContext(fakeEffects(), call, {
    auditFolder: path.join(folder, 'audit'),
    base,
    effects: realEffects,
    machineryRoot: path.join(folder, 'machinery'),
    mainRoot: path.join(folder, 'main'),
    root: path.join(folder, 'repo'),
    runFolder: folder,
    temporaryRoot: path.join(folder, 'temporary'),
  });

/** Stands in for the sandboxed script: reads the behavior from the tree itself. */
const readLimit: RunCheckScript = async (_context, {tree}) => {
  const file = path.join(tree, 'limit.cjs');

  return existsSync(file) && readFileSync(file, 'utf8').includes('=> 3') ?
      'present'
    : 'absent';
};

const prove = async (
  context: FlowContext,
  run: RunCheckScript = readLimit
): Promise<PreexistingProof | undefined> =>
  provePreexisting(context, finding({isSecurity: true}), {
    isWorking: async () => true,
    run,
  });

const proofFiles = (): string[] => {
  const directory = recordDirectory(path.join(folder, 'main'));

  return existsSync(directory) ? readdirSync(directory) : [];
};

beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), 'preexisting-')));

  for (const name of ['audit', 'repo', 'temporary']) {
    mkdirSync(path.join(folder, name));
  }

  const prompt = path.join(folder, 'machinery', PROMPT);

  mkdirSync(path.dirname(prompt), {recursive: true});
  writeFileSync(
    prompt,
    readFileSync(path.join(REPOSITORY_ROOT, PROMPT), 'utf8')
  );
  git('init', '-q');
});

afterEach(() => {
  rmSync(folder, {force: true, recursive: true});
});

const combinations: CheckResults[] = checkAnswers.flatMap((base) =>
  checkAnswers.flatMap((head) =>
    checkAnswers.flatMap((empty) =>
      checkAnswers.map((edited) => ({base, edited, empty, head}))
    )
  )
);

describe('isProvenPreexisting', () => {
  // The rule: present on the merge base and on the head, absent on the empty
  // tree and on the edited merge base. Every other combination parks.
  test.each(combinations)(
    'base $base, head $head, empty $empty, edited $edited',
    ({base, edited, empty, head}) => {
      expect(isProvenPreexisting({base, edited, empty, head})).toBe(
        [base, head, empty, edited].join(' ') ===
          'present present absent absent'
      );
    }
  );
});

describe('applyCheckEdits', () => {
  const edit = (overrides: Partial<CheckEdit> = {}): CheckEdit => ({
    file: 'limit.cjs',
    find: '=> 3',
    replace: '=> 5',
    ...overrides,
  });

  test('an exact replacement changes the file', () => {
    commit({'limit.cjs': WRONG});

    const tree = path.join(folder, 'repo');

    expect(applyCheckEdits({effects: realEffects}, tree, [edit()])).toBe(true);
    expect(readFileSync(path.join(tree, 'limit.cjs'), 'utf8')).toBe(
      'exports.limit = () => 5;\n'
    );
  });

  test.each<[string, CheckEdit[]]>([
    ['no edit', []],
    ['text the file does not hold', [edit({find: '=> 4'})]],
    ['text the file holds twice', [edit({find: 'i'})]],
    [
      'text the file holds at two overlapping places',
      [edit({file: 'overlap.cjs', find: '}\n}\n'})],
    ],
    ['empty text to find', [edit({find: ''})]],
    ['a file the tree does not hold', [edit({file: 'other.cjs'})]],
    ['a file outside the tree', [edit({file: '../outside.cjs'})]],
    ['a link out of the tree', [edit({file: 'link.cjs'})]],
    ['an emptied file', [edit({find: WRONG, replace: ''})]],
    ['an unchanged tree', [edit({replace: '=> 3'})]],
    [
      'edits that undo each other',
      [edit(), edit({find: '=> 5', replace: '=> 3'})],
    ],
  ])('refuses %s and writes nothing', (_name, edits) => {
    commit({'limit.cjs': WRONG, 'overlap.cjs': '}\n}\n}\n'});
    writeFileSync(path.join(folder, 'outside.cjs'), WRONG);

    const tree = path.join(folder, 'repo');

    symlinkSync(path.join(folder, 'outside.cjs'), path.join(tree, 'link.cjs'));

    expect(applyCheckEdits({effects: realEffects}, tree, edits)).toBe(false);
    expect(readFileSync(path.join(tree, 'limit.cjs'), 'utf8')).toBe(WRONG);
    expect(readFileSync(path.join(folder, 'outside.cjs'), 'utf8')).toBe(WRONG);
  });
});

describe('provePreexisting', () => {
  test('a behavior on both the merge base and the head is proven, and a later run keeps its proof', async () => {
    const base = commit({'limit.cjs': WRONG});
    const head = commit({'other.cjs': 'exports.other = 1;\n'});

    await expect(prove(contextAt(base))).resolves.toEqual({
      ...CHECK,
      base,
      head,
      results: {
        base: 'present',
        edited: 'absent',
        empty: 'absent',
        head: 'present',
      },
    });

    await prove(contextAt(base));

    expect(proofFiles()).toHaveLength(2);
  });

  test('a behavior only the head has is not proven', async () => {
    const base = commit({'limit.cjs': 'exports.limit = () => 5;\n'});

    commit({'limit.cjs': WRONG});

    await expect(prove(contextAt(base))).resolves.toBeUndefined();
    expect(proofFiles()).toEqual([]);
  });

  test('a script that only asks whether the file exists is not proof', async () => {
    const base = commit({'limit.cjs': WRONG});

    await expect(
      prove(contextAt(base), async (_context, {tree}) =>
        existsSync(path.join(tree, 'limit.cjs')) ? 'present' : 'absent'
      )
    ).resolves.toBeUndefined();
  });

  test('the check sees files the tree marks export-ignore', async () => {
    const base = commit({
      '.gitattributes': 'limit.cjs export-ignore\n',
      'limit.cjs': WRONG,
    });

    await expect(prove(contextAt(base))).resolves.toBeDefined();
  });

  test('the merge base is exported with its own attributes, not the branch ones', async () => {
    const base = commit({'limit.cjs': WRONG});

    commit({'.gitattributes': '*.cjs text eol=crlf\n'});

    const exported: string[] = [];

    await prove(contextAt(base), async (context, paths) => {
      const file = path.join(paths.tree, 'limit.cjs');

      if (existsSync(file)) exported.push(readFileSync(file, 'utf8'));

      return readLimit(context, paths);
    });

    // The first export is the merge base's.
    expect(exported[0]).toBe(WRONG);
  });

  test('the merge base and the head are each exported with their own commit attributes, never the working tree ones', async () => {
    // `ident` expands `$Id$` on checkout and `eol=crlf` rewrites line ends, so
    // each export shows which attributes it was written with.
    const text = `// $Id$\n${WRONG}`;
    const base = commit({'limit.cjs': text});

    commit({'.gitattributes': '*.cjs text eol=crlf\n'});
    // Never committed: only the audited working tree holds it.
    writeFileSync(path.join(folder, 'repo', '.gitattributes'), '*.cjs ident\n');

    const exported: string[] = [];

    await prove(contextAt(base), async (context, paths) => {
      const file = path.join(paths.tree, 'limit.cjs');

      if (existsSync(file)) exported.push(readFileSync(file, 'utf8'));

      return readLimit(context, paths);
    });

    // In run order: the merge base, the edited merge base, the head. The empty
    // tree holds no file.
    expect(exported).toHaveLength(3);
    expect(exported[0]).toBe(text);
    expect(exported[2]).toBe(text.replaceAll('\n', '\r\n'));
  });

  test('a call that throws is no proof, and the public stage does not name the check', async () => {
    const base = commit({'limit.cjs': WRONG});
    const call = vi.fn<FlowContext['call']>(async () => {
      throw unfinishedPark('a read-only step changed the tree');
    });

    await expect(prove(contextAt(base, call))).resolves.toBeUndefined();
    expect(stageOf(call.mock.calls[0]?.[0].label ?? '')).toBe('Judge');
  });

  test('an interruption during the call still interrupts the run', async () => {
    const base = commit({'limit.cjs': WRONG});

    await expect(
      prove(
        contextAt(base, async () => {
          throw new AuditStop('interrupted', 'signal');
        })
      )
    ).rejects.toThrow('signal');
  });

  test.each<[string, Partial<CallResult>]>([
    ['a failed call', {isOk: false, structured: CHECK}],
    ['a reply that is not the asked shape', {result: 'I cannot help'}],
    ['no script', {structured: {...CHECK, script: ''}}],
    ['no edit', {structured: {...CHECK, edits: []}}],
    [
      'an edit that does not apply',
      {structured: {...CHECK, edits: [{...CHECK.edits[0], find: 'gone'}]}},
    ],
  ])('%s is no proof', async (_name, reply) => {
    const base = commit({'limit.cjs': WRONG});

    await expect(
      prove(contextAt(base, async () => callResult(reply)))
    ).resolves.toBeUndefined();
  });

  test('a merge base with no check prompt is no proof', async () => {
    const base = commit({'limit.cjs': WRONG});

    rmSync(path.join(folder, 'machinery'), {recursive: true});

    await expect(prove(contextAt(base))).resolves.toBeUndefined();
  });

  test('a machine with no working sandbox asks the model for nothing', async () => {
    const base = commit({'limit.cjs': WRONG});
    const call = vi.fn<FlowContext['call']>();

    await expect(
      provePreexisting(contextAt(base, call), finding({isSecurity: true}), {
        isWorking: async () => false,
        run: readLimit,
      })
    ).resolves.toBeUndefined();
    expect(call).not.toHaveBeenCalled();
  });

  test('a git that rejects --attr-source asks the model for nothing', async () => {
    const base = commit({'limit.cjs': WRONG});
    const call = vi.fn<FlowContext['call']>();
    const context = contextAt(base, call);

    context.effects = {
      ...realEffects,
      // 129 is git's exit status for an option it does not know.
      run: (command, args, options) =>
        args.includes(`--attr-source=${base}`) ?
          {exitCode: 129, stderr: 'unknown option', stdout: ''}
        : realEffects.run(command, args, options),
    };

    await expect(prove(context)).resolves.toBeUndefined();
    expect(call).not.toHaveBeenCalled();
  });

  test('the run records a proven finding and still parks on the others', async () => {
    const base = commit({'limit.cjs': WRONG});
    const proven = finding({isSecurity: true});
    const other = finding({id: 'review#2'});

    await expect(
      recordPreexisting(contextAt(base), [proven, other], {
        isWorking: async () => true,
        run: readLimit,
      })
    ).resolves.toEqual([other]);
    expect([proven.outcome, other.outcome]).toEqual(['recorded', 'open']);
    expect([proven, other].map((entry) => entry.preexisting?.base)).toEqual([
      base,
      undefined,
    ]);
  });
});
