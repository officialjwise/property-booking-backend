# The database layer logs through the redacted logger

Fixed on 2026-12-18. This closes what `lost-race-refusals.md` left open. That change
stopped the query logger printing the statement of a lost race (`40001`, `40P01`). Every
other failed statement was still printed, to the console, in every environment
including production, past the redaction layer. Bound parameters were never printed, so
it was not an incident. It was a log path that bypassed redaction, present since the
database layer went in.

Two rows gain evidence: NFR-036 and PLT-030. Neither changes status. NFR-036 stays
`in-progress` for the reasons its row gives: a denylist, and no traces or metrics yet.

No migration. No contract change.

## What was wrong

- **`QueryLogger` extended TypeORM's `AdvancedConsoleLogger`.** That class writes with
  `console.log` and `console.error`, never through pino. So none of the following applied
  to its lines:
  - the redaction paths (`redaction.ts`);
  - the JSON format;
  - the request's bindings, so its lines carried no correlation id.
- **It printed `query failed: <statement>` for every failed statement** (errors are on in
  every environment). With `DATABASE_LOGGING` on, it printed every statement, and nothing
  refuses that flag in production.
- **The migration scripts (`migrate`, `fresh`, `revert`) run outside the application.**
  There the same logger wrote to the console too.

## What it does now

- **`QueryLogger` implements TypeORM's `Logger` and writes through Nest's `Logger`**
  under the `Database` context. Nothing in it writes to the console.
  - In the application, `configureApp` makes Nest's logger the nestjs-pino logger. Every
    line therefore takes the same transport, redaction paths and request bindings as any
    other, the correlation id included.
  - The scripts install `useStandaloneLogger()` (`common/logging/standalone-logger.ts`)
    before connecting. That is pino with the same redaction paths, as JSON on stdout. They
    never fall back to Nest's console logger.
- **A failure is named by:**
  - its SQLSTATE (`sqlstate`);
  - its operation, the statement's first keyword (`operation`);
  - where the engine names them, its constraint and table (`constraint`, `table`), which
    are schema and never data;
  - the correlation id, from the request's binding. Only HTTP requests have one.
- **Never logged, in any environment:**
  - bound parameters;
  - the engine's message and detail. They can quote a value: "invalid input syntax for
    type uuid: …", "Key (email)=(…) already exists".
- **The statement's text appears only where `statementsAllowedIn(env)` allows it:**
  `development` and `test`.
  - Never in `production` or `staging`, for any event: a failure, a statement logged
    under `DATABASE_LOGGING`, or a slow statement.
  - A lost race never carries it, in any environment.
- **Staging's box runs `NODE_ENV=development`, so its lines carry statements.** Its data
  is synthetic by rule. That is "development keeps the full text", as asked.

## The redaction layer, confirmed on this path

Not assumed. `query-logger.pino.spec.ts` runs the line the whole way:

- It builds a Nest application with the application's own pino options
  (`pinoHttpOptions`, now exported from `logging.module.ts` so the module and the test
  build them in one place).
- It registers the correlation middleware as `configureApp` does, and calls
  `app.useLogger(PinoLogger)` as `configureApp` does.
- It sends a request with a correlation id, to a handler that logs a production-mode
  failure.

What it asserts on the JSON pino writes:

- the line carries the request's correlation id, its SQLSTATE, operation and table;
- it carries no `statement` field, and nothing in the output contains the statement, the
  parameter or the engine's message;
- a sensitive key logged on the same route (`new Logger('Database')`) comes out
  `[redacted]`;
- `console.log`, `console.warn` and `console.error` are never called.

## Anything else in the database layer that writes to the console

- **`QueryLogger`:** the one above, fixed.
- **The same logger in the scripts' data source** (`data-source.ts`, used by `migrate`,
  `fresh`, `revert` and the test database's set-up): fixed by `useStandaloneLogger()`.
  The test set-up records no database events, as before.
- **The scripts' own progress lines** (`process.stdout.write` in `migrate.ts`,
  `fresh.ts`, `revert.ts`, `run-seed.ts`): left alone. They print migration names and
  counts. On failure they print `String(error)`, which is the error's class and the
  engine's sentence, never its statement or parameters. These are an operator's terminal
  output, not the application's log.
- **`postgres-channel.ts` and `geo-capability.ts`:** already use Nest's `Logger`.
- **The pool's errors and the driver's notices:** reach `QueryLogger.log`, which now
  writes them through Nest's `Logger`.

## Tests

- **`query-logger.spec.ts`, production mode:**
  - seven SQLSTATEs (`23505`, `23P01`, `22P02`, `42P01`, `57014`, `40001`, `40P01`), a
    bare string error, a statement logged, and a slow statement;
  - ten lines in all, none containing the statement, a parameter or the engine's message,
    and no console write;
  - one failure's exact line;
  - `statementsAllowedIn` false for production and staging.
- **`query-logger.spec.ts`, development:**
  - a failure keeps the statement's full text, never its parameters or the engine's
    message;
  - a lost race still carries none;
  - only the requested events are recorded;
  - the operation is read past whitespace and comments.
- **`query-logger.pino.spec.ts`:** the chain above.
- **`standalone-logger.spec.ts`:** a script's lines are pino JSON with the redaction
  paths applied.
- **Mutation:** `statement()` made to ignore the environment fails 3 of the 8 logger tests
  (both production cases in the spec and the pino chain). Restored, 8 of 8 pass.
- **`db:migrate` against the test database:** runs through the standalone logger, "No
  pending migrations."
