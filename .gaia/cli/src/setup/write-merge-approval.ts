import {
  BOOLEAN_VALUES,
  createProjectConfigWriter,
} from './project-config-writer.js';

export const run = createProjectConfigWriter({
  key: 'merge_approval',
  subcommand: 'write-merge-approval',
  values: BOOLEAN_VALUES,
});
