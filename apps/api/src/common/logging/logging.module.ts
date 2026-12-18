import { Module } from '@nestjs/common';
import { Header } from '@officialjwise/property-booking-contracts';
import { LoggerModule } from 'nestjs-pino';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AppConfigModule } from '@/config/config.module';
import { getCorrelationId } from '../correlation/request-context';
import { REDACTION_PATHS, redactUrl } from './redaction';

/**
 * The request logger's options, in every environment: built here alone, so a
 * test can run the very same options into a stream it reads.
 */
export function pinoHttpOptions(config: Pick<AppConfig, 'logging'>) {
  return {
    level: config.logging.level,
    redact: { paths: [...REDACTION_PATHS], censor: '[redacted]' },
    /* The correlation id is read from the request context rather than
       from the request object, so a log line written deep inside a
       use-case carries it too. */
    customProps: () => ({ correlationId: getCorrelationId() }),
    /* Health checks at info level drown everything else out. */
    autoLogging: {
      ignore: (request: { url?: string }) => {
        const url = request.url ?? '';
        return url.includes('/health/live') || url.includes('/health/ready');
      },
    },
    serializers: {
      req: (request: { method: string; url: string; headers: Record<string, unknown> }) => ({
        method: request.method,
        // Never the raw URL: a search's coordinates ride in its query string.
        url: redactUrl(request.url),
        correlationId: request.headers[Header.CorrelationId],
      }),
      res: (response: { statusCode: number }) => ({ statusCode: response.statusCode }),
    },
    transport: config.logging.pretty
      ? { target: 'pino-pretty', options: { singleLine: true, translateTime: 'HH:MM:ss.l' } }
      : undefined,
  };
}

/**
 * Structured logging with redaction applied at the transport, not at the call
 * site. Developer discipline is not a redaction strategy: the paths below are
 * removed whatever any individual log statement passes in.
 */
@Module({
  imports: [
    LoggerModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => ({ pinoHttp: pinoHttpOptions(config) }),
    }),
  ],
})
export class LoggingModule {}
