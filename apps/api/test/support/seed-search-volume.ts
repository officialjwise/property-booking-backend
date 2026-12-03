import 'reflect-metadata';
import '../../src/config/load-env';
import { DataSource } from 'typeorm';
import { buildDataSourceOptions } from '../../src/infrastructure/database/data-source';
import { seedSearchDocuments } from './search-volume';

/**
 * `pnpm db:seed:search-volume [count]`: synthetic search documents in the
 * development database, 250,000 by default, to EXPLAIN a query or feel the
 * map at catalogue scale (NFR-001, NFR-002). No listing stands behind them,
 * so a served page filters them out; they are for the index and its plans.
 * Deterministic and replaceable: rerunning removes the previous set first.
 * Refuses to run in production.
 */
async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    process.stderr.write('seed:search-volume refuses to run with NODE_ENV=production\n');
    process.exit(1);
  }
  const count = Number(process.argv[2] ?? 250_000);
  const dataSource = new DataSource(buildDataSourceOptions());
  await dataSource.initialize();
  await dataSource.query(
    `DELETE FROM search_documents WHERE organization_id IN (
       SELECT md5('search-org-' || n)::uuid FROM generate_series(0, 49) AS n)`,
  );
  for (let offset = 0; offset < count; offset += 50_000) {
    await seedSearchDocuments(dataSource, Math.min(50_000, count - offset), { offset });
  }
  await dataSource.query(`VACUUM ANALYZE search_documents`);
  await dataSource.destroy();
  process.stdout.write(`seeded ${count} synthetic search documents\n`);
}

void main();
