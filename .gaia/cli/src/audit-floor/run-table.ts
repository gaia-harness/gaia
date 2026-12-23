/** The measured runs a recording reads: one row per archived audit run. */
import {z} from 'zod';
import type {RecordFinding} from '../audit/record.js';
import {runRoutes} from '../audit/run-route.js';
import {recordRoutes, severities} from '../audit/state.js';

const standingFindingSchema = z.tuple([
  z.literal(severities),
  /** The path it cites, or the name of the pull request body or a required check. */
  z.string(),
  z.number().int().nullable(),
]);

/** One archived audit run. */
export const measuredRunSchema = z
  .strictObject({
    base: z.string(),
    end: z.string(),
    /**
     * The head a default run's second, specialist review read, when the run
     * escalated to one.
     */
    escalatedHead: z.string().optional(),
    // A fix outcome the driver writes once a fix ends; any other spelling,
    // or a commit with no head, fails the parse rather than reading as no
    // commit.
    fixes: z.array(
      z.discriminatedUnion('outcome', [
        z.object({head: z.string(), outcome: z.literal('committed')}),
        z.object({
          head: z.string().optional(),
          outcome: z.literal('nothing to commit'),
        }),
      ])
    ),
    head: z.string(),
    n: z.number().int().positive(),
    pr: z.number().int().positive(),
    /** The head the run's pull request review read, when it ran one. */
    prReviewHead: z.string().optional(),
    /** The audit the run was asked for, which its tier is planned from. */
    request: z.literal(runRoutes),
    /**
     * The route the run's record names: the last one it took, so a light run
     * that switched is a specialist one.
     */
    route: z.literal(recordRoutes),
    run: z.string(),
    /**
     * The findings the run's record hands a later run to re-check: every one
     * its published summary lists but those refuted or disputed. The summary
     * lists no security finding, and neither may this table.
     */
    standing: z.array(standingFindingSchema),
    // The live driver's tier: only a local run table holds it, since beside
    // a tier replayed with no security history it shows which pull requests
    // that history forced full.
    tier: z.array(z.array(z.unknown())).optional(),
    verdict: z.literal(['clean', 'parked']),
  })
  .transform((run) => ({
    ...run,
    lastFixHead: run.fixes.findLast((fix) => fix.outcome === 'committed')?.head,
  }));

export type MeasuredRun = z.infer<typeof measuredRunSchema>;

/**
 * `run`'s standing findings as its record holds them. Each id is the run and
 * the finding's place in its `standing` list, which a label row names to say
 * that it repeats that finding.
 */
export const standingFindings = ({
  run,
  standing,
}: MeasuredRun): RecordFinding[] =>
  standing.map(([severity, file, line], index) => ({
    file,
    id: `${run}#${index}`,
    ...(line === null ? {} : {line}),
    severity,
    summary: '',
  }));

// The measurement tables spell the flag as a JSON boolean or as Python's
// text; any other spelling fails the parse rather than reading as false.
const measuredFindingSchema = z.object({
  run: z.string(),
  security: z.union([z.boolean(), z.literal(['True', 'False'])]),
});

/** The runs that raised a security finding, from a findings table. */
export const securityRunsOf = (findings: unknown): Set<string> =>
  new Set(
    z
      .array(measuredFindingSchema)
      .parse(findings)
      .filter(
        (finding) => finding.security === true || finding.security === 'True'
      )
      .map((finding) => finding.run)
  );
