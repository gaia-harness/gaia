import {expect, test} from 'vitest';
import {publishVerdict} from '../publish.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {contextFor, FOLDER, isGh, summary} from './publish-world.js';

// The head on GitHub: a refused push leaves it behind the fix commit.
const PUSHED_HEAD = 'c'.repeat(40);

test.each([true, false])(
  'a park whose push is refused still posts the summary with the reason (unattended: %s)',
  (isUnattended) => {
    let posted: string | undefined;
    const effects = fakeEffects({
      onRun: (call) => {
        if (isGh(call, 'repo', 'view')) return ok('o/r\n');

        if (isGh(call, 'pr', 'view') && call.args.includes('headRefOid')) {
          return ok(`${PUSHED_HEAD}\n`);
        }

        if (call.args.some((argument) => argument.startsWith('body=@'))) {
          posted = effects.files.get(`${FOLDER}/pr-comment.md`);
        }

        return (
            call.args.some((argument) => argument.endsWith('autonomy-park.sh'))
          ) ?
            fail('autonomy-park: push refused: FAIL  knip apps/web', 1)
          : undefined;
      },
    });

    expect(() =>
      publishVerdict(
        contextFor(effects),
        summary({
          isUnattended,
          reason: 'could not push the fix commit: FAIL  knip apps/web',
          verdict: 'parked',
        })
      )
    ).toThrow('push refused: FAIL  knip apps/web');
    expect(posted).toContain('Could not push the fix commit: FAIL knip');
  }
);
