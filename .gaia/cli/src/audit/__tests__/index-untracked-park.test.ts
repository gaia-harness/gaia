import {describe, expect, test} from 'vitest';
import {FixAbandoned} from '../fix-abandoned.js';
import {resetAfterFix} from '../fix-reset.js';
import type {FixSession} from '../fix-session.js';
import {declaredPaths, restoreFromTree} from '../fix-session.js';
import {callWriter} from '../fix-writer.js';
import type {AuditFlow} from '../index.js';
import {runAudit} from '../index.js';
import type {FlowContext} from '../state.js';
import {callEditor} from '../undo-work.js';
import {argvOf, fail, ok} from './fake-effects.js';
import {flowContext} from './fix-world.js';
import {
  callSpec,
  captureOutput,
  eventsOf,
  OPTIONS,
  output,
  passingEffects,
  recordOf,
} from './index-harness.js';

const UNTRACKED = 'owner-access.tmp.ts';
const FIX_FOLDER = '/audit/fix-1';

type LaterStop = (
  later: FixSession,
  appear: () => void,
  audit: Parameters<AuditFlow>[0]
) => unknown;

type SecurityWork = (session: FixSession) => unknown;

const editorDone = async (): ReturnType<FlowContext['call']> =>
  ({isOk: true, record: {sessionId: 'w'}}) as Awaited<
    ReturnType<FlowContext['call']>
  >;

const securityWork: [string, SecurityWork][] = [
  [
    'declared security behaviors',
    (session) => {
      session.context.effects.writeFile(
        session.resultFile,
        JSON.stringify({
          security_behaviors: [{behavior: 'rule', kind: 'access'}],
        })
      );
      declaredPaths(session);
    },
  ],
  [
    'ran a security test writer',
    async (session) => {
      await callWriter(
        {...session.context, call: editorDone},
        {
          label: 'Write',
          prompt: 'p',
          report: `${FIX_FOLDER}/writer.json`,
          step: 'writer-1-1',
        }
      );
    },
  ],
];

const laterStops: [string, LaterStop][] = [
  [
    'the reset after a later fix',
    (later, appear) => {
      appear();

      throw resetAfterFix(later, new FixAbandoned('raw', 'it ended'));
    },
  ],
  [
    'the put-back of a later fix',
    (later, appear) => {
      appear();
      restoreFromTree(later, 'tree-1', [UNTRACKED]);
    },
  ],
  [
    'the undo of a later unfinished call',
    async (later, appear) =>
      callEditor(
        {
          ...later.context,
          call: async (spec) => {
            appear();
            spec.prepareRetry?.();

            return editorDone();
          },
        },
        {
          kind: 'fixer',
          label: 'Fix',
          model: 'sonnet',
          prompt: '',
          step: 'fixer-2-1',
          tools: '',
        },
        {
          folder: later.folder,
          isSecurityWork: false,
          reportFile: later.resultFile,
          title: 'fixer',
        }
      ),
  ],
  [
    'a later read-only call',
    async (_later, _appear, audit) => audit.call(callSpec('judge-2')),
  ],
];

captureOutput();

describe('runAudit', () => {
  test.each(
    securityWork.flatMap(([work, doSecurityWork]) =>
      laterStops.map(
        ([stop, stopLater]) => [work, stop, doSecurityWork, stopLater] as const
      )
    )
  )(
    'once a fix %s, the park published by %s names no untracked file',
    async (_work, _stop, doSecurityWork, stopLater) => {
      let isInTree = false;

      const appear = (): void => {
        isInTree = true;
      };
      const effects = passingEffects((call) => {
        if (call.command === 'mv') return fail('busy', 1);

        if (call.command !== 'git') return undefined;

        if (call.args.includes('cat-file')) {
          return call.args.at(-1)?.endsWith(`:${UNTRACKED}`) === true ?
              fail('', 1)
            : undefined;
        }

        if (!isInTree) return undefined;

        if (call.args.includes('--others')) return ok(`${UNTRACKED}\0`);

        return call.args.includes('--porcelain') ?
            ok(`?? ${UNTRACKED}\0`)
          : undefined;
      });
      const recordSpawn = effects.spawnDetached;

      // Only the read-only call spawns: it leaves the file behind.
      effects.spawnDetached = (spec) => {
        appear();
        effects.files.set(
          spec.stdoutFile,
          JSON.stringify({result: 'done', type: 'result'})
        );

        return recordSpawn(spec);
      };

      const flow: AuditFlow = async (session) => {
        const context = flowContext(effects, session.call, {
          auditFolder: session.preflight.auditFolder,
          root: OPTIONS.root,
          state: session.state,
        });
        const sessionOfFix = (round: number): FixSession =>
          ({
            context,
            folder: FIX_FOLDER,
            resultFile: `${FIX_FOLDER}/fixer-result-${String(round)}.json`,
            round,
            securityPaths: [],
          }) as unknown as FixSession;

        await doSecurityWork(sessionOfFix(1));
        await stopLater(sessionOfFix(2), appear, session);
      };

      await expect(runAudit(effects, OPTIONS, flow)).resolves.toBe(3);

      // The file is there and the local record names it.
      expect(eventsOf(effects)).toContain(`"left":["${UNTRACKED}"]`);
      expect(recordOf(effects).reason).toContain(
        'an untracked file (recorded locally) could not be moved'
      );

      const published = [
        ...[...effects.files]
          .filter(([file]) => !file.endsWith('events.jsonl'))
          .map(([, text]) => text),
        ...effects.runs
          .filter((run) => run.command === 'gh' || run.command === 'bash')
          .map((run) => argvOf(run).join(' ')),
        output.stdout,
      ];

      expect(published.join('\n')).not.toContain(UNTRACKED);
    }
  );
});
