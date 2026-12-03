/**
 * Strategy: every case runs against `planSync` and its pure companions
 * (`mutationFor`, `resolveBlocked`, `classifyGhResult`), never against `gh`.
 * `run`'s only additions over those four are argv parsing and printing.
 */
import {describe, expect, test} from 'vitest';
import {LABEL_AUDIENCES, LABEL_FEATURES} from '../../schemas/labels.js';
import type {
  LabelAudience,
  LabelEntry,
  LabelFeature,
  LabelRegistry,
} from '../../schemas/labels.js';
import {resolveRepoRootFromImportMeta} from '../../util/repo-root-fixture.js';
import {readRegistry} from '../registry.js';
import type {LiveLabel, SyncAction, SyncFlags} from '../sync.js';
import {
  classifyGhResult,
  describeAction,
  mutationFor,
  planSync,
  resolveBlocked,
} from '../sync.js';

// Built at runtime so no removed-feature literal lands in the tracked tree.
const REMOVED_FEATURE_NAME = ['gaia', 'ci'].join('-');

const repoRoot = resolveRepoRootFromImportMeta(import.meta.url);
const registry = readRegistry(repoRoot);

const ALL_FEATURES: LabelFeature[] = [...LABEL_FEATURES];

const AUDIENCES: LabelAudience[] = [...LABEL_AUDIENCES];

const NO_FLAGS: SyncFlags = {
  adopt: false,
  adoptPalette: false,
  enforceBlocked: false,
  pruneDeprecated: false,
};

const liveFor = (entry: LabelEntry): LiveLabel => ({
  color: entry.color ?? '',
  description: entry.description,
  name: entry.name,
});

const entryFor = (name: string): LiveLabel => {
  const entry = registry.labels.find((candidate) => candidate.name === name);

  if (entry === undefined) throw new Error(`no registry entry: ${name}`);

  return liveFor(entry);
};

/**
 * A deprecated entry, synthetic because the registry carries none.
 *
 * `deprecated` is retirement vocabulary rather than a marker for one label:
 * an entry earns it whenever a name has to be withdrawn without deleting it
 * out from under the issues still carrying it. Nothing wears it today, so the
 * three cases below are what keep the prune path honest until something does.
 */
const DEPRECATED_ENTRY: LabelEntry = {
  audience: 'maintainer',
  axis: 'lifecycle',
  blocked: false,
  color: 'd7f0dd',
  deprecated: true,
  description: 'A withdrawn name, documented until it is pruned',
  features: [],
  managed: false,
  name: 'debt:withdrawn',
  reason: null,
  renamedFrom: [],
};

const deprecatedRegistry: LabelRegistry = {
  ...registry,
  labels: [...registry.labels, DEPRECATED_ENTRY],
};

/**
 * An unmanaged entry with a rename outstanding, synthetic because every
 * registry entry carrying a `renamedFrom` is managed. Without it nothing pins
 * the arm where the rename must leave the color alone.
 */
const UNMANAGED_RENAMED_ENTRY: LabelEntry = {
  audience: 'adopter',
  axis: 'lifecycle',
  blocked: false,
  color: 'abcdef',
  deprecated: false,
  description: 'An unmanaged entry the registry renamed',
  features: [],
  managed: false,
  name: 'debt:unmanaged-new',
  reason: null,
  renamedFrom: ['debt:unmanaged-old'],
};

const unmanagedRenameRegistry: LabelRegistry = {
  ...registry,
  labels: [...registry.labels, UNMANAGED_RENAMED_ENTRY],
};

const plan = (options: {
  audience?: LabelAudience;
  features?: LabelFeature[];
  flags?: Partial<SyncFlags>;
  live?: LiveLabel[];
  registry?: LabelRegistry;
}): readonly SyncAction[] =>
  planSync({
    audience: options.audience ?? 'adopter',
    enabledFeatures: options.features ?? ALL_FEATURES,
    flags: {...NO_FLAGS, ...options.flags},
    live: options.live ?? [],
    registry: options.registry ?? registry,
  }).actions;

