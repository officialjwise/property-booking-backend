import { Test, type TestingModule } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { AppModule } from '../../src/app.module';
import { CLOCK, FixedClock } from '../../src/common/clock/clock';
import { APP_CONFIG, type AppConfig } from '../../src/config/app-config';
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

export async function bootApplication(
  start = '2026-06-01T09:00:00.000Z',
): Promise<ApplicationHarness> {
  const clock = new FixedClock(start);
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CLOCK)
    .useValue(clock)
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
