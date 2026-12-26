/** A specialist run over the driver's own fix step, and findings that share one line. */
import {runFix} from '../fix.js';
import type {Finding} from '../state.js';
import type {Entries} from './fix-once.js';
import {
  AUDIT,
  fixer,
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import type {ScriptedCall} from './fix-world.js';
import type {Harness} from './run-harness.js';
import {harness} from './run-harness.js';

export const entry = (id: string, disposition: string): Entries[number] => ({
  changed_paths: disposition === 'fixed' ? ['src/a.ts'] : [],
  disposition,
  finding_class: `defect/${id}`,
  reason: 'src/a.ts:3',
});

export type Round = {
  changes?: string[];
  entries: Entries;
  /** Findings the run gains while this fixer works. */
  raises?: Finding[];
};

/** A specialist run over the driver's own fix step, whose fixer answers `rounds` in order. */
export const withRealFix = (
  script: Parameters<typeof harness>[0],
  rounds: Round[]
): Harness & {
  fixerCalls: () => number;
  /** The files the last fixer was told it may claim an earlier repair on. */
  offered: () => string[];
  world: ReturnType<typeof newWorld>;
} => {
  const run = harness(script);
  const world = newWorld({fixChanged: ['src/a.ts']});
  const effects = worldEffects(world);
  const {state} = run.context;
  const {call, specs} = scriptedCalls(
    rounds.map((round): ScriptedCall => (spec) => {
      state.findings.push(...(round.raises ?? []));

      return fixer(world, effects, round)(spec);
    })
  );

  Object.assign(run.context, flowContext(effects, call, {state}));
  run.context.isUnacceptedAuthored = ({id}) => !id.startsWith('accepted#');

  run.steps.runFix = async (context, label, ...rest) => {
    run.log.push(`fix ${label}`);

    return runFix(context, label, ...rest);
  };

  return {
    ...run,
    fixerCalls: () => specs.length,
    offered: () => {
      const {round} = state.fixes.at(-1) ?? {round: 0};
      const file = effects.files.get(`${AUDIT}/fix-${round}/dispositions.json`);
      const {entries} = JSON.parse(file ?? '{"entries": []}') as {
        entries: {earlier_fix_paths?: string[]}[];
      };

      return entries.flatMap((held) => held.earlier_fix_paths ?? []);
    },
    world,
  };
};

export const onOneLine = (overrides: Partial<Finding>): Partial<Finding> => ({
  file: 'src/a.ts',
  line: 3,
  ...overrides,
});