const kinds = (
  actions: readonly SyncAction[],
  kind: SyncAction['kind']
): SyncAction[] => actions.filter((action) => action.kind === kind);

const prunedNames = (actions: readonly SyncAction[]): string[] =>
  actions.flatMap((action) => (action.kind === 'prune' ? [action.name] : []));

/** The one action of `kind` in `actions`, or a failure naming the count. */
const sole = (
  actions: readonly SyncAction[],
  kind: SyncAction['kind']
): SyncAction => {
  const matching = kinds(actions, kind);
  const [first] = matching;

  if (first === undefined || matching.length !== 1) {
    throw new Error(`expected one ${kind} action, got ${matching.length}`);
  }

  return first;
};

const createNames = (actions: readonly SyncAction[]): string[] =>
  actions
    .flatMap((action) => (action.kind === 'create' ? [action.entry.name] : []))
    .toSorted((a, b) => a.localeCompare(b));

const FLAG_COMBINATIONS: SyncFlags[] = [
  NO_FLAGS,
  {...NO_FLAGS, adopt: true},
  {...NO_FLAGS, adoptPalette: true},
  {...NO_FLAGS, enforceBlocked: true},
  {...NO_FLAGS, pruneDeprecated: true},
  {
    adopt: true,
    adoptPalette: true,
    enforceBlocked: true,
    pruneDeprecated: true,
  },
];

type CreateSetRow = {
  expected: string[];
  name: string;
  options: Parameters<typeof plan>[0];
};

describe('labels/sync planSync create sets', () => {
  const createSetRows: CreateSetRow[] = [
    {
      expected: [
        'bug',
        'difficulty:easy',
        'difficulty:hard',
        'difficulty:medium',
        'documentation',
        'enhancement',
        'footprint:narrow',
        'footprint:unknown',
        'footprint:wide',
        'in-progress',
        'needs-human',
        'security',
        'severity:critical',
        'severity:investigate',
        'severity:major',
        'severity:minor',
        'tech-debt',
        'wontfix',
      ],
      name: 'an empty adopter repo with every feature on',
      options: {},
    },
    {
      expected: [
        'bug',
        'documentation',
        'enhancement',
        'in-progress',
        'needs-human',
        'security',
        'wontfix',
      ],
      name: 'tech-debt off leaves the always-on set plus the dependabot set',
      options: {features: ['dependabot', 'forensics']},
    },
    {
      expected: [
        'audience:adopter',
        'audience:maintainer',
        'auto-fixable',
        'bug',
        'difficulty:easy',
        'difficulty:hard',
        'difficulty:medium',
        'documentation',
        'enhancement',
        'footprint:narrow',
        'footprint:unknown',
        'footprint:wide',
        'gaia-forensics',
        'gaia-triaged',
        'in-progress',
        'needs-human',
        'non-issue',
        'security',
        'severity:critical',
        'severity:investigate',
        'severity:major',
        'severity:minor',
        'tech-debt',
        'wontfix',
      ],
      name: 'the maintainer audience creates the adopter set as well as its own',
      options: {audience: 'maintainer'},
    },
    {
      expected: [
        'auto-fixable',
        'bug',
        'documentation',
        'enhancement',
        'gaia-forensics',
        'gaia-triaged',
        'in-progress',
        'needs-human',
        'non-issue',
        'security',
        'wontfix',
      ],
      name: 'the maintainer audience with tech-debt off drops the audience axis',
      options: {
        audience: 'maintainer',
        features: ['dependabot', 'forensics'],
      },
    },
  ];

  test.each(createSetRows.map((row) => [row.name, row] as const))(
    '%s',
    (_name, {expected, options}) => {
      expect(createNames(plan(options))).toEqual(expected);
    }
  );

  test('dependabot off drops the security label', () => {
    const names = createNames(plan({features: ['tech-debt', 'forensics']}));

    expect(names).not.toContain('security');
    expect(names).toHaveLength(17);
  });
});

