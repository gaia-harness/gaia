import {expect, test} from 'vitest';
import {registerTemporaryDirectories} from '../../fitness/check-support.js';
import {MAINTAINER_MARKER_PATH} from '../../fitness/rules/line-limit.js';
import {LINT_EXEMPTION, withExemption} from '../../util/length-exemption.js';
import {renderComment} from '../comment.js';
import {realEffects} from '../effects.js';
import {exemptedFiles, exemptedLine} from '../exempted-files.js';
import {finding, summary} from './comment-fixtures.js';
import {git, makeRepository, write} from './gate-manifest-repo.js';

const temporaryDirectory = registerTemporaryDirectories('gaia-exempted-');

const commit = (root: string): string => {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '--no-verify', '-m', 'change');

  return git(root, 'rev-parse', 'HEAD').trim();
};

const repositoryWith = (isMaintainer: boolean) => {
  const root = makeRepository(temporaryDirectory());
  const text = 'echo one\n';

  if (isMaintainer) write(root, MAINTAINER_MARKER_PATH, 'rule\n');
  write(root, 'app/old.sh', withExemption(text, 'app/old.sh', 'harness'));
  write(root, 'app/café.sh', text);
  write(root, 'app/lint.ts', text);
  write(root, 'app/both.ts', `${LINT_EXEMPTION}\n${text}`);

  const base = commit(root);

  write(root, 'app/old.sh', withExemption(`${text}#\n`, 'x.sh', 'harness'));
  write(root, 'app/café.sh', withExemption(text, 'x.sh', 'harness'));
  write(root, 'app/lint.ts', `${LINT_EXEMPTION}\n${text}`);
  write(
    root,
    'app/both.ts',
    withExemption(`${LINT_EXEMPTION}\n${text}`, 'app/both.ts', 'harness')
  );
  write(root, 'app/quotes.md', 'Leave `gaia-line-limit` where it is.\n');

  return {base, head: commit(root), root};
};

test('lists each file the branch newly exempts, by either comment or a second one, and none that only names it', () => {
  const {base, head, root} = repositoryWith(true);

  git(root, 'config', 'color.grep', 'always');

  expect(exemptedFiles({base, effects: realEffects, root}, head)).toEqual([
    'app/both.ts',
    'app/café.sh',
    'app/lint.ts',
  ]);
});

test('does not list a file that was already exempt and was only renamed', () => {
  const root = makeRepository(temporaryDirectory());

  write(root, MAINTAINER_MARKER_PATH, 'rule\n');
  write(root, 'app/long.sh', withExemption('echo one\n', 'x.sh', 'harness'));

  const base = commit(root);

  git(root, 'mv', 'app/long.sh', 'app/longer.sh');

  expect(
    exemptedFiles({base, effects: realEffects, root}, commit(root))
  ).toEqual([]);
});

test("lists nothing outside GAIA's own repository", () => {
  const {base, head, root} = repositoryWith(false);

  expect(exemptedFiles({base, effects: realEffects, root}, head)).toEqual([]);
});

test('the comment only counts the files, and the terminal names each', () => {
  const published = summary({
    exemptedFiles: ['src/long.ts', 'src/hole.ts'],
    findings: [
      finding({file: 'src/hole.ts', isSecurity: true, outcome: 'open'}),
    ],
  });
  const comment = renderComment(published);

  expect(comment).toContain('2 files are over a line limit');
  expect(comment).not.toMatch(/src\/(?:long|hole)\.ts/);
  expect(exemptedLine(published)).toContain('src/long.ts, src/hole.ts');
});

test('neither says anything when no file is exempted', () => {
  expect(renderComment(summary())).not.toContain('Files to split');
  expect(exemptedLine(summary())).toBeUndefined();
});
