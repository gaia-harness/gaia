import {PROJECT_MODES} from '../schemas/project-config.js';
import {createProjectConfigWriter} from './project-config-writer.js';

export const run = createProjectConfigWriter({
  key: 'project_mode',
  subcommand: 'write-project-mode',
  values: Object.fromEntries(PROJECT_MODES.map((mode) => [mode, mode])),
});
