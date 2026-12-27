import type {CallResult, CallSpec} from '../model.js';
import type {FlowContext} from '../state.js';
import {emptyAuditState} from '../state.js';
import type {FakeEffects, RunCall} from './fake-effects.js';
import {fail, fakeEffects, ok} from './fake-effects.js';

export const element = (route: string, extra: object = {}): object => ({
  artifact: null,
  file: 'a.test.ts',
  firstLine: 5,
  fullName: 'does a thing',
  route,
  signal: 'test',
  ...extra,
});

export const setup = (options: {
  /** The evaluator commits, moving HEAD. */
  isCommitting?: boolean;
  recordExit?: number;
  /** An exit code fails the step; a string is its raw stdout. */
  routes: (number | object[] | string)[];
}): {
  calls: Omit<CallSpec, 'deadlineSeconds'>[];
  context: FlowContext;
  effects: FakeEffects;
  verbs: string[];
} => {
  const verbs: string[] = [];
  const routes = [...options.routes];
  let head = 'a'.repeat(40);
  const effects = fakeEffects({
    onRun: (call: RunCall) => {
      if (call.command === 'git') {
        if (call.args.includes('--show-current')) return ok('feat/x\n');

        if (call.args.includes('log')) return ok(`${2 ** 31}\n`);

        return call.args.includes('HEAD') ? ok(`${head}\n`) : ok();
      }

      const verb = call.args[1] ?? '';

      verbs.push(verb);

      if (verb === 'route') {
        const next = routes.shift() ?? [];

        if (typeof next === 'string') return ok(next);

        return typeof next === 'number' ?
            fail('extractor refused', next)
          : ok(JSON.stringify(next));
      }

      if (verb === 'record' && options.recordExit !== undefined) {
        return fail('missing verdict', options.recordExit);
      }

      return ok();
    },
  });
  const calls: Omit<CallSpec, 'deadlineSeconds'>[] = [];

  effects.files.set(
    '/machinery/.gaia/audit/prompts/worthiness.md',
    'Verdict file: {{VERDICT_FILE}} (a JSON file)\n{{TESTS}}\n'
  );

  const context: FlowContext = {
    auditFolder: '/audit',
    base: 'base',
    branch: 'feat/x',
    briefFile: '/brief.md',
    call: async (spec) => {
      calls.push(spec);

      if (options.isCommitting) head = 'b'.repeat(40);

      return {
        isOk: true,
        isRateLimited: false,
        record: {} as CallResult['record'],
        result: '',
        structured: undefined,
      };
    },
    effects,
    hasRequirements: true,
    isMaintainerRepo: true,
    isUnattendedAutonomy: false,
    machineryRoot: '/machinery',
    mainRoot: '/main',
    pr: 7,
    preAuditHead: 'a'.repeat(40),
    root: '/tree',
    runFolder: '/run',
    state: emptyAuditState(),
    temporaryRoot: '/tmp-root',
  };

  return {calls, context, effects, verbs};
};
