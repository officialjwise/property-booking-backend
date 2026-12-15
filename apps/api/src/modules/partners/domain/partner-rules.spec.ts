import { createHash } from 'node:crypto';
import {
  ListingIntent,
  PartnerAccessRefusal,
  PartnerCredentialStatus,
  PartnerFeedField,
  PartnerState,
} from '@officialjwise/property-booking-contracts';
import {
  credentialAuthenticates,
  credentialStatus,
  hashSecret,
  mintPartnerKey,
  normalisedScope,
  parsePartnerKey,
  partnerAccessRefusal,
  secretMatches,
  volumeDay,
  type PartnerFacts,
  type ScopeFacts,
} from './partner-rules';

const at = (instant: string) => new Date(instant);

const CONTRACTED: PartnerFacts = {
  state: PartnerState.Active,
  contractReference: 'PA-2027-014',
  contractStartsAt: at('2027-05-01T00:00:00.000Z'),
  contractEndsAt: at('2028-05-01T00:00:00.000Z'),
};
const SCOPE: ScopeFacts = {
  fields: [PartnerFeedField.Title],
  intents: [ListingIntent.LongTermRent],
};
const NOW = at('2027-06-01T12:00:00.000Z');

describe('partner keys (PRT-002, PRT-003)', () => {
  it('mints a key whose secret is stored only as its SHA-256, and parses it back', () => {
    const minted = mintPartnerKey();
    expect(minted.key).toMatch(/^ppk_[0-9a-f]{16}_[0-9a-f]{64}$/);
    const parts = parsePartnerKey(minted.key)!;
    expect(parts.keyId).toBe(minted.keyId);
    expect(minted.secretHash).toBe(createHash('sha256').update(parts.secret).digest('hex'));
    expect(minted.secretHash).not.toContain(parts.secret);
    expect(secretMatches(parts.secret, minted.secretHash)).toBe(true);
    expect(secretMatches(parts.secret.replace(/.$/, '0'), minted.secretHash)).toBe(
      parts.secret.endsWith('0'),
    );
  });

  it('mints a different key every time', () => {
    const keys = new Set(Array.from({ length: 50 }, () => mintPartnerKey().key));
    expect(keys.size).toBe(50);
  });

  it.each([
    undefined,
    '',
    'Bearer ppk_0123456789abcdef_' + 'a'.repeat(64),
    'ppk_0123456789abcdef_' + 'a'.repeat(63),
    'ppk_0123456789ABCDEF_' + 'a'.repeat(64),
    'ppk_0123456789abcdef.' + 'a'.repeat(64),
    // An access token is three base64url parts; it is never taken for a key.
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl',
  ])('refuses %s as a key', (value) => {
    expect(parsePartnerKey(value)).toBeNull();
  });

  it('compares a secret with a stored hash only by its hash, refusing a wrong length', () => {
    expect(secretMatches('anything', 'abc')).toBe(false);
    expect(secretMatches('anything', hashSecret('anything'))).toBe(true);
  });
});

