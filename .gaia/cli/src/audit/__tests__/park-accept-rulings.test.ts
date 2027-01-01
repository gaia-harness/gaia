import {describe, expect, test} from 'vitest';
import {earlierAccepts, numberStopping} from '../accept.js';
import {auditFlow} from '../audit-flow.js';
import {emptyAuditState} from '../state.js';
import {fail, fakeEffects, ok} from './fake-effects.js';
import {
  acceptContext,
  BASE,
  finding,
  OTHER_HEAD,
  parked,
  published,
  RECORDS,
  seedAccepts,
  STOPPING,
} from './park-accept-world.js';
import {FOLDER, HEAD, isGh} from './publish-world.js';

describe('accepts', () => {
  test('on another head become rulings, never clearing it', () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.command === 'find' ?
          ok(
            `${RECORDS}/accept-${HEAD}.json\n${RECORDS}/accept-${OTHER_HEAD}.json\n`
          )
        : undefined,
    });

    seedAccepts(effects, HEAD, [1]);
    seedAccepts(effects, OTHER_HEAD, [2]);

    expect(
      earlierAccepts(acceptContext(effects), OTHER_HEAD).map(
        ({reason}) => reason
      )
    ).toEqual(['reason 1']);
  });

  test('a partial accept on the parked head enters the rerun brief as a ruling', async () => {
    // An empty PR description and no captures, so no distiller call runs.
    const effects = fakeEffects({
      onRun: (call) =>
        isGh(call, 'pr', 'view') ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : undefined,
    });

    effects.files.set(
      STOPPING,
      JSON.stringify({
        base: BASE,
        findings: numberStopping(parked.stoppingFindings),
        head: HEAD,
        isEveryStageRun: true,
        pr: 12,
        schema: 1,
      })
    );
    seedAccepts(effects, HEAD, [2]);

    // The run stops at the review step, after the brief is written.
    await expect(
      auditFlow({
        call: () => {
          throw new Error('stop here');
        },
        effects,
        options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
        preflight: {
          auditFolder: FOLDER,
          base: 'b'.repeat(40),
          machineryRoot: '/machinery',
          preAuditHead: HEAD,
          runFolder: '/main/.gaia/local/runs/feat/x',
        },
        state: emptyAuditState(),
      } as unknown as Parameters<typeof auditFlow>[0])
    ).rejects.toThrow('cannot read the review-brief prompt');

    // The review reads the brief for a ruling alone, with no requirement.
    expect(effects.files.get(`${FOLDER}/brief.md`)).toContain(
      'Their reason: reason 2'
    );
  });

  test('a rerun from another merge base than the park reviewed from clears nothing and goes to review', async () => {
    // An empty PR description and no captures, so no distiller call runs.
    const effects = fakeEffects({
      onRun: (call) =>
        isGh(call, 'pr', 'view') ?
          ok(JSON.stringify({body: '', closingIssuesReferences: []}))
        : undefined,
    });

    // The stopping file as the park itself wrote it, reviewed from BASE.
    effects.files.set(STOPPING, published(parked).files.get(STOPPING) ?? '');
    seedAccepts(effects, HEAD, [1, 2]);

    const state = emptyAuditState();

    await expect(
      auditFlow({
        call: () => {
          throw new Error('stop here');
        },
        effects,
        options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
        preflight: {
          auditFolder: FOLDER,
          base: 'd'.repeat(40),
          machineryRoot: '/machinery',
          preAuditHead: HEAD,
          runFolder: '/main/.gaia/local/runs/feat/x',
        },
        state,
      } as unknown as Parameters<typeof auditFlow>[0])
    ).rejects.toThrow('cannot read the review-brief prompt');

    expect(state.accepted).toEqual(emptyAuditState().accepted);
  });

  test.each([
    ['the parked head', HEAD],
    ['an earlier head', OTHER_HEAD],
  ])(
    'a security accept on %s puts none of its location, summary or reason in the brief',
    async (_case, acceptHead) => {
      const stopping = numberStopping([
        finding({
          file: 'src/auth/session-token.ts',
          id: 'review#1',
          isSecurity: true,
          line: 41,
          severity: 'Critical',
          summary: 'the session token is compared without constant time',
        }),
        finding({id: 'review#2'}),
        // Never accepted, so the park is not settled and the brief is written.
        finding({file: 'src/c.ts', id: 'review#3', severity: 'Minor'}),
      ]);
      const securityReason = 'the gateway already rate limits token guesses';
      const accepts = JSON.stringify({
        accepted: [
          {
            at: '2026-12-08T00:00:00Z',
            finding: stopping[0],
            reason: securityReason,
          },
          {
            at: '2026-12-08T00:00:00Z',
            finding: stopping[1],
            reason: 'ids are never null here',
          },
        ],
        head: acceptHead,
        pr: 12,
        schema: 1,
      });
      // An empty PR description and no captures, so no distiller call runs.
      const effects = fakeEffects({
        onRun: (call) => {
          if (isGh(call, 'pr', 'view')) {
            return ok(JSON.stringify({body: '', closingIssuesReferences: []}));
          }

          return call.command === 'find' ?
              ok(`${RECORDS}/accept-${acceptHead}.json\n`)
            : undefined;
        },
      });

      effects.files.set(
        STOPPING,
        JSON.stringify({
          base: BASE,
          findings: stopping,
          head: HEAD,
          isEveryStageRun: true,
          pr: 12,
          schema: 1,
        })
      );
      effects.files.set(`${RECORDS}/accept-${acceptHead}.json`, accepts);

      // The run stops at the review step, after the brief is written.
      await expect(
        auditFlow({
          call: () => {
            throw new Error('stop here');
          },
          effects,
          options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
          preflight: {
            auditFolder: FOLDER,
            base: BASE,
            machineryRoot: '/machinery',
            preAuditHead: HEAD,
            runFolder: '/main/.gaia/local/runs/feat/x',
          },
          state: emptyAuditState(),
        } as unknown as Parameters<typeof auditFlow>[0])
      ).rejects.toThrow('cannot read the review-brief prompt');

      const brief = effects.files.get(`${FOLDER}/brief.md`);

      // The other accept of the same file shows the accepts reached the brief.
      expect(brief).toContain('ids are never null here');
      expect(brief).not.toContain('src/auth/session-token.ts');
      expect(brief).not.toContain(
        'the session token is compared without constant time'
      );
      expect(brief).not.toContain(securityReason);
    }
  );

  // The hook that records an accept, the guard that keeps Claude from scheduling
  // the line, the libraries they load and the settings that register them: each
  // runs from the audited branch's own tree.
  test.each([
    '.claude/hooks/audit-loop-grant.sh',
    '.claude/hooks/block-scheduled-audit-line.sh',
    '.claude/hooks/lib/audit-park-accept.sh',
    '.claude/hooks/lib/jq-availability.sh',
    '.claude/settings.json',
    'apps/web/.claude/settings.json',
    '.gaia/scripts/audit-key-lib.sh',
    '.gaia/scripts/audit-loop-state-lib.sh',
    '.gaia/scripts/audit-triage-lib.sh',
    '.gaia/scripts/branch-authorship-lib.sh',
    '.gaia/scripts/branch-name-lib.sh',
    '.gaia/scripts/context-checkpoint-lib.sh',
    '.gaia/scripts/exclusive-lock-lib.sh',
    '.gaia/scripts/main-root-lib.sh',
    '.gaia/scripts/session-id-lib.sh',
  ])(
    'a pull request that changes %s has no accept clear its parked head or enter its brief',
    async (changed) => {
      const effects = fakeEffects({
        onRun: (call) => {
          if (isGh(call, 'pr', 'view')) {
            return ok(JSON.stringify({body: '', closingIssuesReferences: []}));
          }

          if (call.command === 'find') {
            return ok(`${RECORDS}/accept-${OTHER_HEAD}.json\n`);
          }

          // Git as it answers when the pull request changes this one file: a
          // diff limited to other paths comes back empty.
          const paths = call.args.slice(call.args.indexOf('--') + 1);
          const isSeen =
            call.args.includes('diff') &&
            (!call.args.includes('--') ||
              paths.some(
                (entry) => changed === entry || changed.startsWith(`${entry}/`)
              ));

          if (!isSeen) return undefined;

          // Only a quiet diff reports a change through its exit code.
          return call.args.includes('--quiet') ? fail('') : ok(`${changed}\n`);
        },
      });

      effects.files.set(STOPPING, published(parked).files.get(STOPPING) ?? '');
      // Every finding accepted on the parked head, and one on an earlier head.
      seedAccepts(effects, HEAD, [1, 2]);
      seedAccepts(effects, OTHER_HEAD, [1]);

      const state = emptyAuditState();

      // Reaching the review step is what shows the head was not cleared.
      await expect(
        auditFlow({
          call: () => {
            throw new Error('stop here');
          },
          effects,
          options: {isSpecialist: false, mainRoot: '/main', pr: 12, root: '/x'},
          preflight: {
            auditFolder: FOLDER,
            base: BASE,
            machineryRoot: '/machinery',
            preAuditHead: HEAD,
            runFolder: '/main/.gaia/local/runs/feat/x',
          },
          state,
        } as unknown as Parameters<typeof auditFlow>[0])
      ).rejects.toThrow('cannot read the review');

      expect(state.accepted).toEqual(emptyAuditState().accepted);
      expect(state.everyAccept).toBeUndefined();
      // Read all the same, to keep a security one's words out of the summary.
      expect(state.withheldAccepts).toHaveLength(3);

      const brief = effects.files.get(`${FOLDER}/brief.md`);

      expect(brief).toBeDefined();
      expect(brief).not.toContain('reason 1');
      expect(brief).not.toContain('reason 2');
    }
  );
});
