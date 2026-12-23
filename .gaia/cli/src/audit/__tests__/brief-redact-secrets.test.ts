import {describe, expect, test} from 'vitest';
import {redactSecrets} from '../redact-secrets.js';
import {fakeEffects, ok} from './fake-effects.js';

describe('redactSecrets', () => {
  const requirements = [{id: 'Q1', source: 'prompt', text: 'use key sk-x'}];

  test('a requirement the secret hook denies is redacted', async () => {
    const effects = fakeEffects({
      onRun: () => ok('{"hookSpecificOutput":{"permissionDecision":"deny"}}'),
    });

    const [redacted] = await redactSecrets(
      effects,
      {machineryRoot: '/tree', root: '/tree'},
      requirements
    );

    expect(redacted?.text).toBe('[redacted: held a secret]');
  });

  test('a hook that cannot run redacts text and quote as not checked, not as holding a secret', async () => {
    const effects = fakeEffects({
      onRun: () => ({exitCode: 127, stderr: 'no bash', stdout: ''}),
    });

    expect(
      await redactSecrets(effects, {machineryRoot: '/tree', root: '/tree'}, [
        ...requirements,
        {id: 'Q2', quote: 'keep it', source: 'prompt', text: 'keep it'},
      ])
    ).toEqual([
      {...requirements[0], text: '[redacted: not checked for a secret]'},
      {
        id: 'Q2',
        quote: '[redacted: not checked for a secret]',
        source: 'prompt',
        text: '[redacted: not checked for a secret]',
      },
    ]);
  });

  test('a quote the secret hook denies is redacted apart from its requirement text', async () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.options?.input?.includes('sk-x') === true ?
          ok('{"hookSpecificOutput":{"permissionDecision":"deny"}}')
        : ok(''),
    });

    expect(
      await redactSecrets(effects, {machineryRoot: '/tree', root: '/tree'}, [
        {id: 'Q1', quote: 'use key sk-x', source: 'prompt', text: 'use a key'},
      ])
    ).toEqual([
      {
        id: 'Q1',
        quote: '[redacted: held a secret]',
        source: 'prompt',
        text: 'use a key',
      },
    ]);
  });

  test('text and quote the hook denies only together are both redacted', async () => {
    const effects = fakeEffects({
      onRun: (call) =>
        call.options?.input?.includes(String.raw`\n`) === true ?
          ok('{"hookSpecificOutput":{"permissionDecision":"deny"}}')
        : ok(''),
    });

    expect(
      await redactSecrets(effects, {machineryRoot: '/tree', root: '/tree'}, [
        {id: 'Q1', quote: 'value', source: 'prompt', text: 'password:'},
      ])
    ).toEqual([
      {
        id: 'Q1',
        quote: '[redacted: held a secret]',
        source: 'prompt',
        text: '[redacted: held a secret]',
      },
    ]);
  });

  test('a requirement the hook allows is kept', async () => {
    expect(
      await redactSecrets(
        fakeEffects(),
        {machineryRoot: '/tree', root: '/tree'},
        requirements
      )
    ).toEqual(requirements);
  });
});
