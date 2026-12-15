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
import { type PARTNER_POLICIES } from './partner.policies';

/**
 * PRT-006: who registers partners, approves their scopes and issues their
 * credentials, and who reads the registry. Every cell, for every kind of
 * caller.
 */

const NOW = new Date('2027-03-01T12:00:00.000Z');
const PERSON = '11111111-1111-4111-8111-111111111111';
const STAFF = '22222222-2222-4222-8222-222222222222';
const ORGANIZATION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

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

type PartnerAction = keyof typeof PARTNER_POLICIES;

const CALLERS = {
  person: caller(PERSON),
  orgAdmin: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Administrator]] }),
  moderator: caller(STAFF, { platformRoles: [PlatformRole.Moderator] }),
  finance: caller(STAFF, { platformRoles: [PlatformRole.FinanceOperator] }),
  support: caller(STAFF, { platformRoles: [PlatformRole.SupportAgent] }),
  platformAdmin: caller(STAFF, { platformRoles: [PlatformRole.Administrator] }),
} as const;

type Outcome = 'allow' | 'deny';
const A = 'allow' as const;
const D = 'deny' as const;

// prettier-ignore
//                        person orgAdmin moderator finance support platformAdmin
const MATRIX: { [K in PartnerAction]: readonly Outcome[] } = {
  'partner.manage':     [D, D, D, D, D, A],
  'partner.read':       [D, D, D, D, D, A],
};

const PLATFORM_SETTING = { type: 'platform_setting' } as const;

describe('partner policies (PRT-006)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as PartnerAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    const decision = evaluate(CALLERS[who], action as Action, PLATFORM_SETTING, NOW);
    expect(decision.allowed ? 'allow' : 'deny').toBe(expected);
  });

  it('changes a partner only in person, and only freshly re-authenticated', () => {
    const impersonated = caller(STAFF, {
      platformRoles: [PlatformRole.Administrator],
      impersonatorId: PERSON,
    });
    expect(evaluate(impersonated, 'partner.manage', PLATFORM_SETTING, NOW)).toMatchObject({
      allowed: false,
      reason: DenialReason.ImpersonationForbidden,
    });
    const longAgo = caller(STAFF, {
      platformRoles: [PlatformRole.Administrator],
      authenticatedAt: new Date(NOW.getTime() - 60 * 60_000),
    });
    expect(evaluate(longAgo, 'partner.manage', PLATFORM_SETTING, NOW)).toMatchObject({
      allowed: false,
      reason: DenialReason.StepUpRequired,
    });
    expect(evaluate(longAgo, 'partner.read', PLATFORM_SETTING, NOW).allowed).toBe(true);
  });

  it('gives a partner nothing here: a partner subject is refused every administration action', () => {
    const partner = { kind: 'partner', partnerId: STAFF, scopes: ['listings:read'] } as const;
    for (const action of ['partner.manage', 'partner.read'] as const) {
      expect(evaluate(partner, action, PLATFORM_SETTING, NOW).allowed).toBe(false);
    }
  });
});
