import type {RunCall} from './fake-effects.js';
import {argvOf} from './fake-effects.js';

export type View = {
  active_lower_bound?: boolean;
  active_seconds?: number;
  first_spend_at?: string;
  hooks_registered?: boolean;
  key: null | string;
  lower_bound?: boolean;
  sum?: {total: number; unpriced: string[]; usd: null | number};
  unflushed?: boolean;
};

export const isUsage = (call: RunCall): boolean => argvOf(call)[2] === 'pr';

export const isHeadBranchView = (call: RunCall): boolean =>
  call.args.includes('headRefName,isCrossRepository');

// A call that was killed, so it reported neither usage nor a cost.
export const CALL = {
  cliCostUsd: 0,
  exitCode: 143,
  kind: 'review',
  label: 'Review',
  model: 'opus',
  sessionId: 'child-a',
  step: 'review-1',
  usageByModel: {},
  wallSeconds: 1,
};

export const TABLE_HEAD = `| Step | Cost | Active | Wall clock |
|---|---:|---:|---:|`;
