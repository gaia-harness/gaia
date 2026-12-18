import {describe, expect, test} from 'vitest';
import {spawnSync} from 'node:child_process';
import {DISTILLER_OUTPUT_SCHEMA} from '../brief.js';
import {DIRECTION_CHECK_SCHEMA} from '../direction-check.js';
import {JUDGE_OUTPUT_SCHEMA} from '../judge.js';
import {shapeArguments} from '../model.js';

// The real CLI validates --json-schema before it authenticates. `--bare` with
// no API key never reads OAuth or the keychain, so the call ends at the auth
// step and costs nothing.
const hasClaude =
  spawnSync('claude', ['--version'], {encoding: 'utf8'}).status === 0;

const schemaArgument = (jsonSchema: object): string => {
  const argv = shapeArguments(
    {
      deadlineSeconds: 60,
      jsonSchema,
      kind: 'distiller',
      label: 'Test',
      prompt: 'x',
      shape: 'readOnly',
      step: 's',
    },
    {
      auditFolder: '/nowhere/audit',
      readOnlySettingsFile: '/nowhere/r.json',
      writeSettingsFile: '/nowhere/w.json',
    }
  );

  return argv[argv.indexOf('--json-schema') + 1] ?? '';
};

describe.skipIf(!hasClaude)(
  'the schemas the driver builds, through the real CLI',
  () => {
    test.each([
      ['distiller', DISTILLER_OUTPUT_SCHEMA],
      ['judge', JUDGE_OUTPUT_SCHEMA],
      ['direction check', DIRECTION_CHECK_SCHEMA],
    ])('claude accepts the %s schema', (_name, schema) => {
      const environment = {...process.env};

      delete environment.ANTHROPIC_API_KEY;
      delete environment.CLAUDE_CODE_OAUTH_TOKEN;

      const result = spawnSync(
        'claude',
        [
          '-p',
          'x',
          '--bare',
          '--strict-mcp-config',
          '--output-format',
          'json',
          '--json-schema',
          schemaArgument(schema),
        ],
        {encoding: 'utf8', env: environment, timeout: 60_000}
      );

      expect(`${result.stdout}${result.stderr}`).not.toContain(
        'is not a valid JSON Schema'
      );
    });
  }
);
