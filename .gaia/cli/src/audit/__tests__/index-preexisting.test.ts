import {describe, expect, test} from 'vitest';
import path from 'node:path';
import {AuditStop} from '../audit-stop.js';
import {runAudit} from '../index.js';
import type {PreexistingProof} from '../preexisting-check.js';
import {finding as findingWith} from './comment-fixtures.js';
import {
  captureOutput,
  HEAD,
  OPTIONS,
  output,
  passingEffects,
  RECORD,
} from './index-harness.js';

const PROOF: PreexistingProof = {
  base: 'b'.repeat(40),
  edits: [{file: 'src/a.ts', find: '=> 3', replace: '=> 5'}],
  head: HEAD,
  method: 'calls limit()',
  results: {
    base: 'present',
    edited: 'absent',
    empty: 'absent',
    head: 'present',
  },
  script: '# harmless',
};

captureOutput();

describe('runAudit', () => {
  test('a clean run says where a security finding the merge base already has is recorded, and the summary does not', async () => {
    const effects = passingEffects();
    const file = path.join(path.dirname(RECORD), 'security-12.json');

    await expect(
      runAudit(effects, OPTIONS, async (session) => {
        session.state.findings.push(
          findingWith({
            isSecurity: true,
            outcome: 'recorded',
            preexisting: PROOF,
            summary: 'returns the wrong constant',
          })
        );
      })
    ).resolves.toBe(0);

    expect(output.stdout).toBe(
      `1 security finding the merge base already has, recorded and not fixed: ${file}\naudit clean head ${HEAD}\n`
    );
    expect(JSON.parse(effects.files.get(file) ?? '{}')).toMatchObject({
      findings: [{outcome: 'recorded', proof: PROOF}],
    });

    const comment =
      [...effects.files].find(([name]) =>
        name.endsWith('pr-comment.md')
      )?.[1] ?? '';

    expect(comment).toContain('Diverted security findings: 1, 1 not fixed');
    expect(comment).not.toContain('wrong constant');
    expect(comment).not.toContain(PROOF.method);
  });

  test('an interrupted run still counts the findings it recorded and names their proof files', async () => {
    const effects = passingEffects();

    await runAudit(effects, OPTIONS, async (session) => {
      session.state.findings.push(
        findingWith({
          isSecurity: true,
          outcome: 'recorded',
          preexisting: PROOF,
        })
      );

      throw new AuditStop('interrupted', 'rate limited');
    });

    expect(output.stdout).toContain(
      `1 security finding the merge base already has, recorded and not fixed: ${path.join(path.dirname(RECORD), 'security-preexisting-12-*.json')}\n`
    );
  });

  test('a run on accepts counts the findings its parked run recorded', async () => {
    const effects = passingEffects();
    const file = path.join(path.dirname(RECORD), 'security-12.json');

    effects.files.set(
      file,
      JSON.stringify({
        findings: [
          {file: 'src/a.ts', id: 'review#1', proof: PROOF, summary: 'wrong'},
        ],
      })
    );

    await expect(
      runAudit(effects, OPTIONS, async (session) => {
        session.state.accepted = [
          {
            at: '2026-12-08T00:00:00Z',
            finding: {...findingWith({id: 'review#2'}), number: 1},
            reason: 'by design',
          },
        ];
      })
    ).resolves.toBe(0);

    expect(output.stdout).toContain(
      `1 security finding the merge base already has, recorded and not fixed: ${file}\n`
    );
  });
});
