import {ISOLATION_POLICIES} from '../schemas/project-config.js';
import {createProjectConfigWriter} from './project-config-writer.js';

export const run = createProjectConfigWriter({
  key: 'isolation_policy',
  subcommand: 'write-isolation-policy',
  values: Object.fromEntries(
    ISOLATION_POLICIES.map((policy) => [policy, policy])
  ),
});
