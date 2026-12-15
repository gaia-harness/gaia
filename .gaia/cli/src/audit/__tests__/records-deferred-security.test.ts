import {expect, test} from 'vitest';
import {absorbReReport} from '../re-report.js';
import {markRunSecurity, runSecuritySet} from '../run-security.js';
import {finding} from './comment-fixtures.js';
import {fakeEffects, ok} from './fake-effects.js';
import {flowContext} from './fix-world.js';

const deferred = () =>
  finding({
    deferral: {by: 'driver', criterion: 3, reason: 'too far'},
    file: 'src/auth.ts',
    id: 'review#2',
    isFlaggedSecurity: false,
    outcome: 'deferred',
    severity: 'Minor',
  });

test('a deferred Minor a security finding only covers stays deferred once the cover is refuted', () => {
  const minor = deferred();
  const cover = finding({
    file: 'src/auth.ts',
    id: 'review#1',
    isSecurity: true,
    outcome: 'open',
  });
  const findings = [cover, minor];

  markRunSecurity(findings, runSecuritySet(findings));
  expect(minor.isSecurity).toBe(true);

  cover.outcome = 'refuted';
  markRunSecurity(findings, runSecuritySet(findings));

  expect(minor).toMatchObject({
    deferral: {by: 'driver', criterion: 3},
    isSecurity: false,
    outcome: 'deferred',
  });
});

test('a deferred Minor a re-report flags as security is reopened, never left deferred', () => {
  const context = flowContext(fakeEffects({onRun: () => ok('')}), async () => {
    throw new Error('no model call expected');
  });
  const minor = deferred();

  context.state.findings.push(minor);
  absorbReReport(
    context,
    {file: 'src/auth.ts', id: 'review#2', security: true, summary: 'again'},
    undefined
  );

  expect(minor.outcome).toBe('open');
  expect(minor.deferral).toBeUndefined();
});