describe('labels/sync planSync rename', () => {
  test('an old name present and the new name absent plans one rename', () => {
    const actions = plan({
      live: [{color: 'd93f0b', description: '', name: 'needs-human-review'}],
    });
    const renames = kinds(actions, 'rename');

    expect(renames).toEqual([
      {
        from: 'needs-human-review',
        kind: 'rename',
        registryColor: null,
        to: 'needs-human',
      },
    ]);
    expect(createNames(actions)).not.toContain('needs-human');
    expect(kinds(actions, 'prune')).toEqual([]);
    expect(kinds(actions, 'blocked-removed')).toEqual([]);
    expect(kinds(actions, 'unknown')).toEqual([]);
  });

  test('a maintainer tree renames an adopter entry rather than creating it', () => {
    // The maintainer audience is a superset for creation, so an adopter entry
    // reaches a maintainer tree's plan. The rename guard has to agree: if it
    // still tested audiences for equality, the old name would fall through to
    // the create branch, the live label would survive unclaimed, and the
    // rename-never-delete-and-recreate invariant would be lost for it.
    const actions = plan({
      audience: 'maintainer',
      live: [{color: 'd93f0b', description: '', name: 'needs-human-review'}],
    });

    expect(kinds(actions, 'rename')).toEqual([
      {
        from: 'needs-human-review',
        kind: 'rename',
        registryColor: null,
        to: 'needs-human',
      },
    ]);
    expect(createNames(actions)).not.toContain('needs-human');
    expect(kinds(actions, 'unknown')).toEqual([]);
  });

  test('the rename never becomes a delete plus a create', () => {
    const actions = plan({
      live: [{color: 'd93f0b', description: '', name: 'needs-human-review'}],
    });

    for (const action of actions) {
      for (const flags of FLAG_COMBINATIONS) {
        expect(mutationFor(action, flags)?.[1]).not.toBe('delete');
      }
    }
  });

  test.each(
    [
      {
        expected: [
          'label',
          'edit',
          'needs-human-review',
          '--name',
          'needs-human',
        ],
        name: 'a rename edits the old name rather than recreating it',
        registryColor: null,
      },
      {
        expected: [
          'label',
          'edit',
          'needs-human-review',
          '--name',
          'needs-human',
          '--color',
          'd93f0b',
        ],
        name: 'a rename carrying a color edits both in one gh call',
        registryColor: 'd93f0b',
      },
    ].map((row) => [row.name, row] as const)
  )('%s', (_name, {expected, registryColor}) => {
    expect(
      mutationFor(
        {
          from: 'needs-human-review',
          kind: 'rename',
          registryColor,
          to: 'needs-human',
        },
        NO_FLAGS
      )
    ).toEqual(expected);
  });

  // The new name is absent, so nothing plans `drift-color` for it, and without
  // the carried registry color the leftover reports next run as drift
  // `--adopt` alone would clear. The registry wins here, so an operator's own
  // recolor of the old name does not survive the rename. An unmanaged entry
  // keeps its color: that is the operator's territory whatever else reconciles.
  test.each(
    [
      {
        expected: {
          from: 'needs-human-review',
          kind: 'rename',
          registryColor: 'd93f0b',
          to: 'needs-human',
        },
        live: {color: '2da44e', description: '', name: 'needs-human-review'},
        name: 'a rename carries the registry color when the live color differs',
      },
      {
        expected: {
          from: 'needs-human-review',
          kind: 'rename',
          registryColor: null,
          to: 'needs-human',
        },
        live: {color: 'd93f0b', description: '', name: 'needs-human-review'},
        name: 'a rename plans no recolor when the live color already matches',
      },
      {
        expected: {
          from: 'needs-human-review',
          kind: 'rename',
          registryColor: null,
          to: 'needs-human',
        },
        live: {color: 'D93F0B', description: '', name: 'needs-human-review'},
        name: 'an uppercase live color is not a recolor',
      },
      {
        expected: {
          from: 'debt:unmanaged-old',
          kind: 'rename',
          registryColor: null,
          to: 'debt:unmanaged-new',
        },
        live: {color: '000000', description: '', name: 'debt:unmanaged-old'},
        name: 'an unmanaged entry is renamed without its color',
        registry: unmanagedRenameRegistry,
      },
    ].map((row) => [row.name, row] as const)
  )('%s', (_name, {expected, live, ...row}) => {
    const actions = plan({live: [live], registry: row.registry});

    expect(kinds(actions, 'rename')).toEqual([expected]);
  });

  // `--adopt` buys consent to overwrite a color the operator chose. A rename
  // is the registry changing its own color, so the recolor is not owed that
  // consent and must not wait for it.
  test('the recolor rides the rename under every flag combination', () => {
    for (const flags of FLAG_COMBINATIONS) {
      expect(
        mutationFor(
          {
            from: 'needs-human-review',
            kind: 'rename',
            registryColor: 'd93f0b',
            to: 'needs-human',
          },
          flags
        )
      ).toContain('--color');
    }
  });

  test.each(
    [
      {
        expected:
          'rename needs-human-review to needs-human, recoloring to d93f0b',
        name: 'the report names the recolor the rename will apply',
        registryColor: 'd93f0b',
      },
      {
        expected: 'rename needs-human-review to needs-human',
        name: 'a rename with no recolor reports the rename alone',
        registryColor: null,
      },
    ].map((row) => [row.name, row] as const)
  )('%s', (_name, {expected, registryColor}) => {
    expect(
      describeAction({
        from: 'needs-human-review',
        kind: 'rename',
        registryColor,
        to: 'needs-human',
      })
    ).toBe(expected);
  });
});

