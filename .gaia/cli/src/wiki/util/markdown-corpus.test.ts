import {describe, expect, test} from 'vitest';
import {
  isWikiScanExempt,
  WIKI_SCAN_EXEMPT_PREFIXES,
} from './markdown-corpus.js';

describe('the shared wiki exemption vocabulary', () => {
  test('the shared exemption matches a directory by prefix', () => {
    expect(isWikiScanExempt('wiki/meta/lint-report.md')).toBe(true);
    expect(isWikiScanExempt('wiki/concepts/Design System.md')).toBe(false);
  });

  test('the shared exemption holds only wiki/meta/', () => {
    expect([...WIKI_SCAN_EXEMPT_PREFIXES]).toEqual(['wiki/meta/']);
  });
});
