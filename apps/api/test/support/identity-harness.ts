import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import supertest from 'supertest';
import type TestAgent from 'supertest/lib/agent';
import { AppModule } from '../../src/app.module';
import { APP_OPTIONS, configureApp } from '../../src/bootstrap/create-app';
import { CLOCK, FixedClock } from '../../src/common/clock/clock';
import { APP_CONFIG, buildAppConfig, type AppConfig } from '../../src/config/app-config';
import { OutboxRelayService } from '../../src/modules/outbox/application/outbox-relay.service';
import { drainOutbox } from './outbox';
import { EMAIL_SENDER } from '../../src/modules/identity/domain/ports';
import type { MemoryEmailSender } from '../../src/modules/identity/infrastructure/email-senders';
import type { RequestOrigin } from '../../src/modules/identity/application/shared/request-origin';

/**
 * The real application module graph, with exactly one substitution: a fixed
 * clock, so a fifteen-minute expiry or lock is tested by advancing the clock
 * rather than by waiting.
 */
export interface ApplicationHarness {
  readonly moduleRef: TestingModule;
  readonly clock: FixedClock;
  readonly dataSource: DataSource;
  readonly config: AppConfig;
  readonly mail: MemoryEmailSender;
  /** Delivers committed outbox events, which is how emails go out. */
  deliverOutbox(): Promise<void>;
  close(): Promise<void>;
}

export const ORIGIN: RequestOrigin = { sourceAddress: '203.0.113.7', userAgent: 'vitest' };

/** What one suite changes about the application it boots, and nothing else does. */
export interface BootOptions {
  /**
   * ADR-0010: the dormant guest-payment path. Off everywhere, production
   * included, which refuses it; a suite that proves the dormant code turns
   * it on for itself alone, here, and never through the environment.
   */
  readonly guestPayments?: boolean;
  /**
   * `FEATURE_PAYMENTS`, which is on in tests. A suite that proves what
   * happens with fee collection switched off, as in production until
   * [GATE-PSP], turns it off here.
   */
  readonly payments?: boolean;
  /** Listings the eligibility sweep re-checks per page, so a suite can cover several pages cheaply. */
  readonly eligibilitySweepBatch?: number;
  /** Listings the expiry, fee lapse and fee billing jobs read per page. */
  readonly jobBatch?: number;
  /**
   * `SUBSCRIPTION_BASELINE_STAFF_SEATS`: the staff seats of an organization
   * with no subscription in force (ADS-020). Unset in tests, as in
   * production until an operator sets it: unlimited.
   */
  readonly baselineStaffSeats?: number | null;
  /**
   * `FEATURE_PARTNER_FEED`. On in tests, as in development; production
   * refuses it until [GATE-PARTNER]. A suite proving the switch turns it off.
   */
  readonly partnerFeed?: boolean;
  /** `FEATURE_CHANNEL_SYNC`. Off, as everywhere; a suite proving the status is unchanged turns it on. */
  readonly channelSync?: boolean;
  /**
   * `FEATURE_REFERRAL_TRACKING`. On in tests, as in development; production
   * refuses it until [GATE-DPIA]. A suite proving the switch turns it off.
   */
  readonly referralTracking?: boolean;
}

function configFor(options: BootOptions): AppConfig {
  const config = buildAppConfig();
  return {
    ...config,
    features: {
      ...config.features,
      guestPayments: options.guestPayments ?? false,
      payments: options.payments ?? config.features.payments,
      partnerFeed: options.partnerFeed ?? true,
      channelSync: options.channelSync ?? false,
      referralTracking: options.referralTracking ?? true,
    },
    catalogue: {
      ...config.catalogue,
      eligibilitySweepBatch:
        options.eligibilitySweepBatch ?? config.catalogue.eligibilitySweepBatch,
      jobBatch: options.jobBatch ?? config.catalogue.jobBatch,
    },
    fees: {
      ...config.fees,
      baselineStaffSeats:
        options.baselineStaffSeats === undefined
          ? config.fees.baselineStaffSeats
          : options.baselineStaffSeats,
    },
  };
}

export async function bootApplication(
  start = '2026-06-01T09:00:00.000Z',
  options: BootOptions = {},
): Promise<ApplicationHarness> {
  const clock = new FixedClock(start);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CLOCK)
    .useValue(clock)
    .overrideProvider(APP_CONFIG)
    .useValue(configFor(options))
    .compile();
  await moduleRef.init();

  const relay = moduleRef.get(OutboxRelayService);
  return {
    moduleRef,
    clock,
    dataSource: moduleRef.get<DataSource>(getDataSourceToken()),
    config: moduleRef.get<AppConfig>(APP_CONFIG),
    mail: moduleRef.get<MemoryEmailSender>(EMAIL_SENDER),
    deliverOutbox: () => drainOutbox(relay),
    close: () => moduleRef.close(),
  };
}

/** The token from the newest link of the given kind sent to an address. */
export function latestLinkToken(
  mail: MemoryEmailSender,
  address: string,
  template: string,
): string {
  const messages = mail.messagesTo(address).filter((message) => message.template === template);
  const latest = messages[messages.length - 1];
  const token = latest?.text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
  if (!token) {
    throw new Error(`No ${template} link was sent to ${address}`);
  }
  return token;
}

/**
 * The application with its clock held still, served over HTTP and assembled
 * exactly as production assembles it. For end-to-end tests that must move
 * time: a viewing that has started, a session that has expired.
 */
export interface HttpApplicationHarness extends ApplicationHarness {
  readonly app: NestExpressApplication;
  readonly http: () => TestAgent;
}

export async function bootHttpApplication(
  start = '2026-06-01T09:00:00.000Z',
  options: BootOptions = {},
): Promise<HttpApplicationHarness> {
  const clock = new FixedClock(start);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CLOCK)
    .useValue(clock)
    .overrideProvider(APP_CONFIG)
    .useValue(configFor(options))
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>(APP_OPTIONS);
  configureApp(app);
  await app.init();
  const relay = app.get(OutboxRelayService);
  return {
    moduleRef,
    app,
    clock,
    dataSource: app.get<DataSource>(getDataSourceToken()),
    config: app.get<AppConfig>(APP_CONFIG),
    mail: app.get<MemoryEmailSender>(EMAIL_SENDER),
    http: () => supertest(app.getHttpServer()),
    deliverOutbox: () => drainOutbox(relay),
    close: () => app.close(),
  };
}