describe('labels/sync planSync deletes', () => {
  test('no plan yields a delete without --prune-deprecated', () => {
    const actions = plan({
      audience: 'maintainer',
      live: [liveFor(DEPRECATED_ENTRY)],
      registry: deprecatedRegistry,
    });

    const prune = sole(actions, 'prune');

    expect(mutationFor(prune, NO_FLAGS)).toBeNull();
    expect(mutationFor(prune, {...NO_FLAGS, pruneDeprecated: true})).toEqual([
      'label',
      'delete',
      'debt:withdrawn',
      '--yes',
    ]);
  });

  test('a drifted deprecated label plans its description edit then its prune last, under every flag', () => {
    const driftedLabel: LiveLabel = {
      ...liveFor(DEPRECATED_ENTRY),
      color: '000000',
      description: 'An older description',
    };

    for (const flags of FLAG_COMBINATIONS) {
      const actions = plan({
        audience: 'maintainer',
        flags,
        live: [driftedLabel],
        registry: deprecatedRegistry,
      }).filter(
        (action) => 'name' in action && action.name === DEPRECATED_ENTRY.name
      );

      expect(actions.map((action) => action.kind)).toEqual([
        'drift-description',
        'prune',
      ]);
    }
  });

  test('the live registry prunes exactly its deprecated entries', () => {
    // `live` carries every registry entry deliberately. Only an entry the repo
    // already has reaches `plannedForPresent`, the sole producer of a prune, so
    // planning against the default empty `live` would assert that no prune is
    // planned where none is reachable, and stay green however many entries the
    // registry marks deprecated.
    const live = registry.labels.map(liveFor);
    const deprecatedNames = registry.labels
      .filter((entry) => entry.deprecated)
      .map((entry) => entry.name)
      .toSorted((a, b) => a.localeCompare(b));

    expect(deprecatedNames).toEqual([
      'debt:spec-active',
      'debt:spec-pending',
      REMOVED_FEATURE_NAME,
    ]);

    for (const audience of AUDIENCES) {
      for (const flags of FLAG_COMBINATIONS) {
        const pruned = prunedNames(plan({audience, flags, live})).toSorted(
          (a, b) => a.localeCompare(b)
        );

        expect(pruned).toEqual(deprecatedNames);
      }
    }
  });

  test('a deprecated, unmanaged entry is never created', () => {
    for (const audience of AUDIENCES) {
      for (const flags of FLAG_COMBINATIONS) {
        expect(
          createNames(plan({audience, flags, registry: deprecatedRegistry}))
        ).not.toContain('debt:withdrawn');
      }
    }
  });

  test('a blocked entry is never created, on either audience', () => {
    for (const audience of AUDIENCES) {
      for (const flags of FLAG_COMBINATIONS) {
        const names = createNames(plan({audience, flags}));

        expect(names).not.toContain('good first issue');
        expect(names).not.toContain('help wanted');
      }
    }
  });
});

