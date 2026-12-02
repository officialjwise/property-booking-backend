#!/usr/bin/env node
/**
 * Builds a Postman collection and environments from the generated OpenAPI
 * document.
 *
 * The collection is generated rather than hand-maintained for the same reason
 * the OpenAPI document is: a hand-kept collection drifts within a sprint, and
 * a frontend engineer debugging against a stale collection wastes a day
 * chasing a field that was renamed.
 *
 * No dependencies. Run with `pnpm postman:generate` after `pnpm openapi:generate`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const openapiPath = resolve(root, 'docs/api/openapi.json');
const collectionPath = resolve(root, 'postman/property-booking-api.postman_collection.json');

let spec;
try {
  spec = JSON.parse(readFileSync(openapiPath, 'utf8'));
} catch {
  process.stderr.write(
    `Could not read ${openapiPath}.\nRun "pnpm openapi:generate" first (it needs a running database).\n`,
  );
  process.exit(1);
}

/* ------------------------------------------------------------- schema → example */

const MAX_DEPTH = 6;

function resolveRef(ref) {
  const name = ref.replace('#/components/schemas/', '');
  return spec.components?.schemas?.[name];
}

function exampleFor(schema, depth = 0) {
  if (!schema || depth > MAX_DEPTH) {
    return null;
  }
  if (schema.$ref) {
    return exampleFor(resolveRef(schema.$ref), depth + 1);
  }
  if (schema.example !== undefined) {
    return schema.example;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum[0];
  }
  if (schema.allOf) {
    return schema.allOf.reduce(
      (merged, part) => ({ ...merged, ...(exampleFor(part, depth + 1) ?? {}) }),
      {},
    );
  }
  if (schema.oneOf || schema.anyOf) {
    return exampleFor((schema.oneOf ?? schema.anyOf)[0], depth + 1);
  }

  switch (schema.type) {
    case 'array':
      return [exampleFor(schema.items, depth + 1)].filter((item) => item !== null);
    case 'object': {
      const result = {};
      for (const [key, value] of Object.entries(schema.properties ?? {})) {
        result[key] = exampleFor(value, depth + 1);
      }
      return result;
    }
    case 'integer':
      return schema.format === 'int64' ? 0 : 0;
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'string':
      if (schema.format === 'date-time') return '2026-12-02T09:00:00.000Z';
      if (schema.format === 'date') return '2026-12-02';
      if (schema.format === 'uuid') return '00000000-0000-4000-8000-000000000000';
      if (schema.format === 'email') return 'user@example.test';
      return '';
    default:
      return null;
  }
}

/* ------------------------------------------------------------------- requests */

/** Mutations that create money or inventory effects need an idempotency key. */
function needsIdempotencyKey(operation) {
  const names = Object.keys(operation.security?.[0] ?? {});
  if (names.includes('idempotencyKey')) {
    return true;
  }
  const params = operation.parameters ?? [];
  return params.some((p) => String(p.name).toLowerCase() === 'idempotency-key');
}

function requiresAuth(operation) {
  const security = operation.security ?? spec.security ?? [];
  return security.some((entry) => 'bearer' in entry);
}

function toPostmanPath(path) {
  // `/listings/{id}` becomes `/listings/:id`, which Postman renders as an
  // editable path variable.
  return path.replace(/\{([^}]+)\}/g, ':$1');
}

function buildRequest(path, method, operation) {
  const headers = [{ key: 'Accept', value: 'application/json' }];
  const hasBody = Boolean(operation.requestBody);

  if (hasBody) {
    headers.push({ key: 'Content-Type', value: 'application/json' });
  }
  if (needsIdempotencyKey(operation)) {
    headers.push({
      key: 'Idempotency-Key',
      value: '{{idempotencyKey}}',
      description: 'Generated per request by the collection pre-request script.',
    });
  }
  headers.push({
    key: 'X-Correlation-Id',
    value: '{{$guid}}',
    description: 'Quote this value when reporting a problem.',
  });

  const bodySchema = operation.requestBody?.content?.['application/json']?.schema ?? undefined;

  const cleanPath = toPostmanPath(path).replace(/^\//, '');
  const segments = cleanPath.split('/').filter(Boolean);

  const pathVariables = segments
    .filter((segment) => segment.startsWith(':'))
    .map((segment) => ({
      key: segment.slice(1),
      value: '',
      description: 'Required',
    }));

  const queryParams = (operation.parameters ?? [])
    .filter((parameter) => parameter.in === 'query')
    .map((parameter) => ({
      key: parameter.name,
      value: parameter.schema?.default !== undefined ? String(parameter.schema.default) : '',
      description: parameter.description ?? '',
      disabled: !parameter.required,
    }));

  return {
    name: operation.summary ?? `${method.toUpperCase()} /${cleanPath}`,
    request: {
      method: method.toUpperCase(),
      header: headers,
      ...(hasBody
        ? {
            body: {
              mode: 'raw',
              raw: JSON.stringify(exampleFor(bodySchema) ?? {}, null, 2),
              options: { raw: { language: 'json' } },
            },
          }
        : {}),
      url: {
        raw: `{{baseUrl}}/${cleanPath}${queryParams.length > 0 ? '?' : ''}`,
        host: ['{{baseUrl}}'],
        path: segments,
        ...(queryParams.length > 0 ? { query: queryParams } : {}),
        ...(pathVariables.length > 0 ? { variable: pathVariables } : {}),
      },
      description: [
        operation.description ?? '',
        '',
        requiresAuth(operation)
          ? 'Requires a bearer access token. The collection sends `{{accessToken}}` automatically.'
          : 'No authentication required.',
      ]
        .join('\n')
        .trim(),
      ...(requiresAuth(operation) ? {} : { auth: { type: 'noauth' } }),
    },
    response: buildExampleResponses(operation),
    event: [
      {
        listen: 'test',
        script: {
          type: 'text/javascript',
          exec: [
            'pm.test("status is documented", function () {',
            `    pm.expect([${Object.keys(operation.responses ?? { 200: {} })
              .filter((c) => /^\\d+$/.test(c))
              .join(', ')}]).to.include(pm.response.code);`,
            '});',
            'pm.test("carries a correlation id", function () {',
            '    pm.expect(pm.response.headers.has("x-correlation-id")).to.be.true;',
            '});',
            'if (pm.response.code >= 400) {',
            '    pm.test("error uses the standard envelope", function () {',
            '        const body = pm.response.json();',
            '        pm.expect(body).to.have.nested.property("error.code");',
            '        pm.expect(body).to.have.nested.property("error.correlationId");',
            '    });',
            '}',
          ],
        },
      },
    ],
  };
}

function buildExampleResponses(operation) {
  const examples = [];
  for (const [code, response] of Object.entries(operation.responses ?? {})) {
    if (!/^\d+$/.test(code)) {
      continue;
    }
    const schema = response.content?.['application/json']?.schema;
    if (!schema) {
      continue;
    }
    examples.push({
      name: `${code} ${response.description ?? ''}`.trim(),
      status: response.description ?? '',
      code: Number(code),
      _postman_previewlanguage: 'json',
      header: [{ key: 'Content-Type', value: 'application/json' }],
      body: JSON.stringify(exampleFor(schema) ?? {}, null, 2),
    });
  }
  return examples;
}

/* ----------------------------------------------------------------- collection */

const folders = new Map();

for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
  for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
    const operation = pathItem[method];
    if (!operation) {
      continue;
    }
    const tag = operation.tags?.[0] ?? 'Other';
    if (!folders.has(tag)) {
      folders.set(tag, []);
    }
    folders.get(tag).push(buildRequest(path, method, operation));
  }
}

