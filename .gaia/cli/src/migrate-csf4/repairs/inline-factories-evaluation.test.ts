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
    ['`$${label}{x}`', "''", "`$${''}{x}`"],
  ])('keeps %s apart from %s', (read, argument, inlined) => {
    expect(
      repairCall(
        `(label: string): Story => ({args: {text: ${read}}})`,
        `badgeStory(${argument})`
      )
    ).toContain(`{text: ${inlined}}`);
  });
});

describe('repairStoryFile inlining arguments that must run in the order passed', () => {
  test.each([
    [
      'are read out of order',
      '(id, title) => ({args: {title, id}})',
      'badgeStory(nextId(), nextId())',
    ],
    [
      'follow a call the factory makes',
      '(value) => ({args: {key: nextId(), value}})',
      'badgeStory(nextId())',
    ],
    [
      'follow a conditional write the factory makes',
      '(value) => ({args: {key: flag && count++, value}})',
      'badgeStory(nextId())',
    ],
    [
      'include a default read before the argument',
      '(id, title = nextId()) => ({args: {title, id}})',
      'badgeStory(nextId())',
    ],
  ])('leaves the story alone when calls %s', (_label, factory, call) => {
    expect(repairCall(factory, call)).toContain(call);
  });

  test('inlines calls read in the order they are passed', () => {
    expect(
      repairCall(
        '(id, title) => ({args: {id, title: wrap(title)}})',
        'badgeStory(first(), second())'
      )
    ).toContain('{id: first(), title: wrap((second()))}');
  });
});

describe('repairStoryFile inlining an argument for a defaulted parameter', () => {
  const factory = "(label, title = 'd') => ({args: {label, title}})";

  test('gives the default for a non-null asserted undefined', () => {
    expect(repairCall(factory, "badgeStory('x', undefined!)")).toContain(
      "{label: 'x', title: 'd'}"
    );
  });

  test.each(["flag ? 'a' : undefined", 'tones.info', 'pick()', 'TONE'])(
    'leaves the story alone when %s may be undefined',
    (argument) => {
      const call = `badgeStory('x', ${argument})`;

      expect(repairCall(factory, call)).toContain(call);
    }
  );
});

describe('repairStoryFile inlining a factory that reads what only it defines', () => {
  test.each([
    [
      'its arguments object',
      'function (label) { return {args: {label, count: arguments.length}}; }',
    ],
    ['its type parameter', '<T,>(row: T) => ({args: {row: row as T}})'],
  ])('leaves the story alone for %s', (_label, factory) => {
    expect(repairCall(factory, "badgeStory('x')")).toContain("badgeStory('x')");
  });

  test('inlines past the arguments object of a nested function', () => {
    expect(
      repairCall(
        'function (label) { return {args: {label}, play: function () { use(arguments); }}; }',
        "badgeStory('x')"
      )
    ).toContain("meta.story({args: {label: 'x'}");
  });
});

describe('repairStoryFile removing a factory declared beside another value', () => {
  test('keeps the other declaration', () => {
    const source = repairCall(
      "(tone) => ({args: {tone, label: LABEL}}), LABEL = 'New'",
      "badgeStory('info')"
    );

    expect(source).toContain(
      "meta.story({args: {tone: 'info', label: LABEL}})"
    );
    expect(source).toContain("LABEL = 'New'");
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
