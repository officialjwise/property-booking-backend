import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { Header } from '@officialjwise/property-booking-contracts';
import { APP_VERSION } from '@/config/app-version';

/**
 * The OpenAPI document is the contract the frontend is built against, so it is
 * generated from the implementation rather than maintained by hand. A route
 * that exists without documentation is a route the frontend cannot use, and CI
 * fails when the committed document and the implemented routes disagree.
 */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const builder = new DocumentBuilder()
    .setTitle('Property Booking API')
    .setDescription(
      [
        'Backend for property discovery, short-stay booking, viewings with consented',
        'live tracking, and governed partner distribution.',
        '',
        '**Conventions**',
        '',
        '- Every response carries `X-Correlation-Id`. Quote it when reporting a problem.',
        '- Every failure uses one envelope with a stable `error.code`. Switch on the code,',
        '  never on the message.',
        '- Mutations with money or inventory effects require an `Idempotency-Key`.',
        '- Collections are cursor paginated. Pass back `pageInfo.nextCursor` verbatim.',
        '- Money is an integer in minor units plus an ISO 4217 currency.',
        '- Stay dates are local calendar dates at the property, not instants.',
      ].join('\n'),
    )
    .setVersion(APP_VERSION)
    // Paths in this document already carry the `/api/v1` prefix, so the
    // server is the bare origin. Declaring the prefix here as well would
    // make every generated client request `/api/v1/api/v1/...`.
    .addServer('/', 'The deployment origin')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Access token' },
      'bearer',
    )
    .addCookieAuth(
      'pmtp_refresh',
      {
        type: 'apiKey',
        in: 'cookie',
        name: 'pmtp_refresh',
        description:
          'The refresh token, HttpOnly. Set by sign-in and rotation; the browser sends it to POST /auth/tokens.',
      },
      'refreshCookie',
    )
    .addApiKey({ type: 'apiKey', name: Header.IdempotencyKey, in: 'header' }, 'idempotencyKey')
    .addApiKey({ type: 'apiKey', name: Header.PartnerKey, in: 'header' }, 'partnerKey')
    .addTag('Health', 'Liveness, readiness and build information')
    .addTag('Authentication', 'Registration, sign-in, token rotation and multi-factor')
    .addTag('Accounts', 'The signed-in person: profile, sessions, factors and consents')
    .addTag('Organizations', 'Agencies, memberships and mandates')
    .addTag('Catalogue', 'Properties, units, listings and media')
    .addTag('Search', 'Discovery and map')
    .addTag('Leads', 'Enquiries, offers and viewings')
    .addTag('Booking', 'Quotes, holds, bookings and cancellation')
    .addTag('Payments', 'Payment intents, webhooks and refunds')
    .addTag('Partners', 'Scoped feeds and referral attribution')
    .addTag('Administration', 'Moderation, verification and audit');

  return SwaggerModule.createDocument(app, builder.build(), {
    operationIdFactory: (controllerKey, methodKey) =>
      `${controllerKey.replace(/Controller$/, '')}_${methodKey}`,
  });
}

export function mountSwagger(app: INestApplication, document: OpenAPIObject): void {
  SwaggerModule.setup('docs', app, document, {
    jsonDocumentUrl: 'docs/openapi.json',
    yamlDocumentUrl: 'docs/openapi.yaml',
    swaggerOptions: {
      persistAuthorization: true,
      displayRequestDuration: true,
      tryItOutEnabled: true,
    },
  });
}
