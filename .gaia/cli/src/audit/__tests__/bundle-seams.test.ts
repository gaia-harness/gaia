import {expect, test} from 'vitest';
import {readFileSync} from 'node:fs';
import path from 'node:path';

// A test seam a session could set by environment would let it forge a clean
// record, so the audit takes its fakes by injection only. These are the
// prototype's seam names; none may reach a shipped bundle.
const SEAM_NAMES = ['AV1_STUB', 'AV1_GATE_STUB', 'AV1_NO_GH'];

const CLI_ROOT = path.resolve(import.meta.dirname, '../../..');

test('the adopter bundle carries the audit', () => {
  expect(readFileSync(path.join(CLI_ROOT, 'gaia'), 'utf8')).toContain(
    'audit flow not built yet'
  );
});

test.each(['gaia', 'gaia-maintainer'])(
  'the %s bundle carries none of the stub seam names',
  (bundle) => {
    const text = readFileSync(path.join(CLI_ROOT, bundle), 'utf8');

    for (const name of SEAM_NAMES) expect(text).not.toContain(name);
  }
);
