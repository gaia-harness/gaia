import {
  BOOLEAN_VALUES,
  createProjectConfigWriter,
} from './project-config-writer.js';

export const run = createProjectConfigWriter({
  key: 'copilot_review',
  subcommand: 'write-copilot-review',
  values: BOOLEAN_VALUES,
});
