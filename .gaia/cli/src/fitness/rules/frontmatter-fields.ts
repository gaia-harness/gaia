import {
  codePoints,
  keyLine,
  nonEmptyString,
  perFile,
} from './frontmatter-support.js';

/** Anthropic's Agent Skills cap on a skill's `name`. */
const NAME_MAX_CODE_POINTS = 64;
/** Anthropic's Agent Skills cap on a skill's `description`. */
const DESCRIPTION_MAX_CODE_POINTS = 1024;
/** Claude Code cuts a listing entry's description plus `when_to_use` here. */
const LISTING_MAX_CODE_POINTS = 1536;

const NAME_CHARSET = /^[\da-z]+(?:-[\da-z]+)*$/;
const RESERVED_WORDS: ReadonlySet<string> = new Set(['anthropic', 'claude']);
const XML_TAG = /<\/?[A-Z][^>]*>/i;

export const namePresent = perFile(['skill', 'agent'], (parsed) =>
  nonEmptyString(parsed.data.name) === undefined ?
    [
      {
        line: 1,
        message: 'The "name" field is missing or empty.',
        remediation: 'Add a "name" field naming the skill or agent.',
      },
    ]
  : []
);

export const nameMaxLength = perFile(['skill', 'agent'], (parsed) => {
  const name = nonEmptyString(parsed.data.name);

  return name !== undefined && codePoints(name) > NAME_MAX_CODE_POINTS ?
      [
        {
          line: keyLine(parsed.raw, 'name'),
          message: `The name is ${codePoints(name)} characters; the limit is ${NAME_MAX_CODE_POINTS}.`,
          remediation: `Shorten the name to ${NAME_MAX_CODE_POINTS} characters or fewer.`,
        },
      ]
    : [];
});

export const nameCharset = perFile(['skill', 'agent'], (parsed) => {
  const name = nonEmptyString(parsed.data.name);

  return name !== undefined && !NAME_CHARSET.test(name) ?
      [
        {
          line: keyLine(parsed.raw, 'name'),
          message:
            'The name must be lowercase letters and digits in hyphen-separated groups.',
          remediation:
            'Rename it with only a-z, 0-9 and single hyphens, with no leading or trailing hyphen.',
        },
      ]
    : [];
});

export const nameReservedWord = perFile(['skill', 'agent'], (parsed) => {
  const name = nonEmptyString(parsed.data.name);
  const reserved = name?.split('-').find((token) => RESERVED_WORDS.has(token));

  return reserved === undefined ?
      []
    : [
        {
          line: keyLine(parsed.raw, 'name'),
          message: `The name holds the reserved word "${reserved}".`,
          remediation: 'Remove the reserved word from the name.',
        },
      ];
});

export const descriptionNonEmpty = perFile(
  ['skill', 'command', 'agent'],
  (parsed) =>
    nonEmptyString(parsed.data.description) === undefined ?
      [
        {
          line: keyLine(parsed.raw, 'description'),
          message: 'The "description" field is missing, not text, or empty.',
          remediation:
            'Add a description saying what the file does and when to use it.',
        },
      ]
    : []
);

export const descriptionMaxLength = perFile(['skill', 'command'], (parsed) => {
  const description = nonEmptyString(parsed.data.description);

  return (
      description !== undefined &&
        codePoints(description) > DESCRIPTION_MAX_CODE_POINTS
    ) ?
      [
        {
          line: keyLine(parsed.raw, 'description'),
          message: `The description is ${codePoints(description)} characters; the limit is ${DESCRIPTION_MAX_CODE_POINTS}.`,
          remediation: `Shorten the description to ${DESCRIPTION_MAX_CODE_POINTS} characters or fewer.`,
        },
      ]
    : [];
});

export const listingTruncation = perFile(['skill', 'command'], (parsed) => {
  const description = nonEmptyString(parsed.data.description) ?? '';
  const whenToUse = nonEmptyString(parsed.data.when_to_use) ?? '';
  const total = codePoints(description) + codePoints(whenToUse);

  return total > LISTING_MAX_CODE_POINTS ?
      [
        {
          line: keyLine(parsed.raw, 'description'),
          message: `The description plus when_to_use is ${total} characters; the session listing cuts it at ${LISTING_MAX_CODE_POINTS}.`,
          remediation: `Trim the description and when_to_use to ${LISTING_MAX_CODE_POINTS} characters together, keeping the trigger words first.`,
        },
      ]
    : [];
});

export const descriptionXmlTag = perFile(
  ['skill', 'command', 'agent'],
  (parsed) => {
    const description = nonEmptyString(parsed.data.description);
    const outsideCode = description?.replaceAll(/(`+)[\s\S]*?\1/g, '');

    return outsideCode !== undefined && XML_TAG.test(outsideCode) ?
        [
          {
            line: keyLine(parsed.raw, 'description'),
            message: 'The description holds an XML tag.',
            remediation:
              'Remove the tag, or put it in backticks if it must be shown.',
          },
        ]
      : [];
  }
);
