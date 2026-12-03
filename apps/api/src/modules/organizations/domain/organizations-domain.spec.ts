import {
  InvitationStatus,
  LicenceStatus,
  OrganizationRole,
  OrganizationStatus,
  OrganizationType,
} from '@officialjwise/property-booking-contracts';
import { licenceLapsesAt, licenceStatus, requiresPractisingLicence } from './licensing';
import { invitationStatus, leavesNoAdministrator, normaliseEmail } from './memberships';
import {
  ORGANIZATION_TRANSITIONS,
  OrganizationTransition,
  acceptsMembers,
  mayAct,
  nextStatus,
} from './organization-lifecycle';

const S = OrganizationStatus;
const ALL_STATUSES = Object.values(S);

describe('organization lifecycle (ORG-003, ORG-004)', () => {
  const allowed: ReadonlyArray<[OrganizationTransition, OrganizationStatus, OrganizationStatus]> = [
    ['submit_for_verification', S.Draft, S.PendingVerification],
    ['activate', S.Draft, S.Active],
    ['activate', S.PendingVerification, S.Active],
    ['return_to_draft', S.PendingVerification, S.Draft],
    ['suspend', S.Active, S.Suspended],
    ['reinstate', S.Suspended, S.Active],
    ['close', S.Draft, S.Closed],
    ['close', S.PendingVerification, S.Closed],
    ['close', S.Active, S.Closed],
    ['close', S.Suspended, S.Closed],
  ];

  it.each(allowed)('%s takes %s to %s', (transition, from, to) => {
    expect(nextStatus(from, transition)).toBe(to);
  });

  // Every other pair is refused: the table is complete, so this enumerates them.
  const refused = Object.values(OrganizationTransition).flatMap((transition) =>
    ALL_STATUSES.filter((from) => !allowed.some(([t, f]) => t === transition && f === from)).map(
      (from) => [transition, from] as const,
    ),
  );

  it.each(refused)('refuses %s from %s', (transition, from) => {
    expect(nextStatus(from, transition)).toBeNull();
  });

  it('never leaves a closed organization', () => {
    for (const transition of Object.keys(ORGANIZATION_TRANSITIONS) as OrganizationTransition[]) {
      expect(nextStatus(S.Closed, transition)).toBeNull();
    }
  });

  it('lets only an active organization act, and takes members until it is suspended or closed', () => {
    expect(ALL_STATUSES.filter(mayAct)).toEqual([S.Active]);
    expect(ALL_STATUSES.filter(acceptsMembers)).toEqual([S.Draft, S.PendingVerification, S.Active]);
  });
});

describe('practising licences (ORG-013, LEG-002, TRU-017)', () => {
  it('is required of an agency or property manager in a market that licenses agency practice', () => {
    expect(requiresPractisingLicence({ type: OrganizationType.Agency, countryCode: 'GH' })).toBe(
      true,
    );
    expect(
      requiresPractisingLicence({ type: OrganizationType.PropertyManager, countryCode: 'GH' }),
    ).toBe(true);
    expect(requiresPractisingLicence({ type: OrganizationType.Owner, countryCode: 'GH' })).toBe(
      false,
    );
    expect(requiresPractisingLicence({ type: OrganizationType.Agency, countryCode: 'TG' })).toBe(
      false,
    );
  });

  it('lapses at the start of the day after its expiry date, in the market’s zone', () => {
    expect(licenceLapsesAt('2027-06-30', 'GH').toISOString()).toBe('2027-07-01T00:00:00.000Z');
    expect(licenceLapsesAt('2027-12-31', 'GH').toISOString()).toBe('2028-01-01T00:00:00.000Z');
    expect(() => licenceLapsesAt('2027-02-30', 'GH')).toThrow(TypeError);
  });

  const now = new Date('2027-01-10T12:00:00.000Z');
  const later = new Date('2027-06-01T00:00:00.000Z');
  const earlier = new Date('2027-01-01T00:00:00.000Z');
  const state = (isApprovedNow: boolean, wasApproved: boolean, isOpen = false) => ({
    isOpen,
    isApprovedNow,
    wasApproved,
  });

  it.each([
    ['no licence recorded', false, later, state(true, true), LicenceStatus.NotRecorded],
    ['recorded, never verified', true, later, state(false, false), LicenceStatus.Unverified],
    [
      'recorded, being verified',
      true,
      later,
      state(false, false, true),
      LicenceStatus.PendingVerification,
    ],
    ['verified and in date', true, later, state(true, true), LicenceStatus.Valid],
    ['verification lapsed or ended', true, later, state(false, true), LicenceStatus.Expired],
    ['licence itself lapsed', true, earlier, state(true, true), LicenceStatus.Expired],
    [
      'lapsed, renewal in verification',
      true,
      later,
      state(false, true, true),
      LicenceStatus.PendingVerification,
    ],
  ] as const)('%s reads %s', (_case, hasLicence, lapsesAt, verification, expected) => {
    expect(licenceStatus({ hasLicence, lapsesAt, verification, now })).toBe(expected);
  });

  it('is never valid at the instant the licence lapses', () => {
    expect(
      licenceStatus({ hasLicence: true, lapsesAt: now, verification: state(true, true), now }),
    ).toBe(LicenceStatus.Expired);
  });
});

describe('memberships (ORG-010, ORG-011)', () => {
  const administrator = { role: OrganizationRole.Administrator, status: 'active' } as const;
  const agent = { role: OrganizationRole.Agent, status: 'active' } as const;

  it('refuses to leave an organization without an active administrator (ORG-011)', () => {
    expect(leavesNoAdministrator(administrator, { kind: 'removal' }, 1)).toBe(true);
    expect(
      leavesNoAdministrator(administrator, { kind: 'role', role: OrganizationRole.Agent }, 1),
    ).toBe(true);
    expect(leavesNoAdministrator(administrator, { kind: 'removal' }, 2)).toBe(false);
    expect(
      leavesNoAdministrator(
        administrator,
        { kind: 'role', role: OrganizationRole.Administrator },
        1,
      ),
    ).toBe(false);
    expect(leavesNoAdministrator(agent, { kind: 'removal' }, 1)).toBe(false);
    expect(
      leavesNoAdministrator({ ...administrator, status: 'removed' }, { kind: 'removal' }, 0),
    ).toBe(false);
  });

  it('reads an open invitation past its expiry as expired, and nothing else', () => {
    const at = new Date('2026-06-01T00:00:00.000Z');
    expect(invitationStatus('pending', new Date(at.getTime() + 1), at)).toBe(
      InvitationStatus.Pending,
    );
    expect(invitationStatus('pending', at, at)).toBe(InvitationStatus.Expired);
    expect(invitationStatus('accepted', at, at)).toBe(InvitationStatus.Accepted);
    expect(invitationStatus('revoked', at, at)).toBe(InvitationStatus.Revoked);
  });

  it('compares addresses as accounts do', () => {
    expect(normaliseEmail('  Kwame@Example.TEST ')).toBe('kwame@example.test');
  });
});
