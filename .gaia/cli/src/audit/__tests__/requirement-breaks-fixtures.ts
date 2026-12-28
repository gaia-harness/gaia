/** The requirement, the raised finding and the builders the requirement-break tests share. */
import type {Finding} from '../state.js';
import {emptyAuditState} from '../state.js';
import {finding} from './fix-world.js';

export const Q5 = {
  id: 'Q5',
  text: 'Every text a user sees exists in English and Japanese.',
};

export const RAW = {
  failure_scenario: 'a Japanese page names an English landmark',
  file: 'src/c.ts',
  line: 1,
  severity: 'Minor',
  summary: 'the landmark has no Japanese name',
};

const contextWith = (requirements: readonly {id: string; text: string}[]) => ({
  state: {
    ...emptyAuditState(),
    requirements: requirements.map((entry) => ({...entry, source: 'issue'})),
  },
});

export const breaking = (overrides: Partial<Finding> = {}): Finding =>
  finding({
    admittedAs: 'requirement',
    file: 'src/c.ts',
    requirement: Q5,
    severity: 'Minor',
    ...overrides,
  });

export {contextWith};