describe('a partner’s access at an instant (PRT-005, PRT-007)', () => {
  it('allows a partner active, contracted, in its contract and with a scope', () => {
    expect(partnerAccessRefusal(CONTRACTED, SCOPE, true, NOW)).toBeNull();
  });

  it.each<[string, PartnerFacts, ScopeFacts | null, boolean, Date, PartnerAccessRefusal]>([
    ['the feed off', CONTRACTED, SCOPE, false, NOW, PartnerAccessRefusal.FeedOff],
    [
      'suspended',
      { ...CONTRACTED, state: PartnerState.Suspended },
      SCOPE,
      true,
      NOW,
      PartnerAccessRefusal.Suspended,
    ],
    [
      'no contract',
      { ...CONTRACTED, contractReference: null, contractStartsAt: null, contractEndsAt: null },
      SCOPE,
      true,
      NOW,
      PartnerAccessRefusal.NoContract,
    ],
    [
      'a contract with no end',
      { ...CONTRACTED, contractEndsAt: null },
      SCOPE,
      true,
      NOW,
      PartnerAccessRefusal.NoContract,
    ],
    [
      'before the contract starts',
      CONTRACTED,
      SCOPE,
      true,
      at('2027-04-30T23:59:59.999Z'),
      PartnerAccessRefusal.ContractNotStarted,
    ],
    [
      'at the contract’s end, to the millisecond',
      CONTRACTED,
      SCOPE,
      true,
      at('2028-05-01T00:00:00.000Z'),
      PartnerAccessRefusal.ContractEnded,
    ],
    ['no scope approved', CONTRACTED, null, true, NOW, PartnerAccessRefusal.NoScope],
    [
      'a scope naming no field',
      CONTRACTED,
      { ...SCOPE, fields: [] },
      true,
      NOW,
      PartnerAccessRefusal.NoScope,
    ],
    [
      'a scope naming no intent',
      CONTRACTED,
      { ...SCOPE, intents: [] },
      true,
      NOW,
      PartnerAccessRefusal.NoScope,
    ],
  ])('refuses with %s', (_case, partner, scope, feedOn, now, refusal) => {
    expect(partnerAccessRefusal(partner, scope, feedOn, now)).toBe(refusal);
  });

  it('allows the contract’s first instant and its last', () => {
    expect(partnerAccessRefusal(CONTRACTED, SCOPE, true, CONTRACTED.contractStartsAt!)).toBeNull();
    expect(
      partnerAccessRefusal(CONTRACTED, SCOPE, true, at('2028-04-30T23:59:59.999Z')),
    ).toBeNull();
  });
});

describe('a credential’s own state (PRT-002, PRT-003)', () => {
  it.each([
    [{ revokedAt: null, retiresAt: null }, PartnerCredentialStatus.Live, true],
    [
      { revokedAt: null, retiresAt: at('2027-06-01T12:00:00.001Z') },
      PartnerCredentialStatus.Retiring,
      true,
    ],
    [{ revokedAt: null, retiresAt: NOW }, PartnerCredentialStatus.Retired, false],
    [
      { revokedAt: at('2027-06-01T00:00:00.000Z'), retiresAt: null },
      PartnerCredentialStatus.Revoked,
      false,
    ],
    [
      { revokedAt: at('2027-06-01T00:00:00.000Z'), retiresAt: at('2027-07-01T00:00:00.000Z') },
      PartnerCredentialStatus.Revoked,
      false,
    ],
  ])('%o is %s', (credential, status, authenticates) => {
    expect(credentialStatus(credential, NOW)).toBe(status);
    expect(credentialAuthenticates(credential, NOW)).toBe(authenticates);
  });
});

describe('a scope as stored', () => {
  it('keeps each field and intent once, in the catalogue’s order', () => {
    expect(
      normalisedScope(
        [PartnerFeedField.Media, PartnerFeedField.Title, PartnerFeedField.Media],
        [ListingIntent.Sale, ListingIntent.LongTermRent, ListingIntent.Sale],
      ),
    ).toEqual({
      fields: [PartnerFeedField.Title, PartnerFeedField.Media],
      intents: [ListingIntent.Sale, ListingIntent.LongTermRent].sort(
        (a, b) => Object.values(ListingIntent).indexOf(a) - Object.values(ListingIntent).indexOf(b),
      ),
    });
  });

  it('drops anything the catalogue does not name', () => {
    expect(normalisedScope(['ownerEmail' as PartnerFeedField], [])).toEqual({
      fields: [],
      intents: [],
    });
  });
});

describe('the agreed volume’s day (PRT-013)', () => {
  it('is the UTC calendar day', () => {
    expect(volumeDay(at('2027-05-03T23:59:59.999Z'))).toBe('2027-05-03');
    expect(volumeDay(at('2027-05-04T00:00:00.000Z'))).toBe('2027-05-04');
  });
});
