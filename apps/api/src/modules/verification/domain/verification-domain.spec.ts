import { VerificationStatus } from '@officialjwise/property-booking-contracts';
import { claimableBy, holdsClaim, isClaimLive, claimLapsesAt } from '@/common/queues/work-claims';
import {
  infectedPdf,
  jpegWithLocation,
  pdf,
  pngWithText,
  unscannablePdf,
} from '../../../../test/support/evidence-files';
import { summarise } from '../application/verification-queries';
import {
  DeterministicLicenceRegistry,
  FailClosedMalwareScanner,
  SignatureMalwareScanner,
  UnavailableLicenceRegistry,
} from '../infrastructure/adapters';
import type { VerificationCaseEntity } from '../infrastructure/verification.entities';
import { MalformedImageError, detectEvidenceType, stripImageMetadata } from './evidence-content';
import {
  OPEN_STATUSES,
  VerificationTransition,
  acceptsEvidence,
  isCurrentApproval,
  nextVerificationStatus,
} from './verification-lifecycle';

const V = VerificationStatus;

describe('verification lifecycle (TRU-003)', () => {
  const allowed: ReadonlyArray<[VerificationTransition, VerificationStatus, VerificationStatus]> = [
    ['submit', V.Draft, V.Submitted],
    ['submit', V.MoreInformationRequested, V.Submitted],
    ['claim', V.Submitted, V.InReview],
    ['claim', V.InReview, V.InReview],
    ['approve', V.InReview, V.Approved],
    ['reject', V.InReview, V.Rejected],
    ['request_information', V.InReview, V.MoreInformationRequested],
    ['expire', V.Approved, V.Expired],
  ];

  it.each(allowed)('%s takes %s to %s', (transition, from, to) => {
    expect(nextVerificationStatus(from, transition)).toBe(to);
  });

  const refused = Object.values(VerificationTransition).flatMap((transition) =>
    Object.values(V)
      .filter((from) => !allowed.some(([t, f]) => t === transition && f === from))
      .map((from) => [transition, from] as const),
  );

  it.each(refused)('refuses %s from %s', (transition, from) => {
    expect(nextVerificationStatus(from, transition)).toBeNull();
  });

  it('never approves a case nobody reviewed, and never reopens a decided one', () => {
    expect(nextVerificationStatus(V.Submitted, 'approve')).toBeNull();
    for (const decided of [V.Approved, V.Rejected, V.Expired]) {
      expect(nextVerificationStatus(decided, 'submit')).toBeNull();
    }
  });

  it('takes evidence only while the applicant is preparing it, and counts four states as open (TRU-006)', () => {
    expect(Object.values(V).filter(acceptsEvidence)).toEqual([V.Draft, V.MoreInformationRequested]);
    expect([...OPEN_STATUSES].sort()).toEqual(
      [V.Draft, V.Submitted, V.InReview, V.MoreInformationRequested].sort(),
    );
  });

  it('reads an approval as current only inside its validity (TRU-004, TRU-020)', () => {
    const from = new Date('2026-06-01T00:00:00.000Z');
    const until = new Date('2027-06-01T00:00:00.000Z');
    const approval = { status: V.Approved, validFrom: from, validUntil: until };
    expect(isCurrentApproval(approval, from)).toBe(true);
    expect(isCurrentApproval(approval, new Date(until.getTime() - 1))).toBe(true);
    expect(isCurrentApproval(approval, until)).toBe(false);
    expect(isCurrentApproval(approval, new Date(from.getTime() - 1))).toBe(false);
    for (const status of Object.values(V).filter((status) => status !== V.Approved)) {
      expect(isCurrentApproval({ ...approval, status }, from)).toBe(false);
    }
  });
});

