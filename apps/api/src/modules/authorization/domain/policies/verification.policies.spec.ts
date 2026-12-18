import {
  AssuranceLevel,
  AuthenticationMethod,
  OrganizationRole,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import type { Action } from '../actions';
import { DenialReason } from '../decision';
import { evaluate } from '../evaluate';
import type { ResourceFor } from '../resources';
import { userSubject, type UserSubject } from '../subject';
import { type VERIFICATION_POLICIES } from './verification.policies';

/**
 * TRU-001 to TRU-016, INV-D7, NFR-026: every verification action against
 * every kind of caller. Officers, and nobody else on the platform, reach the
 * queue, decisions and evidence; a moderator is refused all of it.
 */
const NOW = new Date('2026-06-01T12:00:00.000Z');
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STAFF_VIEWER = '33333333-3333-4333-8333-333333333333';

function caller(role: OrganizationRole | null, platformRoles: PlatformRole[] = []): UserSubject {
  return userSubject({
    userId: '11111111-1111-4111-8111-111111111111',
    sessionId: '44444444-4444-4444-8444-444444444444',
    userStatus: UserStatus.Active,
    assignedPlatformRoles: platformRoles,
    memberships: role ? [{ organizationId: ORG, role }] : [],
    authentication: {
      assuranceLevel: platformRoles.length
        ? AssuranceLevel.MultiFactor
        : AssuranceLevel.SingleFactor,
      methods: platformRoles.length
        ? [AuthenticationMethod.Password, AuthenticationMethod.Totp]
        : [AuthenticationMethod.Password],
      authenticatedAt: NOW,
      stepUpAt: null,
    },
  });
}

type VerificationAction = keyof typeof VERIFICATION_POLICIES;
const CASE = { type: 'verification_case', organizationId: ORG } as const;
const RESOURCES: { [A in VerificationAction]: ResourceFor<A> } = {
  'verification_case.open': CASE,
  'verification_case.read': CASE,
  'verification_case.submit': CASE,
  'verification_evidence.upload': CASE,
  'verification_evidence.list': CASE,
  'verification_queue.read': { type: 'work_queue', queue: 'verification' },
  'verification_case.claim': CASE,
  'verification_case.decide': CASE,
  'verification_evidence.access': CASE,
};

const CALLERS = {
  outsider: caller(null),
  member: caller(OrganizationRole.Agent),
  admin: caller(OrganizationRole.Administrator),
  officer: caller(null, [PlatformRole.VerificationOfficer]),
  moderator: caller(null, [PlatformRole.Moderator]),
  platformAdmin: caller(null, [PlatformRole.Administrator]),
  support: caller(null, [PlatformRole.SupportAgent]),
} as const;

type Outcome = 'allow' | 'conceal' | 'refuse';
const A = 'allow' as const;
const C = 'conceal' as const;
const R = 'refuse' as const;

//                                 outsider member admin officer moderator platformAdmin support
const MATRIX: { [K in VerificationAction]: readonly Outcome[] } = {
  'verification_case.open': [C, R, A, C, C, C, C],
  'verification_case.read': [C, A, A, A, C, C, C],
  'verification_case.submit': [C, R, A, C, C, C, C],
  'verification_evidence.upload': [C, R, A, C, C, C, C],
  'verification_evidence.list': [C, A, A, A, C, C, C],
  'verification_queue.read': [R, R, R, A, R, R, R],
  'verification_case.claim': [R, R, R, A, R, R, R],
  'verification_case.decide': [R, R, R, A, R, R, R],
  'verification_evidence.access': [R, R, R, A, R, R, R],
};

describe('verification policies (TRU-001 to TRU-016, INV-D7)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as VerificationAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    const decision = evaluate(CALLERS[who], action as Action, RESOURCES[action] as never, NOW);
    const outcome: Outcome = decision.allowed
      ? 'allow'
      : decision.concealExistence
        ? 'conceal'
        : 'refuse';
    expect(outcome).toBe(expected);
  });

  it('never lists an organization’s documents through someone else’s session (ADM-026)', () => {
    const administrator = caller(OrganizationRole.Administrator);
    const impersonated = userSubject({ ...administrator, impersonatorId: STAFF_VIEWER });
    expect(evaluate(administrator, 'verification_evidence.list', CASE, NOW).allowed).toBe(true);
    expect(evaluate(impersonated, 'verification_evidence.list', CASE, NOW)).toMatchObject({
      allowed: false,
      reason: DenialReason.ImpersonationForbidden,
    });
  });

  it('refuses a moderator every action on verification (SRS 3.1)', () => {
    for (const action of Object.keys(MATRIX) as VerificationAction[]) {
      expect(
        evaluate(CALLERS.moderator, action as Action, RESOURCES[action] as never, NOW).allowed,
      ).toBe(false);
    }
  });
});
