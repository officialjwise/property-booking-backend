import 'reflect-metadata';
import '@/config/load-env';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { buildAppConfig } from '@/config/app-config';
import { parseEnv } from '@/config/env.schema';
import { ENTITIES } from './entities';
import { MIGRATIONS } from './migrations';

/**
 * One place that knows how to connect.
 *
 * `synchronize` is false and stays false in every environment including tests:
 * the migrations are the schema, and a test that runs against a synchronised
 * schema does not prove that the migration produces it.
 */
export function buildDataSourceOptions(
  overrides: Partial<DataSourceOptions> = {},
): DataSourceOptions {
  const config = buildAppConfig(parseEnv());

  return {
    type: 'postgres',
    url: config.database.url,
    ssl: config.database.ssl ? { rejectUnauthorized: false } : false,
    entities: ENTITIES,
    migrations: MIGRATIONS,
    migrationsTableName: 'schema_migrations',
    synchronize: false,
    dropSchema: false,
    // Tests deliberately provoke constraint violations; logging each one
    // buries the actual test output in expected noise.
    logging: config.database.logging
      ? ['query', 'error', 'warn']
      : config.isTest
        ? false
        : ['error', 'warn'],
    poolSize: config.database.poolMax,
    extra: {
      max: config.database.poolMax,
      // A statement that has run for a minute is not going to finish well.
      statement_timeout: 60_000,
      idle_in_transaction_session_timeout: 30_000,
      application_name: `pmtp-${config.role}`,
    },
    ...overrides,
  } as DataSourceOptions;
}

/** Used by the TypeORM CLI for migration commands. */
const dataSource = new DataSource(buildDataSourceOptions());

export default dataSource;
