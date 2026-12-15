import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { sandboxSignature, verifiesSandboxSignature } from './sandbox-signature';
import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import type {
  BeneficiaryRegistration,
  DisputeEvidenceSubmission,
  PaymentGateway,
  RefundRequest,
  RefundSubmission,
  SettlementLine,
  SignedDelivery,
  VerifiedPaymentEvent,
} from '../domain/payment-gateway';

export const SANDBOX_PROVIDER = 'sandbox';
export const SANDBOX_SIGNATURE_HEADER = 'x-sandbox-signature';
const identifier = /^[A-Za-z0-9_-]{1,200}$/;
const eventTypes = [
  'payment.processing',
  'payment.failed',
  'payment.succeeded',
  'refund.succeeded',
  'refund.failed',
  'dispute.opened',
  'dispute.won',
  'dispute.lost',
] as const;

/** Validate the exact wire schema before retaining any bytes. */
export function decodeSandboxEvent(raw: Buffer): VerifiedPaymentEvent | null {
  if (!isUtf8(raw) || raw.length > 16384) return null;
  const text = raw.toString('utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const e = parsed as Record<string, unknown>;
  const amount = e.amount as Record<string, unknown> | null;
  const type = eventTypes.find((t) => t === e.type);
  // Five required members and two amount members. JSON.parse collapses
  // duplicate keys; counting separators outside strings also excludes shadowed data.
  const structure = text.replace(/"(?:\\.|[^"\\])*"/gs, '');
  const members = structure.split(':').length - 1;
  const numberToken = structure.replace(/[\s{}:,]/g, '');
  if (!/^(0|[1-9]\d*)$/.test(numberToken)) return null;
  if (
    members !== 7 ||
    !type ||
    typeof e.id !== 'string' ||
    !identifier.test(e.id) ||
    typeof e.providerReference !== 'string' ||
    !identifier.test(e.providerReference) ||
    !amount ||
    typeof amount !== 'object' ||
    typeof amount.amountMinor !== 'number' ||
    !Number.isSafeInteger(amount.amountMinor) ||
    amount.amountMinor < 0 ||
    typeof amount.currency !== 'string' ||
    !/^[A-Z]{3}$/.test(amount.currency) ||
    typeof e.occurredAt !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(e.occurredAt)
  )
    return null;
  const occurredAt = new Date(e.occurredAt);
  if (Number.isNaN(occurredAt.getTime())) return null;
  return {
    provider: SANDBOX_PROVIDER,
    id: e.id,
    providerReference: e.providerReference,
    type,
    amountMinor: amount.amountMinor,
    currency: amount.currency,
    occurredAt,
  };
}

@Injectable()
export class SandboxPaymentGateway implements PaymentGateway {
  readonly provider = SANDBOX_PROVIDER;
  /** Submissions the fake declines before it accepts again: set only by tests. */
  private refundDeclines = 0;
  /**
   * Test hooks of the deterministic fake's settlement report: lines it
   * leaves out, misreports or adds, so reconciliation has something to find.
   */
  private readonly settlementOmitted = new Set<string>();
  private readonly settlementAmounts = new Map<string, number>();
  private readonly settlementExtra: Array<SettlementLine & { readonly settlementDate: string }> =
    [];
  /** Evidence digests the fake was handed, by disputed payment reference. */
  private readonly evidence = new Map<string, string>();
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  createIntent(input: { bookingId: string }): { providerReference: string } {
    return {
      providerReference: `sbx_${createHash('sha256').update(input.bookingId).digest('hex').slice(0, 24)}`,
    };
  }

  createListingFeeIntent(input: { invoiceId: string }): { providerReference: string } {
    return {
      providerReference: `sbx_fee_${createHash('sha256').update(input.invoiceId).digest('hex').slice(0, 24)}`,
    };
  }

  createSubscriptionIntent(input: { invoiceId: string }): { providerReference: string } {
    return {
      providerReference: `sbx_sub_${createHash('sha256').update(input.invoiceId).digest('hex').slice(0, 24)}`,
    };
  }

  sign(raw: Buffer): string {
    return sandboxSignature(raw, this.clock.nowMs(), this.config.payments.webhookSecret);
  }
  verify(raw: Buffer, signature: string | undefined): boolean {
    return verifiesSandboxSignature(
      raw,
      signature,
      this.clock.nowMs(),
      this.config.payments.webhookSecret,
    );
  }
  decode(raw: Buffer): VerifiedPaymentEvent | null {
    return decodeSandboxEvent(raw);
  }

  /** The fake provider keeps its own report even when delivery is interrupted. */
  async report(
    reference: string,
    amountMinor: number,
    currency: string,
    outcome: 'processing' | 'succeeded' | 'failed',
  ): Promise<SignedDelivery> {
    const id = `sbx_evt_${reference}_${outcome}`;
    const body = Buffer.from(
      JSON.stringify({
        id,
        type: `payment.${outcome}`,
        providerReference: reference,
        amount: { amountMinor, currency },
        occurredAt: this.clock.now().toISOString(),
      }),
    );
    await this.db.query(
      'INSERT INTO sandbox_payment_reports(event_id,raw_body) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [id, body],
    );
    const [row] = await this.db.query<{ raw_body: Buffer }[]>(
      'SELECT raw_body FROM sandbox_payment_reports WHERE event_id=$1',
      [id],
    );
    return { raw: row!.raw_body, signature: this.sign(row!.raw_body) };
  }
  /**
   * What the payer's bank did about a payment, as the fake provider reports
   * it: a dispute opened, won by the platform, or lost, which is the
   * chargeback. Kept like any other report, so the poll redelivers it.
   */
  async reportDispute(
    reference: string,
    amountMinor: number,
    currency: string,
    outcome: 'opened' | 'won' | 'lost',
  ): Promise<SignedDelivery> {
    const id = `sbx_evt_${reference}_dispute_${outcome}`;
    const body = Buffer.from(
      JSON.stringify({
        id,
        type: `dispute.${outcome}`,
        providerReference: reference,
        amount: { amountMinor, currency },
        occurredAt: this.clock.now().toISOString(),
      }),
    );
    await this.db.query(
      'INSERT INTO sandbox_payment_reports(event_id,raw_body) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [id, body],
    );
    const [row] = await this.db.query<{ raw_body: Buffer }[]>(
      'SELECT raw_body FROM sandbox_payment_reports WHERE event_id=$1',
      [id],
    );
    return { raw: row!.raw_body, signature: this.sign(row!.raw_body) };
  }

