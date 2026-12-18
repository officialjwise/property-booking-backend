import { Logger, type LoggerService } from '@nestjs/common';
import { pino, type Logger as Pino } from 'pino';
import { REDACTION_PATHS } from './redaction';

type Level = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';

/**
 * The logger for a script that runs outside the application, such as a
 * migration: pino, with the application's redaction, as JSON on stdout.
 * Installed as Nest's logger, so the database layer's `QueryLogger` writes
 * through it exactly as it writes through the application's, and never
 * falls back to Nest's console logger.
 */
export function useStandaloneLogger(level: string = process.env.LOG_LEVEL ?? 'info'): void {
  Logger.overrideLogger(
    new StandaloneLogger(
      pino({ level, redact: { paths: [...REDACTION_PATHS], censor: '[redacted]' } }),
    ),
  );
}

export class StandaloneLogger implements LoggerService {
  constructor(private readonly root: Pino) {}

  log(message: unknown, ...rest: unknown[]): void {
    this.write('info', message, rest);
  }
  error(message: unknown, ...rest: unknown[]): void {
    this.write('error', message, rest);
  }
  warn(message: unknown, ...rest: unknown[]): void {
    this.write('warn', message, rest);
  }
  debug(message: unknown, ...rest: unknown[]): void {
    this.write('debug', message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]): void {
    this.write('trace', message, rest);
  }
  fatal(message: unknown, ...rest: unknown[]): void {
    this.write('fatal', message, rest);
  }

  /** Nest passes the logger's context last; an object message becomes the line's fields. */
  private write(level: Level, message: unknown, rest: unknown[]): void {
    const last = rest.at(-1);
    const context = typeof last === 'string' ? { context: last } : {};
    if (message instanceof Error) {
      this.root[level]({ ...context, err: message });
    } else if (typeof message === 'object' && message !== null) {
      this.root[level]({ ...context, ...(message as Record<string, unknown>) });
    } else {
      this.root[level](context, String(message));
    }
  }
}
