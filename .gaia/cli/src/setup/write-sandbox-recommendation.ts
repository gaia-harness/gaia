import {
  BOOLEAN_VALUES,
  createProjectConfigWriter,
} from './project-config-writer.js';

/**
 * A separate verb from `gaia init write-project-config` because that one
 * stamps init state, which a later `/setup-gaia` run must not do.
 */
export const run = createProjectConfigWriter({
  key: 'sandbox_recommended',
  subcommand: 'write-sandbox-recommendation',
  values: BOOLEAN_VALUES,
});
