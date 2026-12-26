import {describe, expect, test} from 'vitest';
import {repair, repairCall} from './repairs-fixture.js';

describe('repairStoryFile inlining an argument that reads a reassigned variable', () => {
  const later = '(value: number) => ({render: () => value})';
  const reassigned = `${later};\nlet row = 1;\nrow = 2`;

  test.each(['row', 'row + 1', '<Badge n={row} />'])(
    'leaves the story alone when %s is read inside a function',
    (argument) => {
      expect(repairCall(reassigned, `badgeStory(${argument})`)).toContain(
        `badgeStory(${argument})`
      );
    }
  );

  test('leaves the story alone when a call the factory makes runs first', () => {
    expect(
      repairCall(
        '(value: number) => ({args: {key: nextId(), value}});\nlet row = 0;\nconst nextId = () => row++',
        'badgeStory(row)'
      )
    ).toContain('badgeStory(row)');
  });

  test('inlines it where it is read as the story is built', () => {
    expect(
      repairCall(
        '(value: number) => ({args: {value}});\nlet row = 1;\nrow++',
        'badgeStory(row)'
      )
    ).toContain('{value: row}');
  });

  test('inlines a variable the file never reassigns', () => {
    expect(repairCall(`${later};\nconst row = 1`, 'badgeStory(row)')).toContain(
      'render: () => row'
    );
  });
});

describe('repairStoryFile inlining a function that binds what it reads', () => {
  const inRender = '(onPick) => ({render: () => use(onPick)})';
  const reassigned = `${inRender};\nlet row = 1;\nrow = 2;\nlet n = 0;\nn = 1`;

  test.each([
    '() => { let n = 0; n += 1; return n; }',
    '(row) => row.id',
    'function () { return this.id; }',
  ])('inlines %s', (argument) => {
    expect(repairCall(reassigned, `badgeStory(${argument})`)).toContain(
      `use((${argument}))`
    );
  });

  test.each([
    '() => row',
    '() => this.id',
    'function () { return row; }',
    '() => ({[this.key]() {}})',
  ])('leaves the story alone for %s', (argument) => {
    expect(repairCall(reassigned, `badgeStory(${argument})`)).toContain(
      `badgeStory(${argument})`
    );
  });
});

describe('repairStoryFile inlining a `this` argument', () => {
  test.each([
    ['inside a function', '(context) => ({play() { use(context); }})'],
    ['twice', '(context) => ({args: {a: context, b: context}})'],
  ])('leaves the story alone when it is read %s', (_label, factory) => {
    expect(repairCall(factory, 'badgeStory(this)')).toContain(
      'badgeStory(this)'
    );
  });
});

describe('repairStoryFile inlining a string that holds a carriage return', () => {
  test('keeps it as an interpolation', () => {
    const source = repairCall(
      '(text: string) => ({args: {body: `> ${text}`}})',
      String.raw`badgeStory('a\r\nb')`
    );

    expect(source).toContain('{body: `> ${(');
    expect(source).toContain(String.raw`('a\r\nb')}`);
  });
});

describe('repairStoryFile inlining a member read the factory calls', () => {
  test.each([
    ["format('x')", 'tones.format'],
    ["(format as Format)('x')", "tones['format']"],
    ['format`x`', 'tones.format'],
  ])('leaves the story alone for %s given %s', (read, argument) => {
    expect(
      repairCall(
        `(format) => ({args: {label: ${read}}})`,
        `badgeStory(${argument})`
      )
    ).toContain(`badgeStory(${argument})`);
  });

  test('inlines a plain name the factory calls', () => {
    expect(
      repairCall(
        "(format) => ({args: {label: format('x')}})",
        'badgeStory(shout)'
      )
    ).toContain("{label: shout('x')}");
  });
});

describe('repairStoryFile inlining every story of an exported factory', () => {
  test('keeps the factory', () => {
    const declaration =
      'export function badgeStory(tone) { return {args: {tone}}; }';
    const original = `import Badge from '..';

const meta = {component: Badge};

export default meta;

${declaration}

export const Info = badgeStory('info');
`;
    const {source} = repair(original, original);

    expect(source).toContain("meta.story({args: {tone: 'info'}})");
    expect(source).toContain(declaration);
  });
});
