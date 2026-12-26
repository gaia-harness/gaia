import {describe, expect, test} from 'vitest';
import {repair, repairCall, repairDefaulted} from './repairs-fixture.js';

/** A one-story file whose factory sets `format` to `nested`, repaired. */
const repairNested = (nested: string, argument = "'info'"): string =>
  repairCall(
    `(id: string): Story => ({args: {format: ${nested}}})`,
    `badgeStory(${argument})`
  );

describe('repairStoryFile inlining a factory whose nested functions reuse its parameter name', () => {
  test.each([
    ['an object pattern', '({id}) => id'],
    ['an array pattern', '([id]) => id'],
    ['a pattern after a hole', '([, id]) => id'],
    ['a nested pattern', '({row: [{id}]}) => id'],
    ['a renamed property', '({key: id}) => id'],
    ['a rest element', '({key, ...id}) => id'],
    ['a plain parameter', '(id) => id'],
  ])('keeps a reference %s binds', (_label, nested) => {
    expect(repairNested(nested)).toContain(`{format: ${nested}}`);
  });

  test.each([
    ['a default', '({key = id}) => key', "({key = 'info'}) => key"],
    [
      'the body, past a property of the same name',
      '({id: key}) => key + id',
      "({id: key}) => key + 'info'",
    ],
    [
      'the body, past accessors of the same name',
      '() => ({get id() { return id; }, set id(row) {}})',
      "() => ({get id() { return 'info'; }, set id(row) {}})",
    ],
    [
      'a class property value, past its name',
      '() => class { id = id; }',
      "() => class { id = 'info'; }",
    ],
    [
      'the body, past type members of the same name',
      '(row: {id: string; id(): void}) => row.id + id',
      "(row: {id: string; id(): void}) => row.id + 'info'",
    ],
    [
      'the body, past a JSX tag pair of the same name',
      '() => <id>{id}</id>',
      "() => <id>{'info'}</id>",
    ],
    [
      'the body, past a self-closing JSX tag of the same name',
      '() => <p><id />{id}</p>',
      "() => <p><id />{'info'}</p>",
    ],
    [
      'the body, past a namespaced JSX attribute that shares the name',
      '() => <use id:href={id} xlink:id={id} />',
      "() => <use id:href={'info'} xlink:id={'info'} />",
    ],
    [
      'the body, past a named tuple member of the same name',
      '(pair: [id: string, name: string]) => id',
      "(pair: [id: string, name: string]) => 'info'",
    ],
    [
      'the body, past a label of the same name',
      '() => { id: for (;;) { use(id); continue id; break id; } }',
      "() => { id: for (;;) { use('info'); continue id; break id; } }",
    ],
  ])('substitutes a reference in %s', (_label, nested, inlined) => {
    expect(repairNested(nested)).toContain(`{format: ${inlined}}`);
  });

  test.each([
    ['a destructured const', '(row) => { const {id} = row; return id; }'],
    ['a let', '(row) => { let id = row; return id; }'],
    ['a loop variable', '() => { for (const id of []) { use(id); } }'],
    ['a catch variable', '() => { try {} catch (id) { use(id); } }'],
    ['a function declaration', '() => { function id() {} return id; }'],
    ['a class declaration', '() => { class id {} return id; }'],
    ['an enum member', '() => { enum E { id = 1, other = id } return E; }'],
    ['a type alias', '() => { type id = string; const row: id = x; }'],
    ['an interface', '() => { interface id {} const row: id = x; }'],
    ['a type parameter', '<id,>(row: id) => row'],
  ])('leaves the story alone when a body declares %s', (_label, nested) => {
    const source = repairNested(nested);

    expect(source).toContain(`{format: ${nested}}`);
    expect(source).toContain(`badgeStory('info')`);
  });
});

describe('repairStoryFile inlining a factory whose nested functions may bind a name the argument reads', () => {
  test.each([
    [
      'a declaration',
      "() => { const color = 'red'; return paint(color, id); }",
    ],
    ['a parameter', '(items) => items.map((color) => id)'],
  ])('leaves the story alone for %s', (_label, nested) => {
    const source = repairNested(nested, 'color');

    expect(source).toContain(`{format: ${nested}}`);
    expect(source).toContain('badgeStory(color)');
  });

  test.each([
    ['its own parameter', '(row) => row'],
    ['its own local', '() => { const row = 1; return row; }'],
    ['an HTML tag of that name', '<row></row>'],
  ])('inlines an argument that reads %s', (_label, argument) => {
    expect(
      repairNested('(items) => items.map((row) => id)', argument)
    ).toContain(`{format: (items) => items.map((row) => (${argument}))}`);
  });

  test('does not count an HTML tag of a nested parameter name as a read', () => {
    expect(repairNested('[(row) => row, id]', '<row></row>')).toContain(
      '{format: [(row) => row, (<row></row>)]}'
    );
  });

  test('leaves the story alone when an argument also reads the name outside', () => {
    expect(
      repairNested('(items) => items.map((row) => id)', '[row, (row) => row]')
    ).toContain('badgeStory([row, (row) => row])');
  });

  test('inlines an argument no nested binding takes', () => {
    expect(repairNested('(row) => paint(row, id)', 'color')).toContain(
      '{format: (row) => paint(row, color)}'
    );
  });
});

