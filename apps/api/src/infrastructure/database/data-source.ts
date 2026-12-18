import 'reflect-metadata';
import '@/config/load-env';
import { types as pgTypes } from 'pg';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { buildAppConfig } from '@/config/app-config';
import { parseEnv } from '@/config/env.schema';
import { ENTITIES } from './entities';
import { QueryLogger, statementsAllowedIn } from './query-logger';
import { MIGRATIONS } from './migrations';
import { SESSION_OPTIONS } from './session-options';

/** PostgreSQL's `date`. */
const DATE_OID = 1082;

type TypeParser = (value: string) => unknown;

/** The driver's own parsers. pg-types declares them as returning `any`; they are typed once, here. */
const driverParser = pgTypes.getTypeParser as (
  oid: number,
  format?: 'text' | 'binary',
) => TypeParser;

/**
 * A `date` is a calendar date and is read as the text it is, `YYYY-MM-DD`.
 * The driver's default makes it midnight on the server's clock, and a stay
 * date or a cancellation deadline is the property's date, never the
 * server's (RATE-016, BOOK-038).
 */
function typeParser(oid: number, format?: 'text' | 'binary'): TypeParser {
  return oid === DATE_OID ? (value: string) => value : driverParser(oid, format);
}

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
    logger: new QueryLogger({
      levels: config.database.logging
        ? ['query', 'error', 'warn']
        : config.isTest
          ? false
          : ['error', 'warn'],
      statements: statementsAllowedIn(config.env),
    }),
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
      options: SESSION_OPTIONS,
      types: { getTypeParser: typeParser },
    },
    ...overrides,
  } as DataSourceOptions;
}

/** Used by the TypeORM CLI for migration commands. */
const dataSource = new DataSource(buildDataSourceOptions());

export default dataSource;
