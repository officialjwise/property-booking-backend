import 'reflect-metadata';
import '@/config/load-env';
import { resolve } from 'node:path';
import type { DataSource } from 'typeorm';
import { getDataSourceToken } from '@nestjs/typeorm';
import { createApp } from '@/bootstrap/create-app';
import { OutboxRelayService } from '@/modules/outbox/public';
import { seedAll, worldSummary } from './seed-all';

/**
 * `pnpm db:seed [--credentials <file>] [--public-url <url>]`
 *
 * Seeds the database `DATABASE_URL` names with synthetic accounts and a small
 * world: see `seed-all.ts`. The world is built through this application's
 * own HTTP API, served in this process on a local port, so the seed needs
 * nothing but the database and Redis.
 *
 * The credentials file (default `.local/seed/credentials.json`, which git
 * ignores) is read when it exists and written otherwise, mode 600. The
 * account list for the people who sign in is written beside it. Neither is
 * ever printed.
 */
async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    process.stderr.write('seed refuses to run with NODE_ENV=production\n');
    process.exit(1);
  }
  const credentialsPath = resolve(argument('--credentials') ?? '.local/seed/credentials.json');
  const publicUrl = argument('--public-url');

  // This process's own copy of the application: no background jobs (the
  // seed delivers the outbox itself, so it knows when each step has landed),
  // quiet logs, and room for the whole world's requests in a few minutes. None
  // of these settings reaches any other process.
  process.env.APP_ROLE = 'api';
  process.env.LOG_LEVEL = process.env.SEED_LOG_LEVEL ?? 'warn';
  process.env.AUTH_THROTTLE_LIMIT = '1000';
  process.env.THROTTLE_LIMIT = '100000';
  const { app, config } = await createApp();
  await app.listen(0, '127.0.0.1');
  const baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  const relay = app.get(OutboxRelayService);

  try {
    const result = await seedAll({
      dataSource: app.get<DataSource>(getDataSourceToken()),
      config,
      baseUrl,
      drainOutbox: async () => {
        while ((await relay.drain()) > 0) {
          // until a pass delivers nothing
        }
      },
      nowMs: Date.now,
      credentialsPath,
      ...(publicUrl && { publicUrl }),
      log: (line) => process.stdout.write(`  ${line}\n`),
    });
    process.stdout.write(`\n${worldSummary(result.world)}\n`);
    process.stdout.write(`Account list, with credentials: ${result.accountListPath}\n`);
  } finally {
    await app.close();
  }
  // A one-off command: once the application has closed, nothing is left to
  // wait for, though a client library may still hold a socket open.
  process.exit(0);
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

void main().catch((error: unknown) => {
  process.stderr.write(`Seed failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
