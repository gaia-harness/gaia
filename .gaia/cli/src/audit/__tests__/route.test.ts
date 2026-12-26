import {expect, test} from 'vitest';
import type {ProcessResult} from '../../util/run-process.js';
import {routeAudit} from '../route.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

const flowContext = (effects: FakeEffects): FlowContext => ({
  auditFolder: '/main/.gaia/local/runs/feat/x/audit/t',
  base: 'base-sha',
  branch: 'feat/x',
  briefFile: '/main/.gaia/local/runs/feat/x/audit/t/brief.md',
  call: async () => {
    throw new Error('no model call expected');
  },
  effects,
  hasRequirements: true,
  isMaintainerRepo: false,
  isUnattendedAutonomy: false,
  machineryRoot: '/machinery',
  mainRoot: '/main',
  pr: 12,
  preAuditHead: 'head-sha',
  root: '/tree',
  runFolder: '/main/.gaia/local/runs/feat/x',
  state: emptyAuditState(),
  temporaryRoot: '/tmp-root',
});

const answering =
  (classifier: ProcessResult, changed: ProcessResult = ok('')) =>
  (call: RunCall): ProcessResult | undefined => {
    if (call.command === 'bash') return classifier;
    if (call.command === 'git') return changed;

    return undefined;
  };

const route = (classifier: ProcessResult, changed?: ProcessResult) => {
  const effects = fakeEffects({onRun: answering(classifier, changed)});

  return {effects, result: routeAudit(flowContext(effects))};
};

test('a light classifier line with only web app paths routes light and runs the trusted router copy', () => {
  const {effects, result} = route(
    ok('light\tquick-eligible\n'),
    ok('apps/web/app/components/card/index.tsx\napps/web/app/notes.md\n')
  );

  expect(result).toEqual({reason: 'quick-eligible', route: 'light'});
  expect(effects.runs.map(({args, command}) => [command, ...args])).toEqual([
    [
      'bash',
      '/machinery/.gaia/scripts/audit-light-route.sh',
      '--root',
      '/tree',
      '--first-dispatch',
      '--base',
      'base-sha',
    ],
    [
      'git',
      '-C',
      '/tree',
      'diff',
      '--name-only',
      '--no-renames',
      'base-sha...HEAD',
    ],
  ]);
});

test('a not-light classifier line routes specialist with its reason', () => {
  expect(route(ok('full\tover-cap\n')).result).toEqual({
    reason: 'over-cap',
    route: 'specialist',
  });
});

test('a classifier error routes specialist and says why', () => {
  expect(route(fail('boom', 2)).result).toEqual({
    reason: 'the route classifier exited 2',
    route: 'specialist',
  });
});

test.each([
  ['an unknown decision', 'maybe\tquick-eligible\n'],
  ['no reason', 'light\n'],
  ['an extra field', 'light\tquick-eligible\textra\n'],
  ['two lines', 'light\tquick-eligible\nfull\tover-cap\n'],
  ['no output', ''],
])('an unparseable classifier line (%s) routes specialist', (_name, stdout) => {
  expect(route(ok(stdout)).result).toEqual({
    reason: 'the route classifier printed an unreadable line',
    route: 'specialist',
  });
});

test('light from the classifier with a path outside the web app routes specialist naming the path', () => {
  expect(
    route(
      ok('light\tquick-eligible\n'),
      ok('apps/web/app/notes.md\n.gaia/scripts/x.sh\n')
    ).result
  ).toEqual({
    reason: '.gaia/scripts/x.sh is outside the web app',
    route: 'specialist',
  });
});

test('light from the classifier with unreadable changed paths routes specialist', () => {
  expect(route(ok('light\tquick-eligible\n'), fail()).result).toEqual({
    reason: 'the changed paths could not be read',
    route: 'specialist',
  });
});

test('light from the classifier with no changed path routes specialist', () => {
  expect(route(ok('light\tquick-eligible\n'), ok('')).result).toEqual({
    reason: 'the branch changes no path',
    route: 'specialist',
  });
});
