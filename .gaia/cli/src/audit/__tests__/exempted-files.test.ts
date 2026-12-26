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

  const base = commit(root);

  write(root, 'app/old.sh', withExemption(`${text}#\n`, 'x.sh', 'harness'));
  write(root, 'app/café.sh', withExemption(text, 'x.sh', 'harness'));
  write(root, 'app/lint.ts', `${LINT_EXEMPTION}\n${text}`);
  write(root, 'app/quotes.md', 'Leave `gaia-line-limit` where it is.\n');

  return {base, head: commit(root), root};
};

test('lists each file the branch newly exempts, by either comment, and none that only names it', () => {
  const {base, head, root} = repositoryWith(true);

  git(root, 'config', 'color.grep', 'always');

  expect(exemptedFiles({base, effects: realEffects, root}, head)).toEqual([
    'app/café.sh',
    'app/lint.ts',
  ]);
});

test("lists nothing outside GAIA's own repository", () => {
  const {base, head, root} = repositoryWith(false);

  expect(exemptedFiles({base, effects: realEffects, root}, head)).toEqual([]);
});

test('the comment and the terminal name each file, but only count a security finding’s', () => {
  const published = summary({
    exemptedFiles: ['src/long.ts', 'src/hole.ts'],
    findings: [
      finding({file: 'src/hole.ts', isSecurity: true, outcome: 'open'}),
    ],
  });
  const texts = [renderComment(published), exemptedLine(published) ?? ''];

  for (const text of texts) {
    expect(text).toContain('src/long.ts');
    expect(text).toContain('1 more, recorded locally');
    expect(text).not.toContain('src/hole.ts');
  }
});

test('neither says anything when no file is exempted', () => {
  expect(renderComment(summary())).not.toContain('Files to split');
  expect(exemptedLine(summary())).toBeUndefined();
});