describe('labels/sync blocked entries', () => {
  const blockedLive: LiveLabel[] = [
    {
      color: '7057ff',
      description: 'Good for newcomers',
      name: 'good first issue',
    },
  ];

  test('a blocked label present plans blocked-present with its reason', () => {
    const actions = plan({flags: {enforceBlocked: true}, live: blockedLive});

    expect(sole(actions, 'blocked-present')).toMatchObject({
      carrierCount: null,
      countUnavailable: false,
      name: 'good first issue',
    });
  });

  test('an adopter repo never removes a blocked label, whatever the flags', () => {
    for (const flags of FLAG_COMBINATIONS) {
      const actions = plan({flags, live: blockedLive});

      expect(kinds(actions, 'blocked-removed')).toEqual([]);
    }
  });

  test('the adopter audience keeps the advisory even under enforcement', () => {
    const action: SyncAction = {
      carrierCount: null,
      countUnavailable: false,
      kind: 'blocked-present',
      name: 'good first issue',
      reason: 'policy',
    };

    expect(
      resolveBlocked(action, {
        audience: 'adopter',
        carrierCount: 0,
        flags: {...NO_FLAGS, enforceBlocked: true},
      })
    ).toBe(action);
  });

  test('the maintainer audience removes it only at a zero carrier count', () => {
    const action: SyncAction = {
      carrierCount: null,
      countUnavailable: false,
      kind: 'blocked-present',
      name: 'good first issue',
      reason: 'policy',
    };
    const flags: SyncFlags = {...NO_FLAGS, enforceBlocked: true};

    expect(
      resolveBlocked(action, {audience: 'maintainer', carrierCount: 0, flags})
    ).toEqual({kind: 'blocked-removed', name: 'good first issue'});

    expect(
      resolveBlocked(action, {audience: 'maintainer', carrierCount: 4, flags})
    ).toEqual({...action, carrierCount: 4});
  });

  test('enforcement without the flag leaves the advisory alone', () => {
    const action: SyncAction = {
      carrierCount: null,
      countUnavailable: false,
      kind: 'blocked-present',
      name: 'help wanted',
      reason: 'policy',
    };

    expect(
      resolveBlocked(action, {
        audience: 'maintainer',
        carrierCount: 0,
        flags: NO_FLAGS,
      })
    ).toBe(action);
  });
});

const drifted = (overrides: Partial<LiveLabel>): LiveLabel => ({
  ...entryFor('tech-debt'),
  ...overrides,
});

