import {audienceCovers, isCreatable} from '../schemas/labels.js';
import type {
  LabelAudience,
  LabelEntry,
  LabelFeature,
  LabelRegistry,
} from '../schemas/labels.js';
import {suggestedColorFor} from './registry.js';
import type {LiveLabel, SyncAction, SyncFlags, SyncPlan} from './sync-types.js';

/**
 * The registry color a live label does not carry yet, or `null` when the
 * registry does not own the entry's color or the label already carries it.
 *
 * Both sites that reconcile a color read this, so a present entry's reported
 * drift and a renamed entry's carried color can never answer differently for
 * the same pair. `gh` lowercases nothing, so the live side is folded before
 * the comparison.
 */
const pendingColorFor = (entry: LabelEntry, live: LiveLabel): null | string =>
  (
    entry.managed &&
    entry.color !== null &&
    live.color.toLowerCase() !== entry.color
  ) ?
    entry.color
  : null;

/** Actions for a registry entry the repository does not carry. */
const plannedForAbsent = (
  entry: LabelEntry,
  options: {
    audience: LabelAudience;
    enabledFeatures: readonly LabelFeature[];
    liveByName: ReadonlyMap<string, LiveLabel>;
  }
): {actions: SyncAction[]; claimed: null | string} => {
  const previous = entry.renamedFrom
    .map((old) => options.liveByName.get(old))
    .find((live) => live !== undefined);

  // Rename, never delete-and-recreate: a delete strips the label from every
  // issue and pull request carrying it and destroys the association
  // permanently.
  if (
    previous !== undefined &&
    audienceCovers({audience: options.audience, entryAudience: entry.audience})
  ) {
    return {
      actions: [
        {
          from: previous.name,
          kind: 'rename',
          // `drift-color` cannot reach an entry whose new name is not live
          // yet, so without this a registry edit that renames and recolors in
          // one step lands only the name, and the leftover surfaces next run
          // as drift the operator is free to ignore. Nothing distinguishes
          // that leftover from a color the operator chose, so the rename
          // resolves it in the registry's favour rather than leaving it
          // unreconciled indefinitely, at the cost of an operator's recolor of
          // the old name not surviving the rename.
          registryColor: pendingColorFor(entry, previous),
          to: entry.name,
        },
      ],
      claimed: previous.name,
    };
  }

  const creatable = isCreatable(
    entry,
    options.audience,
    options.enabledFeatures
  );

  return {actions: creatable ? [{entry, kind: 'create'}] : [], claimed: null};
};

/** Actions for a registry entry the repository already carries. */
const plannedForPresent = (
  entry: LabelEntry,
  present: LiveLabel
): SyncAction[] => {
  const actions: SyncAction[] = [];

  // An unmanaged entry is documented only: its description still reconciles,
  // its color never does.
  const pendingColor = pendingColorFor(entry, present);

  if (pendingColor !== null) {
    actions.push({
      kind: 'drift-color',
      live: present,
      name: entry.name,
      registryColor: pendingColor,
    });
  }

  if (present.description !== entry.description) {
    actions.push({
      kind: 'drift-description',
      live: present,
      name: entry.name,
      registryDescription: entry.description,
    });
  }

  if (entry.deprecated) actions.push({kind: 'prune', name: entry.name});

  return actions;
};

/**
 * Pure: the whole decision table, live labels in, planned actions out.
 *
 * `flags` is part of the call shape but the plan never reads it: what to
 * plan is flag-invariant, and which planned actions become writes is decided
 * later, by `mutationFor` and by `executePlan`, which skips a drift edit on a
 * label the same run deletes. The suites pin that invariance by
 * planning across every flag combination.
 */
export const planSync = (options: {
  audience: LabelAudience;
  enabledFeatures: readonly LabelFeature[];
  flags: SyncFlags;
  live: readonly LiveLabel[];
  registry: LabelRegistry;
}): SyncPlan => {
  const {audience, enabledFeatures, live, registry} = options;
  const liveByName = new Map(live.map((label) => [label.name, label]));
  const claimed = new Set<string>();
  const actions: SyncAction[] = [];

  for (const entry of registry.labels) {
    const present = liveByName.get(entry.name);

    if (entry.blocked) {
      if (present !== undefined) {
        claimed.add(entry.name);
        actions.push({
          carrierCount: null,
          countUnavailable: false,
          kind: 'blocked-present',
          name: entry.name,
          reason: entry.reason ?? '',
        });
      }
    } else if (present === undefined) {
      const planned = plannedForAbsent(entry, {
        audience,
        enabledFeatures,
        liveByName,
      });

      if (planned.claimed !== null) claimed.add(planned.claimed);
      actions.push(...planned.actions);
    } else {
      claimed.add(entry.name);
      actions.push(...plannedForPresent(entry, present));
    }
  }

  const registryNames = new Set(registry.labels.map((entry) => entry.name));
  const unknown = live
    .filter(
      (label) => !claimed.has(label.name) && !registryNames.has(label.name)
    )
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map((label): SyncAction => ({
      kind: 'unknown',
      name: label.name,
      suggestedColor: suggestedColorFor(registry, label.name),
    }));

  return {actions: [...actions, ...unknown], repo: null};
};
