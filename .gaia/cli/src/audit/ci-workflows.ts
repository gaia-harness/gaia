/**
 * The workflows a ruleset requires, which GitHub counts as required but lists
 * with no required check. Each joins the required names under its file,
 * `<owner>/<repo>/<path>`, and its newest run on the commit, if any, is its
 * one row.
 */
import path from 'node:path';
import {runBounded} from './bounded-run.js';
import type {FlowContext} from './state.js';
import {GH_TIMEOUT_SECONDS} from './step-helpers.js';

/** What the CI reads need, which the preflight has before any flow starts. */
export type CiReadContext = Pick<
  FlowContext,
  'effects' | 'machineryRoot' | 'pr' | 'root'
>;

/** The wait script's library, so what a branch requires has one reader. */
export const requiredLibrary = ({
  machineryRoot,
}: Pick<FlowContext, 'machineryRoot'>): string =>
  path.join(machineryRoot, '.gaia/scripts/pr-wait-merge-green-lib.sh');

// The second form stands in for a host repository gh cannot open.
const REQUIRED_WORKFLOW =
  /^(?:[^\s/]+\/[^\s/]+|repository \d+)\/\.github\/workflows\/[^/]+$/;

export const isRequiredWorkflow = (name: string): boolean =>
  REQUIRED_WORKFLOW.test(name);

/**
 * The newest run on `sha` of each workflow among `required`, one JSON line
 * each in the shape of a check run; undefined when the read fails.
 */
export const readWorkflowRuns = (
  context: Pick<FlowContext, 'effects' | 'machineryRoot' | 'root'>,
  sha: string,
  required: readonly string[]
): string | undefined => {
  const workflows = required.filter((name) => isRequiredWorkflow(name));

  if (workflows.length === 0) return '';

  // The library's gh runs as a grandchild, so only a group stop bounds it.
  const read = runBounded(context, GH_TIMEOUT_SECONDS, [
    'bash',
    '-c',
    'REPO=""; . "$1" && REQUIRED_WORKFLOWS="$3" && read_required_workflow_runs "$2"',
    'read-workflow-runs',
    requiredLibrary(context),
    sha,
    workflows.join('\n'),
  ]);

  return read.exitCode === 0 ? read.stdout : undefined;
};
