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
import { type FINANCE_POLICIES } from './finance.policies';

/**
 * PAY-024 to PAY-031, PAY-045: who reads the ledger and its alerts, and who
 * may make an entry of their own in it. Every cell, for every kind of caller.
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

type FinanceAction = keyof typeof FINANCE_POLICIES;

const CALLERS = {
  person: caller(PERSON),
  orgFinance: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Finance]] }),
  orgAdmin: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Administrator]] }),
  support: caller(STAFF, { platformRoles: [PlatformRole.SupportAgent] }),
  moderator: caller(STAFF, { platformRoles: [PlatformRole.Moderator] }),
  finance: caller(STAFF, { platformRoles: [PlatformRole.FinanceOperator] }),
  platformAdmin: caller(STAFF, { platformRoles: [PlatformRole.Administrator] }),
} as const;

type Outcome = 'allow' | 'deny';
const A = 'allow' as const;
const D = 'deny' as const;

// prettier-ignore
//                                 person orgFinance orgAdmin support moderator finance platformAdmin
const MATRIX: { [K in FinanceAction]: readonly Outcome[] } = {
  'ledger.read':                  [D, D, D, D, D, A, A],
  'ledger.adjust':                [D, D, D, D, D, A, A],
  'finance_alert.read':           [D, D, D, D, D, A, A],
  'finance_alert.acknowledge':    [D, D, D, D, D, A, A],
};

const SETTING = { type: 'platform_setting' } as const;

describe('finance policies (PAY-024 to PAY-031)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as FinanceAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    const decision = evaluate(CALLERS[who], action as Action, SETTING, NOW);
    expect(decision.allowed ? 'allow' : 'deny').toBe(expected);
  });

  it('asks for a fresh re-authentication before a person makes an entry, not before a read', () => {
    const stale = caller(STAFF, {
      platformRoles: [PlatformRole.FinanceOperator],
      authenticatedAt: new Date(NOW.getTime() - 301_000),
    });
    expect(evaluate(stale, 'ledger.adjust', SETTING, NOW)).toMatchObject({
      allowed: false,
      reason: DenialReason.StepUpRequired,
    });
    expect(evaluate(stale, 'ledger.read', SETTING, NOW)).toEqual({ allowed: true });
  });

  it('never lets an entry be made through someone else’s session', () => {
    const impersonated = caller(STAFF, {
      platformRoles: [PlatformRole.FinanceOperator],
      impersonatorId: PERSON,
    });
    for (const action of ['ledger.adjust', 'finance_alert.acknowledge'] as const) {
      expect(evaluate(impersonated, action, SETTING, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.ImpersonationForbidden,
      });
    }
  });
});
