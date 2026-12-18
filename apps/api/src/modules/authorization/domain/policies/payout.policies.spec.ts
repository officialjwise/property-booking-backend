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
import { userSubject, type UserSubject } from '../subject';
import { type PAYOUT_POLICIES } from './payout.policies';

/**
 * PAY-049: who reads an organization's payout details and who changes them.
 * Every cell, for every kind of caller.
 */

const NOW = new Date('2027-03-01T12:00:00.000Z');
const PERSON = '11111111-1111-4111-8111-111111111111';
const STAFF = '22222222-2222-4222-8222-222222222222';
const ORGANIZATION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ELSEWHERE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function caller(
  userId: string,
  options: {
    memberships?: Array<[string, OrganizationRole]>;
    platformRoles?: PlatformRole[];
    impersonatorId?: string | null;
    authenticatedAt?: Date;
  } = {},
): UserSubject {
  const platformRoles = options.platformRoles ?? [];
  return userSubject({
    userId,
    sessionId: '44444444-4444-4444-8444-444444444444',
    userStatus: UserStatus.Active,
    assignedPlatformRoles: platformRoles,
    memberships: (options.memberships ?? []).map(([organizationId, role]) => ({
      organizationId,
      role,
    })),
    authentication: {
      assuranceLevel: platformRoles.length
        ? AssuranceLevel.MultiFactor
        : AssuranceLevel.SingleFactor,
      methods: platformRoles.length
        ? [AuthenticationMethod.Password, AuthenticationMethod.Totp]
        : [AuthenticationMethod.Password],
      authenticatedAt: options.authenticatedAt ?? NOW,
      stepUpAt: null,
    },
    impersonatorId: options.impersonatorId ?? null,
  });
}

type PayoutAction = keyof typeof PAYOUT_POLICIES;

const CALLERS = {
  person: caller(PERSON),
  orgAgent: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Agent]] }),
  orgFinance: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Finance]] }),
  orgAdmin: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Administrator]] }),
  otherAdmin: caller(PERSON, { memberships: [[ELSEWHERE, OrganizationRole.Administrator]] }),
  support: caller(STAFF, { platformRoles: [PlatformRole.SupportAgent] }),
  finance: caller(STAFF, { platformRoles: [PlatformRole.FinanceOperator] }),
  platformAdmin: caller(STAFF, { platformRoles: [PlatformRole.Administrator] }),
} as const;

type Outcome = 'allow' | 'deny';
const A = 'allow' as const;
const D = 'deny' as const;

// prettier-ignore
//                               person orgAgent orgFinance orgAdmin otherAdmin support finance platformAdmin
const MATRIX: { [K in PayoutAction]: readonly Outcome[] } = {
  'payout_beneficiary.read':    [D, D, A, A, D, D, A, A],
  'payout_beneficiary.set':     [D, D, D, A, D, D, D, D],
};

const THE_ORGANIZATION = { type: 'organization', id: ORGANIZATION } as const;

describe('payout policies (PAY-049)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as PayoutAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    const decision = evaluate(CALLERS[who], action as Action, THE_ORGANIZATION, NOW);
    expect(decision.allowed ? 'allow' : 'deny').toBe(expected);
  });

  it('conceals an organization’s payout details from anyone outside it', () => {
    expect(
      evaluate(CALLERS.otherAdmin, 'payout_beneficiary.read', THE_ORGANIZATION, NOW),
    ).toMatchObject({ allowed: false, concealExistence: true });
  });

  it('asks for a fresh re-authentication before the details change, not before a read', () => {
    const stale = caller(PERSON, {
      memberships: [[ORGANIZATION, OrganizationRole.Administrator]],
      authenticatedAt: new Date(NOW.getTime() - 301_000),
    });
    expect(evaluate(stale, 'payout_beneficiary.set', THE_ORGANIZATION, NOW)).toMatchObject({
      allowed: false,
      reason: DenialReason.StepUpRequired,
    });
    expect(evaluate(stale, 'payout_beneficiary.read', THE_ORGANIZATION, NOW)).toEqual({
      allowed: true,
    });
  });

  it('never lets the details change, or be read, through someone else’s session (ADM-026)', () => {
    const impersonated = caller(PERSON, {
      memberships: [[ORGANIZATION, OrganizationRole.Administrator]],
      impersonatorId: STAFF,
    });
    for (const action of ['payout_beneficiary.set', 'payout_beneficiary.read'] as const) {
      expect(evaluate(impersonated, action, THE_ORGANIZATION, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.ImpersonationForbidden,
      });
    }
  });
});
