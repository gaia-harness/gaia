/**
 * The opaque coordinate token minted by the tally and consumed by
 * `residue-cursor` and `residue-record`.
 *
 * The skill drives the CLI as agent Bash, which is a shell string, so a
 * body-derived `--path` would put residual text on a shell command line no
 * matter how it is quoted. A token closed over `[A-Za-z0-9_-]` cannot carry a
 * metacharacter, a space, or a quote, and a minted one starts with a letter
 * (the base64url encoding of a leading pull request number digit is always M,
 * N, or O), never a dash, so it is an argv-safe way to name a candidate, as is
 * the hex hold token below, which `residue-tally --exclude-token` takes.
 * `decodeToken` re-validates the decoded path and line through the same
 * validators the attribution grammar uses, so a hand-forged token is caught
 * here rather than trusted downstream.
 */
import {createHash} from 'node:crypto';
import {normalizeRepoRelativePath, parseKeyLine} from './key.js';

export const TOKEN_PATTERN = /^[\w-]{1,512}$/;

export type DecodedToken =
  {ok: false; reason: string} | {ok: true; value: TokenCoordinate};

export type TokenCoordinate = {line: number; path: string; pr_number: number};

const base64UrlEncode = (raw: string): string =>
  Buffer.from(raw, 'utf8')
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

const base64UrlDecode = (token: string): null | string => {
  const padded = token.replaceAll('-', '+').replaceAll('_', '/');
  const padding = (4 - (padded.length % 4)) % 4;

  try {
    return Buffer.from(padded + '='.repeat(padding), 'base64').toString('utf8');
  } catch {
    return null;
  }
};

/** Base64url (no padding) of `<pr_number>:<path>:<line>`. */
export const encodeToken = (coordinate: TokenCoordinate): string =>
  base64UrlEncode(
    `${coordinate.pr_number}:${coordinate.path}:${coordinate.line}`
  );

export const decodeToken = (token: string): DecodedToken => {
  if (!TOKEN_PATTERN.test(token)) {
    return {
      ok: false,
      reason: 'token does not match the expected character set',
    };
  }

  const decoded = base64UrlDecode(token);

  if (decoded === null) {
    return {ok: false, reason: 'token is not valid base64url'};
  }

  const firstColon = decoded.indexOf(':');
  const lastColon = decoded.lastIndexOf(':');

  if (firstColon === -1 || lastColon === firstColon) {
    return {ok: false, reason: 'decoded token does not carry three fields'};
  }

  const rawPrNumber = decoded.slice(0, firstColon);
  const rawPath = decoded.slice(firstColon + 1, lastColon);
  const rawLine = decoded.slice(lastColon + 1);

  if (!/^\d+$/.test(rawPrNumber)) {
    return {ok: false, reason: 'decoded token carries an invalid pr_number'};
  }

  const prNumber = Number.parseInt(rawPrNumber, 10);

  if (!Number.isSafeInteger(prNumber)) {
    return {ok: false, reason: 'decoded token carries an invalid pr_number'};
  }

  const path = normalizeRepoRelativePath(rawPath);

  if (!path.ok) return {ok: false, reason: path.reason};

  const line = parseKeyLine(rawLine);

  if (!line.ok) return {ok: false, reason: line.reason};

  return {
    ok: true,
    value: {line: line.value, path: path.value, pr_number: prNumber},
  };
};

/** A hold token: lowercase hex, so it cannot carry a shell metacharacter or a leading dash either. */
export const HOLD_TOKEN_PATTERN = /^[\da-f]{64}$/;

/**
 * Names one keyed row for `residue-tally --exclude-token`. The coordinate
 * token cannot: rows that share a pull request, path and line share it, so
 * holding one by its coordinate would hide the others. The failure mode tells
 * apart two rows with one key. A digest, because the key holds the row's path
 * and a base64 form of a long one would pass the token length bound.
 */
export const encodeHoldToken = (row: {
  disposition: string;
  failure_mode: string;
  pr_number: number;
  raw_key: string;
}): string =>
  createHash('sha256')
    .update(
      `${row.pr_number}\n${row.disposition}\n${row.raw_key}\n${row.failure_mode}`
    )
    .digest('hex');
