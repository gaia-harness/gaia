import {describe, expect, test} from 'vitest';
import {loadsFile, namesFile} from '../names-file.js';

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

describe('an audit prompt a module loads', () => {
  const SOURCE = '.gaia/cli/src/audit';
  const PROMPT = '.gaia/audit/prompts/judge.md';
  const TIER = `${SOURCE}/tier.ts`;
  const readTier = (file: string): string | undefined =>
    file === TIER ? "export const DELTA = 'judge';\n" : undefined;

  test.each([
    ['its name', "readPrompt(context, 'judge', {});", true],
    [
      'its name to a fixer continuation',
      "continueFixer(session, 'judge', {});",
      true,
    ],
    [
      'a constant',
      "const NAME = 'judge';\nreadPrompt(session.context, NAME, {});",
      true,
    ],
    [
      'an imported constant',
      "import {DELTA} from './tier.js';\nreadPrompt(context, DELTA, {});",
      true,
    ],
    [
      'a renamed import',
      "import {DELTA as NAME} from './tier.js';\nreadPrompt(context, NAME, {});",
      true,
    ],
    [
      'its quoted path to a file read',
      "readFile(join(root, '.gaia/audit/prompts/judge.md'));",
      true,
    ],
    ['another prompt', "readPrompt(context, 'judge-minors', {});", false],
    [
      'its path in a doc comment alone',
      '/** The prefix (`.gaia/audit/prompts/judge.md`). */',
      false,
    ],
    [
      'its path in a line comment alone',
      "const a = 1; // see '.gaia/audit/prompts/judge.md'",
      false,
    ],
    [
      'its path inside a block comment alone',
      "/*\n * '.gaia/audit/prompts/judge.md'\n */",
      false,
    ],
    ['the same word elsewhere', "call({kind: 'judge', step: 'judge'});", false],
    [
      'a constant no loader reads',
      "const NAME = 'judge';\nreadPrompt(context, 'review', {});",
      false,
    ],
  ])('passing %s', (_kind, text, isLoaded) => {
    expect(
      loadsFile(text, {importer: `${SOURCE}/x.ts`, readText: readTier}, PROMPT)
    ).toBe(isLoaded);
  });
});

describe('a library a shell file loads', () => {
  const LIBRARY = '.gaia/scripts/wait-lib.sh';

  test.each([
    ['a dot line', '. "$directory/wait-lib.sh"', true],
    ['a source line', 'source .gaia/scripts/wait-lib.sh', true],
    [
      'a guarded line',
      '[ -f "$d/wait-lib.sh" ] && . "$d/wait-lib.sh" 2>/dev/null',
      true,
    ],
    [
      'a command substitution',
      '  . "$(cd "$(dirname "$0")" && pwd)/wait-lib.sh"',
      true,
    ],
    ['a later library on the line', '. "$d/a.sh" && . "$d/wait-lib.sh"', true],
    [
      'a parameter expansion before the path',
      // eslint-disable-next-line no-template-curly-in-string -- a bash parameter expansion, not a template
      '. "${BASH_SOURCE[0]%/*}/wait-lib.sh"',
      true,
    ],
    [
      'a variable assigned the path',
      'library="$root/.gaia/scripts/wait-lib.sh"\n[ -f "$library" ] && . "$library" || exit 2',
      true,
    ],
    [
      'a variable assigned the path inside an expansion',
      // eslint-disable-next-line no-template-curly-in-string -- a bash parameter expansion, not a template
      'library="${here:+$here/../.gaia/scripts/wait-lib.sh}"\n. "$library"',
      true,
    ],
    [
      'a loop over several paths',
      'for library in "$d/a.sh" \\\n  "$d/wait-lib.sh"; do\n  . "$library"\ndone',
      true,
    ],
    [
      'a variable holding another path',
      'library="$d/a.sh"\nother="$d/wait-lib.sh"\n. "$library"',
      false,
    ],
    ['a script it runs', 'bash "$directory/wait-lib.sh"', false],
    ['a comment', '# see . "$directory/wait-lib.sh"', false],
    ['a path argument', 'grep -r name . "$directory/wait-lib.sh"', false],
  ])('%s', (_kind, text, isLoaded) => {
    expect(
      loadsFile(`${text}\n`, {importer: '.gaia/scripts/wait.sh'}, LIBRARY)
    ).toBe(isLoaded);
  });

  test('a module that quotes a source line loads nothing', () => {
    expect(
      loadsFile('. "$d/wait-lib.sh"\n', {importer: 'src/a.ts'}, LIBRARY)
    ).toBe(false);
  });
});
