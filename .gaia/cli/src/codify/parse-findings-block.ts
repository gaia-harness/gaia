/**
 * Deterministic parsers for the findings a PR's comments carry, behind one
 * entry point, `parsePrFindings`, which the tally calls per PR:
 *
 * - the audit driver's summary comment (`gaia audit run`): a keyed findings
 *   span of one `gaia-audit-finding: v1` line per visible finding
 *   (`renderFindingsBlock` in `audit/comment.ts`);
 * - the legacy `gaia-codify:findings` block, read only from PRs merged before
 *   the audit driver replaced the old audit loop, so only from a PR with no
 *   driver summary comment.
 *
 * Legacy shape:
 *
 *   <!-- gaia-codify:findings:start -->
 *   <!--
 *   {"schema":1,"pr_number":N,"auditor":"ci","findings":[
 *     {"finding_class":"...","severity":"major","area_tags":["..."]}
 *   ]}
 *   -->
 *   <!-- gaia-codify:findings:end -->
 *
 * The JSON payload lives INSIDE an inner HTML comment so it does not render. The
 * parser locates the sentinels, strips the inner comment framing, and
 * `JSON.parse`s the payload. Anything malformed yields `null` (no block) so the
 * caller treats the PR as carrying no countable findings rather than crashing
 * the refresher.
 */
import {
  EMPTY_FIELD_VALUE,
  FINDING_LINE_PREFIX,
  FINDINGS_END,
  FINDINGS_START,
  SUMMARY_MARKER,
} from '../audit/comment.js';
import {findingOutcomes, PR_BODY_FILE, severities} from '../audit/state.js';
import {auditFindingClass} from '../schemas/finding-class.js';
import {APPS_DIRECTORY, PACKAGES_DIRECTORY} from '../update/crossing-shared.js';
import type {FindingLocation} from './compute-tally-types.js';

const REFUTED_OUTCOME: (typeof findingOutcomes)[number] = 'refuted';

const START_SENTINEL = '<!-- gaia-codify:findings:start -->';
const END_SENTINEL = '<!-- gaia-codify:findings:end -->';

/**
 * A parsed block: the findings plus the producer that posted them. `auditor`
 * is read verbatim from the payload's `auditor` field when it is a non-empty
 * string; a missing, empty, or non-string `auditor` normalizes to `''`, the
 * shared "anonymous producer" bucket (see `recordFromGhPr` in `tally-window-prs.ts`,
 * which keys a legacy PR's per-auditor merge on this field).
 */
export type ParsedFindingsBlock = {
  auditor: string;
  findings: ParsedFinding[];
  /** The class and file of each refuted driver finding, which counts nowhere. */
  refuted?: RefutedPlace[];
};

type ParsedFinding = {
  area_tags: string[];
  finding_class: string;
  location?: FindingLocation;
  severity: 'critical' | 'major' | 'minor';
};

type RefutedPlace = {finding_class: string; path: string};

/**
 * The one accepted severity set. It is the one source and no test may
 * re-declare it.
 */
const SEVERITIES = new Set(['critical', 'major', 'minor']);

export type OnReject = (reason: RejectReason, detail: string) => void;

export type RejectReason = 'area_tags' | 'finding_class' | 'severity' | 'shape';

// Stringifies an offending value for the rejection message. Strings print
// as-is; `undefined` (a missing property) prints literally; anything else
// falls back to JSON.
const describeToken = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';

  return JSON.stringify(value);
};

const defaultOnReject: OnReject = (reason, detail) => {
  process.stderr.write(
    `parse-findings-block: dropped a finding (${reason}): unaccepted token "${detail}"\n`
  );
};

// tally-semantics:start
const parseFinding = (
  value: unknown,
  onReject: OnReject
): null | ParsedFinding => {
  if (typeof value !== 'object' || value === null) {
    onReject('shape', describeToken(value));

    return null;
  }
  const v = value as Record<string, unknown>;

  if (typeof v.finding_class !== 'string' || v.finding_class.length === 0) {
    onReject('finding_class', describeToken(v.finding_class));

    return null;
  }

  if (typeof v.severity !== 'string' || !SEVERITIES.has(v.severity)) {
    onReject('severity', describeToken(v.severity));

    return null;
  }

  if (
    !Array.isArray(v.area_tags) ||
    !v.area_tags.every((tag): tag is string => typeof tag === 'string')
  ) {
    onReject('area_tags', describeToken(v.area_tags));

    return null;
  }

  return {
    area_tags: v.area_tags,
    finding_class: v.finding_class,
    severity: v.severity as ParsedFinding['severity'],
  };
};

