import {afterEach, expect, test, vi} from 'vitest';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {autonomyFacts} from '../autonomy.js';
import {realEffects, withTemporaryRoot} from '../effects.js';

// The real probe with the real library, through the effects a run gets.
const REPOSITORY = fileURLToPath(new URL('../../../../../', import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
});

test.each<[string, string | undefined, boolean]>([
  ['started from an interactive session', 'cli', false],
  ['started from a headless session', 'sdk-cli', true],
  ['started outside any session', undefined, true],
])('a run %s reads as unattended: %s', (_case, entrypoint, isUnattended) => {
  vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', entrypoint);

  expect(
    autonomyFacts({
      effects: withTemporaryRoot(realEffects, tmpdir()),
      machineryRoot: REPOSITORY,
      // Holds no autonomy switch, so the session alone decides.
      root: tmpdir(),
    })
  ).toEqual({isUnattended, isUnattendedAutonomy: false});
});

test.each<[string, string | undefined, boolean]>([
  ['started from an interactive session', 'cli', false],
  ['started outside any session', undefined, true],
])(
  'with no autonomy library, a run %s reads as unattended: %s',
  (_case, entrypoint, isUnattended) => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', entrypoint);

    expect(
      autonomyFacts({
        effects: withTemporaryRoot(realEffects, tmpdir()),
        machineryRoot: path.join(tmpdir(), 'no-such-machinery'),
        root: tmpdir(),
      })
    ).toEqual({isUnattended, isUnattendedAutonomy: false});
  }
);