  /**
   * The fake's settlement report: every capture and every lost dispute it
   * reported, on the UTC date it occurred, adjusted by the test hooks below.
   * Derived from its stored reports alone, so the same date gives the same
   * lines however often it is asked.
   */
  async settlementReport(settlementDate: string): Promise<SettlementLine[]> {
    const rows = await this.db.query<{ raw_body: Buffer }[]>(
      'SELECT raw_body FROM sandbox_payment_reports ORDER BY event_id',
    );
    const lines: SettlementLine[] = [];
    for (const { raw_body } of rows) {
      const event = decodeSandboxEvent(raw_body);
      if (!event || event.occurredAt.toISOString().slice(0, 10) !== settlementDate) continue;
      const kind =
        event.type === 'payment.succeeded'
          ? 'payment'
          : event.type === 'dispute.lost'
            ? 'chargeback'
            : null;
      if (kind === null || this.settlementOmitted.has(event.id)) continue;
      lines.push({
        transactionId: event.id,
        kind,
        providerReference: event.providerReference,
        amountMinor: this.settlementAmounts.get(event.id) ?? event.amountMinor,
        currency: event.currency,
      });
    }
    for (const { settlementDate: date, ...line } of this.settlementExtra) {
      if (date === settlementDate) lines.push(line);
    }
    return lines;
  }

  /** The fake accepts evidence once per disputed payment, and keeps only its digest. */
  submitDisputeEvidence(submission: DisputeEvidenceSubmission): Promise<{ accepted: boolean }> {
    const earlier = this.evidence.get(submission.paymentReference);
    if (earlier !== undefined && earlier !== submission.digest) {
      return Promise.resolve({ accepted: false });
    }
    this.evidence.set(submission.paymentReference, submission.digest);
    return Promise.resolve({ accepted: true });
  }

  /** Test hook: the settlement report leaves out the movement this event reported. */
  omitFromSettlement(eventId: string): void {
    this.settlementOmitted.add(eventId);
  }

  /** Test hook: the settlement report gives a different amount for this event's movement. */
  misreportInSettlement(eventId: string, amountMinor: number): void {
    this.settlementAmounts.set(eventId, amountMinor);
  }

  /** Test hook: the settlement report carries a movement the platform never heard of. */
  addToSettlement(line: SettlementLine & { readonly settlementDate: string }): void {
    this.settlementExtra.push(line);
  }

  /** Test hook: the settlement report is the provider's own again. */
  resetSettlement(): void {
    this.settlementOmitted.clear();
    this.settlementAmounts.clear();
    this.settlementExtra.length = 0;
    this.evidence.clear();
  }

  /**
   * The fake provider takes a refund at most once per refund id, however
   * often it is asked, and reports its settlement as a signed event that the
   * poll delivers (PAY-033, INV-B7). No money moves anywhere.
   */
  async requestRefund(request: RefundRequest): Promise<RefundSubmission> {
    if (this.refundDeclines > 0) {
      this.refundDeclines -= 1;
      return { accepted: false, code: 'sandbox_temporarily_unavailable', retryable: true };
    }
    const reference = `sbx_rf_${createHash('sha256').update(request.refundId).digest('hex').slice(0, 24)}`;
    const id = `sbx_evt_${reference}_succeeded`;
    const body = Buffer.from(
      JSON.stringify({
        id,
        type: 'refund.succeeded',
        providerReference: reference,
        amount: { amountMinor: request.amountMinor, currency: request.currency },
        occurredAt: this.clock.now().toISOString(),
      }),
    );
    await this.db.query(
      'INSERT INTO sandbox_payment_reports(event_id,raw_body) VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [id, body],
    );
    return { accepted: true, providerReference: reference };
  }

  /**
   * Deterministic: the reference is derived from the beneficiary id alone, so
   * a retry gets the same one. The account number is neither kept nor logged.
   */
  registerBeneficiary(
    registration: BeneficiaryRegistration,
  ): Promise<{ providerReference: string }> {
    const digest = createHash('sha256').update(registration.beneficiaryId).digest('hex');
    return Promise.resolve({ providerReference: `sbx_bf_${digest.slice(0, 24)}` });
  }

  /** Test hook of the deterministic fake: the next `count` refund submissions are declined. */
  declineNextRefunds(count: number): void {
    this.refundDeclines = count;
  }

  async missedDeliveries(limit: number): Promise<SignedDelivery[]> {
    const rows = await this.db.query<{ raw_body: Buffer }[]>(
      `SELECT r.raw_body FROM sandbox_payment_reports r
      WHERE NOT EXISTS (SELECT 1 FROM payment_inbox i WHERE i.provider=$1 AND i.event_id=r.event_id)
      ORDER BY r.event_id LIMIT $2`,
      [this.provider, limit],
    );
    return rows.map(({ raw_body }) => ({ raw: raw_body, signature: this.sign(raw_body) }));
  }
}
