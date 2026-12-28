/**
 * What the summary comment withholds beyond the findings marked security: a
 * leftover or a carried finding that states the problem of a security finding
 * this run raised, or one a person accepted on any head.
 */
import {recordedAccepts} from './accept-settle.js';
import type {AuditSummary} from './comment.js';
import {carriedFindings} from './record-tier-fields.js';
import type {RecordFinding} from './record.js';
import {
  comparableFile,
  hasSecurityWords,
  runSecuritySet,
} from './run-security.js';
import type {RunSecuritySet} from './run-security.js';

/** The security set the comment is published against. */
export const publishedSecuritySet = (summary: AuditSummary): RunSecuritySet =>
  runSecuritySet(summary.findings, recordedAccepts(summary));

/**
 * The set an accept's own kept row is held to: the files of the security
 * findings a person accepted count too, since the rerun an accept ends never
 * holds the accepted finding itself. One marked only by words adds no file.
 */
export const keptRowSecuritySet = (summary: AuditSummary): RunSecuritySet => {
  const set = publishedSecuritySet(summary);
  const files = new Set([
    ...set.files,
    ...recordedAccepts(summary)
      .filter(
        ({finding}) => finding.isSecurity && finding.isSecurityByWords !== true
      )
      // As written too: `comparableFile` cuts some real paths short.
      .flatMap(({finding}) => [finding.file, comparableFile(finding.file)]),
  ]);

  return {...set, files, isEveryFile: set.isEveryFile || files.has('')};
};

/** The carried findings the comment may show; the record keeps them all. */
export const publicCarried = (summary: AuditSummary): RecordFinding[] => {
  const set = publishedSecuritySet(summary);

  return carriedFindings(summary).filter(
    (prior) => !hasSecurityWords(set, prior.summary)
  );
};
