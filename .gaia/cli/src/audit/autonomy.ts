import path from 'node:path';
import type {AuditState, FlowContext} from './state.js';

/**
 * Reads the autonomy switch and the session's kind in one probe.
 * `isUnattendedAutonomy` needs the switch on and a headless session: a fix then
 * records protected paths. `isUnattended` needs the switch on or a run not
 * started from the terminal CLI, a plain shell included: the pull request then
 * carries the next steps. The entrypoint is read before the library is sourced,
 * so a library that cannot be loaded never reads such a run as attended.
 */
export const autonomyFacts = (
  context: Pick<FlowContext, 'effects' | 'machineryRoot' | 'root'>
): Pick<AuditState, 'isUnattended' | 'isUnattendedAutonomy'> => {
  const probe = context.effects.run(
    'bash',
    [
      '-c',
      '[ "$CLAUDE_CODE_ENTRYPOINT" = cli ] || printf "nonterminal "; . "$1" || exit 1; autonomy_active "$2" && printf active; autonomy_session_headless && printf " headless"; exit 0',
      'autonomy',
      path.join(context.machineryRoot, '.gaia/scripts/autonomy-lib.sh'),
      context.root,
    ],
    {cwd: context.root}
  );
  // Read whatever the exit code: a failed probe has still printed the
  // entrypoint's word.
  const words = probe.stdout.split(' ');

  const isActive = words.includes('active');
  const isHeadless = words.includes('headless');

  return {
    isUnattended: isActive || isHeadless || words.includes('nonterminal'),
    isUnattendedAutonomy: isActive && isHeadless,
  };
};
