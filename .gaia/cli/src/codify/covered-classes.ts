/**
 * Detects which finding classes a promoted rule already covers.
 *
 * An approved policy-memory rule under `.claude/rules/` carries a provenance
 * marker naming the class it was promoted from:
 *
 *   <!-- gaia-harden: promoted from recurring finding_class <class>; ... -->
 *
 * v1 keys coverage on that marker alone: a class with a marker present is
 * already enforced, so the tally drops it. Reading rule bodies is cheap and the
 * marker is a single line, so this scans every `*.md` directly in the rules
 * dir. It does not read subfolders.
 */
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {escapeRegExp} from '../util/escape-regexp.js';
import {MARKER_PREFIX} from './marker.js';

// Returns null for an unreadable file rather than throwing, so one bad rule
// file doesn't abort the whole scan.
const tryReadFile = (filePath: string): null | string => {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
};

// Prefix-bound / tail-agnostic on purpose: derived from the shared
// `MARKER_PREFIX` constant, then followed by the class-capture tail. It matches
// any copy that keeps the frozen prefix regardless of the trailing wording, so
// a rule promoted under an earlier tail (`pruned by /gaia-audit ...`) still binds.
const MARKER_RE = new RegExp(
  String.raw`${escapeRegExp(MARKER_PREFIX)}\s+(\S+?)\s*(?:;|-->)`,
  'g'
);

export const coveredClassesFromRules = (rulesDir: string): Set<string> => {
  const covered = new Set<string>();

  let entries: string[];

  try {
    entries = readdirSync(rulesDir).filter((name) => name.endsWith('.md'));
  } catch {
    return covered;
  }

  for (const name of entries) {
    const body = tryReadFile(path.join(rulesDir, name));

    if (body !== null) {
      for (const match of body.matchAll(MARKER_RE)) {
        const [, findingClass] = match;

        if (findingClass !== undefined) covered.add(findingClass);
      }
    }
  }

  return covered;
};
