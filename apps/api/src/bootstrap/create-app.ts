import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { API_VERSION, Header } from '@officialjwise/property-booking-contracts';
import { Logger as PinoLogger } from 'nestjs-pino';
import { AppModule } from '@/app.module';
import { correlationMiddleware } from '@/common/correlation/correlation.middleware';
import { securityHeaders } from '@/common/http/security-headers';
import { createValidationPipe } from '@/common/validation/validation.pipe';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { parseCorsOrigin } from '@/config/cors-origins';

/**
 * Builds the application exactly the same way for `pnpm dev`, for the
 * end-to-end tests and for production. An end-to-end test that assembles the
 * app differently from production is testing a different application.
 */
export async function createApp(): Promise<{ app: NestExpressApplication; config: AppConfig }> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, APP_OPTIONS);
  return { app, config: configureApp(app) };
}

export const APP_OPTIONS = {
  bufferLogs: true,
  // The filter turns everything into the typed envelope; Nest's own
  // formatter never sees a request.
  abortOnError: false,
  bodyParser: false,
} as const;

/**
 * Everything around the module graph: logging, correlation, headers, the
 * prefix, validation, CORS, body limits. Separate only so a test that must
 * hold the clock still can build its module graph with the clock replaced
 * and then assemble the application through this same function.
 */
export function configureApp(app: NestExpressApplication): AppConfig {
  app.useLogger(app.get(PinoLogger));

  const config = app.get<AppConfig>(APP_CONFIG);

  // Before everything, so every later log line and audit entry has the id.
  app.use(correlationMiddleware);
  app.use(securityHeaders({ strictTransport: config.isProduction }));

  app.setGlobalPrefix(`${config.http.globalPrefix}/${API_VERSION}`, {
    exclude: ['/'],
  });

  app.useGlobalPipes(createValidationPipe());

  app.enableCors({
    // An exact origin matches exactly; a preview pattern is an anchored
    // expression (cors-origins.ts). An unknown origin gets no allow header.
    origin:
      config.http.corsOrigins.length > 0 ? config.http.corsOrigins.map(parseCorsOrigin) : false,
    credentials: true,
    exposedHeaders: [
      Header.CorrelationId,
      Header.ApiVersion,
      Header.RateLimitLimit,
      Header.RateLimitRemaining,
      Header.RateLimitReset,
      // ADM-025: the frontend shows that the session is impersonated.
      Header.ImpersonationId,
      Header.ImpersonationExpiresAt,
    ],
    maxAge: 600,
  });

  // Behind a load balancer the client address comes from the proxy, and rate
  // limiting keyed on the proxy's address would throttle everyone at once.
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Shrinks the blast radius of an oversized or malformed body.
  const webhook =
    `/${config.http.globalPrefix}/${API_VERSION}/payment-webhooks/sandbox`.toLowerCase();
  app.useBodyParser('raw', {
    limit: '16kb',
    inflate: false,
    type: (request) =>
      request.method === 'POST' &&
      request.url?.split('?')[0]?.replace(/\/$/, '').toLowerCase() === webhook,
  });
  app.useBodyParser('json', { limit: '1mb' });
  app.useBodyParser('urlencoded', { limit: '1mb', extended: true });

  app.use(
    (
      _request: unknown,
      response: { setHeader: (k: string, v: string) => void },
      next: () => void,
    ) => {
      response.setHeader(Header.ApiVersion, API_VERSION);
      next();
    },
  );

  app.enableShutdownHooks();

  return config;
}
