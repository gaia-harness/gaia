import type {CallSpec} from '../model.js';

/** What one child does: prints its stream and exits, or prints it and never ends. */
export type Child = {
  exitCode?: number;
  hangs?: boolean;
  /** An untracked file it leaves in the tree. */
  leaves?: string;
  prints?: object[];
};

export const FOLDER = '/audit';

export const SPEC = {
  kind: 'judge',
  label: 'Judge',
  prompt: 'rule on it',
  shape: 'readOnly',
  step: 'judge-1',
} as const satisfies Omit<CallSpec, 'deadlineSeconds'>;

export const START = new Date('2026-12-25T00:00:00Z');

export const answers = (result: string): Child => ({
  prints: [
    {session_id: 's', subtype: 'init', type: 'system'},
    {result, session_id: 's', type: 'result'},
  ],
});

/** A refusal by a rate limit that ends `seconds` from now; with none, one that names no end. */
export const limited = (seconds?: number): Child => ({
  exitCode: 1,
  prints: [
    ...(seconds === undefined ?
      []
    : [
        {
          rate_limit_info: {
            resetsAt: START.getTime() / 1000 + seconds,
            status: 'rejected',
          },
          type: 'rate_limit_event',
        },
      ]),
    {api_error_status: 429, is_error: true, result: '', type: 'result'},
  ],
});
