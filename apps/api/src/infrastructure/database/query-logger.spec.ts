import { ConsoleLogger, Logger, type LoggerService } from '@nestjs/common';
import {
  QueryLogger,
  operationOf,
  statementsAllowedIn,
  type QueryLoggerOptions,
} from './query-logger';

/** Text that must never reach a production log line, wherever it hides. */
const SENTINEL = 'sentinel_8f3c';
const STATEMENT = `INSERT INTO "users"("id", "email") VALUES ($1, $2) /* ${SENTINEL} */`;
const PARAMETERS = [`${SENTINEL}-id`, `${SENTINEL}@example.test`];

function engineError(code: string, extra: Record<string, unknown> = {}): Error {
  // The engine's message can quote a value; so can its detail.
  return Object.assign(new Error(`invalid input syntax for type uuid: "${SENTINEL}"`), {
    code,
    detail: `Key (email)=(${SENTINEL}) already exists.`,
    ...extra,
  });
}

interface Captured {
  readonly level: string;
  readonly message: unknown;
  readonly context: unknown;
}

/** Runs `work` with Nest's logger captured, and every console path watched. */
function capture(work: () => void): { lines: Captured[]; console: string[] } {
  const lines: Captured[] = [];
  const record =
    (level: string) =>
    (message: unknown, ...rest: unknown[]) => {
      lines.push({ level, message, context: rest.at(-1) });
    };
  const sink: LoggerService = {
    log: record('log'),
    error: record('error'),
    warn: record('warn'),
    debug: record('debug'),
    verbose: record('verbose'),
  };
  const written: string[] = [];
  const watched = [
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
        written.push(parts.map(String).join(' '));
      }),
    ),
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    }),
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    }),
  ];
  Logger.overrideLogger(sink);
  try {
    work();
  } finally {
    watched.forEach((spy) => spy.mockRestore());
    Logger.overrideLogger(new ConsoleLogger());
  }
  return { lines, console: written };
}

const everything: QueryLoggerOptions['levels'] = ['query', 'error', 'warn', 'info', 'log'];
const production = (): QueryLogger =>
  new QueryLogger({ levels: everything, statements: statementsAllowedIn('production') });
const development = (): QueryLogger =>
  new QueryLogger({ levels: everything, statements: statementsAllowedIn('development') });

/** Every event a logger can be given a statement in, in one run. */
function everyEvent(logger: QueryLogger): void {
  for (const code of ['23505', '23P01', '22P02', '42P01', '57014', '40001', '40P01']) {
    logger.logQueryError(
      engineError(code, { constraint: 'users_email_key', table: 'users' }),
      STATEMENT,
      PARAMETERS,
    );
  }
  logger.logQueryError(`${SENTINEL} as a bare string`, STATEMENT, PARAMETERS);
  logger.logQuery(STATEMENT, PARAMETERS);
  logger.logQuerySlow(1_250, STATEMENT, PARAMETERS);
}

describe('the database logger in production', () => {
  it('emits no statement text, for any error class or event, and no parameter or engine message', () => {
    const { lines, console } = capture(() => everyEvent(production()));
    expect(lines).toHaveLength(10);
    const emitted = JSON.stringify(lines);
    expect(emitted).not.toContain(SENTINEL);
    expect(emitted).not.toContain('INSERT INTO');
    expect(emitted).not.toContain('"statement"');
    expect(console).toEqual([]);
  });

  it('names each failure by its SQLSTATE, operation, constraint and table, under the database context', () => {
    const { lines } = capture(() =>
      production().logQueryError(
        engineError('23505', { constraint: 'users_email_key', table: 'users' }),
        STATEMENT,
        PARAMETERS,
      ),
    );
    expect(lines).toEqual([
      {
        level: 'warn',
        message: {
          msg: 'Database statement failed',
          operation: 'INSERT',
          sqlstate: '23505',
          constraint: 'users_email_key',
          table: 'users',
        },
        context: 'Database',
      },
    ]);
  });

  it('is never allowed statements outside development and tests', () => {
    expect(statementsAllowedIn('production')).toBe(false);
    expect(statementsAllowedIn('staging')).toBe(false);
    expect(statementsAllowedIn('development')).toBe(true);
    expect(statementsAllowedIn('test')).toBe(true);
  });
});

describe('the database logger in development', () => {
  it('keeps a failed statement’s full text, never its parameters or the engine’s message', () => {
    const { lines, console } = capture(() =>
      development().logQueryError(engineError('42P01'), STATEMENT, PARAMETERS),
    );
    expect(lines).toEqual([
      {
        level: 'warn',
        message: {
          msg: 'Database statement failed',
          operation: 'INSERT',
          statement: STATEMENT,
          sqlstate: '42P01',
        },
        context: 'Database',
      },
    ]);
    expect(JSON.stringify(lines)).not.toContain(PARAMETERS[1]);
    expect(JSON.stringify(lines)).not.toContain('already exists');
    expect(console).toEqual([]);
  });

  it('never prints the statement of a lost race (40001, 40P01), even here', () => {
    for (const code of ['40001', '40P01']) {
      const { lines } = capture(() =>
        development().logQueryError(engineError(code), STATEMENT, PARAMETERS),
      );
      expect(lines).toEqual([
        {
          level: 'warn',
          message: { msg: 'Database statement lost a race', operation: 'INSERT', sqlstate: code },
          context: 'Database',
        },
      ]);
    }
  });
});

describe('what the database logger records', () => {
  it('records only the events it was asked for', () => {
    const { lines } = capture(() => {
      new QueryLogger({ levels: ['error'], statements: true }).logQuery(STATEMENT);
      new QueryLogger({ levels: false, statements: true }).logQueryError(
        engineError('23505'),
        STATEMENT,
      );
      new QueryLogger({ levels: ['error'], statements: true }).logQueryError(
        engineError('23505'),
        STATEMENT,
      );
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]!.message).toMatchObject({ sqlstate: '23505' });
  });

  it('reads the operation past whitespace and comments', () => {
    expect(operationOf('  select 1')).toBe('SELECT');
    expect(operationOf('-- why\n/* how */ WITH x AS (SELECT 1) SELECT * FROM x')).toBe('WITH');
    expect(operationOf('')).toBe('UNKNOWN');
  });
});
