import { ConsoleLogger, Logger } from '@nestjs/common';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import { REDACTION_PATHS } from './redaction';
import { StandaloneLogger } from './standalone-logger';

describe('the standalone logger a script installs', () => {
  it('writes Nest’s lines as pino JSON with the application’s redaction, an object as its fields', () => {
    const written: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        written.push(chunk.toString());
        done();
      },
    });
    const root = pino({ redact: { paths: [...REDACTION_PATHS], censor: '[redacted]' } }, stream);
    Logger.overrideLogger(new StandaloneLogger(root));
    try {
      new Logger('Database').warn({
        msg: 'Database statement failed',
        sqlstate: '23505',
        token: 'x',
      });
      new Logger('Migrate').log('applied one');
    } finally {
      Logger.overrideLogger(new ConsoleLogger());
    }
    const lines = written.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({
      level: 40,
      context: 'Database',
      msg: 'Database statement failed',
      sqlstate: '23505',
      token: '[redacted]',
    });
    expect(lines[1]).toMatchObject({ level: 30, context: 'Migrate', msg: 'applied one' });
  });
});
