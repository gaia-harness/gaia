import {describe, expect, test} from 'vitest';
import {renderFindingsBlock} from '../comment.js';
import {summary} from './comment-fixtures.js';

describe('the run line of a loop run', () => {
  test('names the loop, not a specialist audit asked for by flag', () => {
    const asked = summary({route: 'loop', specialistAuditSignal: undefined});
    const stopped = summary({
      isLoopRequested: true,
      route: 'none',
      specialistAuditSignal: undefined,
    });

    for (const run of [asked, stopped]) {
      expect(renderFindingsBlock(run)).toContain(
        'audit=loop verdict=clean head='
      );
      expect(renderFindingsBlock(run)).toMatch(/ offered=no reasons=loop /);
    }
  });
});
