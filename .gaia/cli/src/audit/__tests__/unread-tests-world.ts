/** The unread story the unread-test cases share, and the tier plan of a rerun that holds it. */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {emptyAuditState} from '../state.js';
import {planTier} from '../tier.js';
import type {TierPlan} from '../tier.js';
import {fakeEffects, ok, protectionAnswer} from './fake-effects.js';
import {finding, flowContext} from './fix-world.js';

export const STORY = 'src/e.stories.tsx';

export const REASON = `unsupported story shape in ${STORY}: Reuses: play is bound to the imported identifier shared`;

export const unreadFinding = finding({
  file: STORY,
  id: 'unread-test#1',
  source: 'unread-test',
});

/** The plan of a rerun whose branch changed only prose since a clean record. */
export const planSinceCleanRecord = (unreadCount: number): TierPlan => {
  const head = 'f'.repeat(40);
  const base = 'b'.repeat(40);
  const seed = 'a'.repeat(40);
  const effects = fakeEffects({
    onRun: ({args, command}) => {
      if (command === 'ls') return ok(`record-${seed}.json`);

      if (command === 'bash') return protectionAnswer(args, []);

      const git = args.slice(args[2] === '-c' ? 4 : 2);

      if (git[0] === 'rev-parse') return ok(`${head}\n`);

      if (git[0] === 'show') {
        const [revision = '', file = ''] = (git[1] ?? '').split(':');

        return file === '.gaia/scripts/audit-fix-verify-state-lib.sh' ?
            ok('ENFORCEMENT_PATHS=(\n)\n')
          : ok(revision === 'HEAD' ? 'New sentence.\n' : 'Old sentence.\n');
      }

      // A story the branch changed before the seed keeps the whole branch from
      // being a wiki wording change.
      if (git.includes('--name-only')) {
        return git.includes(`${base}...HEAD`) ?
            ok(`wiki/concepts/A.md\0${STORY}`)
          : ok('wiki/concepts/A.md');
      }

      return ok();
    },
  });

  effects.files.set(
    '/machinery/.gaia/audit/path-classes.json',
    readFileSync(
      path.resolve(
        import.meta.dirname,
        '../../../../../.gaia/audit/path-classes.json'
      ),
      'utf8'
    )
  );
  effects.files.set(
    '/machinery/.gaia/audit/prompts/review-delta.md',
    'Review only.'
  );
  effects.files.set(
    `/main/.gaia/local/protected/audit/record-${seed}.json`,
    JSON.stringify({
      audit_folder: '/f',
      base,
      driver: '/driver',
      findings: [],
      head: seed,
      pr: 12,
      reason: 'clean',
      reviewed: true,
      reviewed_head: 'c'.repeat(40),
      route: 'default',
      route_reason: 'one review',
      schema: 1,
      tier: 'full',
      verdict: 'clean',
      written_at: '2026-12-11T00:00:00.000Z',
    })
  );

  return planTier(
    {
      ...flowContext(effects, async () => {
        throw new Error('no model call');
      }),
      base,
      machineryRoot: '/machinery',
      mainRoot: '/main',
      pr: 12,
      state: {
        ...emptyAuditState(),
        unreadTests: Array.from({length: unreadCount}, () => ({
          file: STORY,
          isOldFormat: false,
          reason: REASON,
        })),
      },
    },
    {driver: '/driver', route: 'default'}
  );
};