describe('evidence content (TRU-011, TRU-012)', () => {
  it('identifies PDF, JPEG and PNG by their bytes, and nothing else', () => {
    expect(detectEvidenceType(pdf())).toBe('application/pdf');
    expect(detectEvidenceType(jpegWithLocation())).toBe('image/jpeg');
    expect(detectEvidenceType(pngWithText())).toBe('image/png');
    expect(detectEvidenceType(Buffer.from('<html>%PDF-1.4</html>'))).toBeNull();
    expect(detectEvidenceType(Buffer.from('GIF89a'))).toBeNull();
    expect(detectEvidenceType(Buffer.alloc(0))).toBeNull();
  });

  it('strips location, device and comment metadata from a JPEG and keeps the image', () => {
    const original = jpegWithLocation();
    const stripped = stripImageMetadata(original, 'image/jpeg');
    const text = stripped.toString('latin1');

    expect(text).not.toMatch(/GPSLatitude|Model=|Oxford Street|Exif/);
    expect(text).toContain('JFIF');
    expect(stripped.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(stripped.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
    expect(detectEvidenceType(stripped)).toBe('image/jpeg');
    expect(stripped.length).toBeLessThan(original.length);
  });

  it('strips text and EXIF chunks from a PNG and keeps its critical chunks', () => {
    const stripped = stripImageMetadata(pngWithText(), 'image/png').toString('latin1');

    expect(stripped).not.toMatch(/East Legon|eXIf|tEXt|GPS/);
    expect(stripped).toMatch(/IHDR[\s\S]*IDAT[\s\S]*IEND/);
  });

  it('refuses an image that does not parse, rather than passing it through', () => {
    const truncated = jpegWithLocation().subarray(0, 12);
    expect(() => stripImageMetadata(truncated, 'image/jpeg')).toThrow(MalformedImageError);
    expect(() => stripImageMetadata(pngWithText().subarray(0, 20), 'image/png')).toThrow(
      MalformedImageError,
    );
  });

  it('leaves a PDF as it was', () => {
    expect(stripImageMetadata(pdf(), 'application/pdf')).toEqual(pdf());
  });
});

describe('provider fakes and fail-closed adapters (TRU-011, TRU-018, TRU-020)', () => {
  it('fails closed without a scanner: nothing is ever clean', async () => {
    await expect(new FailClosedMalwareScanner().scan()).resolves.toMatchObject({
      verdict: 'unavailable',
    });
  });

  it('reports the test signature and a rehearsed outage, and passes the rest', async () => {
    const scanner = new SignatureMalwareScanner();
    await expect(scanner.scan(infectedPdf())).resolves.toMatchObject({ verdict: 'infected' });
    await expect(scanner.scan(unscannablePdf())).resolves.toMatchObject({ verdict: 'unavailable' });
    await expect(scanner.scan(pdf())).resolves.toEqual({ verdict: 'clean' });
  });

  it('never claims a register it does not have', async () => {
    await expect(new UnavailableLicenceRegistry().lookup()).resolves.toMatchObject({
      outcome: 'unavailable',
    });
    const register = new DeterministicLicenceRegistry();
    const lookup = (licenceNumber: string) =>
      register.lookup({ licenceNumber, expiresOn: '2027-06-30' });
    await expect(lookup('REAC/1')).resolves.toMatchObject({ outcome: 'consistent' });
    await expect(lookup('MISSING-1')).resolves.toMatchObject({ outcome: 'not_found' });
    await expect(lookup('STALE-1')).resolves.toMatchObject({ outcome: 'inconsistent' });
    await expect(lookup('DOWN-1')).resolves.toMatchObject({ outcome: 'unavailable' });
  });
});

describe('work claims (ADM-007 to ADM-009)', () => {
  const now = new Date('2026-06-01T09:00:00.000Z');

  it('lasts thirty minutes, is exclusive while it lasts, and lapses on its own', () => {
    const claim = { claimedBy: 'officer-a', claimedUntil: claimLapsesAt(now) };
    expect(claim.claimedUntil.toISOString()).toBe('2026-06-01T09:30:00.000Z');
    expect(holdsClaim(claim, 'officer-a', now)).toBe(true);
    expect(holdsClaim(claim, 'officer-b', now)).toBe(false);
    expect(isClaimLive(claim, new Date('2026-06-01T09:30:00.000Z'))).toBe(false);
    expect(isClaimLive({ claimedBy: null, claimedUntil: null }, now)).toBe(false);
  });

  it('is taken by one conditional update over three branches', () => {
    expect(claimableBy({ id: 'case' }, 'officer-a', now)).toHaveLength(3);
  });
});

describe('the summary other modules see (TRU-015, INV-D7)', () => {
  it('carries level, status, validity and a reference, and nothing else', () => {
    const verificationCase = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      organizationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      subjectType: 'organization_legal',
      subjectId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      status: V.Approved,
      level: 'documents_examined',
      openedBy: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      openedAt: new Date('2026-06-01T00:00:00.000Z'),
      submittedAt: new Date('2026-06-01T00:00:00.000Z'),
      decidedAt: new Date('2026-06-02T00:00:00.000Z'),
      validFrom: new Date('2026-06-02T00:00:00.000Z'),
      validUntil: new Date('2027-06-02T00:00:00.000Z'),
      decisionReason: 'Certificate matches the registry; director identified.',
      claimedBy: null,
      claimedUntil: null,
      updatedAt: new Date('2026-06-02T00:00:00.000Z'),
    } as VerificationCaseEntity;

    const summary = summarise(verificationCase);

    expect(Object.keys(summary).sort()).toEqual(
      ['level', 'reference', 'status', 'subjectType', 'validFrom', 'validUntil'].sort(),
    );
    expect(JSON.stringify(summary)).not.toMatch(/Certificate|director|cccccccc/);
  });
});
