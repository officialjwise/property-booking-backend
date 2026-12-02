import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  API_BASE_PATH,
  type AuthTokensResponse,
  type LegalNoticesResponse,
} from '@officialjwise/property-booking-contracts';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { createApp } from '../../src/bootstrap/create-app';
import { MembershipResolverRegistry } from '../../src/modules/authorization/application/membership-resolver.registry';
import type { OrganizationMembership } from '../../src/modules/authorization/domain/subject';
import { EMAIL_SENDER } from '../../src/modules/identity/domain/ports';
import type { MemoryEmailSender } from '../../src/modules/identity/infrastructure/email-senders';
import { OutboxRelayService } from '../../src/modules/outbox/application/outbox-relay.service';
import { drainOutbox } from './outbox';
import { getTestDataSource, truncateAll } from '../database-harness';
import { PASSWORD } from './identity-flows';
import { latestLinkToken } from './identity-harness';

/**
 * The production application over HTTP, assembled by the same `createApp()`
 * that `main.ts` uses. Nothing is overridden: emails go to the in-memory
 * driver because the test configuration selects it.
 */
export interface HttpHarness {
  readonly app: NestExpressApplication;
  readonly mail: MemoryEmailSender;
  readonly http: () => TestAgent;
  deliverOutbox(): Promise<void>;
  /**
   * Gives users organization memberships, as the organizations module will
   * from phase 2, so cross-organization denial can be exercised now.
   */
  setMemberships(memberships: ReadonlyMap<string, readonly OrganizationMembership[]>): void;
  reset(): Promise<void>;
  close(): Promise<void>;
}

export async function bootHttp(): Promise<HttpHarness> {
  const { app } = await createApp();
  await app.init();

  const relay = app.get(OutboxRelayService);
  const mail = app.get<MemoryEmailSender>(EMAIL_SENDER);
  let memberships: ReadonlyMap<string, readonly OrganizationMembership[]> = new Map();
  app
    .get(MembershipResolverRegistry)
    .register((userId) => Promise.resolve(memberships.get(userId) ?? []));

  return {
    app,
    mail,
    http: () => request(app.getHttpServer()),
    deliverOutbox: () => drainOutbox(relay),
    setMemberships(next) {
      memberships = next;
    },
    async reset() {
      await truncateAll(await getTestDataSource());
      mail.clear();
      memberships = new Map();
    },
    close: () => app.close(),
  };
}

export const api = (path: string): string => `${API_BASE_PATH}${path}`;

export async function legalNotices(harness: HttpHarness): Promise<LegalNoticesResponse> {
  const response = await harness.http().get(api('/legal-notices')).expect(200);
  return response.body as LegalNoticesResponse;
}

/** Registers and completes verification over HTTP. */
export async function registerOverHttp(
  harness: HttpHarness,
  email: string,
  password = PASSWORD,
): Promise<void> {
  await harness.http().post(api('/auth/registrations')).send({ email }).expect(202);
  await harness.deliverOutbox();
  const notices = await legalNotices(harness);
  await harness
    .http()
    .post(api('/auth/email-verifications'))
    .send({
      token: latestLinkToken(harness.mail, email, 'email_verification'),
      password,
      displayName: 'Test Person',
      acceptedTermsVersion: notices.termsOfService.version,
      acceptedPrivacyVersion: notices.privacyNotice.version,
    })
    .expect(204);
}

export async function signInOverHttp(
  harness: HttpHarness,
  email: string,
  password = PASSWORD,
): Promise<AuthTokensResponse> {
  const response = await harness
    .http()
    .post(api('/auth/sessions'))
    .send({ email, password })
    .expect(201);
  return response.body as AuthTokensResponse;
}

export const bearer = (tokens: Pick<AuthTokensResponse, 'accessToken'>): string =>
  `Bearer ${tokens.accessToken}`;