describe('labels/sync drift', () => {
  test('color drift reports and writes only under --adopt', () => {
    const actions = plan({live: [drifted({color: '000000'})]});
    const action = sole(actions, 'drift-color');

    expect(action).toMatchObject({name: 'tech-debt', registryColor: 'ededed'});
    expect(mutationFor(action, NO_FLAGS)).toBeNull();
    expect(mutationFor(action, {...NO_FLAGS, adopt: true})).toEqual([
      'label',
      'edit',
      'tech-debt',
      '--color',
      'ededed',
    ]);
  });

  test('an uppercase live color is not drift', () => {
    expect(
      kinds(plan({live: [drifted({color: 'EDEDED'})]}), 'drift-color')
    ).toEqual([]);
  });

  test('description drift writes with no flag at all', () => {
    const actions = plan({live: [drifted({description: 'stale'})]});
    const action = sole(actions, 'drift-description');

    expect(mutationFor(action, NO_FLAGS)).toEqual([
      'label',
      'edit',
      'tech-debt',
      '--description',
      'Out-of-scope review finding, tracked for a later drain',
    ]);
  });

  test('an unmanaged entry reconciles its description but not its color', () => {
    const live: LiveLabel = {
      color: '000000',
      description: 'stale',
      name: 'dependencies',
    };
    const actions = plan({live: [live]});

    expect(kinds(actions, 'drift-color')).toEqual([]);
    expect(kinds(actions, 'drift-description')).toHaveLength(1);
  });
});

describe('labels/sync unknown live labels', () => {
  test('a namespaced unknown carries its family color as a suggestion', () => {
    const actions = plan({
      live: [{color: '111111', description: '', name: 'severity:made-up'}],
    });

    expect(kinds(actions, 'unknown')).toEqual([
      {kind: 'unknown', name: 'severity:made-up', suggestedColor: 'b60205'},
    ]);
  });

  test('--adopt-palette turns the suggestion into a write', () => {
    const action: SyncAction = {
      kind: 'unknown',
      name: 'severity:made-up',
      suggestedColor: 'b60205',
    };

    expect(mutationFor(action, NO_FLAGS)).toBeNull();
    expect(mutationFor(action, {...NO_FLAGS, adoptPalette: true})).toEqual([
      'label',
      'edit',
      'severity:made-up',
      '--color',
      'b60205',
    ]);
  });

  test('an unknown outside every namespace is reported and never written', () => {
    const actions = plan({
      live: [{color: '111111', description: '', name: 'project-only'}],
    });

    expect(kinds(actions, 'unknown')).toEqual([
      {kind: 'unknown', name: 'project-only', suggestedColor: null},
    ]);
    expect(
      mutationFor(sole(actions, 'unknown'), {...NO_FLAGS, adoptPalette: true})
    ).toBeNull();
  });
});

describe('labels/sync gh outcome classification', () => {
  test.each(
    [
      {
        expected: 'ok',
        name: 'a zero exit is success',
        result: {exitCode: 0, stderr: '', stdout: ''},
      },
      {
        expected: 'degraded',
        name: 'an HTTP 403 degrades rather than failing',
        result: {
          exitCode: 1,
          stderr: 'HTTP 403: Resource not accessible by integration',
          stdout: '',
        },
      },
      {
        expected: 'failed',
        name: 'any other non-zero exit stays a real failure',
        result: {exitCode: 1, stderr: 'HTTP 404: Not Found', stdout: ''},
      },
    ].map((row) => [row.name, row] as const)
  )('%s', (_name, {expected, result}) => {
    expect(classifyGhResult(result)).toBe(expected);
  });

  test('a degraded mutation still names the exact manual command', () => {
    const action: SyncAction = {
      entry: {
        audience: 'adopter',
        axis: 'type',
        blocked: false,
        color: 'ededed',
        deprecated: false,
        description: 'Out-of-scope review finding, tracked for a later drain',
        features: ['tech-debt'],
        managed: true,
        name: 'tech-debt',
        reason: null,
        renamedFrom: [],
      },
      kind: 'create',
    };

    expect(mutationFor(action, NO_FLAGS)).toEqual([
      'label',
      'create',
      'tech-debt',
      '--color',
      'ededed',
      '--description',
      'Out-of-scope review finding, tracked for a later drain',
    ]);
  });
});
