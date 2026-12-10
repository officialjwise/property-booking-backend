import { Injectable } from '@nestjs/common';
import {
  CommissionBasis,
  FinanceAlertKind,
  LedgerAccountType,
  LedgerPostingKind,
  type LedgerDetailValue,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import {
  FinanceAlerts,
  Ledger,
  credit,
  debit,
  platformAccount,
  supplierAccount,
  type PostingResult,
} from '@/modules/ledger/public';
import { ListingDirectory } from '@/modules/listings/public';
import { MandateCommissionQueries } from '@/modules/mandates/public';
import { OrganizationQueries } from '@/modules/organizations/public';
import type { VerifiedPaymentEvent } from '@/modules/payments/public';
import { splitCommission, taxIn, type AgencyCommission } from '../domain/commission';
import type { BookingEntity } from '../infrastructure/booking.entities';

/** The ledger source a provider event posts under: one capture and one commission at most. */
export function paymentEventSource(event: VerifiedPaymentEvent): { type: string; id: string } {
  return { type: 'payment_event', id: `${event.provider}:${event.id}` };
}

export type CommissionOutcome =
  | { readonly posted: PostingResult; readonly unresolved?: undefined }
  | { readonly posted?: undefined; readonly unresolved: string };

/**
 * What a verified payment does to the ledger (INV-B, PAY-028, PAY-038).
 * Called inside the transaction that applies the provider event, so the
 * postings and the booking change commit together or not at all.
 */
@Injectable()
export class StayPostings {
  constructor(
    private readonly ledger: Ledger,
    private readonly alerts: FinanceAlerts,
    private readonly organizations: OrganizationQueries,
    private readonly listings: ListingDirectory,
    private readonly mandates: MandateCommissionQueries,
  ) {}

  /**
   * The provider holds the guest's money: whatever becomes of the booking,
   * the platform owes it to the guest until it is earned or refunded. Posted
   * for every verified capture, matched or not.
   */
  capture(
    manager: EntityManager,
    event: VerifiedPaymentEvent,
    bookingId: string | null,
  ): Promise<PostingResult> {
    return this.ledger.post(manager, {
      kind: LedgerPostingKind.PaymentCaptured,
      currency: event.currency,
      idempotencyKey: `payment_captured:${event.provider}:${event.id}`,
      source: paymentEventSource(event),
      bookingId,
      externalReference: event.providerReference,
      reason: 'The payment provider verified a capture.',
      effectiveAt: event.occurredAt,
      details: { provider: event.provider, providerEventId: event.id },
      lines: [
        debit(platformAccount(LedgerAccountType.ProviderClearing), event.amountMinor),
        credit(platformAccount(LedgerAccountType.GuestPrepaymentLiability), event.amountMinor),
      ],
    });
  }

  /**
   * PAY-038: on confirmation the prepayment is earned out: tax to the tax
   * account, the platform's commission under the seller's terms, the
   * agency's under its mandate, and the rest to the host. Every rate is
   * the one in force at the capture's instant, however the terms change
   * after. Terms that cannot be applied raise an alert and post nothing,
   * so the money stays owed to the guest rather than guessed at.
   */
  async accrueCommission(
    manager: EntityManager,
    booking: BookingEntity,
    event: VerifiedPaymentEvent,
  ): Promise<CommissionOutcome> {
    const at = event.occurredAt;
    const sellerId = booking.organizationId;
    const hostId = booking.hostOrganizationId;
    const terms = await this.organizations.termsInForceAt(manager, sellerId, at);
    const platformRate = terms?.commissionRateBasisPoints ?? 0;
    let agency: AgencyCommission | null = null;
    const details: Record<string, LedgerDetailValue> = {
      termsId: terms?.id ?? null,
      termsVersion: terms?.version ?? null,
      platformRateBasisPoints: platformRate,
      mandateId: null,
      mandateVersion: null,
    };
    let problem: string | null = null;
    if (sellerId !== hostId) {
      const mandateId = await this.listings.mandateAt(manager, booking.listingId, at);
      const mandate = mandateId
        ? await this.mandates.inForceAt(manager, mandateId, sellerId, at)
        : null;
      if (
        !mandate ||
        mandate.receivingOrganizationId !== sellerId ||
        mandate.grantingOrganizationId !== hostId
      ) {
        problem = 'no mandate from the host to the seller was in force at the capture';
      } else {
        details.mandateId = mandate.mandateId;
        details.mandateVersion = mandate.version;
        details.mandateBasis = mandate.basis;
        agency =
          mandate.basis === CommissionBasis.Percentage
            ? { basis: mandate.basis, rateBasisPoints: mandate.rateBasisPoints ?? -1 }
            : {
                basis: CommissionBasis.FixedAmount,
                amountMinor: mandate.amountMinor ?? -1,
                currency: mandate.currency ?? '',
              };
        if (agency.basis === CommissionBasis.Percentage) {
          details.agencyRateBasisPoints = agency.rateBasisPoints;
        }
      }
    }
    const result = problem
      ? { problem }
      : splitCommission({
          totalMinor: event.amountMinor,
          currency: event.currency,
          taxMinor: taxIn(booking.priceSnapshot),
          platformRateBasisPoints: platformRate,
          agency,
        });
    if (!result.split) {
      const reason = result.problem ?? 'the commission could not be worked out';
      await this.alerts.raise(manager, {
        kind: FinanceAlertKind.CommissionUnresolved,
        subjectType: 'booking',
        subjectId: booking.id,
        dedupeKey: `commission_unresolved:${event.provider}:${event.id}`,
        summary: `Booking ${booking.reference} is paid but its commission is unresolved: ${reason}.`,
        details: { ...details, bookingId: booking.id },
      });
      return { unresolved: reason };
    }
    const split = result.split;
    const posted = await this.ledger.post(manager, {
      kind: LedgerPostingKind.CommissionAccrued,
      currency: event.currency,
      idempotencyKey: `commission_accrued:${event.provider}:${event.id}`,
      source: paymentEventSource(event),
      bookingId: booking.id,
      externalReference: event.providerReference,
      reason: 'The booking was confirmed: its prepayment is earned out under the terms in force.',
      effectiveAt: at,
      details: {
        ...details,
        baseMinor: split.baseMinor,
        taxMinor: split.taxMinor,
        sellerOrganizationId: sellerId,
        hostOrganizationId: hostId,
      },
      lines: [
        debit(platformAccount(LedgerAccountType.GuestPrepaymentLiability), event.amountMinor),
        credit(platformAccount(LedgerAccountType.TaxCollected), split.taxMinor),
        credit(platformAccount(LedgerAccountType.PlatformRevenue), split.platformMinor),
        credit(supplierAccount(sellerId), split.agencyMinor),
        credit(supplierAccount(hostId), split.hostMinor),
      ],
    });
    return { posted };
  }
}
