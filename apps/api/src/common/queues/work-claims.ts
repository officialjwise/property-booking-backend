import { IsNull, LessThanOrEqual, type FindOptionsWhere, type ObjectLiteral } from 'typeorm';

/**
 * Claim semantics for staff work queues: verification cases and moderation
 * flags. ADM-007 to ADM-010.
 *
 * - A claim is exclusive while it lasts: nobody else is offered the item.
 * - It lapses after `CLAIM_MINUTES` without a decision, and the item returns
 *   to the queue, so work abandoned at the end of a shift is not lost.
 * - Taking one is a single conditional update, so of two staff claiming the
 *   same item at once exactly one succeeds.
 * - Only the claimant decides, and a decision ends the claim.
 */
export const CLAIM_MINUTES = 30;

export interface ClaimState {
  readonly claimedBy: string | null;
  readonly claimedUntil: Date | null;
}

/** Someone holds the item right now. */
export function isClaimLive(claim: ClaimState, now: Date): boolean {
  return (
    claim.claimedBy !== null &&
    claim.claimedUntil !== null &&
    claim.claimedUntil.getTime() > now.getTime()
  );
}

/** `staffId` holds the item right now. */
export function holdsClaim(claim: ClaimState, staffId: string, now: Date): boolean {
  return isClaimLive(claim, now) && claim.claimedBy === staffId;
}

/** When a claim taken at `now` lapses. */
export function claimLapsesAt(now: Date): Date {
  return new Date(now.getTime() + CLAIM_MINUTES * 60_000);
}

/**
 * The OR of conditions under which `staffId` may take the item, for a
 * conditional update: nobody holds it, the claim has lapsed, or it is
 * already theirs. Each branch is kept inside the tenant scope by the
 * repository that runs it.
 */
export function claimableBy<T extends ObjectLiteral>(
  key: FindOptionsWhere<T>,
  staffId: string,
  now: Date,
): FindOptionsWhere<T>[] {
  return [
    { ...key, claimedBy: IsNull() },
    { ...key, claimedUntil: LessThanOrEqual(now) },
    { ...key, claimedBy: staffId },
  ] as FindOptionsWhere<T>[];
}
