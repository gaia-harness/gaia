/** The Markdown the sweep's reports are made of. */

export const usd = (value: number): string => `$${value.toFixed(2)}`;

export const list = (lines: readonly string[]): string =>
  lines.length === 0 ? 'None.' : lines.map((line) => `- ${line}`).join('\n');

/** A title and its sections, each a heading and a body. */
export const reportText = (
  opening: string,
  sections: readonly (readonly [string, string])[]
): string =>
  `${opening}\n\n${sections
    .map(([title, body]) => `## ${title}\n\n${body}`)
    .join('\n\n')}\n`;