/**
 * The legacy reader (pre-cutover PRs only). Returns `{auditor, findings}` for
 * a parseable block, or `null` when no
 * parseable block is present. `findings` is `[]` for an explicit empty block.
 * `auditor` is the payload's `auditor` field verbatim when it is a non-empty
 * string; a missing, empty, or non-string `auditor` normalizes to `''` (see
 * `ParsedFindingsBlock`). `onReject` (default: a stderr writer) fires once per
 * dropped finding, bad severity, missing/empty finding_class, malformed
 * area_tags, or a non-object entry, naming the offending token. It never
 * fires on a `null` return: that means "no parseable block" (no sentinels, no
 * inner comment, bad JSON, `findings` not an array), a different thing from a
 * dropped finding, and the overwhelmingly common case of a comment carrying
 * no block at all must stay silent.
 */
export const parseFindingsBlock = (
  body: string,
  onReject: OnReject = defaultOnReject
): null | ParsedFindingsBlock => {
  const startIndex = body.indexOf(START_SENTINEL);

  if (startIndex === -1) return null;

  const endIndex = body.indexOf(END_SENTINEL, startIndex);

  if (endIndex === -1) return null;

  const between = body.slice(startIndex + START_SENTINEL.length, endIndex);

  // Strip the inner HTML-comment framing (`<!--` ... `-->`) around the JSON.
  const openIndex = between.indexOf('<!--');

  if (openIndex === -1) return null;

  const closeIndex = between.lastIndexOf('-->');

  if (closeIndex === -1 || closeIndex <= openIndex) return null;

  const payload = between.slice(openIndex + '<!--'.length, closeIndex).trim();

  let parsed: unknown;

  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null) return null;

  const {auditor: rawAuditor, findings} = parsed as Record<string, unknown>;

  if (!Array.isArray(findings)) return null;

  const auditor =
    typeof rawAuditor === 'string' && rawAuditor.length > 0 ? rawAuditor : '';

  const result: ParsedFinding[] = [];

  for (const entry of findings) {
    const finding = parseFinding(entry, onReject);

    if (finding !== null) result.push(finding);
  }

  return {auditor, findings: result};
};

/** The auditor name every driver findings block carries. */
export const AUDIT_DRIVER_AUDITOR = 'gaia-audit';

// One finding line of the driver's span, as `renderFindingsBlock` writes it.
// Fields hold no spaces, so each is one `\S+` token; a flow may add its own
// `key=value` fields after `line=`. The prefix holds no regular-expression
// metacharacter, so it needs no escaping.
const AUDIT_FINDING_LINE_PATTERN = new RegExp(
  String.raw`^${FINDING_LINE_PREFIX} v1 severity=(?<severity>\S+) outcome=(?<outcome>\S+) category=(?<category>\S+) source=\S+ path=(?<path>\S+) line=(?<line>\d+)(?: [a-z_]+=\S+)* -->$`,
  'u'
);

// The driver's run line, which names the commit the audit ended on.
const AUDIT_RUN_LINE_PATTERN =
  /^<!-- gaia-audit-run: v1 audit=\S+ verdict=\S+ head=(?<head>[0-9a-f]{40}|[0-9a-f]{64}) /mu;

/**
 * The area tag of a driver finding: the finding path's top folder. A root
 * that holds packages (`apps/`, `packages/`) or a dot-folder (`.gaia/`,
 * `.claude/`, `.github/`) is a container, so it keeps its next segment
 * (`apps/web`, `.gaia/cli`) unless the file sits directly inside it
 * (`.gaia/VERSION` tags `.gaia`); any other path keeps its first segment,
 * and a file at the repository root tags `.`.
 */
export const auditAreaTag = (filePath: string): string => {
  const segments = filePath.split('/');
  const [first = '', second] = segments;

  if (second === undefined) return '.';

  const isContainer =
    first === APPS_DIRECTORY ||
    first === PACKAGES_DIRECTORY ||
    first.startsWith('.');

  return isContainer && segments.length > 2 ? `${first}/${second}` : first;
};

// The fixed `path=` values that name no file: a finding with no path, and one
// about the pull request's body, its space written as a finding line writes it.
// A CI finding's path is a check's name, which this set does not catch; its
// category `ci` is only counted, so it never becomes an example.
const FILELESS_PATHS = new Set([
  EMPTY_FIELD_VALUE,
  PR_BODY_FILE.replaceAll(' ', '-'),
]);

