/** The verdict record, one per audited head: its shape and where it lives. */
import {z} from 'zod';
import path from 'node:path';
import {recordRoutes, recordVerdicts} from './state.js';

/**
 * The verdict record, one per audited head. Its fields are snake_case for a
 * jq reader.
 */
export const auditRecordSchema = z.strictObject({
  /** The findings a person accepted as by design, when that cleared the head. */
  accepted: z.array(z.object({id: z.string(), reason: z.string()})).optional(),
  audit_folder: z.string(),
  base: z.string(),
  /** The run's model cost in USD, as the summary comment prices it. */
  cost_usd: z.number().nonnegative().optional(),
  /** The bundle that wrote the record; the merge gate requires the main checkout's. */
  driver: z.string(),
  head: z.string().regex(/^[0-9a-f]{40}$/),
  pr: z.number().int().positive(),
  reason: z.string(),
  route: z.literal(recordRoutes),
  route_reason: z.string(),
  schema: z.literal(1),
  verdict: z.literal(recordVerdicts),
  written_at: z.iso.datetime(),
});

export type AuditRecord = z.infer<typeof auditRecordSchema>;

/** The directory of records, which Claude's tools cannot write. */
export const recordDirectory = (mainRoot: string): string =>
  path.join(mainRoot, '.gaia/local/protected/audit');
