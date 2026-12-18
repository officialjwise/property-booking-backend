import { Controller, Get, Logger, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Header } from '@officialjwise/property-booking-contracts';
import { Logger as PinoLogger, LoggerModule } from 'nestjs-pino';
import { Writable } from 'node:stream';
import request from 'supertest';
import { correlationMiddleware } from '@/common/correlation/correlation.middleware';
import { pinoHttpOptions } from '@/common/logging/logging.module';
import { QueryLogger, statementsAllowedIn } from './query-logger';

const SENTINEL = 'sentinel_51d0';
const STATEMENT = `UPDATE "bookings" SET "guest_note" = $1 /* ${SENTINEL} */`;

@Controller('probe')
class ProbeController {
  private readonly database = new QueryLogger({
    levels: ['query', 'error', 'warn'],
    statements: statementsAllowedIn('production'),
  });

  @Get()
  probe(): { ok: true } {
    this.database.logQueryError(
      Object.assign(new Error(`value "${SENTINEL}" out of range`), {
        code: '22003',
        table: 'bookings',
      }),
      STATEMENT,
      [SENTINEL],
    );
    // The route the query logger writes by, under its own context: a
    // sensitive key on it is redacted by the transport.
    new Logger('Database').warn({ msg: 'redaction probe', token: SENTINEL });
    return { ok: true };
  }
}

/**
 * The query logger's line taken the whole way: from a request, through Nest's
 * logger and nestjs-pino, with the application's own pino options
 * (`pinoHttpOptions`) and its correlation middleware registered as
 * `configureApp` registers it, into a stream this test reads.
 */
describe('the database logger through the application’s pino logger', () => {
  it('writes a production line with its SQLSTATE, operation and correlation id, no statement, redacted, never to the console', async () => {
    const written: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        written.push(chunk.toString());
        done();
      },
    });
    @Module({
      imports: [
        LoggerModule.forRoot({
          pinoHttp: [pinoHttpOptions({ logging: { level: 'info', pretty: false } }), stream],
        }),
      ],
      controllers: [ProbeController],
    })
    class ProbeModule {}

    const moduleRef = await Test.createTestingModule({ imports: [ProbeModule] }).compile();
    const app = moduleRef.createNestApplication({ bufferLogs: true });
    app.useLogger(app.get(PinoLogger));
    app.use(correlationMiddleware);
    await app.init();
    const consoleWrites = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
    ];
    try {
      const correlationId = 'probe-correlation-0001';
      await request(app.getHttpServer())
        .get('/probe')
        .set(Header.CorrelationId, correlationId)
        .expect(200);

      const lines = written
        .join('')
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const failed = lines.find((line) => line.msg === 'Database statement failed');
      expect(failed).toMatchObject({
        level: 40,
        context: 'Database',
        correlationId,
        sqlstate: '22003',
        operation: 'UPDATE',
        table: 'bookings',
      });
      expect(failed).not.toHaveProperty('statement');
      const probe = lines.find((line) => line.msg === 'redaction probe');
      expect(probe).toMatchObject({ context: 'Database', correlationId, token: '[redacted]' });
      expect(written.join('')).not.toContain(SENTINEL);
      for (const spy of consoleWrites) expect(spy).not.toHaveBeenCalled();
    } finally {
      consoleWrites.forEach((spy) => spy.mockRestore());
      await app.close();
    }
  });
});
