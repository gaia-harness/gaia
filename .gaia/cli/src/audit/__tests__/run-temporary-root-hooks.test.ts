import {describe, expect, test, vi} from 'vitest';
import {mkdirSync, realpathSync, symlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {runAudit} from '../index.js';
import {waitForHookScripts} from '../step-helpers.js';
import type {FakeEffects} from './fake-effects.js';
import {fakeEffects, ok} from './fake-effects.js';
import {
  captureOutput,
  isRootRemoved,
  OPTIONS,
  output,
  passingEffects,
  registerDriverDirectories,
  TEMP_ROOT,
} from './index-harness.js';

const temporaryDirectory = registerDriverDirectories();

captureOutput();

const REAPER = 'bash /main/.gaia/scripts/state-reaper.sh';

// `ps` lists a reaper on every poll; `ps -E` shows `environment` after its
// command line, or nothing more when the environment is hidden.
const reaperEffects = (environment: string | undefined): FakeEffects => {
  const effects = passingEffects((call) => {
    if (call.command !== 'ps') return undefined;
    if (call.args.includes('-A')) return ok(`4242 ${REAPER}\n`);

    return ok(
      call.args.includes('-E') && environment !== undefined ?
        `${REAPER} ${environment}\n`
      : `${REAPER}\n`
    );
  });

  effects.setTimer = (_ms, callback) => {
    queueMicrotask(callback);

    return vi.fn();
  };

  return effects;
};

describe('the run temp root', () => {
  const hookScriptLines = [
    'bash <machinery>/.claude/hooks/../../.gaia/scripts/usage-flush.sh --finished-main',
    'bash /main/.gaia/scripts/state-reaper.sh',
    'bash /main/.gaia/scripts/notebook/reconcile.sh /main',
  ];

  test.each(hookScriptLines)('removes it only after %s ends', async (line) => {
    let machineryRoot = '';
    let listings = 0;
    let listingsAtRemoval = 0;
    const effects = passingEffects((call) => {
      if (call.command === 'rm' && call.args.includes(TEMP_ROOT)) {
        listingsAtRemoval = listings;
      }

      if (call.command !== 'ps') return undefined;
      if (call.args.includes('-E')) return ok(`${line} TMPDIR=${TEMP_ROOT}\n`);
      if (!call.args.includes('-A')) return ok(`${line}\n`);
      listings += 1;

      return ok(
        listings < 3 ?
          `4242 ${line.replace('<machinery>', machineryRoot)}\n`
        : ''
      );
    });

    effects.setTimer = (_ms, callback) => {
      queueMicrotask(callback);

      return vi.fn();
    };

    await runAudit(effects, OPTIONS, async (session) => {
      machineryRoot = session.model.machineryRoot;
    });

    expect(listingsAtRemoval).toBe(3);
  });

  test("a hook script running with another run's TMPDIR does not hold the removal", async () => {
    const effects = reaperEffects('TMPDIR=/another-run-root');

    await runAudit(effects, OPTIONS, async () => {});

    const listings = effects.runs.filter(
      (run) => run.command === 'ps' && run.args.includes('-A')
    );

    expect(listings).toHaveLength(1);
    expect(isRootRemoved(effects)).toBe(true);
  });

  test('a hook script still running when the wait gives up keeps the root and is named on stderr', async () => {
    const effects = reaperEffects(`TMPDIR=${TEMP_ROOT}`);

    await runAudit(effects, OPTIONS, async () => {});

    expect(isRootRemoved(effects)).toBe(false);
    expect(output.stderr).toContain(`kept temp root ${TEMP_ROOT}`);
    expect(output.stderr).toContain(REAPER);
  });

  describe.each(['ps -E', '/proc'])('a TMPDIR read through %s', (source) => {
    const effectsFor = (tmpdir: string): FakeEffects => {
      const effects = reaperEffects(
        source === 'ps -E' ? `TMPDIR=${tmpdir}` : undefined
      );

      if (source === '/proc') {
        effects.files.set('/proc/4242/environ', `HOME=/h\0TMPDIR=${tmpdir}\0`);
      }

      return effects;
    };

    test.each([
      ['the root with a trailing slash', `${TEMP_ROOT}/`],
      ['a folder under the root', `${TEMP_ROOT}/claude-501`],
    ])('holds the removal when it is %s', async (_name, tmpdir) => {
      const effects = effectsFor(tmpdir);

      await runAudit(effects, OPTIONS, async () => {});

      expect(isRootRemoved(effects)).toBe(false);
    });

    test('does not hold the removal when it only shares the root as a prefix', async () => {
      const effects = effectsFor(`${TEMP_ROOT}-another-run`);

      await runAudit(effects, OPTIONS, async () => {});

      expect(isRootRemoved(effects)).toBe(true);
    });
  });

  test("a hook script whose environment Linux ps cannot show is waited for as the run's own", async () => {
    const effects = passingEffects((call) => {
      if (call.command !== 'ps') return undefined;
      if (call.args.includes('-A')) return ok(`4242 ${REAPER}\n`);

      return call.args.includes('-E') ? ok('') : ok(`${REAPER}\n`);
    });

    effects.setTimer = (_ms, callback) => {
      queueMicrotask(callback);

      return vi.fn();
    };

    await runAudit(effects, OPTIONS, async () => {});

    expect(isRootRemoved(effects)).toBe(false);
  });

  test('a hook script that exits between the two environment reads does not hold the removal', async () => {
    let plainReads = 0;
    const effects = passingEffects((call) => {
      if (call.command !== 'ps') return undefined;
      if (call.args.includes('-A')) return ok(`4242 ${REAPER}\n`);
      if (call.args.includes('-E')) return ok('');
      plainReads += 1;

      return ok(plainReads === 1 ? `${REAPER}\n` : '');
    });

    effects.setTimer = (_ms, callback) => {
      queueMicrotask(callback);

      return vi.fn();
    };

    await runAudit(effects, OPTIONS, async () => {});

    expect(isRootRemoved(effects)).toBe(true);
  });

  test('the wait gives up on its last poll, with no sleep after it', async () => {
    const effects = reaperEffects(`TMPDIR=${TEMP_ROOT}`);
    let sleeps = 0;

    effects.setTimer = (_ms, callback) => {
      sleeps += 1;
      queueMicrotask(callback);

      return vi.fn();
    };

    await expect(
      waitForHookScripts(effects, {
        machineryRoot: '/machinery',
        mainRoot: '/main',
        temporaryRoot: TEMP_ROOT,
      })
    ).resolves.toEqual([REAPER]);

    const listings = effects.runs.filter(
      (run) => run.command === 'ps' && run.args.includes('-A')
    );

    expect(sleeps).toBe(listings.length - 1);
  });

  test("a hook script whose environment macOS hides is waited for as the run's own", async () => {
    const effects = reaperEffects(undefined);

    await runAudit(effects, OPTIONS, async () => {});

    expect(isRootRemoved(effects)).toBe(false);
    expect(output.stderr).toContain(`kept temp root ${TEMP_ROOT}`);
  });

  test('a process that names a hook script without running it does not hold the removal', async () => {
    const effects = passingEffects((call) =>
      call.command === 'ps' ? ok(`4242 /usr/bin/less ${REAPER}\n`) : undefined
    );

    await runAudit(effects, OPTIONS, async () => {});

    expect(isRootRemoved(effects)).toBe(true);
  });

  test.each(['symlink', 'real path'])(
    'a hook script is waited for when the main checkout is named by its %s and the script by the other spelling',
    async (named) => {
      const real = temporaryDirectory();
      const link = path.join(temporaryDirectory(), 'main-link');

      symlinkSync(real, link);
      mkdirSync(path.join(real, '.gaia/scripts'), {recursive: true});
      writeFileSync(path.join(real, '.gaia/scripts/state-reaper.sh'), '');
      const [mainRoot, spelled] =
        named === 'symlink' ?
          [link, realpathSync(real)]
        : [realpathSync(real), link];
      let listings = 0;
      const effects = fakeEffects({
        onRun: (call) => {
          if (call.command !== 'ps') return undefined;
          listings += 1;

          return ok(
            listings < 2 ?
              `7 bash ${spelled}/.gaia/scripts/state-reaper.sh\n`
            : ''
          );
        },
      });

      effects.files.set('/proc/7/environ', `HOME=/h\0TMPDIR=${TEMP_ROOT}\0`);

      effects.setTimer = (_ms, callback) => {
        queueMicrotask(callback);

        return vi.fn();
      };

      await expect(
        waitForHookScripts(effects, {
          machineryRoot: '/machinery',
          mainRoot,
          temporaryRoot: TEMP_ROOT,
        })
      ).resolves.toEqual([]);
      expect(listings).toBe(2);
      expect(effects.runs.some((run) => run.args.includes('-E'))).toBe(false);
    }
  );
});
