import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {run} from '../runs-on-pull-request.js';

let output: string;

beforeEach(() => {
  output = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    output += String(chunk);

    return true;
  });
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const ask = (workflow: string, base = 'master'): string => {
  const exitCode = run(['--base', base], {readStdin: () => workflow});

  return `${exitCode} ${output.trim()}`;
};

const branches = (filter: string): string =>
  `on:\n  push:\n    branches: [main]\n  pull_request:\n    ${filter}\n`;

const onlyBranch = (pattern: string): string =>
  branches(`branches: ['${pattern}']`);

describe('setup runs-on-pull-request', () => {
  test.each([
    ['the event alone', 'on: pull_request'],
    ['a list of events', 'on: [push, pull_request]'],
    ['a quoted key and no filter', '"on":\n  pull_request:\n  push:'],
    ['a filter on types only', branches('types: [opened, synchronize]')],
    ['the branch by name', branches('branches: [main, master]')],
    ['a single name', branches('branches: master')],
    ['a wildcard', branches("branches: ['mas*']")],
    ['any branch', branches("branches: ['**']")],
    ['another branch ignored', branches('branches-ignore: [main]')],
    [
      'excluded, then included again',
      branches("branches: ['**', '!master', 'm?aster']"),
    ],
  ])('says yes for %s', (_name, workflow) => {
    expect(ask(workflow)).toBe('0 yes');
  });

  test.each([
    ['another branch only', branches('branches: [main]')],
    ['no pull request event', 'on:\n  push:\n    branches: [master]'],
    ['only pull_request_target', 'on: [pull_request_target]'],
    ['the branch ignored', branches("branches-ignore: ['mast[a-f]r']")],
    ['the branch excluded last', branches("branches: ['**', '!master']")],
    ['a dot that is no wildcard', branches("branches: ['m.ster']")],
  ])('says no for %s', (_name, workflow) => {
    expect(ask(workflow)).toBe('0 no');
  });

  test.each(['release+x', 'release*x', 'release?x'])(
    'an escaped quantifier in a filter names the branch %s',
    (branch) => {
      const escaped = branch.replace(/[*+?]/, String.raw`\$&`);

      expect(ask(onlyBranch(escaped), branch)).toBe('0 yes');
    }
  );

  test('a single star stops at a slash and a double one does not', () => {
    expect(ask(onlyBranch('release/*'), 'release/2/x')).toBe('0 no');
    output = '';
    expect(ask(onlyBranch('release/**'), 'release/2/x')).toBe('0 yes');
    output = '';
    expect(ask(onlyBranch('1.0'), '1.0')).toBe('0 yes');
  });

  test.each([
    ['invalid YAML', 'on: [', 'it is not valid YAML'],
    ['an empty file', '', 'it is not valid YAML'],
    ['no `on`', 'jobs: {}', 'its `on` block is not a list of names'],
    [
      'a filter of the wrong shape',
      branches('branches: {main: yes}'),
      'its pull_request branches is not a list of names',
    ],
    [
      'an event of the wrong shape',
      'on:\n  pull_request: [opened]',
      'its pull_request event is not a set of filters',
    ],
    [
      'both filters',
      branches('branches: [main]\n    branches-ignore: [x]'),
      'its pull_request event has both branches and branches-ignore',
    ],
    [
      'a filter GitHub refuses',
      branches("branches: ['+x']"),
      'its branch filter +x is not valid',
    ],
  ])('answers unknown, with the reason, for %s', (_name, workflow, reason) => {
    expect(ask(workflow)).toBe(`1 unknown: ${reason}`);
  });

  test('refuses a call with no base', () => {
    expect(run([], {readStdin: () => 'on: pull_request'})).not.toBe(0);
    expect(output).toBe('');
  });
});
