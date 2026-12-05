import {z} from 'zod';
/**
 * The audit's value sets, its findings and model-call shapes, the record the
 * merge gate reads, and the event log. This module owns each value set; a
 * shell reader keeps a copy marked `sanctioned copy of
 * .gaia/cli/src/audit/state.ts#<name>` so `gaia value-sets` holds the two
 * equal.
 */
import path from 'node:path';
import type {Effects} from './effects.js';

/** The verdicts a record carries; only `clean` lets the merge gate pass. */
export const recordVerdicts = ['clean', 'interrupted', 'parked'] as const;

/** Finding severities, most severe first. */
export const severities = ['Critical', 'Major', 'Minor'] as const;

/** What happened to a finding by the end of the audit. */
export const findingOutcomes = [
  'disputed',
  'fixed',
  'open',
  'polish',
  'protected',
  'recorded',
  'refuted',
] as const;

/** A challenger's verdict on a Critical or Major finding. */
export const challengerVerdicts = [
  'downgrade',
  'refuted',
  'requirement-conflict',
  'stands',
] as const;

/** The rows a capture file holds (`.claude/hooks/prompt-capture.sh`). */
export const captureKinds = ['answer', 'message', 'prompt'] as const;

/** The audit's routes. */
export const auditRoutes = ['full', 'light'] as const;

/** The routes a record carries: `none` when the audit stopped before routing. */
export const recordRoutes = [...auditRoutes, 'none'] as const;

export type AuditRoute = (typeof auditRoutes)[number];

export type CaptureKind = (typeof captureKinds)[number];

export type ChallengerVerdict = (typeof challengerVerdicts)[number];

export type Finding = {
  category: string;
  challenger?: ChallengerVerdict;
  file: string;
  id: string;
  /** A diverted security finding: its detail stays in the local record. */
  isSecurity: boolean;
  line?: number;
  outcome: FindingOutcome;
  severity: Severity;
  /** The step that raised it: a review, the PR review, CI. */
  source: string;
  summary: string;
};

export type FindingOutcome = (typeof findingOutcomes)[number];

/** One leftover the audit recorded and did not fix, for `/gaia-residue`. */
export type {LeftoverEntry as Leftover} from '../residue/leftovers.js';

/** One supervised model call, as the comment's cost table reads it. */
export type ModelCallRecord = {
  /** The CLI's own figure, kept beside the ledger-priced one. */
  cliCostUsd: number;
  exitCode: number;
  kind: string;
  model: string;
  sessionId: string;
  step: string;
  /** Token buckets per model, in the usage ledger's spelling. */
  usageByModel: Record<string, TokenBuckets>;
  wallSeconds: number;
};

export type RecordVerdict = (typeof recordVerdicts)[number];

export const requirementSchema = z.object({
  id: z.string(),
  source: z.string(),
  text: z.string(),
});

export type RecordRoute = (typeof recordRoutes)[number];

export type Requirement = z.infer<typeof requirementSchema>;

export type Severity = (typeof severities)[number];

export type TokenBuckets = {
  cache_read: number;
  cache_write_1h: number;
  cache_write_5m: number;
  fresh_input: number;
  output: number;
};

/**
 * The record `.claude/hooks/pr-merge-audit-check.sh` reads. Its fields are
 * snake_case because the hook reads them with jq.
 */
export const auditRecordSchema = z.strictObject({
  audit_folder: z.string(),
  base: z.string(),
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

/** Appends one row to the audit folder's `events.jsonl`. */
export const appendEvent = (
  effects: Effects,
  auditFolder: string,
  event: Record<string, unknown> & {kind: string}
): void => {
  const row = {time: effects.now().toISOString(), ...event};

  effects.appendFile(
    path.join(auditFolder, 'events.jsonl'),
    `${JSON.stringify(row)}\n`
  );
};
