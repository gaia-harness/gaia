import {describe, expect, test} from 'vitest';
import {
  asSentenceEnd,
  defuseMarkup,
  firstSentence,
  modelDisplayName,
} from '../comment-format.js';

describe('firstSentence', () => {
  test.each([
    ['One. Two.', 'One.'],
    ['Use `a.B` here. Then more.', 'Use `a.B` here.'],
    ['Say it, e.g. That works. Next.', 'Say it, e.g. That works.'],
    ['Reads (a.ts:3) once. Next', 'Reads (a.ts:3) once.'],
    ['no break at all', 'no break at all'],
    ['Line\nbreak. Next', 'Line break.'],
    ['It is missing. 3 callers pass raw input.', 'It is missing.'],
    ['It is missing. so it leaks.', 'It is missing.'],
    ['It is missing. **Fix** it.', 'It is missing.'],
    ['It is missing. [a](b) shows it.', 'It is missing.'],
    ['Use `x here. Then more.', 'Use `x here.'],
    ['A path (e.g. src) breaks. Next.', 'A path (e.g. src) breaks.'],
  ])('%j leads with %j', (text, lead) => {
    expect(firstSentence(text)).toBe(lead);
  });
});

describe('asSentenceEnd', () => {
  test.each([
    ['is it absent', 'is it absent.'],
    ['it is absent...', 'it is absent.'],
    ['is it absent?', 'is it absent?'],
    ['the brief says "absent."', 'the brief says "absent."'],
    ['the brief says (absent?)', 'the brief says (absent?)'],
    ['the brief says "absent"', 'the brief says "absent".'],
  ])('%j ends as %j', (reason, ended) => {
    expect(asSentenceEnd(reason)).toBe(ended);
  });
});

describe('modelDisplayName', () => {
  test.each([
    ['claude-sonnet-5-5', 'Sonnet 5.5'],
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
    ['claude-opus-4', 'Opus 4'],
    ['agent:code-audit-shell', 'agent:code-audit-shell'],
    ['default', 'default'],
  ])('%s reads as %s', (id, name) => {
    expect(modelDisplayName(id)).toBe(name);
  });
});

describe('defuseMarkup', () => {
  test.each(['pre', 'script', 'style', 'textarea', 'details'])(
    'a leading <%s tag cannot open an HTML block',
    (tag) => {
      expect(defuseMarkup(`<${tag}> blocks`)).not.toMatch(/^<\S/);
    }
  );
});
