import path from 'node:path';
import type {AuditState, FlowContext} from './state.js';

/**
 * The autonomy switch's state and whether the session is headless, from one
 * probe: a fix records protected paths only when both hold, while a park
 * comments on the PR when either does, since then no person reads the
 * session.
 */
export const autonomyFacts = (
  context: Pick<FlowContext, 'effects' | 'machineryRoot' | 'root'>
): Pick<AuditState, 'isUnattended' | 'isUnattendedAutonomy'> => {
  const probe = context.effects.run(
    'bash',
    [
      '-c',
      '. "$1" || exit 1; autonomy_active "$2" && printf active; autonomy_session_headless && printf " headless"; exit 0',
      'autonomy',
      path.join(context.machineryRoot, '.gaia/scripts/autonomy-lib.sh'),
      context.root,
    ],
    {cwd: context.root}
  );
  const words = probe.exitCode === 0 ? probe.stdout.split(' ') : [];

  const isActive = words.includes('active');
  const isHeadless = words.includes('headless');

  return {
    isUnattended: isActive || isHeadless,
    isUnattendedAutonomy: isActive && isHeadless,
  };
};
