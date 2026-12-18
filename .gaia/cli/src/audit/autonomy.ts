import path from 'node:path';
import type {AuditState, FlowContext} from './state.js';

/**
 * Reads the autonomy switch and the session's kind in one probe.
 * `isUnattendedAutonomy` needs the switch on and a headless session: a fix then
 * records protected paths. `isUnattended` needs the switch on or no interactive
 * session, a plain shell included: the comments then carry the next steps,
 * since no session asks.
 */
export const autonomyFacts = (
  context: Pick<FlowContext, 'effects' | 'machineryRoot' | 'root'>
): Pick<AuditState, 'isUnattended' | 'isUnattendedAutonomy'> => {
  const probe = context.effects.run(
    'bash',
    [
      '-c',
      '. "$1" || exit 1; autonomy_active "$2" && printf active; autonomy_session_headless && printf " headless"; [ -n "$CLAUDE_CODE_ENTRYPOINT" ] || printf " sessionless"; exit 0',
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
    isUnattended: isActive || isHeadless || words.includes('sessionless'),
    isUnattendedAutonomy: isActive && isHeadless,
  };
};
