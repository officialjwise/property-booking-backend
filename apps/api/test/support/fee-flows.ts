import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import {
  FeeTaxTreatment,
  ListingIntent,
  PlatformRole,
  asCurrencyCode,
  asIsoDateTime,
  type CreateListingRequest,
} from '@officialjwise/property-booking-contracts';
import {
  IssueListingFeeInvoiceUseCase,
  type IssuedInvoice,
} from '../../src/modules/fees/application/fee-invoice.use-cases';
import {
  ApplyListingFeeDisputeUseCase,
  type DisputeReceipt,
} from '../../src/modules/fees/application/fee-disputes.use-cases';
import {
  ApplyListingFeePaymentUseCase,
  PayListingFeeInSandboxUseCase,
  type FeePaymentReceipt,
} from '../../src/modules/fees/application/fee-payment.use-cases';
import {
  ScheduleListingFeeUseCase,
  type ScheduledFeeRecord,
} from '../../src/modules/fees/application/fee-schedule.use-cases';
import type { ListingFeeInvoiceEntity } from '../../src/modules/fees/infrastructure/fee.entities';
import { CreateListingUseCase } from '../../src/modules/listings/application/listing.use-cases';
import type { VerifiedPaymentEvent } from '../../src/modules/payments/domain/payment-gateway';
import { DESCRIPTION, MONTHLY_RENT, type CatalogueWorld } from './catalogue-flows';
import type { ApplicationHarness } from './identity-harness';
import { signIn, subjectOf } from './identity-flows';
import { staffPerson, type Person } from './organization-flows';

let administrators = 0;

/**
 * A platform administrator, signed in now with a second factor, so a fee
 * may be set within the next five minutes of the harness clock. Each call
 * is a new person: a later step in a test that has moved the clock asks for
 * another.
 */
export function feeAdministrator(harness: ApplicationHarness): Promise<Person> {
  administrators += 1;
  return staffPerson(harness, `fees-admin-${administrators}@platform.test`, [
    PlatformRole.Administrator,
  ]);
}

/**
 * The same person, signed in afresh at the harness clock's present: for a
 * step after the clock has moved past an access token's life. People with
 * a password only; staff sign in with a second factor.
 */
export async function signedInAgain(harness: ApplicationHarness, who: Person): Promise<Person> {
  const { accessToken } = await signIn(harness, who.email);
  return { ...who, accessToken, subject: () => subjectOf(harness, accessToken) };
}

export async function scheduleFee(
  harness: ApplicationHarness,
  administrator: Person,
  amountMinor: number,
  options: {
    intent?: ListingIntent;
    currency?: string;
    effectiveFrom?: Date;
    reason?: string;
  } = {},
): Promise<ScheduledFeeRecord> {
  return harness.moduleRef.get(ScheduleListingFeeUseCase).execute(await administrator.subject(), {
    intent: options.intent ?? ListingIntent.LongTermRent,
    fee: { amountMinor, currency: asCurrencyCode(options.currency ?? 'GHS') },
    taxTreatment: FeeTaxTreatment.None,
    ...(options.effectiveFrom ? { effectiveFrom: asIsoDateTime(options.effectiveFrom) } : {}),
    reason: options.reason ?? 'Fee review',
  });
}

/** A draft long-term rent of the world's dwelling by its owner, priced in GHS: enough to invoice. */
export async function draftListing(
  harness: ApplicationHarness,
  world: CatalogueWorld,
  overrides: Partial<CreateListingRequest> = {},
): Promise<string> {
  const { listing } = await harness.moduleRef
    .get(CreateListingUseCase)
    .execute(await world.owner.subject(), world.ownerOrganization, {
      propertyId: world.dwellingId as CreateListingRequest['propertyId'],
      intent: ListingIntent.LongTermRent,
      title: 'Three-bedroom house in Airport Residential',
      description: DESCRIPTION,
      price: MONTHLY_RENT,
      ...overrides,
    });
  return listing.id;
}

export async function issueInvoice(
  harness: ApplicationHarness,
  who: Person,
  listingId: string,
  key = `issue-${randomUUID()}`,
): Promise<IssuedInvoice> {
  return harness.moduleRef
    .get(IssueListingFeeInvoiceUseCase)
    .execute(await who.subject(), listingId, key);
}

