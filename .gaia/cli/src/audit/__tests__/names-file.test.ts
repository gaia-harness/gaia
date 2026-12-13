import {describe, expect, test} from 'vitest';
import {namesFile} from '../names-file.js';

const MODULE = '.gaia/scripts/cleanse/cross-file-candidates.mjs';
const SKILL = '.claude/skills/gaia/references/cleanse/cross-file.md';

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
