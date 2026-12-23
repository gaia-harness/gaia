import {describe, expect, test} from 'vitest';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {SETUP_STEPS} from '../../setup/util/state-file.js';
import {resolveRepoRootFromImportMeta} from '../../util/repo-root-fixture.js';
import {SetupFeatureSchema, SetupFeaturesSchema} from '../setup-features.js';
import type {SetupFeature} from '../setup-features.js';

const repoRoot = resolveRepoRootFromImportMeta(import.meta.url);

// The set that shipped first. Every id outside it must declare `standalone`.
const FROZEN_IDS = [
  ...SETUP_STEPS,
  'sandbox',
  'statusline-left',
  'github-repository',
  'push-protection',
  'branch-protection',
  'gaia-audit-check',
  'delete-branch-on-merge',
  'dependabot-posture',
  'squash-only',
  'label-sync',
  'isolation-policy',
  'sandbox-recommendation',
] as const;

const baseFeature: SetupFeature = {
  admin: false,
  id: 'example-feature',
  reference: '.claude/skills/setup-gaia/SKILL.md',
  required: false,
  scope: 'project',
  standalone: true,
};

const listOf = (features: unknown[]): unknown => ({
  description: 'A valid description',
  features,
  version: 1,
});

const withoutStandalone: Record<string, unknown> = Object.fromEntries(
  Object.entries(baseFeature).filter(([key]) => key !== 'standalone')
);

/** Ids that are not in the frozen set yet declare `standalone: false`. */
const nonStandaloneNewIds = (features: readonly SetupFeature[]): string[] =>
  features
    .filter(
      (feature) =>
        !(FROZEN_IDS as readonly string[]).includes(feature.id) &&
        !feature.standalone
    )
    .map((feature) => feature.id);

const committed = SetupFeaturesSchema.parse(
  JSON.parse(
    readFileSync(path.join(repoRoot, '.gaia/setup-features.json'), 'utf8')
  )
);

const frozen = committed.features.slice(0, FROZEN_IDS.length);

describe('committed .gaia/setup-features.json', () => {
  test.each([
    {
      actual: () => frozen.map((feature) => feature.id),
      expected: [...FROZEN_IDS],
      name: 'holds the frozen ids first, in order',
    },
    {
      actual: () => nonStandaloneNewIds(committed.features),
      expected: [],
      name: 'no id outside the frozen set is non-standalone',
    },
    {
      actual: () => frozen.map((feature) => feature.standalone),
      expected: FROZEN_IDS.map(() => false),
      name: 'the frozen ids are all non-standalone',
    },
  ])('$name', ({actual, expected}) => {
    expect(actual()).toEqual(expected);
  });

  test.each(
    committed.features.map((feature) => [feature.id, feature] as const)
  )('%s declares every field and a reference that exists', (_id, feature) => {
    expect(SetupFeatureSchema.safeParse(feature).success).toBe(true);
    expect(existsSync(path.join(repoRoot, feature.reference))).toBe(true);
  });
});

const rejection = (
  name: string,
  inputs: unknown[]
): {
  firstIssuePath: unknown;
  inputs: unknown[];
  message: string;
  name: string;
} => ({firstIssuePath: expect.anything(), inputs, message: '', name});

describe('SetupFeaturesSchema guards', () => {
  test('accepts a valid fixture list', () => {
    expect(SetupFeaturesSchema.safeParse(listOf([baseFeature])).success).toBe(
      true
    );
  });

  test.each([
    {
      firstIssuePath: ['features', 1, 'id'],
      inputs: [listOf([baseFeature, baseFeature])],
      message: 'duplicate setup feature id: example-feature',
      name: 'rejects a duplicate id, naming it and its index',
    },
    rejection('rejects an id that is not kebab-case', [
      listOf([{...baseFeature, id: 'Squash_Only'}]),
    ]),
    rejection('rejects an entry missing standalone', [
      listOf([withoutStandalone]),
    ]),
    rejection('rejects an unknown scope', [
      listOf([{...baseFeature, scope: 'organization'}]),
    ]),
    rejection(
      'rejects a reference with a parent segment or a leading slash',
      ['../outside.md', 'a/../b.md', '/etc/passwd'].map((reference) =>
        listOf([{...baseFeature, reference}])
      )
    ),
    rejection('rejects an em dash in the description', [
      {
        description: ['bad', 'text'].join(String.fromCodePoint(0x20_14)),
        features: [],
        version: 1,
      },
    ]),
  ])('$name', ({firstIssuePath, inputs, message}) => {
    for (const input of inputs) {
      const result = SetupFeaturesSchema.safeParse(input);

      expect(result.success).toBe(false);
      expect(JSON.stringify(result.error?.issues)).toContain(message);
      expect(result.error?.issues[0]?.path).toEqual(firstIssuePath);
    }
  });

  test('strips an unknown extra field instead of rejecting it', () => {
    const result = SetupFeaturesSchema.parse(
      listOf([{...baseFeature, futureField: 1}])
    );

    expect(result.features[0]).not.toHaveProperty('futureField');
  });

  test('the new-id predicate flags a non-standalone id outside the frozen set', () => {
    expect(nonStandaloneNewIds([{...baseFeature, standalone: false}])).toEqual([
      'example-feature',
    ]);
    expect(nonStandaloneNewIds([baseFeature])).toEqual([]);
  });
});
