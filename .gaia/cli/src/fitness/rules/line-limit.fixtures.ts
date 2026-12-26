import {withExemption} from '../../util/length-exemption.js';
import type {FixtureMap, FixtureProject} from '../types.js';
import {filler} from './authoring.fixtures.js';
import {MAINTAINER_MARKER_PATH} from './line-limit.js';

export const SCRIPT_PATH = '.gaia/scripts/example.sh';

export const TEST_PATH = '.gaia/scripts/tests/example.bats';

const MARKER = {[MAINTAINER_MARKER_PATH]: '# Harness triage threshold\n'};

/** A maintainer-repo change: `base` committed as the base, then `head` over it. */
export const maintainerChange = (
  base: Record<string, string>,
  head: Record<string, string>
): FixtureProject => ({
  baseFiles: {...MARKER, ...base},
  files: {...MARKER, ...head},
});

/** A change taking `file` from `before` lines, or from absent, to `after`. */
const resized = (
  file: string,
  before: number | undefined,
  after: number
): FixtureProject =>
  maintainerChange(before === undefined ? {} : {[file]: filler(before)}, {
    [file]: filler(after),
  });

const marked = (file: string, lines: number): string =>
  withExemption(filler(lines), file, 'harness');

const fixturesFor = (prefix: string, file: string): FixtureMap => ({
  [`${prefix}.exempt`]: {
    green: () =>
      maintainerChange(
        {[file]: marked(file, 501)},
        {[file]: marked(file, 501)}
      ),
    red: () => maintainerChange({}, {[file]: marked(file, 401)}),
  },
  [`${prefix}.growth`]: {
    green: () => resized(file, 400, 500),
    red: () => resized(file, 400, 501),
  },
  [`${prefix}.max-lines`]: {
    green: () => resized(file, 450, 450),
    red: () => resized(file, 450, 451),
  },
  [`${prefix}.new-file`]: {
    green: () => resized(file, undefined, 400),
    red: () => resized(file, undefined, 401),
  },
  [`${prefix}.stale-exemption`]: {
    green: () => maintainerChange({}, {[file]: marked(file, 401)}),
    red: () => maintainerChange({}, {[file]: marked(file, 400)}),
  },
});

export const LINE_LIMIT_FIXTURES: FixtureMap = {
  ...fixturesFor('authoring.harness', SCRIPT_PATH),
  ...fixturesFor('authoring.harness.tests', TEST_PATH),
};
