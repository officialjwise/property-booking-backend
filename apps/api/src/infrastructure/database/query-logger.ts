import { Logger as NestLogger } from '@nestjs/common';
import type { Logger as TypeOrmLogger, QueryRunner } from 'typeorm';

/** The TypeORM events a logger is asked to record, as its `logging` option names them. */
export type QueryLogLevel = 'query' | 'error' | 'warn' | 'info' | 'log' | 'schema' | 'migration';

export interface QueryLoggerOptions {
  /** Which events to record. `false` records none. */
  readonly levels: false | readonly QueryLogLevel[];
  /**
   * Whether a log line may carry a statement's text: only where
   * `statementsAllowedIn` says so, never in production or staging, for any
   * event, whatever `levels` says.
   */
  readonly statements: boolean;
}

/** The environments whose database log lines may carry a statement's text. */
export function statementsAllowedIn(env: string): boolean {
  return env === 'development' || env === 'test';
}

/**
 * The two SQLSTATEs a transaction gets for losing a race (`40001`
 * serialization failure, `40P01` deadlock). The retry helpers in
 * `common/database/transaction.ts` run such a transaction again, and refuse
 * it with its path's code when every attempt lost.
 */
const LOST_RACE = new Set(['40001', '40P01']);

/**
 * TypeORM's logger, written through Nest's `Logger`. The application makes
 * that the pino logger (`configureApp`), so every line here takes the same
 * transport, redaction and request bindings (the correlation id) as any
 * other. A script outside the application installs the redacted standalone
 * logger first (`useStandaloneLogger`). Nothing here writes to the console.
 *
 * A failure is named by its SQLSTATE, its operation (the statement's first
 * keyword) and, where the engine names them, its constraint and table. A
 * statement's text is added only where `statements` allows it. Never added,
 * anywhere: bound parameters, which can carry signed deliveries, credentials
 * and precise positions, and the engine's message, which can quote a value
 * ("invalid input syntax for type uuid: …").
 */
export class QueryLogger implements TypeOrmLogger {
  private readonly logger = new NestLogger('Database');

  constructor(private readonly options: QueryLoggerOptions) {}

  logQuery(query: string, _parameters?: unknown[], _runner?: QueryRunner): void {
    if (!this.records('query')) return;
    this.logger.log({ msg: 'Database statement', ...this.statement(query) });
  }

  logQueryError(
    error: unknown,
    query: string,
    _parameters?: unknown[],
    _runner?: QueryRunner,
  ): void {
    if (!this.records('error')) return;
    const facts = engineFacts(error);
    if (facts.sqlstate !== undefined && LOST_RACE.has(facts.sqlstate)) {
      // Expected under contention and answered by its use-case: counted, and
      // never printed with its statement, in any environment.
      this.logger.warn({
        msg: 'Database statement lost a race',
        operation: operationOf(query),
        ...facts,
      });
      return;
    }
    this.logger.warn({ msg: 'Database statement failed', ...this.statement(query), ...facts });
  }

  logQuerySlow(time: number, query: string, _parameters?: unknown[], _runner?: QueryRunner): void {
    if (!this.records('warn')) return;
    this.logger.warn({
      msg: 'Slow database statement',
      durationMs: time,
      ...this.statement(query),
    });
  }

  logSchemaBuild(message: string, _runner?: QueryRunner): void {
    if (!this.records('schema')) return;
    this.logger.log({ msg: 'Schema build', step: message });
  }

  logMigration(message: string, _runner?: QueryRunner): void {
    if (!this.records('migration')) return;
    this.logger.log({ msg: 'Migration', step: message });
  }

  /** The driver's and the pool's own messages: a notice, a dropped connection. */
  log(level: 'log' | 'info' | 'warn', message: unknown, _runner?: QueryRunner): void {
    if (!this.records(level)) return;
    const detail = typeof message === 'string' ? message : String(message);
    if (level === 'warn') {
      this.logger.warn({ msg: 'Database warning', detail });
    } else {
      this.logger.log({ msg: 'Database notice', detail });
    }
  }

  private records(level: QueryLogLevel): boolean {
    return this.options.levels !== false && this.options.levels.includes(level);
  }

  private statement(query: string): { operation: string; statement?: string } {
    return this.options.statements
      ? { operation: operationOf(query), statement: query }
      : { operation: operationOf(query) };
  }
}

/** The statement's first keyword: `SELECT`, `INSERT`, `WITH`, `BEGIN`. */
export function operationOf(query: string): string {
  const match = /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*([A-Za-z]+)/.exec(query);
  return match?.[1]?.toUpperCase() ?? 'UNKNOWN';
}

/**
 * What the engine says about a failure that is safe to log: its SQLSTATE and
 * the names of the constraint and table, which are schema, never data.
 */
function engineFacts(error: unknown): { sqlstate?: string; constraint?: string; table?: string } {
  if (typeof error !== 'object' || error === null) return {};
  const { code, constraint, table } = error as Record<string, unknown>;
  return {
    ...(typeof code === 'string' ? { sqlstate: code } : {}),
    ...(typeof constraint === 'string' ? { constraint } : {}),
    ...(typeof table === 'string' ? { table } : {}),
  };
}
