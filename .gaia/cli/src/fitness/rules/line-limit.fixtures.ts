import type {FixtureMap, FixtureProject} from '../types.js';
import {filler} from './authoring.fixtures.js';
import {MAINTAINER_MARKER_PATH} from './line-limit.js';

export const SCRIPT_PATH = '.gaia/scripts/example.sh';

const MARKER = {[MAINTAINER_MARKER_PATH]: '# Harness triage threshold\n'};

/** A maintainer-repo change: `base` committed as the base, then `head` over it. */
export const maintainerChange = (
  base: Record<string, string>,
  head: Record<string, string>
): FixtureProject => ({
  baseFiles: {...MARKER, ...base},
  files: {...MARKER, ...head},
});

export const LINE_LIMIT_FIXTURES: FixtureMap = {
  'authoring.harness.growth': {
    green: () =>
      maintainerChange(
        {[SCRIPT_PATH]: filler(400)},
        {[SCRIPT_PATH]: filler(500)}
      ),
    red: () =>
      maintainerChange(
        {[SCRIPT_PATH]: filler(400)},
        {[SCRIPT_PATH]: filler(501)}
      ),
  },
  'authoring.harness.max-lines': {
    green: () =>
      maintainerChange(
        {[SCRIPT_PATH]: filler(450)},
        {[SCRIPT_PATH]: filler(450)}
      ),
    red: () =>
      maintainerChange(
        {[SCRIPT_PATH]: filler(450)},
        {[SCRIPT_PATH]: filler(451)}
      ),
  },
};
