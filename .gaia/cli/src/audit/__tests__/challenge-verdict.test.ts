import {describe, expect, test} from 'vitest';
import {citesFileLine} from '../challenge-verdict.js';

describe('citesFileLine', () => {
  test.each([
    'guard at src/a.ts:12',
    'the guard at .gaia/cli/src/audit/__tests__/challenge.test.ts:12 covers it',
    'eslint.config.js:5',
    'vite.config.ts:3',
    'node_modules/@scope/pkg/index.js:3',
    'guard at Makefile:12',
    'see Dockerfile.dev:4',
    'see .gitignore:3',
    'hook.sh:9',
  ])('counts %s as a citation', (text) => {
    expect(citesFileLine(text)).toBe(true);
  });

  test.each([
    'only calls 127.0.0.1:8080',
    'api.github.com:443',
    'fixed in v1.2:3',
    'ratio 3:1',
    'the hook only calls grafana.app:3000',
    'example.ai:443',
    'redis.svc:6379',
    'myhost.co:80',
    'https://example.com:443',
    'no citation here',
  ])('does not count %s as a citation', (text) => {
    expect(citesFileLine(text)).toBe(false);
  });
});
