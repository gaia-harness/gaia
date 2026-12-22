import type {Endpoint, SchemaField} from './service-args.js';
import {ALL_ENDPOINTS} from './service-args.js';
import type {TemplateVars} from './template.js';

export const renderSchemaFields = (fields: SchemaField[]): string[] =>
  fields.map(({name, zodExpression}) => `  ${name}: ${zodExpression},`);

// Mock barrel composition

const MOCK_IMPORT_LINES: Record<Endpoint, string> = {
  delete: "import del from './delete';",
  get: "import get from './get';",
  post: "import post from './post';",
  put: "import put from './put';",
};

const MOCK_ARRAY_TOKENS: Record<Endpoint, string> = {
  delete: 'del',
  get: '...get',
  post: 'post',
  put: 'put',
};

export const composeMockBarrel = (
  endpoints: ReadonlySet<Endpoint>
): TemplateVars => {
  const imports = ALL_ENDPOINTS.flatMap((endpoint) =>
    endpoints.has(endpoint) ? [MOCK_IMPORT_LINES[endpoint]] : []
  ).join('\n');
  const handlersArray = ALL_ENDPOINTS.flatMap((endpoint) =>
    endpoints.has(endpoint) ? [MOCK_ARRAY_TOKENS[endpoint]] : []
  ).join(', ');

  return {handlersArray, imports};
};
