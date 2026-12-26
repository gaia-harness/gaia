/** A gate run over a scripted change. */
import {
  flowContext,
  newWorld,
  scriptedCalls,
  worldEffects,
} from './fix-world.js';
import type {World} from './fix-world.js';

/** `auditChanged` is the whole audited change; else what the fix changed. */
export const gateIn = (
  changed: string[],
  {
    isMaintainerRepo = false,
    ...overrides
  }: Partial<Pick<World, 'auditChanged' | 'gate'>> & {
    isMaintainerRepo?: boolean;
  } = {}
) => {
  const world = newWorld({auditChanged: changed, changed, ...overrides});
  const effects = worldEffects(world);
  const context = flowContext(effects, scriptedCalls([]).call, {
    isMaintainerRepo,
  });

  return {context, effects, world};
};
