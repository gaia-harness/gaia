import {describe, expect, test} from 'vitest';
import {namesFile} from '../names-file.js';

const MODULE = '.gaia/scripts/cleanse/cross-file-candidates.mjs';
const SKILL = '.claude/skills/gaia/references/cleanse/cross-file.md';

describe('a path with no folder of its own', () => {
  test.each([
    ['./ beside the target', './data.json', 'a/run.sh', 'a/data.json', true],
    ['./ elsewhere', './data.json', 'b/run.sh', 'a/data.json', false],
    ['../ to the target', '../data.json', 'a/b/run.sh', 'a/data.json', true],
    [
      'a variable root elsewhere',
      '$ROOT/package.json',
      'b/run.sh',
      'a/package.json',
      false,
    ],
    ['a sourced script', '$LIB/util.sh', 'b/run.sh', 'a/lib/util.sh', true],
  ])('%s', (_kind, mention, importer, target, isNamed) => {
    expect(namesFile(`x "${mention}"\n`, importer, target)).toBe(isNamed);
  });
});

describe('a quoted path that is not an import', () => {
  test.each([
    ['only a matching suffix', 'audit/state', false],
    ['a package imports alias', '#src/audit/state', true],
  ])('%s', (_kind, specifier, isNamed) => {
    expect(
      namesFile(
        `x('${specifier}');\n`,
        'cli/src/audit/__tests__/x.test.ts',
        'cli/src/audit/state.ts'
      )
    ).toBe(isNamed);
  });
});

describe('a Markdown file naming a module', () => {
  test.each([
    ['a command that runs it', `node ${MODULE} --root .\n`, true],
    ['a run behind a variable root', `node "$ROOT/${MODULE}"\n`, true],
    ['a bun run', `bun ./${MODULE}\n`, true],
    ['a tsx run', `tsx ${MODULE} <path>\n`, true],
    ['a citation of its path', `See \`${MODULE}\`.\n`, false],
    ['a run of a longer path', `node ${MODULE}.bak\n`, false],
  ])('%s', (_kind, text, isNamed) => {
    expect(namesFile(text, SKILL, MODULE)).toBe(isNamed);
  });
});
