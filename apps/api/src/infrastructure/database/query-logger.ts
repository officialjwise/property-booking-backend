import { AdvancedConsoleLogger, type QueryRunner } from 'typeorm';

/**
 * The two SQLSTATEs a transaction gets for losing a race (`40001`
 * serialization failure, `40P01` deadlock). The retry helpers in
 * `common/database/transaction.ts` run such a transaction again, and refuse
 * it with its path's code when every attempt lost.
 */
const LOST_RACE = new Set(['40001', '40P01']);

/** Bound parameters can contain signed deliveries, credentials and precise positions. */
export class QueryLogger extends AdvancedConsoleLogger {
  override logQuery(query: string, _parameters?: unknown, runner?: QueryRunner): void {
    super.logQuery(query, undefined, runner);
  }
  override logQueryError(
    error: unknown,
    query: string,
    _parameters?: unknown,
    runner?: QueryRunner,
  ): void {
    const code = sqlStateOf(error);
    if (code !== undefined && LOST_RACE.has(code)) {
      // A lost race is expected under contention and is answered by its
      // use-case, so it is counted, never printed with its statement: this
      // logger writes to the console, past the structured logger's redaction.
      if (this.isLogEnabledFor('query-error')) {
        this.writeLog(
          'warn',
          {
            type: 'query-error',
            prefix: 'Database statement lost a race',
            message: `SQLSTATE ${code}`,
          },
          runner,
        );
      }
      return;
    }
    super.logQueryError('Database statement failed', query, undefined, runner);
  }
  override logQuerySlow(
    ms: number,
    query: string,
    _parameters?: unknown,
    runner?: QueryRunner,
  ): void {
    super.logQuerySlow(ms, query, undefined, runner);
  }
}

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}
