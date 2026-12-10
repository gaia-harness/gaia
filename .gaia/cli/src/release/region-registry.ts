/**
 * Hand-authored registry of GAIA's generated regions: which shipped files
 * carry a machine-generated, marker-delimited region, and the command that
 * regenerates it. `region-scan.ts` reads this list and cross-references it
 * against the shipped file set at build time; nothing else in the build
 * infers a region's existence.
 *
 * The marker pair and the regeneration command are hand-authored here,
 * because scraping an executable command out of a file would be fragile and
 * a needless execution surface. Each entry's `rewrites` path SET, by
 * contrast, is computed from the same source of truth the regeneration
 * command itself reads, so a hand-maintained path list (the second list that
 * drifts from reality) never exists.
 */
export type RegionRegistryEntry = {
  /** Extra argv elements after the operand. Empty today. */
  args: readonly string[];
  endMarker: string;
  /** Stable declaration id. A region needing different markers is a NEW id. */
  id: string;
  /** Fixed interpreter the runner supplies, so no shipped script's executable bit is load-bearing. */
  interpreter: string;
  /** Repo-relative path to the shipped program that regenerates this region. */
  operand: string;
  /**
   * Every repo-relative path this region's regeneration command rewrites, for
   * the given repo root. The build refuses to declare a shipped marker-bearing
   * path this set does not contain.
   */
  rewrites: (repoRoot: string) => ReadonlySet<string>;
  startMarker: string;
};

/** The shipped generated regions, one entry per region id. */
export const REGION_REGISTRY: readonly RegionRegistryEntry[] = [];