// `undefined` for a finding that names no file or whose outcome is unknown.
const findingLocation = (
  groups: Record<string, string | undefined>,
  head: null | string
): FindingLocation | undefined => {
  const {line, path} = groups;
  const outcome = findingOutcomes.find((known) => known === groups.outcome);

  if (path === undefined || outcome === undefined || FILELESS_PATHS.has(path)) {
    return undefined;
  }

  // The driver writes 0 for a finding with no single line.
  return {head, line: Number(line) || null, outcome, path};
};

// `computeTally`, which holds the project vocabulary, reads a root-cause class
// back out of the category.
const parseAuditFindingLine = (
  line: string,
  head: null | string,
  onReject: OnReject
): null | ParsedFinding => {
  const groups = AUDIT_FINDING_LINE_PATTERN.exec(line)?.groups;

  if (
    groups?.severity === undefined ||
    groups.outcome === undefined ||
    groups.category === undefined ||
    groups.path === undefined
  ) {
    onReject('shape', line);

    return null;
  }

  // A refuted finding was shown false, so it is no recurrence evidence.
  if (groups.outcome === REFUTED_OUTCOME) return null;

  const severity = severities.find((tier) => tier === groups.severity);

  if (severity === undefined) {
    onReject('severity', groups.severity);

    return null;
  }

  return {
    area_tags:
      groups.path === EMPTY_FIELD_VALUE ? [] : [auditAreaTag(groups.path)],
    finding_class: auditFindingClass(groups.category),
    location: findingLocation(groups, head),
    severity: severity.toLowerCase() as ParsedFinding['severity'],
  };
};

const refutedPlace = (line: string): null | RefutedPlace => {
  const groups = AUDIT_FINDING_LINE_PATTERN.exec(line)?.groups;

  return (
      groups?.outcome === REFUTED_OUTCOME &&
        groups.category !== undefined &&
        groups.path !== undefined
    ) ?
      {finding_class: auditFindingClass(groups.category), path: groups.path}
    : null;
};

/**
 * The driver's findings from its summary comment, or `null` when `body` is
 * not one (no leading summary marker, or no complete findings span).
 * `onReject` fires once per malformed finding line it drops; a refuted
 * finding's line is dropped from `findings` silently and named in `refuted`.
 */
const parseAuditFindings = (
  body: string,
  onReject: OnReject = defaultOnReject
): null | ParsedFindingsBlock => {
  if (!body.startsWith(SUMMARY_MARKER)) return null;

  const startIndex = body.indexOf(FINDINGS_START);

  if (startIndex === -1) return null;

  const endIndex = body.indexOf(FINDINGS_END, startIndex);

  if (endIndex === -1) return null;

  const findings: ParsedFinding[] = [];
  const refuted: RefutedPlace[] = [];
  const span = body.slice(startIndex + FINDINGS_START.length, endIndex);
  const head = AUDIT_RUN_LINE_PATTERN.exec(span)?.groups?.head ?? null;

  for (const rawLine of span.split('\n')) {
    const line = rawLine.trim();

    if (line.startsWith(FINDING_LINE_PREFIX)) {
      const finding = parseAuditFindingLine(line, head, onReject);

      if (finding !== null) findings.push(finding);

      const place = refutedPlace(line);

      if (place !== null) refuted.push(place);
    }
  }

  return {auditor: AUDIT_DRIVER_AUDITOR, findings, refuted};
};

const isParsedBlock = (
  block: null | ParsedFindingsBlock
): block is ParsedFindingsBlock => block !== null;

/**
 * The findings blocks a PR's comments carry, in the order of `commentBodies`. A PR
 * with a driver summary comment yields only those, even when its findings span is
 * missing or cut short; the legacy reader, and the PR-body dispositions that
 * went with it (`isLegacy`), apply only to a PR with no summary comment.
 */
export const parsePrFindings = (
  commentBodies: readonly string[],
  onReject: OnReject = defaultOnReject
): {blocks: ParsedFindingsBlock[]; isLegacy: boolean} => {
  if (commentBodies.some((body) => body.startsWith(SUMMARY_MARKER))) {
    return {
      blocks: commentBodies
        .map((body) => parseAuditFindings(body, onReject))
        .filter(isParsedBlock),
      isLegacy: false,
    };
  }

  return {
    blocks: commentBodies
      .map((body) => parseFindingsBlock(body, onReject))
      .filter(isParsedBlock),
    isLegacy: true,
  };
};
// tally-semantics:end
