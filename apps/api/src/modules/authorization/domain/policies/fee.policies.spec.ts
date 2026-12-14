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
import { type FEE_POLICIES } from './fee.policies';

/**
 * ADR-0010, FEE-001 to FEE-004: who sets the fee schedule, and who invoices,
 * pays and reads a listing's fees. Every cell, for every kind of caller.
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

type FeeAction = keyof typeof FEE_POLICIES;

const CALLERS = {
  person: caller(PERSON),
  orgReadOnly: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.ReadOnly]] }),
  orgAgent: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Agent]] }),
  orgFinance: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Finance]] }),
  orgAdmin: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Administrator]] }),
  otherAdmin: caller(PERSON, { memberships: [[ELSEWHERE, OrganizationRole.Administrator]] }),
  moderator: caller(STAFF, { platformRoles: [PlatformRole.Moderator] }),
  support: caller(STAFF, { platformRoles: [PlatformRole.SupportAgent] }),
  finance: caller(STAFF, { platformRoles: [PlatformRole.FinanceOperator] }),
  platformAdmin: caller(STAFF, { platformRoles: [PlatformRole.Administrator] }),
} as const;

type Outcome = 'allow' | 'deny';
const A = 'allow' as const;
const D = 'deny' as const;

// prettier-ignore
//                               person readOnly agent finance orgAdmin otherAdmin moderator support finance platformAdmin
const MATRIX: { [K in FeeAction]: readonly Outcome[] } = {
  'listing_fee.set':            [D, D, D, D, D, D, D, D, D, A],
  'listing_fee_invoice.issue':  [D, D, A, A, A, D, D, D, D, D],
  'listing_fee_invoice.read':   [D, A, A, A, A, D, D, A, A, A],
  'listing_fee_dispute.read':   [D, D, D, D, D, D, D, D, A, A],
  'listing_fee_dispute.respond':[D, D, D, D, D, D, D, D, A, A],
  'fee_reconciliation.run':     [D, D, D, D, D, D, D, D, A, A],
  'fee_reconciliation.read':    [D, D, D, D, D, D, D, D, A, A],
  'fee_reconciliation.resolve': [D, D, D, D, D, D, D, D, A, A],
};

const SCHEDULE = { type: 'platform_setting' } as const;
const THE_LISTING = { type: 'listing', organizationId: ORGANIZATION } as const;
const PLATFORM_BOOKS = { type: 'platform_setting' } as const;
const resourceOf = (action: FeeAction) =>
  action === 'listing_fee.set'
    ? SCHEDULE
    : action.startsWith('listing_fee_invoice.')
      ? THE_LISTING
      : PLATFORM_BOOKS;

describe('listing fee policies (ADR-0010, FEE-001 to FEE-004, PAY-050 to PAY-054)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as FeeAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    const decision = evaluate(CALLERS[who], action as Action, resourceOf(action) as never, NOW);
    expect(decision.allowed ? 'allow' : 'deny').toBe(expected);
  });

  it('conceals a listing’s invoices from anyone outside its organization', () => {
    for (const action of ['listing_fee_invoice.issue', 'listing_fee_invoice.read'] as const) {
      expect(evaluate(CALLERS.otherAdmin, action, THE_LISTING, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    }
  });

  it('asks a platform administrator for a fresh re-authentication before a fee is set', () => {
    const stale = caller(STAFF, {
      platformRoles: [PlatformRole.Administrator],
      authenticatedAt: new Date(NOW.getTime() - 301_000),
    });
    expect(evaluate(stale, 'listing_fee.set', SCHEDULE, NOW)).toMatchObject({
      allowed: false,
      reason: DenialReason.StepUpRequired,
    });
    expect(evaluate(CALLERS.platformAdmin, 'listing_fee.set', SCHEDULE, NOW)).toEqual({
      allowed: true,
    });
  });

  it('never sets a fee, issues or pays an invoice through someone else’s session', () => {
    const impersonatedAdmin = caller(STAFF, {
      platformRoles: [PlatformRole.Administrator],
      impersonatorId: PERSON,
    });
    expect(evaluate(impersonatedAdmin, 'listing_fee.set', SCHEDULE, NOW)).toMatchObject({
      allowed: false,
      reason: DenialReason.ImpersonationForbidden,
    });
    const impersonatedMember = caller(PERSON, {
      memberships: [[ORGANIZATION, OrganizationRole.Administrator]],
      impersonatorId: STAFF,
    });
    expect(
      evaluate(impersonatedMember, 'listing_fee_invoice.issue', THE_LISTING, NOW),
    ).toMatchObject({ allowed: false, reason: DenialReason.ImpersonationForbidden });
  });

  it('never works a dispute or the reconciliation queue through someone else’s session, but lets finance read them', () => {
    const impersonatedFinance = caller(STAFF, {
      platformRoles: [PlatformRole.FinanceOperator],
      impersonatorId: PERSON,
    });
    for (const action of [
      'listing_fee_dispute.respond',
      'fee_reconciliation.run',
      'fee_reconciliation.resolve',
    ] as const) {
      expect(evaluate(impersonatedFinance, action, PLATFORM_BOOKS, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.ImpersonationForbidden,
      });
    }
    for (const action of ['listing_fee_dispute.read', 'fee_reconciliation.read'] as const) {
      expect(evaluate(impersonatedFinance, action, PLATFORM_BOOKS, NOW)).toEqual({ allowed: true });
    }
  });
});
