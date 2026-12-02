import 'reflect-metadata';
import '@/config/load-env';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createApp } from './create-app';
import { buildOpenApiDocument } from './swagger';

/**
 * Writes `docs/api/openapi.json` from the running application's metadata.
 *
 * Needs a reachable database because it boots the real module graph: that is
 * the point, since a document generated from a different graph would describe
 * a different API. Run `pnpm db:up` first, or run it in CI after the service
 * container is healthy.
 */
async function main(): Promise<void> {
  const { app } = await createApp();
  await app.init();

  const document = buildOpenApiDocument(app);
  const target = resolve(__dirname, '../../../../docs/api/openapi.json');

  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`, 'utf8');

  const paths = Object.keys(document.paths ?? {}).length;
  const schemas = Object.keys(document.components?.schemas ?? {}).length;
  process.stdout.write(`OpenAPI written to ${target} (${paths} paths, ${schemas} schemas)\n`);

  await app.close();

  // A one-shot script exits explicitly. The scheduler, the Redis client and
  // the connection pool all keep handles open, and waiting for them to settle
  // would hang a CI job that has already produced its artefact.
  process.exit(0);
}

void main().catch((error: unknown) => {
  process.stderr.write(`Failed to generate OpenAPI: ${String(error)}\n`);
  process.exit(1);
});
