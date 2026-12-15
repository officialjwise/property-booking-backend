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
import { type SUBSCRIPTION_POLICIES } from './subscription.policies';

/**
 * ADS-020 to ADS-026: who publishes plans, who commits an organization to a
 * subscription, who pays it, and who sees it. Every cell, for every kind of
 * caller.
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
      authenticatedAt: NOW,
      stepUpAt: null,
    },
    impersonatorId: options.impersonatorId ?? null,
  });
}

type SubscriptionAction = keyof typeof SUBSCRIPTION_POLICIES;

const CALLERS = {
  person: caller(PERSON),
  orgReadOnly: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.ReadOnly]] }),
  orgAgent: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Agent]] }),
  orgFinance: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Finance]] }),
  orgAdmin: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Administrator]] }),
  otherAdmin: caller(PERSON, { memberships: [[ELSEWHERE, OrganizationRole.Administrator]] }),
  moderator: caller(STAFF, { platformRoles: [PlatformRole.Moderator] }),
  finance: caller(STAFF, { platformRoles: [PlatformRole.FinanceOperator] }),
  support: caller(STAFF, { platformRoles: [PlatformRole.SupportAgent] }),
  platformAdmin: caller(STAFF, { platformRoles: [PlatformRole.Administrator] }),
} as const;

type Outcome = 'allow' | 'deny';
const A = 'allow' as const;
const D = 'deny' as const;

// prettier-ignore
//                               person readOnly agent finance orgAdmin otherAdmin moderator finance support platformAdmin
const MATRIX: { [K in SubscriptionAction]: readonly Outcome[] } = {
  'subscription_plan.manage':    [D, D, D, D, D, D, D, D, D, A],
  'subscription.read':           [D, A, A, A, A, D, D, A, A, A],
  'subscription.manage':         [D, D, D, D, A, D, D, D, D, D],
  'subscription_invoice.pay':    [D, D, D, A, A, D, D, D, D, D],
};

const THE_ORGANIZATION = { type: 'organization', id: ORGANIZATION } as const;
const RESOURCES = {
  'subscription_plan.manage': { type: 'platform_setting' },
  'subscription.read': THE_ORGANIZATION,
  'subscription.manage': THE_ORGANIZATION,
  'subscription_invoice.pay': THE_ORGANIZATION,
} as const;

describe('subscription policies (ADS-020 to ADS-026)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as SubscriptionAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    const decision = evaluate(CALLERS[who], action as Action, RESOURCES[action] as never, NOW);
    expect(decision.allowed ? 'allow' : 'deny').toBe(expected);
  });

  it('conceals an organization’s subscription from every other organization', () => {
    for (const action of [
      'subscription.read',
      'subscription.manage',
      'subscription_invoice.pay',
    ] as const) {
      expect(evaluate(CALLERS.otherAdmin, action, THE_ORGANIZATION, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    }
  });

  it('never commits or pays an organization’s money, or publishes a plan, through someone else’s session', () => {
    const impersonatedMember = caller(PERSON, {
      memberships: [[ORGANIZATION, OrganizationRole.Administrator]],
      impersonatorId: STAFF,
    });
    for (const action of ['subscription.manage', 'subscription_invoice.pay'] as const) {
      expect(evaluate(impersonatedMember, action, THE_ORGANIZATION, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.ImpersonationForbidden,
      });
    }
    const impersonatedAdmin = caller(STAFF, {
      platformRoles: [PlatformRole.Administrator],
      impersonatorId: PERSON,
    });
    expect(
      evaluate(
        impersonatedAdmin,
        'subscription_plan.manage',
        RESOURCES['subscription_plan.manage'],
        NOW,
      ),
    ).toMatchObject({ allowed: false, reason: DenialReason.ImpersonationForbidden });
  });

  it('publishing a plan needs a fresh re-authentication', () => {
    const stale = userSubject({
      userId: STAFF,
      sessionId: '44444444-4444-4444-8444-444444444444',
      userStatus: UserStatus.Active,
      assignedPlatformRoles: [PlatformRole.Administrator],
      memberships: [],
      authentication: {
        assuranceLevel: AssuranceLevel.MultiFactor,
        methods: [AuthenticationMethod.Password, AuthenticationMethod.Totp],
        authenticatedAt: new Date(NOW.getTime() - 10 * 60_000),
        stepUpAt: null,
      },
      impersonatorId: null,
    });
    expect(
      evaluate(stale, 'subscription_plan.manage', RESOURCES['subscription_plan.manage'], NOW),
    ).toMatchObject({ allowed: false });
  });
});
