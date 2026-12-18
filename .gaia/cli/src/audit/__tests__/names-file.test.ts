import {describe, expect, test} from 'vitest';
import {callsFile, loadsFile, namesFile} from '../names-file.js';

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

describe('a direct caller', () => {
  const TARGET = 'src/module.ts';

  test.each([
    ['a module that imports it', 'src/caller.ts', true],
    ['a Markdown page that cites it', 'src/README.md', false],
    ['a path list that quotes it', 'src/paths.tsv', false],
  ])('%s', (_kind, importer, isCaller) => {
    expect(
      callsFile(
        "import './module.js';\n",
        {importer, readText: () => undefined},
        TARGET
      )
    ).toBe(isCaller);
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
      'a constant with a type annotation',
      "const NAME: string = 'judge';\nreadPrompt(context, NAME, {});",
      true,
    ],
    [
      'its name beside an object literal',
      "readPrompt({effects, machineryRoot}, 'judge', {});",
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

describe('an audit prompt named in a shell file or behind other syntax', () => {
  const PROMPT = '.gaia/audit/prompts/judge.md';
  const QUOTE = `'${PROMPT}'`;

  test.each([
    ['a bats file', 'a.bats', `LINE_FILE=${QUOTE}`, true],
    ['a shell script', 'a.sh', `cat ${QUOTE}`, true],
    ['a shell comment', 'a.sh', `true # see ${QUOTE}`, false],
    ['a path list', '.gitignore', QUOTE, false],
    ['a Markdown page', 'a.md', QUOTE, false],
    ['an unstarred block comment', 'a.ts', `/*\n  see ${QUOTE}\n*/`, false],
    ['code after a URL', 'a.ts', `get('https://x.test', ${QUOTE});`, true],
    [
      'code after a quote regex',
      'a.ts',
      String.raw`x(/["']\/*/g, ${QUOTE});`,
      true,
    ],
  ])('%s', (_kind, importer, text, isLoaded) => {
    expect(loadsFile(`${text}\n`, {importer}, PROMPT)).toBe(isLoaded);
  });
});

describe('a file a module imports that is not a module', () => {
  test.each([
    ['a stylesheet', "import './theme.css';", 'src/theme.css', true],
    ['JSON', "import data from './data.json';", 'src/data.json', true],
    [
      'a stylesheet with a bundler query',
      "import styles from './theme.css?url';",
      'src/theme.css',
      true,
    ],
    [
      'a commented-out import',
      "// import './theme.css';",
      'src/theme.css',
      false,
    ],
    ['another stylesheet', "import './theme.css';", 'src/other.css', false],
    ['a page it reads', "read('./notes.md');", 'src/notes.md', false],
  ])('%s', (_kind, text, target, isLoaded) => {
    expect(loadsFile(`${text}\n`, {importer: 'src/a.ts'}, target)).toBe(
      isLoaded
    );
  });

  test('a stylesheet under the app alias', () => {
    expect(
      loadsFile(
        "import '~/styles/theme.css';\n",
        {importer: 'apps/web/.storybook/preview.ts'},
        'apps/web/app/styles/theme.css'
      )
    ).toBe(true);
  });
});

describe('a file that only cites a module', () => {
  test.each(['docs/README.md', 'docs/data.json'])(
    '%s imports nothing',
    (importer) => {
      expect(
        loadsFile('See `./build.mjs`.\n', {importer}, 'docs/build.mjs')
      ).toBe(false);
    }
  );

  test.each([
    ['a line comment', "// import {parse} from './legacy.js';"],
    ['a block comment', "/*\n  import {parse} from './legacy.js';\n*/"],
  ])('a module importing only in %s imports nothing', (_kind, text) => {
    expect(loadsFile(text, {importer: 'src/a.ts'}, 'src/legacy.ts')).toBe(
      false
    );
  });

  test('a shell script quoting a relative module still calls it', () => {
    expect(
      namesFile('node "./build.mjs"\n', 'docs/a.sh', 'docs/build.mjs')
    ).toBe(true);
  });
});

describe('a library a shell file loads', () => {
  const LIBRARY = '.gaia/scripts/wait-lib.sh';

  test.each([
    ['a dot line', '. .gaia/scripts/wait-lib.sh', true],
    ['a source line', 'source .gaia/scripts/wait-lib.sh', true],
    ['a variable folder', '  . "$directory/wait-lib.sh"', true],
    ['a bare name after a dot', '. wait-lib.sh', true],
    ['a bare quoted name after source', 'source "wait-lib.sh"', true],
    ['a bare name of another library', 'source other-wait-lib.sh', false],
    [
      'a command substitution for the folder',
      '. "$(cd "$(dirname "$0")" && pwd)/wait-lib.sh"',
      true,
    ],
    [
      'a parameter expansion for the folder',
      // eslint-disable-next-line no-template-curly-in-string -- a bash parameter expansion, not a template
      '. "${BASH_SOURCE[0]%/*}/wait-lib.sh"',
      true,
    ],
    ['another library', '. "$directory/other-lib.sh"', false],
    ['a script it runs', 'bash "$directory/wait-lib.sh"', false],
    ['a comment', '# see . "$directory/wait-lib.sh"', false],
    [
      'a script run later on the line',
      '. "$d/a-lib.sh" && bash "$d/wait-lib.sh"',
      false,
    ],
    [
      'a name in a trailing comment',
      '. "$d/a-lib.sh" # replaces $d/wait-lib.sh',
      false,
    ],
    ['a later command after a semicolon', '. ./a.sh; ./wait-lib.sh', false],
    ['a quoted folder before the name', '. "$directory"/wait-lib.sh', true],
    [
      'a name inside a parameter default',
      // eslint-disable-next-line no-template-curly-in-string -- a bash parameter expansion, not a template
      '. "${WAIT_LIB:-$directory/wait-lib.sh}"',
      true,
    ],
    [
      'a name inside an assigning default',
      // eslint-disable-next-line no-template-curly-in-string -- a bash parameter expansion, not a template
      '. "${WAIT_LIB=${directory}/wait-lib.sh}"',
      true,
    ],
    [
      'a folder with a parameter default',
      // eslint-disable-next-line no-template-curly-in-string -- a bash parameter expansion, not a template
      '. "${LIBRARIES:-lib}/wait-lib.sh"',
      true,
    ],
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
