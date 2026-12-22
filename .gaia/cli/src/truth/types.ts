/** The rows the sweep's steps pass to each other, and the schemas that check a model's. */
import {z} from 'zod';

/** Where a statement sits in a code file decides how a false one is fixed. */
const SURFACES = ['comment', 'doc', 'message'] as const;

/** The kinds of claim, each with the meaning the extraction is given. */
export const CLAIM_KINDS = {
  behavior: 'what a script, hook, config key, skill or command does',
  count:
    'a number: how many, a size, a duration, a threshold, a version, a price, a date',
  'exit-code': 'what a command exits with, and when',
  flag: 'an option, argument or variable and its effect',
  guarantee: 'always, never, every, only, refuses, blocks, fails closed',
  list: 'a set written as complete: callers, steps, outcomes, paths',
  owner: 'which file holds or defines a fact',
  path: 'that a file or folder exists, or where it is',
  routing: 'which agent, skill, command or hook runs for what, and when',
} as const;

export const claimKindSchema = z.literal(
  Object.keys(CLAIM_KINDS) as [keyof typeof CLAIM_KINDS]
);

const extractedClaimSchema = z.object({
  claim: z.string().min(1),
  kind: claimKindSchema,
  // Not `positive`: the gate drops a claim outside its range, and this would
  // refuse every other claim of the answer with it.
  line: z.number().int(),
  quote: z.string().min(1),
  surface: z.literal(SURFACES),
});

export const extractedChunkSchema = z.object({
  claims: z.array(extractedClaimSchema),
  end: z.number().int(),
  path: z.string(),
  start: z.number().int(),
});

/** A range of lines one extraction covers. */
export type Chunk = {
  end: number;
  path: string;
  start: number;
  stratum: string;
  words: number;
};

/** A checkable statement. An older pass's claim carries no quote. */
export type Claim = Omit<z.infer<typeof extractedClaimSchema>, 'quote'> & {
  id: string;
  path: string;
  quote?: string;
  stratum: string;
};

export type ExtractedChunk = z.infer<typeof extractedChunkSchema>;

const citationSchema = z.object({
  end: z.number().int().positive(),
  path: z.string().min(1),
  start: z.number().int().positive(),
});

/** A span of the judged tree, by its path from the root. */
export type Citation = z.infer<typeof citationSchema>;

const searchSchema = z.object({
  /** How many lines it matched. */
  matches: z.number().int().nonnegative(),
  paths: z.array(z.string().min(1)).min(1),
  /** A Perl-style pattern, matched line by line. */
  pattern: z.string().min(1),
});

/** A search of tracked files, for a claim that something does not exist. */
export type Search = z.infer<typeof searchSchema>;

const evidenced = {
  citations: z.array(citationSchema).default([]),
  id: z.string(),
  line_now: z.number().int().nullish(),
  searches: z.array(searchSchema).default([]),
};

export type CitedRow = {citations: Citation[]; searches: Search[]};

export const verdictSchema = z.object({
  ...evidenced,
  evidence: z.string(),
  soft: z.boolean().default(false),
  truth: z.string().nullish(),
  verdict: z.literal(['false', 'gone', 'true', 'unsure']),
});

export type Verdict = z.infer<typeof verdictSchema>;

export const rejudgementSchema = z.object({
  ...evidenced,
  behavior_bug: z.boolean().default(false),
  /** The file does not make the statement, so there is nothing to cite. */
  gone: z.boolean().default(false),
  reason: z.string(),
  truth: z.string().nullish(),
  /** Nothing in the repository settles it, or its statement is absent and `gone` is refused, or it is a false comment a tool parses, so it has no citation. */
  unverifiable: z.boolean().default(false),
  verdict: z.literal(['amend', 'drop', 'hold']),
});

export type Rejudgement = z.infer<typeof rejudgementSchema>;

/** How a false statement is fixed. `point` replaces it with a pointer to its owner. */
const FIX_ACTIONS = ['correct', 'delete', 'point', 'trim'] as const;

export type FixAction = (typeof FIX_ACTIONS)[number];

export const confirmationSchema = rejudgementSchema.extend({
  /** Empty on a row that carries no fix; the gate asks for one where a fix is due. */
  action: z.union([
    z.literal(FIX_ACTIONS).nullish(),
    z.literal('').transform(() => undefined),
  ]),
  action_reason: z.string().nullish(),
  /** The names a deleted or cut comment defines, and where else the file uses them. */
  names_checked: z.string().nullish(),
  new: z.string().nullish(),
  old: z.string().nullish(),
  /** Tests that assert the old text. */
  pins: z.array(z.string()).default([]),
  /** Whether a script could have found this, for the report alone: no value here rejects a row. */
  script_check: z.literal(['no', 'yes']).nullish().catch(null),
  script_compares: z.string().nullish().catch(null),
});

export type Confirmation = z.infer<typeof confirmationSchema>;

export const wordingSchema = z.object({
  kind: z.literal(['leading-word', 'misused-word', 'shorter']),
  line: z.number().int().positive(),
  new: z.string(),
  old: z.string().min(1),
  path: z.string(),
  why: z.string().min(1),
});

/** A rewording as the model gives it. */
export type FoundWording = z.infer<typeof wordingSchema>;

/** A proposed rewording, numbered by the script. */
export type Wording = FoundWording & {id: string};

/** What the meaning check is given: a rewording and the claims its old text makes. */
export type WordingToCheck = Wording & {claims: {claim: string; id: string}[]};

export const wordingCheckSchema = z.object({
  /** Each fact the old wording states, and the words that keep it. */
  facts: z.array(
    z.object({
      claim_id: z.string().nullish(),
      fact: z.string().min(1),
      kept_by: z.string(),
    })
  ),
  id: z.string(),
  loss: z.string(),
  new: z.string().nullish(),
  reason: z.string().min(1),
  verdict: z.literal(['amend', 'keep', 'reject']),
});

const told = z.string().trim().min(1);

/** A rewording explained to someone who has never opened the file. */
export const wordingContextSchema = z.object({
  file_is: told,
  id: z.string(),
  kind_means: told,
  passage_for: told,
  why_for_claude: told,
});

/**
 * What a gate says about one answer. A fault of the whole answer refuses it;
 * a fault of one row rejects that row, and only it is asked for again. A
 * rejected wording finding answers no input row, so it is only set aside.
 */
export type GateResult<Row> =
  | {
      /** The claims dropped from the rows kept. Each rejected row carries its own. */
      dropped?: number;
      isOk: true;
      rejected: RejectedRow[];
      rows: Row[];
    }
  | {isOk: false; problem: string};

export type WordingCheck = z.infer<typeof wordingCheckSchema>;

export type WordingContext = z.infer<typeof wordingContextSchema>;

type RejectedRow = {
  /** The claims the row's answer lost with it. */
  dropped?: number;
  id: string;
  problem: string;
};
