/** Machine-local paths beside the comment's own markup, through the real scan script. */
import {expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {renderComment, scrubForGitHubChecked} from '../comment.js';
import {finding, summary} from './comment-fixtures.js';
import {argvOf, fakeEffects} from './fake-effects.js';
import {contextFor} from './publish-world.js';

const SCAN = path.join(
  import.meta.dirname,
  '../../../../scripts/machine-local-ref-lib.sh'
);

const scrubbed = (text: string): string => {
  const effects = fakeEffects({
    onRun: (call) => {
      const argv = argvOf(call);

      expect(argv.some((each) => each.endsWith(path.basename(SCAN)))).toBe(
        true
      );

      const scan = spawnSync('bash', [SCAN, 'text', '-'], {
        encoding: 'utf8',
        input: call.options?.input ?? '',
      });

      return {
        exitCode: scan.status ?? 2,
        stderr: scan.stderr,
        stdout: scan.stdout,
      };
    },
  });

  return scrubForGitHubChecked(contextFor(effects), text).text;
};

const linksTo = (repositoryUrl: string) => ({
  head: 'c'.repeat(40),
  linkedFile: (file: string) => file,
  repositoryUrl,
});

test.each([
  ['a linked title', 'https://github.com/o/r'],
  ['a plain title with a label line', undefined],
])('a path that ends %s is replaced', (_case, repositoryUrl) => {
  const stopping = finding({
    outcome: 'scope-exceeded',
    summary: 'The rule is only in .notebook/specs/secret-topic/notes.md',
  });
  const text = scrubbed(
    renderComment(
      summary({
        findings: [stopping],
        ...(repositoryUrl === undefined ? {} : {links: linksTo(repositoryUrl)}),
        stoppingFindings: [stopping],
        verdict: 'parked',
      })
    )
  );

  expect(text).not.toContain('secret-topic');
  expect(text).toContain(
    repositoryUrl === undefined ?
      'only in [local path].<br>'
    : '[The rule is only in [local path].](https://github.com/o/r/blob/'
  );
});

test.each([
  ['a lone backtick follows', 'Cites .notebook/specs/secret-topic` in prose.'],
  [
    'sits in brackets',
    'The rule [see .notebook/plans/secret-topic/README.md] is stale.',
  ],
  ['holds a bracket', 'It cites .notebook/plans/secret-topic/[id].md here.'],
  [
    'holds a backslash',
    String.raw`It cites .notebook/plans/secret-topic/a\b.md here.`,
  ],
])('a path that %s in a title is replaced', (_case, problem) => {
  const stopping = finding({outcome: 'scope-exceeded', summary: problem});

  expect(
    scrubbed(
      renderComment(
        summary({
          findings: [stopping],
          stoppingFindings: [stopping],
          verdict: 'parked',
        })
      )
    )
  ).not.toContain('secret-topic');
});

test('an id in a linked file name is replaced in the text and kept in the link', () => {
  const stopping = finding({
    file: 'docs/spec-001.md',
    outcome: 'scope-exceeded',
    summary: 'It breaks spec-001.',
  });
  const text = scrubbed(
    renderComment(
      summary({
        findings: [stopping],
        links: linksTo('https://github.com/o/plan-2024'),
        stoppingFindings: [stopping],
        verdict: 'parked',
      })
    )
  );

  expect(text).toMatch(
    /\[It breaks \[local path\]\.\]\(https:\/\/github\.com\/o\/plan-2024\/blob\/[\da-f]{40}\/docs\/spec-001\.md\?plain=1#L4\)/
  );
});
