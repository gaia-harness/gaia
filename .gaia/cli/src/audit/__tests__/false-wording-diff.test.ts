import {afterEach, beforeEach, expect, test} from 'vitest';
/** What counts as text the branch adds, in a real repository: a contradiction in an older line parks only when it adds some. */
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {AuditStop} from '../audit-stop.js';
import {realEffects} from '../effects.js';
import {proseSummary} from '../prose-summary.js';
import {runProseTier} from '../prose-tier.js';
import {PROSE_SOURCE} from '../state.js';
import {wholeBranchPlan} from '../tier-wiki.js';
import {finding} from './comment-fixtures.js';
import {git, write} from './gate-manifest-repo.js';
import {harness} from './prose-tier-wiki-harness.js';

const PAGE = 'wiki/Page.md';
const OLDER = 'An older claim.\n';
const LONGER = `${OLDER}A new claim.\n`;

let root = '';

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'gaia-false-wording-'));
});

afterEach(() => {
  rmSync(root, {force: true, recursive: true});
});

const commit = (files: Record<string, string>): string => {
  for (const [file, text] of Object.entries(files)) {
    write(root, file, text);
  }

  git(root, 'add', '-A');
  git(
    root,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.com',
    'commit',
    '-qm',
    'change'
  );

  return git(root, 'rev-parse', 'HEAD').trim();
};

test.each<[string, string, Record<string, string>, string | undefined]>([
  ['a page with no attributes', '', {[PAGE]: LONGER}, 'parked'],
  ['a page marked -diff', '*.md -diff\n', {[PAGE]: LONGER}, 'parked'],
  ['a page with a textconv', '*.md diff=blank\n', {[PAGE]: LONGER}, 'parked'],
  [
    'only an image and a generated bundle',
    '.gaia/cli/gaia linguist-generated -diff\n',
    {'.gaia/cli/gaia': 'new\n', 'wiki/logo.png': '\u0089PNG\0\nnew\n'},
    undefined,
  ],
])(
  'a contradiction in an older line, the branch changing %s',
  async (_name, attributes, changed, verdict) => {
    git(root, 'init', '-q');
    // A textconv that shows every version of a file as empty.
    git(root, 'config', 'diff.blank.textconv', 'true');

    const base = commit({
      '.gaia/cli/gaia': 'old\n',
      '.gitattributes': attributes,
      [PAGE]: OLDER,
      'wiki/logo.png': '\u0089PNG\0\nold\n',
    });
    const head = commit(changed);
    const found = {
      ...finding({
        file: PAGE,
        id: `${PROSE_SOURCE}#1`,
        line: 1,
        severity: 'Minor',
        summary: proseSummary({
          criterion: 'consistent',
          fix: 'say what is true',
          text: 'An older claim.',
        }),
      }),
      outcome: 'recorded' as const,
      raisedAt: head,
      source: PROSE_SOURCE,
    };
    const {context, steps} = harness([found]);

    context.state.tier = wholeBranchPlan(base, {reason: 'test'});

    const stop: unknown = await runProseTier(
      {
        ...context,
        base,
        effects: {...context.effects, run: realEffects.run},
        root,
      },
      steps
    ).then(
      () => undefined,
      (error: unknown) => error
    );

    expect(stop instanceof AuditStop ? stop.verdict : stop).toBe(verdict);
  }
);