describe('repairStoryFile inlining a factory whose parameter is a JSX tag or read in a type', () => {
  test.each([
    ['a tag given a string', '() => <Id>x</Id>', "'h1'"],
    ['a tag given a lowercase name', '() => <Id />', 'icon'],
    ['a typeof given a string', '(row: typeof id) => row', "'info'"],
    ['a typeof given a keyword literal', '(row: typeof id) => row', 'true'],
    ['a qualified typeof given a string', '(row: typeof id.x) => row', "'a'"],
    ['a type name', '() => { let row: id; }', 'color'],
    ['a tag given a call', '() => <Id />', 'styled()'],
    ['a member tag given a string', '() => <Id.Star />', "'x'"],
  ])('leaves the story alone for %s', (_label, nested, argument) => {
    const parameter = nested.includes('<Id') ? 'Id' : 'id';
    const original = `const meta = {component: Badge};

export default meta;

const badgeStory = (${parameter}) => ({args: {format: ${nested}}});

export const Info = badgeStory(${argument});
`;

    expect(repair(original, original).source).toContain(
      `badgeStory(${argument})`
    );
  });

  test.each([
    [
      'a tag given a component',
      '() => <Id>x</Id>',
      'Icon',
      '() => <Icon>x</Icon>',
    ],
    [
      'a tag given a property',
      '() => <Id />',
      'icons.star',
      '() => <icons.star />',
    ],
    [
      'a member tag given a name',
      '() => <Id.Star />',
      'icons',
      '() => <icons.Star />',
    ],
  ])('inlines %s', (_label, nested, argument, inlined) => {
    const original = `const meta = {component: Badge};

export default meta;

const badgeStory = (Id) => ({args: {format: ${nested}}});

export const Info = badgeStory(${argument});
`;

    expect(repair(original, original).source).toContain(`{format: ${inlined}}`);
  });

  test.each([
    ['a typeof given a name', '(row: typeof id) => row', 'typeof color'],
    ['the right side of a qualified name', '(row: Theme.id) => id', 'Theme.id'],
    [
      'a function type parameter',
      '(use: (color: string) => void) => use(id)',
      'use(color)',
    ],
  ])('inlines past %s', (_label, nested, expected) => {
    const source = repairNested(nested, 'color');

    expect(source).toContain(expected);
    expect(source).not.toContain('badgeStory(color)');
  });
});

describe('repairStoryFile inlining past a method that runs code as it is defined', () => {
  test.each([
    '[nextId()]() {}',
    'get [nextId()]() { return 1; }',
    'Row: class { @tag(nextId()) id() {} }',
    'Row: class { id(@tag(nextId()) row) {} }',
    'Row: class { @tag id() {} }',
  ])('leaves the story alone for %s before a call argument', (member) => {
    expect(
      repairCall(
        `(value) => ({args: {${member}, value}})`,
        'badgeStory(nextId())'
      )
    ).toContain('badgeStory(nextId())');
  });
});

describe('repairStoryFile inlining a name read outside the method whose parameter shares it', () => {
  test.each([
    ['a computed name', '{[row](row) {}}', "{['x'](row) {}}"],
    [
      'a decorator',
      'class { @tag(row) id(row) {} }',
      "class { @tag('x') id(row) {} }",
    ],
  ])('substitutes the parameter in %s', (_label, read, inlined) => {
    expect(
      repairCall(`(row) => ({args: {value: ${read}}})`, "badgeStory('x')")
    ).toContain(`{value: ${inlined}}`);
  });

  test('leaves the story alone when an argument reads a reassigned variable there', () => {
    const argument = '() => ({[row](row) {}})';

    expect(
      repairCall(
        "(onPick) => ({render: () => use(onPick())});\nlet row = 'a';\nrow = 'b'",
        `badgeStory(${argument})`
      )
    ).toContain(`badgeStory(${argument})`);
  });
});

describe('repairStoryFile inlining a factory whose parameter is named meta', () => {
  test('leaves import.meta as it is', () => {
    const original = `const meta = {component: Badge};

export default meta;

const envStory = (meta) => ({args: {mode: import.meta.env.MODE, label: meta}});

export const Env = envStory('x');
`;

    expect(repair(original, original).source).toContain(
      "{mode: import.meta.env.MODE, label: 'x'}"
    );
  });
});

describe('repairStoryFile inlining a factory that does more than read its parameters', () => {
  test.each([
    ['an assignment', "() => { id = 'x'; }"],
    ['a compound assignment', '() => { id += 1; }'],
    ['a postfix increment', '() => { id++; }'],
    ['a prefix decrement', '() => { --id; }'],
    ['an array destructuring assignment', '(row) => { [id] = row; }'],
    ['an object destructuring assignment', '(row) => { ({id} = row); }'],
    ['a renamed destructuring target', '(row) => { ({key: id = 1} = row); }'],
    ['a rest destructuring target', '(row) => { [...id] = row; }'],
    ['a for-of target', '(rows) => { for (id of rows) { use(); } }'],
    ['a for-in target', '(row) => { for (id in row) { use(); } }'],
  ])('leaves the story alone for %s', (_label, nested) => {
    const source = repairNested(nested);

    expect(source).toContain(`{format: ${nested}}`);
    expect(source).toContain(`badgeStory('info')`);
  });

  test.each([
    [
      'a write to a nested parameter of the same name',
      '(id) => { id += 1; }',
      '(id) => { id += 1; }',
    ],
    [
      'the value a write takes',
      '(row) => { row.key = id; }',
      "(row) => { row.key = 'info'; }",
    ],
  ])('still inlines past %s', (_label, nested, inlined) => {
    expect(repairNested(nested)).toContain(`{format: ${inlined}}`);
  });

  test('leaves the story alone when a used default reads a parameter', () => {
    expect(repairDefaulted("badgeStory('x')")).toContain("badgeStory('x')");
  });

  test('inlines when the call passes the argument the default would give', () => {
    expect(repairDefaulted("badgeStory('x', 'y')")).toContain("title: 'y'");
  });
});
