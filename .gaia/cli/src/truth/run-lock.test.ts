import {expect, test, vi} from 'vitest';
import {fail, fakeEffects, ok} from '../audit/__tests__/fake-effects.js';
import {alone} from './run-lock.js';

const PID_FILE = '/main/.notebook/research/truth-ledger/running.pid';

const around = (command: string | undefined) => {
  const effects = fakeEffects({
    onRun: () => (command === undefined ? fail() : ok(command)),
  });

  return {effects, mainRoot: '/main', repoRoot: '/main'};
};

test('a step is refused while another process is in one', async () => {
  const context = around('node .gaia/cli/gaia-maintainer truth run');
  const step = vi.fn(() => 0);

  context.effects.files.set(PID_FILE, '42');

  await expect(alone(step, '7')(context, [])).rejects.toThrow('process 42');
  expect(step).not.toHaveBeenCalled();
  expect(context.effects.files.get(PID_FILE)).toBe('42');
});

test('a live process started by a long path is still seen', async () => {
  const command = `node /Users/someone/Development/${'a-long-folder-name/'.repeat(4)}.gaia/cli/gaia-maintainer truth run`;
  const effects = fakeEffects({
    // `ps` cuts its line unless asked for all of it.
    onRun: ({args}) =>
      ok(args.includes('-ww') ? command : command.slice(0, 79)),
  });

  effects.files.set(PID_FILE, '42');

  await expect(
    alone(() => 0, '7')({effects, mainRoot: '/main', repoRoot: '/main'}, [])
  ).rejects.toThrow('process 42');
});

test.each([
  ['a process that has ended', undefined],
  ['another program that got its number', '/usr/bin/vim'],
])('the mark of %s does not stand in the way', async (_name, command) => {
  const context = around(command);

  context.effects.files.set(PID_FILE, '42');

  await expect(alone(() => 3, '7')(context, [])).resolves.toBe(3);
  expect(context.effects.files.get(PID_FILE)).toBe('');
});

test('a step that fails leaves the way free', async () => {
  const context = around(undefined);
  const failing = alone(() => {
    throw new Error('no run is open');
  }, '7');

  await expect(failing(context, [])).rejects.toThrow('no run is open');
  expect(context.effects.files.get(PID_FILE)).toBe('');
});