const tagOrder = (spec.tags ?? []).map((tag) => tag.name);
const sortedFolders = [...folders.entries()].sort(([a], [b]) => {
  const ai = tagOrder.indexOf(a);
  const bi = tagOrder.indexOf(b);
  return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi) || a.localeCompare(b);
});

const collection = {
  info: {
    name: `${spec.info.title} ${spec.info.version}`,
    description: [
      spec.info.description ?? '',
      '',
      '---',
      '',
      '**Generated from the OpenAPI document. Do not edit by hand.**',
      'Regenerate with `pnpm docs:api`. Each tagged release attaches the current',
      'collection as a release asset.',
      '',
      '### Getting started',
      '',
      '1. Import this collection and the environment for your target.',
      '2. Set `baseUrl` in the environment.',
      '3. Run the login request; the token is captured into `accessToken` automatically.',
      '',
      'An `Idempotency-Key` is generated per request by the collection pre-request',
      'script, so retrying a mutation in Postman behaves like a real client retry.',
    ].join('\n'),
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
  },
  auth: {
    type: 'bearer',
    bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }],
  },
  event: [
    {
      listen: 'prerequest',
      script: {
        type: 'text/javascript',
        exec: [
          '// A fresh idempotency key per send. Set it by hand to test a replay.',
          "pm.collectionVariables.set('idempotencyKey', 'pm-' + pm.variables.replaceIn('{{$guid}}'));",
        ],
      },
    },
    {
      listen: 'test',
      script: {
        type: 'text/javascript',
        exec: [
          '// Capture tokens from any response that issues them.',
          'try {',
          '    const body = pm.response.json();',
          '    if (body && body.accessToken) {',
          "        pm.environment.set('accessToken', body.accessToken);",
          '    }',
          '    if (body && body.refreshToken) {',
          "        pm.environment.set('refreshToken', body.refreshToken);",
          '    }',
          '} catch (error) {',
          '    // not a JSON response, nothing to capture',
          '}',
        ],
      },
    },
  ],
  variable: [
    { key: 'baseUrl', value: 'http://localhost:3000', type: 'string' },
    { key: 'idempotencyKey', value: '', type: 'string' },
  ],
  item: sortedFolders.map(([tag, items]) => ({
    name: tag,
    description: spec.tags?.find((entry) => entry.name === tag)?.description ?? '',
    item: items,
  })),
};

mkdirSync(dirname(collectionPath), { recursive: true });
writeFileSync(collectionPath, `${JSON.stringify(collection, null, 2)}\n`, 'utf8');

/* --------------------------------------------------------------- environments */

const environments = [
  { name: 'Local', baseUrl: 'http://localhost:3000', file: 'local' },
  { name: 'Staging', baseUrl: '', file: 'staging' },
  { name: 'Production', baseUrl: '', file: 'production' },
];

for (const environment of environments) {
  const target = resolve(root, `postman/environments/${environment.file}.postman_environment.json`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(
    target,
    `${JSON.stringify(
      {
        name: `Property Booking ${environment.name}`,
        values: [
          {
            key: 'baseUrl',
            value: environment.baseUrl,
            type: 'default',
            enabled: true,
          },
          // Secret type so Postman masks it and never writes it to the file
          // on export. Nothing in this repository ever holds a real token.
          { key: 'accessToken', value: '', type: 'secret', enabled: true },
          { key: 'refreshToken', value: '', type: 'secret', enabled: true },
        ],
        _postman_variable_scope: 'environment',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}

const requestCount = sortedFolders.reduce((total, [, items]) => total + items.length, 0);
process.stdout.write(
  `Postman collection written to ${collectionPath}\n` +
    `  ${sortedFolders.length} folder(s), ${requestCount} request(s)\n` +
    `  ${environments.length} environment(s) under postman/environments/\n`,
);
