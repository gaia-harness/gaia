import type {RuleContext} from '../context.js';
import type {RawFinding, RuleDefinition} from '../types.js';
import {
  descriptionMaxLength,
  descriptionNonEmpty,
  descriptionXmlTag,
  listingTruncation,
  nameCharset,
  nameMaxLength,
  namePresent,
  nameReservedWord,
} from './frontmatter-fields.js';
import {keyLine, nonEmptyString, parsedFilesOf} from './frontmatter-support.js';
import type {Parsed} from './frontmatter-support.js';

const TOP_LEVEL_SCALAR = /^([A-Z_][\w-]*)[\t ]*:[\t ]+(\S.*)$/i;

const SKILL_DIRECTORY = /(?:^|\/)\.claude\/skills\/([^/]+)\/SKILL\.md$/;
const COMMAND_STEM = /(?:^|\/)\.claude\/commands\/(.+)\.md$/;
const AGENT_STEM = /(?:^|\/)\.claude\/agents\/(.+)\.md$/;

/** Top-level `key: value` lines whose plain value changes meaning in YAML. */
const hazardsOf = (raw: string): readonly {key: string; line: number}[] =>
  raw.split('\n').flatMap((text, index) => {
    const match = TOP_LEVEL_SCALAR.exec(text);
    const key = match?.[1];
    const value = match?.[2]?.trim();

    if (key === undefined || value === undefined) return [];
    // Quoted, block and flow values are not plain scalars; a bare `#` starts a comment.
    if (/^["#'>[{|]/.test(value)) return [];

    const hazardous =
      value.startsWith('`') || value.includes(': ') || value.includes(' #');

    return hazardous ? [{key, line: index + 2}] : [];
  });

const effectiveName = (parsed: Parsed): string | undefined => {
  const declared = nonEmptyString(parsed.data.name)?.trim();

  if (declared !== undefined) return declared;

  const {path} = parsed.file;
  const skill = SKILL_DIRECTORY.exec(path)?.[1];

  if (skill !== undefined) return skill;

  const stem = (COMMAND_STEM.exec(path) ?? AGENT_STEM.exec(path))?.[1];

  return stem?.replaceAll('/', ':');
};

const collisionCheck = (context: RuleContext): readonly RawFinding[] => {
  const named = parsedFilesOf(context, ['skill', 'command', 'agent']).flatMap(
    (parsed) => {
      const name = parsed.ok ? effectiveName(parsed) : undefined;

      return name === undefined ? [] : [{name, parsed}];
    }
  );
  const counts = new Map<string, number>();

  for (const {name} of named) counts.set(name, (counts.get(name) ?? 0) + 1);

  return named
    .filter(({name}) => (counts.get(name) ?? 0) > 1)
    .map(({name, parsed}) => ({
      file: parsed.file.path,
      line:
        nonEmptyString(parsed.data.name) === undefined ? 1 : (
          keyLine(parsed.raw, 'name')
        ),
      message: `Another skill, command or agent is also named "${name}", so only one can be invoked by that name.`,
      remediation: 'Give each skill, command and agent a unique name.',
    }));
};

const parseCheck = (context: RuleContext): readonly RawFinding[] =>
  parsedFilesOf(context, ['skill', 'command', 'agent'])
    .filter((parsed) => !parsed.ok && hazardsOf(parsed.raw).length === 0)
    .map((parsed) => ({
      file: parsed.file.path,
      line: 1,
      message: `Frontmatter cannot be read: ${parsed.error ?? 'unknown error'}.`,
      remediation:
        'Start the file with a "---" line, close the block with another "---" line, and keep a YAML mapping between them.',
    }));

const hazardCheck = (context: RuleContext): readonly RawFinding[] =>
  parsedFilesOf(context, ['skill', 'command', 'agent']).flatMap((parsed) =>
    hazardsOf(parsed.raw).map(({key, line}) => ({
      file: parsed.file.path,
      line,
      message: `The unquoted "${key}" value holds ": " or " #", or starts with a backtick, which YAML reads as a mapping or a comment instead of text.`,
      remediation: `Wrap the "${key}" value in double quotes.`,
    }))
  );

export const FRONTMATTER_RULES: readonly RuleDefinition[] = [
  {
    appliesTo: ['skill', 'command', 'agent'],
    category: 'frontmatter',
    check: collisionCheck,
    detection:
      'Two skills, commands or agents share an effective name (the frontmatter name, else the directory or file stem with its subdirectory namespace).',
    ruleId: 'frontmatter.name-collision',
    severity: 'warning',
  },
  {
    appliesTo: ['skill', 'command', 'agent'],
    category: 'frontmatter',
    check: parseCheck,
    detection:
      'The first line is not "---", no closing "---" exists, or the block is not a YAML mapping, unless the yaml-hazard rule already fired on the file.',
    ruleId: 'frontmatter.parse',
    severity: 'warning',
  },
  {
    appliesTo: ['skill', 'command'],
    category: 'frontmatter',
    check: descriptionMaxLength,
    detection: 'The description is over 1024 code points.',
    ruleId: 'frontmatter.skill.description.max-length',
    severity: 'warning',
  },
  {
    appliesTo: ['skill', 'command'],
    category: 'frontmatter',
    check: listingTruncation,
    detection:
      'The description plus when_to_use is over the 1536-character listing cap.',
    ruleId: 'frontmatter.skill.description.listing-truncation',
    severity: 'warning',
  },
  {
    appliesTo: ['skill', 'command', 'agent'],
    category: 'frontmatter',
    check: descriptionNonEmpty,
    detection: 'The description is missing, not a string, or empty after trim.',
    ruleId: 'frontmatter.skill.description.non-empty',
    severity: 'warning',
  },
  {
    appliesTo: ['skill', 'command', 'agent'],
    category: 'frontmatter',
    check: descriptionXmlTag,
    detection: 'The description holds an XML tag outside backtick spans.',
    ruleId: 'frontmatter.skill.description.xml-tag',
    severity: 'warning',
  },
  {
    appliesTo: ['skill', 'agent'],
    category: 'frontmatter',
    check: nameCharset,
    detection:
      'The name does not match lowercase letters and digits in hyphen-separated groups.',
    ruleId: 'frontmatter.skill.name.charset',
    severity: 'warning',
  },
  {
    appliesTo: ['skill', 'agent'],
    category: 'frontmatter',
    check: nameMaxLength,
    detection: 'The name is over 64 code points.',
    ruleId: 'frontmatter.skill.name.max-length',
    severity: 'warning',
  },
  {
    appliesTo: ['skill', 'agent'],
    category: 'frontmatter',
    check: namePresent,
    detection: 'The name is missing or empty after trim.',
    ruleId: 'frontmatter.skill.name.present',
    severity: 'warning',
  },
  {
    appliesTo: ['skill', 'agent'],
    category: 'frontmatter',
    check: nameReservedWord,
    detection:
      'A hyphen-separated token of the name is "anthropic" or "claude".',
    ruleId: 'frontmatter.skill.name.reserved-word',
    severity: 'warning',
  },
  {
    appliesTo: ['skill', 'command', 'agent'],
    category: 'frontmatter',
    check: hazardCheck,
    detection:
      'A top-level frontmatter value that is not quoted holds ": " or " #", or starts with a backtick.',
    ruleId: 'frontmatter.yaml-hazard',
    severity: 'warning',
  },
];
