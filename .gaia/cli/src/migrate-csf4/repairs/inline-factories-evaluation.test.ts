import {describe, expect, test} from 'vitest';
import {repairCall, repairDefaulted} from './repairs-fixture.js';

describe('repairStoryFile inlining a call that passes undefined', () => {
  test.each(['undefined', 'void 0'])(
    'gives the default where the argument is %s',
    (argument) => {
      expect(
        repairCall(
          "(label: string, title = 'd'): Story => ({args: {label, title}})",
          `badgeStory('x', ${argument})`
        )
      ).toContain("meta.story({args: {label: 'x', title: 'd'}})");
    }
  );

  test.each(['void fn()', '(void fn())', 'void fn() as any'])(
    'leaves the story alone when %s runs code to give undefined',
    (argument) => {
      expect(
        repairCall(
          "(title = 'd'): Story => ({args: {title}})",
          `badgeStory(${argument})`
        )
      ).toContain(`badgeStory(${argument})`);
    }
  );

  test('leaves the story alone when that default reads a parameter', () => {
    expect(repairDefaulted("badgeStory('x', undefined)")).toContain(
      "badgeStory('x', undefined)"
    );
  });
});

describe('repairStoryFile inlining an argument that must be evaluated once', () => {
  const twice =
    '(value: unknown): Story => ({args: {value}, play: () => use(value)})';

  test.each([
    'fn()',
    'new Date()',
    '{row: 1}',
    '[1]',
    '() => 1',
    'function () {}',
    '`a ${fn()}`',
    'rows[next()]',
    '/a/g',
  ])('leaves the story alone for %s read twice', (argument) => {
    expect(repairCall(twice, `badgeStory(${argument})`)).toContain(
      `badgeStory(${argument})`
    );
  });

  test('leaves the story alone for such a default read twice', () => {
    expect(
      repairCall(
        '(value = fn()): Story => ({args: {value}, play: () => use(value)})',
        'badgeStory()'
      )
    ).toContain('badgeStory()');
  });

  test.each([
    [
      'is read in a function',
      '(value: unknown): Story => ({play: () => use(value)})',
    ],
    ['is never read', '(value: unknown): Story => ({args: {}})'],
  ])('leaves the story alone when a call %s', (_label, factory) => {
    expect(repairCall(factory, 'badgeStory(fn())')).toContain(
      'badgeStory(fn())'
    );
  });

  test('inlines a call read once as the story is built', () => {
    expect(
      repairCall(
        '(value: unknown): Story => ({args: {value}})',
        'badgeStory(fn())'
      )
    ).toContain('meta.story({args: {value: fn()}})');
  });

  test.each(["'a'", '-1', 'true', 'null', 'TONE', 'tones.info', 'tones[0]'])(
    'inlines %s into every read',
    (argument) => {
      expect(repairCall(twice, `badgeStory(${argument})`)).not.toContain(
        'badgeStory'
      );
    }
  );
});

describe('repairStoryFile inlining a number that a member is read from', () => {
  test.each([
    ['count.toString()', '(3).toString()'],
    ['count?.toFixed()', '(3)?.toFixed()'],
  ])('parenthesizes it in %s', (read, inlined) => {
    expect(
      repairCall(
        `(count: number): Story => ({args: {label: ${read}}})`,
        'badgeStory(3)'
      )
    ).toContain(`{label: ${inlined}}`);
  });
});

describe('repairStoryFile inlining a read that may not run', () => {
  test.each([
    ['a ternary branch', 'flag ? value : 1'],
    ['the right of &&', 'flag && value'],
    ['the right of ||', 'flag || value'],
    ['the right of ??', 'flag ?? value'],
    ['an optional call', 'flag?.(value)'],
    ['a logical assignment', '(seen ||= value)'],
  ])('leaves a call read in %s alone', (_label, read) => {
    expect(
      repairCall(
        `(value: unknown): Story => ({args: {x: ${read}}})`,
        'badgeStory(fn())'
      )
    ).toContain('badgeStory(fn())');
  });

  test('inlines a call read in the condition', () => {
    expect(
      repairCall(
        '(value: unknown): Story => ({args: {x: value ? 1 : 2}})',
        'badgeStory(fn())'
      )
    ).toContain('{x: (fn()) ? 1 : 2}');
  });
});

describe('repairStoryFile inlining a parameter into a tagged template', () => {
  test('keeps the parts of a tagged template apart', () => {
    expect(
      repairCall(
        '(tone: string): Story => ({args: {css: css`a ${tone}`}})',
        "badgeStory('red')"
      )
    ).toContain("{css: css`a ${'red'}`}");
  });
});

describe('repairStoryFile inlining a string that would join into an interpolation', () => {
  test.each([
    ['`$${label}`', "'{x}'", "`$${'{x}'}`"],
    ['`${label}{x}`', "'$'", "`${'$'}{x}`"],
  ])('keeps %s apart from %s', (read, argument, inlined) => {
    expect(
      repairCall(
        `(label: string): Story => ({args: {text: ${read}}})`,
        `badgeStory(${argument})`
      )
    ).toContain(`{text: ${inlined}}`);
  });
});

describe('repairStoryFile inlining a call with an extra argument', () => {
  test('leaves the story alone when that argument does something', () => {
    expect(
      repairCall(
        '(id: string): Story => ({args: {id}})',
        "badgeStory('x', register())"
      )
    ).toContain("badgeStory('x', register())");
  });
});

describe('repairStoryFile inlining a JSX argument', () => {
  const inRender =
    '(icon: ReactNode): Story => ({render: () => <Frame>{icon}</Frame>})';
  const twice =
    '(icon: ReactNode): Story => ({args: {icon}, play: () => use(icon)})';

  test.each([
    '<Icon />',
    '<Icon tone="info" size={3} disabled />',
    '<Icon {...tones.info}>Saved {count}</Icon>',
    '<><Icon />{label}</>',
  ])('inlines %s into every read', (argument) => {
    expect(repairCall(inRender, `badgeStory(${argument})`)).toContain(
      `<Frame>{(${argument})}</Frame>`
    );
    expect(repairCall(twice, `badgeStory(${argument})`)).toContain(
      `args: {icon: ${argument}}, play: () => use((${argument}))`
    );
  });

  test.each(['() => 1', '<Icon onClick={() => 1} />'])(
    'inlines %s read once inside a function, not read twice',
    (argument) => {
      expect(repairCall(inRender, `badgeStory(${argument})`)).toContain(
        `<Frame>{(${argument})}</Frame>`
      );
      expect(repairCall(twice, `badgeStory(${argument})`)).toContain(
        `badgeStory(${argument})`
      );
    }
  );

  test.each([
    '<Icon style={{top: 1}} />',
    '<Icon tone={pick()} />',
    '<Frame><Icon key={new Date()} /></Frame>',
    '<>{[1]}</>',
    '<Icon {...build()} />',
  ])('leaves the story alone for %s', (argument) => {
    for (const factory of [inRender, twice]) {
      expect(repairCall(factory, `badgeStory(${argument})`)).toContain(
        `badgeStory(${argument})`
      );
    }
  });
});
