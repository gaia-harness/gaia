---
name: snake-case-api
description: Convert between a snake_case JSON API and camelCase code in one domain layer. Follow it when a backend names its JSON fields in snake_case, for a new layer or an existing one.
---

# snake-case-api instruction

Paths in this file are repo-relative. `<layer>` is the domain-layer folder under `apps/web/app/services/` that talks to the snake_case backend.

Contents: When this runs; Step 1, Add the converters; Step 2, Pass them to the layer; Step 3, Mark fields whose keys are data; Step 4, Search params; Step 5, Mocks and stories; Step 6, Test the round trip; Step 7, Verify.

## When this runs

The `new-service` skill follows it for a backend that names its fields in snake_case, and so does a request to connect such a backend. `services/api` passes keys through unchanged, so without these steps a snake_case response fails its schema and a request arrives with camelCase keys.

The conversion belongs to one layer. A project with two backends follows this file once for each snake_case one.

After the first run, a service scaffolded into the same layer needs Step 5 only, plus Steps 3 and 4 when it has such a field or param.

## Step 1, Add the converters

Create `apps/web/app/services/<layer>/snake-case.ts`:

```ts
const toCamelKey = (key: string): string =>
  key.replaceAll(/(?<=[a-z0-9])_([a-z])/g, (_match, letter: string) =>
    letter.toUpperCase()
  );

const toSnakeKey = (key: string): string =>
  key.replaceAll(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

const convertKeys = (
  value: unknown,
  convertKey: (key: string) => string
): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => convertKeys(item, convertKey));
  }

  if (value === null || typeof value !== 'object') {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      convertKey(key),
      convertKeys(child, convertKey),
    ])
  );
};

// Ky passes an empty body here as '', which JSON.parse rejects.
export const parseSnakeCaseJson = (text: string): unknown =>
  text === '' ? undefined : convertKeys(JSON.parse(text), toCamelKey);

// The first stringify turns values such as a Date into the JSON they send.
export const stringifySnakeCaseJson = (data: unknown): string => {
  const json = JSON.stringify(data);

  return JSON.stringify(convertKeys(JSON.parse(json), toSnakeKey));
};
```

Keep both key rules as written. In code, an underscore before a digit or at the start of a key stays, so every key below converts back to the one on the wire:

| On the wire      | In code         |
| ---------------- | --------------- |
| `address1`       | `address1`      |
| `address_line_1` | `addressLine_1` |
| `oauth2_token`   | `oauth2Token`   |
| `s3_key`         | `s3Key`         |
| `2fa_enabled`    | `2faEnabled`    |
| `_id`            | `_id`           |
| `__typename`     | `__typename`    |

A general-purpose case converter breaks these: lodash sends `address1` back as `address_1`.

Capitalize only the first letter of an acronym in a field name: `imageUrl` is sent as `image_url`, but `imageURL` as `image_u_r_l`.

## Step 2, Pass them to the layer

In `apps/web/app/services/<layer>/api.ts`, pass both functions to `create()`, beside any option it already has:

```ts
import {create} from '../api';
import {parseSnakeCaseJson, stringifySnakeCaseJson} from './snake-case';

export const api = create({
  parseJson: parseSnakeCaseJson,
  stringifyJson: stringifySnakeCaseJson,
});
```

The service's schemas, types and request functions keep camelCase names. `stringifyJson` sees only the `json` option: a `body` the caller builds itself is sent as it is.

## Step 3, Mark fields whose keys are data

An object keyed by a locale, an id or any other value is not a set of field names, and converting its keys corrupts them: `en-US` is sent as `en-_u_s`. When the API has such a field, list its camelCase name in `snake-case.ts`, above `convertKeys`:

```ts
// Fields whose object is keyed by data. The field's own name converts,
// everything inside it stays as it is.
const DATA_KEYED_FIELDS: ReadonlySet<string> = new Set(['translations']);
```

and replace the last `return` of `convertKeys` so those fields are left alone:

```ts
return Object.fromEntries(
  Object.entries(value).map(([key, child]) => [
    convertKey(key),
    DATA_KEYED_FIELDS.has(toCamelKey(key)) ? child : (
      convertKeys(child, convertKey)
    ),
  ])
);
```

Nothing inside the field converts, so when its entries hold snake_case fields, its schema names them as the wire does. Read the API's documentation or a real response to find these fields. If you cannot tell whether a field is one, ask the user.

## Step 4, Search params

Neither function sees `searchParams`. Write the wire's name where the request function builds them:

```ts
export const getAllProjects = async (pageSize: number) =>
  api(PROJECTS_URLS.projects, {
    schema: envelope(projectsSchema),
    searchParams: {page_size: pageSize},
  }).then(({data}) => data);
```

## Step 5, Mocks and stories

A mock stands in for the backend, so it uses the wire's snake_case keys. The scaffolder writes camelCase ones. For every service in the layer, including those already scaffolded, rename each key that differs:

- `apps/web/test/mocks/<service>/data.ts`: the fields of the `server<Name>Schema`. The other handler files in the folder read that schema and need no change.
- Seed records passed to a mock's `reset` function.
- Stories and tests that answer for the API or check what it was sent: the bodies of `HttpResponse.json(...)` and the expected request body. In a scaffolded route's `page.stories.tsx`, that is the served record and the body the submit test expects.

What the page renders and what the form submits stays camelCase.

## Step 6, Test the round trip

Create `apps/web/app/services/<layer>/tests/snake-case.test.ts`:

```ts
import {describe, expect, test} from 'vitest';
import {parseSnakeCaseJson, stringifySnakeCaseJson} from '../snake-case';

describe('snake_case JSON', () => {
  test('every wire key survives the round trip', () => {
    const wire = {
      '2fa_enabled': true,
      __typename: 'User',
      _id: '1',
      address1: 'a',
      address_line_1: 'b',
      oauth2_token: null,
      saved_items: [{s3_key: 'c'}],
    };
    const parsed = parseSnakeCaseJson(JSON.stringify(wire));

    expect(parsed).toEqual({
      '2faEnabled': true,
      __typename: 'User',
      _id: '1',
      address1: 'a',
      addressLine_1: 'b',
      oauth2Token: null,
      savedItems: [{s3Key: 'c'}],
    });
    expect(JSON.parse(stringifySnakeCaseJson(parsed))).toEqual(wire);
  });

  test('an empty body parses to undefined', () => {
    expect(parseSnakeCaseJson('')).toBeUndefined();
  });
});
```

When Step 3 listed a field, add a test that its keys survive the round trip unchanged.

## Step 7, Verify

Run from the project root:

```bash
pnpm typecheck && pnpm lint && pnpm test --run
```

Fix what fails before you report the layer done.
