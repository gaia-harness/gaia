import {afterEach, describe, expect, test} from 'vitest';
import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadTypescript} from '../util/load-typescript.js';
import {runValueSets} from './index.js';

const CLI_TYPESCRIPT = realpathSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../node_modules/typescript'
  )
);

const temporaryRoots: string[] = [];

const buildTree = (files: Record<string, string>): string => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'value-sets-')));

  temporaryRoots.push(root);
  execFileSync('git', ['init', '--quiet'], {cwd: root});

  for (const [relativePath, text] of Object.entries(files)) {
    const target = path.join(root, relativePath);

    mkdirSync(path.dirname(target), {recursive: true});
    writeFileSync(target, text);
  }

  mkdirSync(path.join(root, 'node_modules'), {recursive: true});
  symlinkSync(CLI_TYPESCRIPT, path.join(root, 'node_modules', 'typescript'));

  return root;
};

const execute = (files: Record<string, string>) => {
  let stdout = '';
  const code = runValueSets([], {
    cwd: buildTree(files),
    loadTypescript,
    writeErr: () => {},
    writeOut: (text) => {
      stdout += text;
    },
  });

  return {code, stdout};
};

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, {force: true, recursive: true});
  }
});

describe('shell reader through runValueSets', () => {
  test('shell arrays and mixed arms compare case-sensitively with quotes stripped, and associative arrays, heredoc bodies and quoted strings are never read', () => {
    const quoted = execute({
      'a.sh': `grades=('A+' "A" A-)\n`,
      'b.sh': 'grades=(A+ A A-)\n',
    });

    expect(quoted.code).toBe(1);
    expect(quoted.stdout).toContain('A, A+, A-');
    expect(quoted.stdout).toContain('a.sh:1');
    expect(quoted.stdout).toContain('b.sh:1');

    expect(
      execute({
        'a.sh': 'kinds=(Spec Plan Research)\n',
        'b.sh': 'kinds=(spec plan research)\n',
      }).code
    ).toBe(0);

    expect(
      execute({
        'a.sh': 'declare -A map=([a]=1 [b]=2 [c]=3)\n',
        'b.sh': 'declare -A map=([a]=1 [b]=2 [c]=3)\n',
      }).code
    ).toBe(0);

    const local = execute({
      'a.sh': 'f() {\n  local -a kinds=(spec plan research)\n}\n',
      'b.sh': 'kinds=(spec plan research)\n',
    });

    expect(local.code).toBe(1);
    expect(local.stdout).toContain('a.sh:2');
    expect(local.stdout).toContain('b.sh:1');

    expect(
      execute({
        'lib.sh': 'kinds=(spec plan research)\n',
        'make.bats': [
          'cat > script.sh <<EOF',
          '# sanctioned copy of lib.sh#kinds',
          'kinds=(spec plan research)',
          'EOF',
          '',
        ].join('\n'),
      }).code
    ).toBe(0);

    expect(
      execute({
        'lib.sh': 'kinds=(spec plan research)\n',
        'say.sh': 'echo "case x in spec|plan|research) ;;"\n',
      }).code
    ).toBe(0);

    const mixed = execute({
      'a.sh': 'case $1 in\n  -v|--verbose|verbose) ;;\nesac\n',
      'b.sh': 'case $1 in\n  -v|--verbose|verbose) ;;\nesac\n',
    });

    expect(mixed.code).toBe(1);
    expect(mixed.stdout).toContain('--verbose, -v, verbose');
  });

  test.each([
    ['an escaped quote in a dollar-quoted string', String.raw`text=$'it\'s'`],
    [
      'an escaped quote in a dollar-quoted string inside a substitution',
      String.raw`text=$(echo $'it\'s')`,
    ],
    [
      'a here-string inside a multi-line substitution',
      'text=$(\n  jq . <<<"$json"\n)',
    ],
    // eslint-disable-next-line no-template-curly-in-string -- a shell expansion, not a template
    ['a literal brace in a parameter default', 'text="${3:-{\\}}"'],
    ['a dollar sign and quote inside double quotes', `text="a$'"`],
    ['an escaped dollar before a quote', String.raw`text=$(echo \$'a\')`],
    ['the process id before a quote', String.raw`text=$$'a\'`],
    [
      'the process id before a quote inside a substitution',
      String.raw`text=$(echo $$'a\')`,
    ],
    [
      'a quote inside a substitution inside a parameter default',
      `text="\${x:-$(echo '"')}"`,
    ],
    [
      'a brace default holding a paren inside a substitution',
      // eslint-disable-next-line no-template-curly-in-string -- a shell expansion, not a template
      'text=$(echo ${x:-(})',
    ],
    [
      'a quote inside a substitution inside a nested double-quoted default',
      `text="\${x:-"$(echo '"')"}"`,
    ],
    ['a double quote in a dollar-quoted default', `text="\${x:-$'"'}"`],
    ['a dollar-quoted heredoc delimiter', `cat <<$'EOF'\nit's\nEOF`],
    [
      'a dollar-quoted heredoc delimiter inside a substitution',
      `text=$(cat <<$'EOF'\nit's\nEOF\n)`,
    ],
    [
      'a shift in arithmetic inside a quoted substitution inside a substitution',
      'text=$(echo "$( (( 1 << n ))\necho)")',
    ],
    [
      'nested subshells with a commented apostrophe inside a substitution',
      "x=$(\n  ((cd . && true) || # it's fine\n   true)\n)",
    ],
    [
      'a double quote between single quotes in a quoted parameter default',
      `x="\${u:-'"'}"`,
    ],
    [
      'a backtick comment with an apostrophe in a nested quoted substitution',
      `out=$(printf '%s' "$(\n  printf x \`# don't pad\`\n)")`,
    ],
    [
      'a commented open paren in nested subshells inside a substitution',
      'x=$( ((cd a && b) || # retry (slow\n   c))',
    ],
    [
      'a quoted heredoc delimiter ending in a dollar sign inside a substitution',
      `text=$(cat <<'END$'\nbody\nEND$\n)`,
    ],
    ['a backtick comment inside a substitution', "x=$(true `# it's`\n)"],
    [
      'a heredoc holding a double paren in nested subshells inside a substitution',
      "x=$( ((cat <<EOF\na))\nit's here\nEOF\n) || true) )",
    ],
    [
      'a comment in a substitution that opens with a subshell and no space',
      "x=$((cd a && true) || # it's fine\n  true)",
    ],
    [
      'a locale-quoted heredoc delimiter inside a substitution',
      'text=$(cat <<$"EOF"\nbody\nEOF\n)',
    ],
    [
      'a commented substitution inside arithmetic',
      "count=$(( $(grep -c x notes.txt # don't count blanks\n) + 1 ))",
    ],
    ['a comment directly after a subshell', "x=$( (true)# it's\n)"],
    ['a comment directly after an arithmetic command', "x=$( (( 1 ))# it's\n)"],
    [
      'a quoted heredoc delimiter holding spaces inside a substitution',
      "text=$(cat <<'END OF TEXT'\nbody\nEND OF TEXT\n)",
    ],
    ['a hash after an escaped parenthesis', String.raw`x=$(echo \)#y)`],
    [
      'a shift after a computed arithmetic base inside a substitution',
      'x=$( echo $(( $(radix)#ff << 8 ))\n)',
    ],
    [
      'a comment holding a parenthesis directly after a nested subshell',
      'x=$( ((true)# retry (slow\n  ))',
    ],
    [
      'an unspaced comment holding a parenthesis after a nested subshell',
      'x=$( ((true)#retry (slow\n  ))',
    ],
    [
      'a comment after an escaped backslash inside nested subshells',
      String.raw`x=$( ((true) || echo \\ # retry (slow`.concat('\n  ))'),
    ],
    [
      'an escaped semicolon before a hash in arithmetic inside a substitution',
      String.raw`x=$( echo $(( $(printf %s \;#) << 8 ))`.concat('\n)'),
    ],
    [
      'an escaped parenthesis inside a computed arithmetic base',
      'n=$((\n  $(echo 16 \\))#11 << 2\n))',
    ],
    [
      'a quoted hash before a shift in multi-line arithmetic',
      "n=$((\n  $(grep -c ' #' f) << 2\n))",
    ],
    [
      'a quoted substitution opener before a comment in nested subshells',
      "x=$( ((grep -q '$(' f)# look (here\n  ))",
    ],
    [
      'a comment ending in a backslash before a commented apostrophe',
      "x=$(\n# a\\\n# don't\n)",
    ],
    ['a hash after a nested substitution', 'x=$(echo $(true)#x)'],
    ['a hash after nested arithmetic', 'x=$(echo $((1+1))#x)'],
    ['a hash after a process substitution', 'x=$(echo <(true)#x)'],
    ['a hash after an array value', 'x=$(v=(a b)#x)'],
    [
      'a hash after a regex group inside a substitution',
      'hit=$([[ $ref =~ ^(issue|pr)#([0-9]+)$ ]] && echo yes)',
    ],
    [
      'a comment directly after a function definition inside a substitution',
      "x=$(\n  f()# it's\n  { :; }\n)",
    ],
  ])('%s does not hide a later array', (_form, line) => {
    expect(
      execute({
        'a.sh': `${line}\nkinds=(spec plan research)\n`,
        'b.sh': 'kinds=(spec plan research)\n',
      }).code
    ).toBe(1);
  });

  test('a backtick comment with an apostrophe does not pair with a later apostrophe', () => {
    expect(
      execute({
        'a.sh': [
          `out=$(printf '%s' "$(`,
          "  printf x `# don't pad`",
          ')")',
          'kinds=(spec plan research)',
          "# it's next",
          'case $1 in a) ;; esac',
          '',
        ].join('\n'),
        'b.sh': 'kinds=(spec plan research)\n',
      }).code
    ).toBe(1);
  });

  test('a lone backtick in a comment after a subshell does not pair with a later backtick', () => {
    expect(
      execute({
        'a.sh': [
          'x=$( (true)# lone ` tick',
          ')',
          'kinds=(spec plan research)',
          "# a ` tick and it's )",
          '',
        ].join('\n'),
        'b.sh': 'kinds=(spec plan research)\n',
      }).code
    ).toBe(1);
  });

  test('a multi-line left shift by a number that later stands alone on a line does not hide an array between them', () => {
    expect(
      execute({
        'a.sh': [
          'n=$((',
          '  1 << 8',
          '))',
          'kinds=(spec plan research)',
          'cat <<EOF',
          '8',
          'EOF',
          '',
        ].join('\n'),
        'b.sh': 'kinds=(spec plan research)\n',
      }).code
    ).toBe(1);
  });

  test('a heredoc apostrophe inside a command substitution and a left shift in a bare arithmetic command do not hide a later array', () => {
    expect(
      execute({
        'a.sh': [
          'text=$(cat <<EOF',
          "it's a heredoc with an apostrophe",
          'EOF',
          ')',
          'kinds=(spec plan research)',
          '',
        ].join('\n'),
        'b.sh': 'kinds=(spec plan research)\n',
      }).code
    ).toBe(1);

    expect(
      execute({
        'a.sh': '((flags = 1 << 3))\nkinds=(spec plan research)\n',
        'b.sh': 'kinds=(spec plan research)\n',
      }).code
    ).toBe(1);
  });
});
