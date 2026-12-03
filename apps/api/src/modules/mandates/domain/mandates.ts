import {
  CommissionBasis,
  MandateStatus,
  type CommissionTerms,
  type ListingIntent,
} from '@officialjwise/property-booking-contracts';

/**
 * Mandate rules as pure functions of dates, status and intent, so they are
 * provable without a database. The database enforces the same exclusivity
 * rule as a constraint (`mandate_coverages_exclusive_excl`); this is what a
 * use-case reads to explain a refusal.
 */

export interface MandateState {
  readonly status: MandateStatus;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly intents: readonly ListingIntent[];
}

/**
 * ORG-016 to ORG-019: whether a mandate gives authority for `intent` at
 * `at`. Only an accepted mandate, never a draft offer, a revoked one or an
 * expired one; only inside its period, read at the instant asked, so a
 * mandate past its end stops counting before any sweep notices.
 */
export function confersAuthority(mandate: MandateState, intent: ListingIntent, at: Date): boolean {
  return (
    mandate.status === MandateStatus.Active &&
    mandate.intents.includes(intent) &&
    mandate.startsAt.getTime() <= at.getTime() &&
    at.getTime() < mandate.endsAt.getTime()
  );
}

/** One property and intent a mandate covers, for a period. */
export interface Coverage {
  readonly mandateId: string;
  readonly propertyId: string;
  readonly intent: ListingIntent;
  readonly isExclusive: boolean;
  readonly startsAt: Date;
  readonly endsAt: Date;
  /** Offered or accepted. */
  readonly isLive: boolean;
}

/**
 * ORG-020: two coverages conflict when both are live, for one property and
 * intent, overlapping in time, and either is exclusive. Two non-exclusive
 * mandates may coexist; nothing may sit beside an exclusive one.
 */
export function coveragesConflict(a: Coverage, b: Coverage): boolean {
  return (
    a.mandateId !== b.mandateId &&
    a.isLive &&
    b.isLive &&
    a.propertyId === b.propertyId &&
    a.intent === b.intent &&
    (a.isExclusive || b.isExclusive) &&
    a.startsAt.getTime() < b.endsAt.getTime() &&
    b.startsAt.getTime() < a.endsAt.getTime()
  );
}

/** Every existing coverage the proposed ones would conflict with. */
export function conflictsOf(
  proposed: readonly Coverage[],
  existing: readonly Coverage[],
): Coverage[] {
  return existing.filter((other) => proposed.some((mine) => coveragesConflict(mine, other)));
}

export interface VersionedTerms {
  readonly version: number;
  readonly effectiveFrom: Date;
}

/**
 * ORG-021, ORG-023: the version in force at `at`, the latest to take effect
 * at or before it. Revocation removes no version, so the terms a past
 * transaction was made under can always be read back.
 */
export function inForceAt<T extends VersionedTerms>(versions: readonly T[], at: Date): T | null {
  return (
    [...versions]
      .filter((version) => version.effectiveFrom.getTime() <= at.getTime())
      .sort(
        (a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime() || b.version - a.version,
      )[0] ?? null
  );
}

/** Reasons commission terms are malformed, empty when they are not. */
export function commissionProblems(commission: CommissionTerms): string[] {
  if (commission.basis === CommissionBasis.Percentage) {
    const rate = commission.rateBasisPoints;
    return [
      ...(rate === undefined || !Number.isInteger(rate) || rate < 1 || rate > 10_000
        ? ['rateBasisPoints must be a whole number from 1 to 10000']
        : []),
      ...(commission.amount !== undefined ? ['amount is for a fixed_amount commission only'] : []),
    ];
  }
  const amount = commission.amount;
  return [
    ...(amount === undefined || !Number.isSafeInteger(amount.amountMinor) || amount.amountMinor <= 0
      ? ['amount must be a positive whole number of minor units']
      : []),
    ...(amount !== undefined && !/^[A-Z]{3}$/.test(amount.currency)
      ? ['amount.currency must be an ISO 4217 code']
      : []),
    ...(commission.rateBasisPoints !== undefined
      ? ['rateBasisPoints is for a percentage commission only']
      : []),
  ];
}
