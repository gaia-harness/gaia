/**
 * The flow `gaia audit run` runs after preflight: the brief, then the slim
 * flow, or with `--full` the bounded review, fix, gates and CI wait.
 */
import path from 'node:path';
import {MAINTAINER_MARKER_PATH} from '../fitness/rules/line-limit.js';
import {buildBrief} from './brief.js';
import {releaseExcluded} from './fix-commit.js';
import {runFlow} from './run.js';
import {runSlimFlow} from './slim.js';
import type {FlowContext} from './state.js';
import {git} from './step-helpers.js';
import type {AuditFlow} from './index.js';

// Read at the merge base, like the rest of the machinery: a branch that
// deleted the marker would otherwise audit itself without the maintainer
// checklists and gate steps.
const isMaintainerRepository = (
  context: Pick<FlowContext, 'base' | 'effects' | 'root'>
): boolean =>
  git(context, 'cat-file', '-e', `${context.base}:${MAINTAINER_MARKER_PATH}`)
    .exitCode === 0;

const isUnattendedAutonomy = (
  context: Pick<FlowContext, 'effects' | 'machineryRoot' | 'root'>
): boolean =>
  context.effects.run(
    'bash',
    [
      '-c',
      '. "$1" && autonomy_active "$2" && autonomy_session_headless',
      'autonomy',
      path.join(context.machineryRoot, '.gaia/scripts/autonomy-lib.sh'),
      context.root,
    ],
    {cwd: context.root}
  ).exitCode === 0;

/** Builds the brief and the flow context, then runs the slim or the full flow. */
export const auditFlow: AuditFlow = async (session) => {
  const {call, effects, options, preflight, state} = session;
  const brief = await buildBrief(
    {
      auditFolder: preflight.auditFolder,
      effects,
      machineryRoot: preflight.machineryRoot,
      mainRoot: options.mainRoot,
      pr: options.pr,
      root: options.root,
      runFolder: preflight.runFolder,
    },
    call
  );

  state.requirements = brief.requirements;
  state.sources = brief.sources;

  const roots = {
    base: preflight.base,
    effects,
    machineryRoot: preflight.machineryRoot,
    root: options.root,
  };

  const context: FlowContext = {
    ...roots,
    auditFolder: preflight.auditFolder,
    briefFile: brief.briefFile,
    call,
    hasRequirements: brief.requirements.length > 0,
    isMaintainerRepo: isMaintainerRepository(roots),
    isUnattendedAutonomy: isUnattendedAutonomy(roots),
    mainRoot: options.mainRoot,
    pr: options.pr,
    preAuditHead: preflight.preAuditHead,
    runFolder: preflight.runFolder,
    state,
  };

  try {
    await (options.isFull ? runFlow(context) : runSlimFlow(context));
  } finally {
    releaseExcluded(context);
  }
};
