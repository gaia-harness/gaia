/**
 * The specialist audit's route: `light` only when the quick classifier clears
 * the whole branch and every changed path is in the web app; anything it
 * cannot establish is `specialist`, because a wrong `light` skips the
 * challengers, the fix reviews after the review's fix, and the PR review.
 */
import path from 'node:path';
import type {FlowContext} from './state.js';

type Route = {reason: string; route: 'light' | 'specialist'};

const ROUTER_SCRIPT = '.gaia/scripts/audit-light-route.sh';

// The classifier's not-light answer: the script is shared with the
// per-member router, whose word it keeps.
const CLASSIFIER_NOT_LIGHT = 'full';

// The classifier reads only web app paths; a path outside them it never
// judged, so the route cannot be light whatever it printed.
const WEB_APP_PREFIX = 'apps/web/';

const specialist = (reason: string): Route => ({
  reason,
  route: 'specialist',
});

/** Decides the audit's route from the classifier and the branch's changed paths. */
export const routeAudit = (context: FlowContext): Route => {
  const {base, effects, machineryRoot, root} = context;
  const routed = effects.run('bash', [
    path.join(machineryRoot, ROUTER_SCRIPT),
    '--root',
    root,
    '--first-dispatch',
    '--base',
    base,
  ]);

  if (routed.exitCode !== 0) {
    return specialist(`the route classifier exited ${routed.exitCode}`);
  }

  const lines = routed.stdout.trim().split('\n');
  const [decision, reason, ...rest] = (lines[0] ?? '').split('\t');

  if (
    lines.length !== 1 ||
    rest.length > 0 ||
    (decision !== CLASSIFIER_NOT_LIGHT && decision !== 'light') ||
    reason === undefined ||
    reason === ''
  ) {
    return specialist('the route classifier printed an unreadable line');
  }

  if (decision === CLASSIFIER_NOT_LIGHT) return specialist(reason);

  const changed = effects.run('git', [
    '-C',
    root,
    'diff',
    '--name-only',
    '--no-renames',
    `${base}...HEAD`,
  ]);

  if (changed.exitCode !== 0) {
    return specialist('the changed paths could not be read');
  }

  const paths = changed.stdout.split('\n').filter((line) => line !== '');
  const outside = paths.find(
    (changedPath) => !changedPath.startsWith(WEB_APP_PREFIX)
  );

  if (paths.length === 0) return specialist('the branch changes no path');

  if (outside !== undefined) {
    return specialist(`${outside} is outside the web app`);
  }

  return {reason, route: 'light'};
};