/** The sandbox checkout's outcome, delivered as a signed event through the inbox. */
export async function payInSandbox(
  harness: ApplicationHarness,
  who: Person,
  invoiceId: string,
  outcome: 'processing' | 'succeeded' | 'failed' = 'succeeded',
): Promise<ListingFeeInvoiceEntity> {
  return harness.moduleRef
    .get(PayListingFeeInSandboxUseCase)
    .execute(await who.subject(), invoiceId, outcome);
}

/**
 * A verified provider event for an invoice, as the inbox would hand it on:
 * for applying straight to the use-case, many times and at once.
 */
export function feeEvent(
  harness: ApplicationHarness,
  invoice: ListingFeeInvoiceEntity,
  overrides: Partial<VerifiedPaymentEvent> = {},
): VerifiedPaymentEvent {
  return {
    provider: invoice.provider,
    id: `sbx_evt_${randomUUID()}`,
    type: 'payment.succeeded',
    providerReference: invoice.providerReference,
    amountMinor: Number(invoice.totalAmountMinor),
    currency: invoice.currency,
    occurredAt: harness.clock.now(),
    ...overrides,
  };
}

export function applyFeeEvent(
  harness: ApplicationHarness,
  event: VerifiedPaymentEvent,
): Promise<FeePaymentReceipt> {
  return harness.moduleRef.get(ApplyListingFeePaymentUseCase).apply(event);
}

/**
 * A verified provider dispute of an invoice's payment: opened, won, or lost,
 * which is the chargeback. For the invoice's total unless overridden.
 */
export function disputeEvent(
  harness: ApplicationHarness,
  invoice: ListingFeeInvoiceEntity,
  outcome: 'opened' | 'won' | 'lost',
  overrides: Partial<VerifiedPaymentEvent> = {},
): VerifiedPaymentEvent {
  return feeEvent(harness, invoice, { type: `dispute.${outcome}`, ...overrides });
}

export function applyDispute(
  harness: ApplicationHarness,
  event: VerifiedPaymentEvent,
): Promise<DisputeReceipt> {
  return harness.moduleRef.get(ApplyListingFeeDisputeUseCase).apply(event);
}

/** An invoice's row exactly as stored: every column, for comparing before and after. */
export async function storedInvoice(
  harness: ApplicationHarness,
  invoiceId: string,
): Promise<Record<string, unknown>> {
  const [row] = await harness.dataSource.query<Array<{ row: Record<string, unknown> }>>(
    `SELECT to_jsonb(i) AS row FROM listing_fee_invoices i WHERE id = $1`,
    [invoiceId],
  );
  return row!.row;
}

export async function periodsOf(
  harness: ApplicationHarness,
  listingId: string,
): Promise<Array<{ invoice_id: string; period: string }>> {
  return harness.dataSource.query(
    `SELECT invoice_id, period::text AS period FROM listing_fee_periods
      WHERE listing_id = $1 ORDER BY lower(period)`,
    [listingId],
  );
}

/** `listing_fee_paid` postings for an invoice, with what each credited to revenue. */
export async function feePostingsOf(
  harness: ApplicationHarness,
  invoiceId: string,
): Promise<Array<{ id: string; revenue: string; clearing: string }>> {
  return harness.dataSource.query(
    `SELECT p.id,
            (SELECT -sum(l.amount_minor) FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
              WHERE l.posting_id = p.id AND a.type = 'platform_revenue')::text AS revenue,
            (SELECT sum(l.amount_minor) FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
              WHERE l.posting_id = p.id AND a.type = 'provider_clearing')::text AS clearing
       FROM ledger_postings p
      WHERE p.kind = 'listing_fee_paid' AND p.source_type = 'listing_fee_invoice' AND p.source_id = $1`,
    [invoiceId],
  );
}

export async function backendOf(client: Client): Promise<number> {
  const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return rows[0]!.pid;
}

/**
 * Waits until the backend `pid` is blocked on a lock. Its own connection is
 * busy with the blocked statement, so the harness's pool asks.
 */
export async function waitUntilWaiting(harness: ApplicationHarness, pid: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const [row] = await harness.dataSource.query<Array<{ waiting: boolean }>>(
      `SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = $1`,
      [pid],
    );
    if (row?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`backend ${pid} never waited on the first writer`);
}
