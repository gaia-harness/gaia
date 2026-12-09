import {describe, expect, test} from 'vitest';
import {renderComment} from '../comment.js';
import {summary} from './comment-fixtures.js';

describe('the oracle results', () => {
  test('oracles that did not finish are reported', () => {
    const note =
      'The oracle script did not finish (exit 124); an oracle it did not reach did not run.';
    const text = renderComment(summary({oracles: note, route: 'specialist'}));

    expect(text).toContain(`### Oracles (advisory)\n\n${note}`);
  });

  test('an oracle row the comment has no name for still shows, and no result points at a dropped column', () => {
    const text = renderComment(
      summary({
        oracles: [
          '| Oracle | Status | Result | Output |',
          '|---|---|---|---|',
          '| knip | ran | 2 issues | /out/knip.json |',
          '| advisories | ran (exit 0) | see output | /out/advisories.json |',
          '| semgrep | ran | 3 hits | /out/semgrep.txt |',
        ].join('\n'),
        route: 'specialist',
      })
    );

    expect(text).toContain(
      '| Oracle | Result |\n| --- | --- |\n| knip | 2 issues |\n| dependency advisories | output kept on the auditing machine |\n| semgrep | 3 hits |'
    );
    expect(text).not.toContain('see output');
  });

  test('an oracle result with a scope note keeps the note and still points at no dropped column', () => {
    const text = renderComment(
      summary({
        oracles: [
          '| Oracle | Status | Result | Output |',
          '|---|---|---|---|',
          '| react-doctor | ran | see output (scope unresolved; ran anyway) | /out/rd.json |',
        ].join('\n'),
        route: 'specialist',
      })
    );

    expect(text).toContain(
      '| react-doctor | output kept on the auditing machine (scope unresolved; ran anyway) |'
    );
    expect(text).not.toContain('see output');
  });

  test('a failed oracle shows its status and keeps the scope note from its result', () => {
    const text = renderComment(
      summary({
        oracles: [
          '| Oracle | Status | Result | Output |',
          '|---|---|---|---|',
          '| knip | failed (exit 1) | see output (scope unresolved; ran anyway) | /out/knip.json |',
        ].join('\n'),
        route: 'specialist',
      })
    );

    expect(text).toContain(
      '| knip | failed (exit 1) (scope unresolved; ran anyway) |'
    );
  });
});

describe('the tests lines', () => {
  test('a held-out security test and a failed value check are separate paragraphs', () => {
    const text = renderComment(
      summary({
        securityTests: [
          {file: 'src/a.test.ts', status: 'held-out', title: 'rejects it'},
        ],
        testValue: {failure: 'the evaluator crashed'},
      })
    );

    expect(text).toContain(
      'commit.\n\nTest value check could not run: the evaluator crashed.'
    );
  });

  test('a pipe in a code span of a route reason or a test note keeps no backslash', () => {
    const text = renderComment(
      summary({
        route: 'light',
        routeReason: 'docs only (`a|b`)',
        tests: ['kept `a|b`'],
      })
    );

    expect(text).toContain('Light route: docs only (`a|b`);');
    expect(text).toContain('- kept `a|b`');
  });
});
