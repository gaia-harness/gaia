import type {LabelEntry} from '../schemas/labels.js';

export type BlockedPresentAction = Extract<
  SyncAction,
  {kind: 'blocked-present'}
>;

/** Which `gh` refusal degraded the run. */
export type DegradeSource = 'read' | 'write';

export type LiveLabel = {color: string; description: string; name: string};

export type SyncAction =
  | {
      carrierCount: null | number;
      countUnavailable: boolean;
      kind: 'blocked-present';
      name: string;
      reason: string;
    }
  | {command: string; kind: 'manual-command'; why: string}
  | {entry: LabelEntry; kind: 'create'}
  | {from: string; kind: 'rename'; registryColor: null | string; to: string}
  | {kind: 'blocked-removed'; name: string}
  | {kind: 'drift-color'; live: LiveLabel; name: string; registryColor: string}
  | {
      kind: 'drift-description';
      live: LiveLabel;
      name: string;
      registryDescription: string;
    }
  | {kind: 'prune'; name: string}
  | {kind: 'unknown'; name: string; suggestedColor: null | string};

/** The plan-affecting flags. `--dry-run` and `--json` are execution-only. */
export type SyncFlags = {
  adopt: boolean;
  adoptPalette: boolean;
  enforceBlocked: boolean;
  pruneDeprecated: boolean;
};

export type SyncPlan = {actions: readonly SyncAction[]; repo: null | string};

/** The `--json` envelope: the plan, plus which refusal degraded the run. */
export type SyncReport = SyncPlan & {degradedAt: DegradeSource | null};
