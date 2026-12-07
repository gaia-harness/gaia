import {afterEach, expect, test, vi} from 'vitest';
import {GATE_PATHS_EXIT, runGatePaths} from '../gate-paths.js';

const runWith = (
  input: string,
  args: readonly string[] = []
): {code: number; written: string} => {
  let written = '';
  const code = runGatePaths(args, {
    readStdin: () => input,
    write: (text) => {
      written += text;
    },
  });

  return {code, written};
};

afterEach(() => {
  vi.restoreAllMocks();
});

test('prints the gate-affecting paths and exits 0 when one matches, newline- or NUL-separated', () => {
  expect(runWith('wiki/a.md\napps/web/a.tsx\npackage.json\n')).toEqual({
    code: GATE_PATHS_EXIT.match,
    written: 'apps/web/a.tsx\npackage.json\n',
  });
  expect(runWith('wiki/a.md\0apps/web/a.tsx\0package.json\0')).toEqual({
    code: GATE_PATHS_EXIT.match,
    written: 'apps/web/a.tsx\npackage.json\n',
  });
});

test('a NUL-separated path containing a newline is matched whole, never split into pieces', () => {
  expect(runWith('wiki/a.md\0directory\n/package.json\0').code).toBe(
    GATE_PATHS_EXIT.match
  );
});

test('prints nothing and exits the skip code when no path matches, or none is given', () => {
  expect(runWith('wiki/a.md\n.claude/rules/a.md\n')).toEqual({
    code: GATE_PATHS_EXIT.noMatch,
    written: '',
  });
  expect(runWith('')).toEqual({code: GATE_PATHS_EXIT.noMatch, written: ''});
});

test('an unreadable stdin or an argument exits 2, never the skip code', () => {
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);

  const unreadable = runGatePaths([], {
    readStdin: () => {
      throw new Error('EAGAIN');
    },
    write: () => undefined,
  });

  expect(unreadable).toBe(GATE_PATHS_EXIT.error);
  expect(runWith('a.ts\n', ['--json']).code).toBe(GATE_PATHS_EXIT.error);
  expect(GATE_PATHS_EXIT.error).not.toBe(GATE_PATHS_EXIT.noMatch);
  // 1 is what Node and the CLI router exit with on a crash; it must never skip.
  expect(GATE_PATHS_EXIT.noMatch).not.toBe(1);
});
