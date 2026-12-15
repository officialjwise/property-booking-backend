import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  ListingIntent,
  PartnerAccessRefusal,
  PartnerCredentialStatus,
  PartnerFeedField,
  PartnerState,
} from '@officialjwise/property-booking-contracts';

/**
 * A partner key: `ppk_<key id>_<secret>`, both lower-case hex. The key id is
 * public, the name the access log knows the credential by. The secret is 32
 * random bytes, shown once and stored only as its SHA-256 (PRT-003). Nothing
 * about the key resembles an access token, so it can never be taken for
 * one, and it is accepted only as `X-Partner-Key`.
 */
const KEY = /^ppk_([0-9a-f]{16})_([0-9a-f]{64})$/;

export interface MintedKey {
  readonly keyId: string;
  readonly secretHash: string;
  /** The whole key, for the one response that shows it. */
  readonly key: string;
}

export function mintPartnerKey(): MintedKey {
  const keyId = randomBytes(8).toString('hex');
  const secret = randomBytes(32).toString('hex');
  return { keyId, secretHash: hashSecret(secret), key: `ppk_${keyId}_${secret}` };
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** The key's parts, or null for anything that is not one. */
export function parsePartnerKey(
  value: string | undefined,
): { readonly keyId: string; readonly secret: string } | null {
  const match = KEY.exec(value ?? '');
  return match ? { keyId: match[1]!, secret: match[2]! } : null;
}

/** Whether the secret is the one whose hash is stored, compared in constant time. */
export function secretMatches(secret: string, storedHash: string): boolean {
  const given = Buffer.from(hashSecret(secret), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  return given.length === stored.length && timingSafeEqual(given, stored);
}

export interface PartnerFacts {
  readonly state: PartnerState;
  readonly contractReference: string | null;
  readonly contractStartsAt: Date | null;
  readonly contractEndsAt: Date | null;
}

export interface ScopeFacts {
  readonly fields: readonly PartnerFeedField[];
  readonly intents: readonly ListingIntent[];
}

/**
 * Why a partner may not read now, or null when it may (PRT-005, PRT-007).
 * Decided at every request from the records and the instant. A contract's
 * end ends access with nobody acting and no job running. A partner with no
 * contract, or no approved scope, reads nothing, because the default scope
 * is empty.
 */
export function partnerAccessRefusal(
  partner: PartnerFacts,
  scope: ScopeFacts | null,
  feedOn: boolean,
  now: Date,
): PartnerAccessRefusal | null {
  if (!feedOn) return PartnerAccessRefusal.FeedOff;
  const standing = partnerStandingRefusal(partner, now);
  if (standing !== null) return standing;
  if (scope === null || scope.fields.length === 0 || scope.intents.length === 0) {
    return PartnerAccessRefusal.NoScope;
  }
  return null;
}

/**
 * Whether the partner itself may act now: active, with its contract
 * recorded and in force at this instant. The feed asks this and a scope
 * besides; the referral report asks this alone (PRT-015, PRT-021).
 */
export function partnerStandingRefusal(
  partner: PartnerFacts,
  now: Date,
): PartnerAccessRefusal | null {
  if (partner.state !== PartnerState.Active) return PartnerAccessRefusal.Suspended;
  if (
    partner.contractReference === null ||
    partner.contractStartsAt === null ||
    partner.contractEndsAt === null
  ) {
    return PartnerAccessRefusal.NoContract;
  }
  if (now.getTime() < partner.contractStartsAt.getTime()) {
    return PartnerAccessRefusal.ContractNotStarted;
  }
  if (now.getTime() >= partner.contractEndsAt.getTime()) {
    return PartnerAccessRefusal.ContractEnded;
  }
  return null;
}

export interface CredentialFacts {
  readonly revokedAt: Date | null;
  readonly retiresAt: Date | null;
}

/** A credential's own state: revoked at once, and retired when its rotation overlap ends. */
export function credentialStatus(credential: CredentialFacts, now: Date): PartnerCredentialStatus {
  if (credential.revokedAt !== null) return PartnerCredentialStatus.Revoked;
  if (credential.retiresAt === null) return PartnerCredentialStatus.Live;
  return now.getTime() < credential.retiresAt.getTime()
    ? PartnerCredentialStatus.Retiring
    : PartnerCredentialStatus.Retired;
}

/** Whether the credential itself authenticates now. */
export function credentialAuthenticates(credential: CredentialFacts, now: Date): boolean {
  const status = credentialStatus(credential, now);
  return status === PartnerCredentialStatus.Live || status === PartnerCredentialStatus.Retiring;
}

const FIELD_ORDER: readonly PartnerFeedField[] = Object.values(PartnerFeedField);
const INTENT_ORDER: readonly ListingIntent[] = Object.values(ListingIntent);

/** A scope as stored: each field and intent once, in the catalogue's order. */
export function normalisedScope(
  fields: readonly PartnerFeedField[],
  intents: readonly ListingIntent[],
): ScopeFacts {
  return {
    fields: FIELD_ORDER.filter((field) => fields.includes(field)),
    intents: INTENT_ORDER.filter((intent) => intents.includes(intent)),
  };
}

/** The UTC day an instant falls in, `YYYY-MM-DD`: the agreed volume's unit (PRT-013). */
export function volumeDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}
