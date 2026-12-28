/** What one requirement-break audit is run with. */
import type {CallResult} from '../model.js';
import type {RecordFinding} from '../record.js';

export type Run = {
  briefReply?: Partial<CallResult>;
  /** A finding an earlier run's record holds. */
  carried?: RecordFinding;
  changes?: string[];
  flow: 'default' | 'specialist';
  /** The challenger answers each finding with a downgrade to Minor. */
  isDowngrading?: boolean;
  raws: Record<string, unknown>[];
};
