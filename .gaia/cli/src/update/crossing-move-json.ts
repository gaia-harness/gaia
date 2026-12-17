/** Minimal text edits to the adopter's JSON files, keeping their formatting. */
import {escapeRegExp} from '../util/escape-regexp.js';

const topIndent = (text: string): string =>
  /^([\t ]+)"/mu.exec(text)?.[1] ?? '  ';

/** Sets the top-level `name` string by replacing only its value. */
export const withName = (text: string, name: string): string => {
  const indent = escapeRegExp(topIndent(text));
  const pattern = new RegExp(
    String.raw`^(${indent}"name"\s*:\s*)"[^"]*"`,
    'mu'
  );

  return text.replace(pattern, (_match, head: string) => `${head}"${name}"`);
};

/** Appends one top-level property before the object's closing brace. */
export const withProperty = (
  text: string,
  key: string,
  value: string
): string => {
  const close = text.lastIndexOf('}');
  const body = text.slice(0, close).trimEnd();

  return `${body},\n${topIndent(text)}"${key}": ${value}\n${text.slice(close)}`;
};

export const parseObject = (
  text: string
): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(text);

    return (
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ) ?
        (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};
