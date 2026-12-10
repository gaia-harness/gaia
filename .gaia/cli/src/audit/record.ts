/** The verdict record, one per audited head: its shape and where it lives. */
import {z} from 'zod';
import path from 'node:path';
import {
  auditTiers,
  recordFindingSchema,
  recordRoutes,
  recordVerdicts,
} from './state.js';

/**
 * The verdict record, one per audited head. Its fields are snake_case for a
 * jq reader.
 */
export const auditRecordSchema = z.strictObject({
  /** The findings a person accepted as by design, when that cleared the head. */
  accepted: z.array(z.object({id: z.string(), reason: z.string()})).optional(),
  /** The head a delta or prose run reviewed changes since. */
  ancestor: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  audit_folder: z.string(),
  base: z.string(),
  /** The run's model cost in USD, as the summary comment prices it. */
  cost_usd: z.number().nonnegative().optional(),
  /** The bundle that wrote the record; the merge gate requires the main checkout's. */
  driver: z.string(),
  /**
   * The non-security findings for the next run to re-check: those still
   * standing, plus the claimed-fixed ones when a fix commit went unread.
   */
  findings: z.array(recordFindingSchema).optional(),
  /** `reviewed` is false because a fix commit after the last review went unread. */
  fix_unreviewed: z.boolean().optional(),
  head: z.string().regex(/^[0-9a-f]{40}$/),
  pr: z.number().int().positive(),
  /** A PR review ran on this head or on an ancestor record this run built on. */
  pr_reviewed: z.boolean().optional(),
  /**
   * The head the last PR review in that chain read; the next one starts there,
   * even when newer records ran none.
   */
  pr_reviewed_head: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  reason: z.string(),
  /**
   * A review of this head finished, a prose run that built on one passed, or
   * the flow ran every stage or parked after fix commits its last review never
   * read; `reviewed_head` then names the head that review read. The next run
   * audits in full from a record without it.
   */
  reviewed: z.boolean().optional(),
  /**
   * The head the last review read, when fix commits after it went unread: the
   * next run's delta starts here, so it reads them.
   */
  reviewed_head: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  route: z.literal(recordRoutes),
  route_reason: z.string(),
  schema: z.literal(1),
  /**
   * The run parked on an unfixed security finding, ended with a security fix
   * no review read, or could not clear a park an earlier run recorded on this
   * head: the next run audits in full.
   */
  security_park: z.boolean().optional(),
  tier: z.literal(auditTiers).optional(),
  verdict: z.literal(recordVerdicts),
  written_at: z.iso.datetime(),
});

export type AuditRecord = z.infer<typeof auditRecordSchema>;

/**
 * The fields park detection reads. Loose, so a record another driver wrote with
 * more fields still shows its park.
 */
export const auditParkSchema = z.object({
  head: z.string(),
  pr: z.number(),
  reviewed: z.boolean().optional(),
  security_park: z.boolean().optional(),
  verdict: z.string(),
  written_at: z.string(),
});

/** The directory of records, which Claude's tools cannot write. */
export const recordDirectory = (mainRoot: string): string =>
  path.join(mainRoot, '.gaia/local/protected/audit');
