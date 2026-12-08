import { AdvancedConsoleLogger, type QueryRunner } from 'typeorm';

/** Bound parameters can contain signed deliveries, credentials and precise positions. */
export class QueryLogger extends AdvancedConsoleLogger {
  override logQuery(query: string, _parameters?: unknown, runner?: QueryRunner): void {
    super.logQuery(query, undefined, runner);
  }
  override logQueryError(
    _error: unknown,
    query: string,
    _parameters?: unknown,
    runner?: QueryRunner,
  ): void {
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
