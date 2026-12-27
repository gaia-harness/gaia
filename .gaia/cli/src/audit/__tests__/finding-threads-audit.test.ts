/** The threads around a whole audit run: what each ending leaves on them, and that no refusal of theirs reaches the verdict. */
import {expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import type {AuditFlow} from '../session.js';
import type {Finding} from '../state.js';
import type {FakeEffects} from './fake-effects.js';
import {argvOf, ok} from './fake-effects.js';
import {
  PULL_REQUEST_DIFF,
  raise,
  settleFixed,
} from './finding-threads-world.js';
import {HEAD} from './publish-world.js';
import {runAudit, world} from './test-rows-world.js';
import type {FakeGitHub, RefusedCall} from './threads-github-world.js';
import {fakeGitHub} from './threads-github-world.js';

const setup = (): {effects: FakeEffects; github: FakeGitHub} => {
  const github = fakeGitHub();
  const {effects} = world();
  const {run} = effects;

  effects.run = (command, args, options) =>
    args.includes('--unified=3') ?
      ok(PULL_REQUEST_DIFF)
    : run(command, args, options);
  effects.runAsync = async (command, args, options) =>
    github.answer({args, command, options}) ?? ok();

  return {effects, github};
};

/** The body of the summary comment. */
const summaryOf = (effects: FakeEffects): string => {
  const body = effects.runs
    .flatMap(argvOf)
    .find((argument) => argument.startsWith('body=@'));

  return effects.files.get(body?.slice('body=@'.length) ?? '') ?? '';
};

const raising =
  (
    finding: Finding,
    end: (state: Parameters<AuditFlow>[0]) => void
  ): AuditFlow =>
  async (session) => {
    session.state.findings.push(finding);
    session.state.reviewedHead = finding.raisedAt;
    end(session);
  };

const stop = (verdict: 'interrupted' | 'parked') => (): void => {
  throw new AuditStop(verdict, `the run was ${verdict}`);
};

const isResolved = ({threads}: FakeGitHub): boolean[] =>
  threads.map((thread) => thread.isResolved);

test('a stopped run posts what it found and leaves it open; an interrupted one posts nothing', async () => {
  const parked = setup();

  await runAudit(parked.effects, raising(raise(), stop('parked')));

  expect(isResolved(parked.github)).toEqual([false]);

  const interrupted = setup();

  await runAudit(interrupted.effects, raising(raise(), stop('interrupted')));

  expect(interrupted.github.calls).toEqual([]);
});

test('a run interrupted after posting leaves its thread to the next run, which ends it once clean', async () => {
  const {effects, github} = setup();

  await runAudit(effects, async (session) => {
    session.state.findings.push(raise());
    await session.threads.sync(session.effects);
    effects.raise('SIGINT');
  });

  expect(isResolved(github)).toEqual([false]);

  await runAudit(
    effects,
    raising(raise({id: 'review#3', outcome: 'recorded'}), () => {})
  );

  expect(isResolved(github)).toEqual([true]);
  expect(github.threads[0]?.comments).toHaveLength(2);
});

test.each<RefusedCall>(['post', 'reply', 'resolve'])(
  'a refused %s changes neither the exit code nor the summary',
  async (refused) => {
    const outcomes = [];

    for (const isRefused of [false, true]) {
      const {effects, github} = setup();
      const fixed = raise();
      const left = raise({line: 9, outcome: 'recorded', summary: 'Left.'});

      if (isRefused) github.refused.add(refused);

      const exitCode = await runAudit(effects, async (session) => {
        session.state.findings.push(fixed, left);
        await session.threads.sync(session.effects);
        settleFixed(session.state, fixed, HEAD);
      });

      expect(isResolved(github)).toEqual(
        isRefused ?
          refused === 'post' ?
            []
          : [false, false]
        : [true, true]
      );
      outcomes.push({exitCode, summary: summaryOf(effects)});
    }

    expect(outcomes[0]?.summary).toContain('outcome=recorded');
    expect(outcomes[1]).toEqual(outcomes[0]);
  }
);
