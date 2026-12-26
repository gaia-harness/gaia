import {describe, expect, test} from 'vitest';
import {AuditStop} from '../audit-stop.js';
import {acceptableStopping, parkOnLeftovers} from '../leftover-settle.js';
import {markRunSecurity, runSecuritySet} from '../run-security.js';
import type {Finding} from '../state.js';
import {
  finding,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';

const settledConflict = (): Finding =>
  finding({
    challenger: 'requirement-conflict',
    id: 'review#2',
    isFlaggedSecurity: false,
    isPrecedenceSettled: true,
    outcome: 'disputed',
    refutation: {by: 'Requirements', reason: 'the other side wins'},
  });

const withSecurityInItsFile = (settled: Finding) => {
  const context = flowContext(worldEffects(newWorld()), scriptedCalls([]).call);
  const security = finding({
    isFlaggedSecurity: true,
    isSecurity: true,
    outcome: 'recorded',
    severity: 'Minor',
  });

  context.state.findings.push(settled, security);
  markRunSecurity(
    context.state.findings,
    runSecuritySet(context.state.findings)
  );

  return {context, security};
};

describe('a conflict settled by precedence whose file takes the security mark', () => {
  test('stays disputed, so no challenger or fixer takes it up, and parks while the mark holds', () => {
    const settled = settledConflict();
    const {context} = withSecurityInItsFile(settled);

    expect(settled).toMatchObject({isSecurity: true, outcome: 'disputed'});

    const stop = (() => {
      try {
        parkOnLeftovers(context);
      } catch (error) {
        return error;
      }

      return undefined;
    })();

    expect(stop).toBeInstanceOf(AuditStop);
    expect((stop as AuditStop).stopping).toContain(settled);
  });

  test('is offered for accept by a park on another finding', () => {
    const settled = settledConflict();
    const {context} = withSecurityInItsFile(settled);
    const other = finding({file: 'src/other.ts', id: 'review#3'});

    expect(
      acceptableStopping([other], [...context.state.findings, other])
    ).toContain(settled);
  });

  test('keeps its ruling and does not park once a refute ends the cover, before the marks are recomputed', () => {
    const settled = settledConflict();
    const {context, security} = withSecurityInItsFile(settled);

    security.outcome = 'refuted';

    expect(() => {
      parkOnLeftovers(context);
    }).not.toThrow();
    expect(settled).toMatchObject({
      isPrecedenceSettled: true,
      outcome: 'disputed',
      refutation: {by: 'Requirements', reason: 'the other side wins'},
    });
  });

  test('a later stage that reopens it keeps it open when the cover ends', () => {
    const settled = settledConflict();
    const {context, security} = withSecurityInItsFile(settled);

    settled.outcome = 'open';
    security.outcome = 'refuted';
    markRunSecurity(
      context.state.findings,
      runSecuritySet(context.state.findings)
    );

    expect(settled.outcome).toBe('open');
    expect(() => {
      parkOnLeftovers(context);
    }).toThrow(AuditStop);
  });
});
