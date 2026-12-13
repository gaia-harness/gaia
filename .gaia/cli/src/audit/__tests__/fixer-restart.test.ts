import {describe, expect, test} from 'vitest';
import type {FixSession} from '../fix-session.js';
import {runFix} from '../fix.js';
import {carryResult} from '../result-carry.js';
import type {FakeEffects} from './fake-effects.js';
import {ok} from './fake-effects.js';
import type {ScriptedCall} from './fix-world.js';
import {
  finding,
  fixer,
  flowContext,
  idle,
  newWorld,
  noSession,
  scriptedCalls,
  worldEffects,
  writer,
} from './fix-world.js';

const behaviors = [{behavior: 'only owners read', kind: 'access'}];
const testFile = 'src/a.test.ts';
const helper = 'test/helper.ts';

// The fake's `run` removes nothing by itself.
const removeFiles = (effects: FakeEffects): void => {
  const {files, run} = effects;

  effects.run = (command, args, options) => {
    if (command === 'rm') files.delete(args.at(-1) ?? '');

    return run(command, args, options);
  };
};

describe("the security writer's helper files", () => {
  test('a restarted gate repair may edit a helper, which is declared for it and committed', async () => {
    const world = newWorld({
      gate: {lint: [1]},
      gateOutput: {lint: helper},
      writerDelta: [testFile, helper],
    });
    const effects = worldEffects(world);
    const write = fixer(world, effects, {behaviors});
    const report = writer(world, effects, {file: testFile, status: 'written'});

    removeFiles(effects);

    const {call, specs} = scriptedCalls([
      (spec) => {
        write(spec);

        return {record: {...noSession.record, exitCode: 0}};
      },
      (spec) => {
        world.untracked.push(helper);

        return report(spec);
      },
      fixer(world, effects),
    ]);
    const outcome = await runFix(flowContext(effects, call), 'round-1', [
      finding(),
    ]);
    const declared = [...effects.files]
      .filter(([file]) => file.endsWith('.paths'))
      .map(([, text]) => text)
      .join('');

    expect(specs[2]?.prompt).toContain(
      `the writer did not report these as tests: ${helper}.`
    );
    expect(declared).toContain(helper);
    expect(world.runs.some((argv) => argv.includes('commit'))).toBe(true);
    expect(effects.runs.some((run) => run.args.includes(helper))).toBe(true);
    expect(outcome.isCommitted).toBe(true);
  });

  test('two files that flatten to one name get their own gate repair steps', async () => {
    const files = ['a/b_c.test.ts', 'a_b/c.test.ts'];
    const world = newWorld({
      gate: {lint: [1]},
      gateOutput: {lint: files.join('\n')},
    });
    const effects = worldEffects(world);

    const reportBoth: ScriptedCall = (spec) => {
      const reportFile = /Report: (\S+)/.exec(spec.prompt)?.[1] ?? '';

      world.untracked.push(...files);
      effects.files.set(
        reportFile,
        JSON.stringify(files.map((file) => ({file, status: 'written'})))
      );

      return undefined;
    };
    const {call, specs} = scriptedCalls([
      fixer(world, effects, {behaviors}),
      reportBoth,
      idle,
      idle,
    ]);

    await runFix(flowContext(effects, call), 'round-1', [finding()]);

    expect(specs).toHaveLength(4);
    expect(specs[2]?.step).not.toBe(specs[3]?.step);
  });
});

const carry = (
  later: object,
  earlier: Record<string, unknown>,
  changed: string[] = []
): Record<string, unknown> => {
  const world = newWorld({changed});
  const effects = worldEffects(world);
  const {files, run} = effects;

  effects.run = (command, args, options) => {
    // HEAD holds every repo-relative path.
    if (args.includes('cat-file') && !args.at(-1)?.startsWith('HEAD:/')) {
      return ok();
    }

    // Without `-z`, git quotes a non-ASCII name.
    if (args.includes('--name-only') && !args.includes('-z')) {
      return ok(changed.map((file) => JSON.stringify(file)).join('\n'));
    }

    return run(command, args, options);
  };

  files.set('/result.json', JSON.stringify(later));
  carryResult(
    {
      context: flowContext(effects, scriptedCalls([]).call),
      resultFile: '/result.json',
    } as unknown as FixSession,
    earlier
  );

  return JSON.parse(files.get('/result.json') ?? '') as Record<string, unknown>;
};

describe('carryResult', () => {
  test("an earlier entry never joins the later call's entry of the same class", () => {
    const entry = {finding_class: 'defect/review#1', member: 'code-review'};
    const result = carry(
      {results: [{...entry, disposition: 'cannot_fix', line: 12}]},
      {results: [{...entry, disposition: 'fixed', line: '10'}]}
    );

    expect(result.results).toEqual([
      {...entry, disposition: 'cannot_fix', line: 12},
    ]);
  });

  test('an earlier reverted path is carried only while it is still reverted', () => {
    const result = carry(
      {reverted_paths: []},
      {reverted_paths: ['src/kept.ts', 'src/edited.ts', '/absolute.ts']},
      ['src/edited.ts']
    );

    expect(result.reverted_paths).toEqual(['src/kept.ts']);
  });

  test('a changed path with a non-ASCII name is carried', () => {
    const file = 'wiki/日本.md';
    const result = carry({}, {changed_paths: [file]}, [file]);

    expect(result.changed_paths).toEqual([file]);
  });
});
