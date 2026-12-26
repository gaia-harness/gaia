import type {FlowSteps} from '../flow-steps.js';
import type {Finding, FlowContext} from '../state.js';
import {fakeEffects, ok} from './fake-effects.js';
import {flowContext, proveNothing} from './fix-world.js';
import {sideBySideSteps} from './side-by-side-steps.js';

// Lines 3 and 4 are the pull request's own; the others stood before it.
const PAGE_LINES = [
  'An older claim.',
  'An older line.',
  'A new claim',
  'on two lines.',
];
const PAGE_DIFF = '@@ -3,0 +3,2 @@\n+A new claim\n+on two lines.\n';

const uncommitted = {after: 'h', before: 'h', heldOut: [], isCommitted: false};

export const harness = (
  found: readonly Finding[],
  {
    diff = PAGE_DIFF,
    stateDiff = '',
    whileCi = false,
  }: {diff?: string; stateDiff?: string; whileCi?: boolean} = {}
): {context: FlowContext; log: string[]; steps: FlowSteps} => {
  const log: string[] = [];
  const context = flowContext(
    fakeEffects({
      onRun: ({args}) => {
        if (args.includes('show')) return ok(PAGE_LINES.join('\n'));
        if (!args.includes('--unified=0')) return undefined;

        // As git does, leave the state file out only when the call excludes it.
        return ok(
          args.includes(':(top,exclude)wiki/.state.json') ? diff : (
            `${diff}${stateDiff}`
          )
        );
      },
    }),
    async () => {
      throw new Error('no model call');
    }
  );
  const steps: FlowSteps = {
    ...sideBySideSteps(() => steps),
    challengeFindings: async () => {},
    checkDirection: async () => {},
    judgeFinding: async () => {
      throw new Error('nothing to judge');
    },
    recordPreexisting: proveNothing,
    repairFinalGate: async () => uncommitted,
    routeAudit: () => ({reason: 'test', route: 'specialist'}),
    runFix: async () => uncommitted,
    runOracles: async () => '',
    runProseCheck: async () => {
      if (!whileCi) context.state.findings.push(...found);

      return undefined;
    },
    runPrReview: async () => [],
    runReview: async () => [],
    runWorthiness: async () => {},
    waitForCi: async () => {
      log.push('ci');

      if (whileCi) context.state.findings.push(...found);

      return {kind: 'green'};
    },
  };

  return {context, log, steps};
};
