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
import { type STOREFRONT_POLICIES } from './storefront.policies';

/**
 * ADS-001 to ADS-006: who creates and edits a storefront, who sees it as its
 * organization does, who reviews its content, and who adds a content
 * standard. Every cell, for every kind of caller.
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

type StorefrontAction = keyof typeof STOREFRONT_POLICIES;

const CALLERS = {
  person: caller(PERSON),
  orgReadOnly: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.ReadOnly]] }),
  orgAgent: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Agent]] }),
  orgFinance: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Finance]] }),
  orgAdmin: caller(PERSON, { memberships: [[ORGANIZATION, OrganizationRole.Administrator]] }),
  otherAdmin: caller(PERSON, { memberships: [[ELSEWHERE, OrganizationRole.Administrator]] }),
  moderator: caller(STAFF, { platformRoles: [PlatformRole.Moderator] }),
  support: caller(STAFF, { platformRoles: [PlatformRole.SupportAgent] }),
  officer: caller(STAFF, { platformRoles: [PlatformRole.VerificationOfficer] }),
  platformAdmin: caller(STAFF, { platformRoles: [PlatformRole.Administrator] }),
} as const;

type Outcome = 'allow' | 'deny';
const A = 'allow' as const;
const D = 'deny' as const;

// prettier-ignore
//                                        person readOnly agent finance orgAdmin otherAdmin moderator support officer platformAdmin
const MATRIX: { [K in StorefrontAction]: readonly Outcome[] } = {
  'storefront.create':                    [D, D, D, D, A, D, D, D, D, D],
  'storefront.update':                    [D, D, D, D, A, D, D, D, D, D],
  'storefront.read':                      [D, A, A, A, A, D, A, A, D, A],
  'storefront_review_queue.read':         [D, D, D, D, D, D, A, D, D, D],
  'storefront_review.decide':             [D, D, D, D, D, D, A, D, D, D],
  'storefront_content_standard.create':   [D, D, D, D, D, D, D, D, D, A],
};

const THE_ORGANIZATION = { type: 'organization', id: ORGANIZATION } as const;
const RESOURCES = {
  'storefront.create': THE_ORGANIZATION,
  'storefront.update': THE_ORGANIZATION,
  'storefront.read': THE_ORGANIZATION,
  'storefront_review_queue.read': { type: 'work_queue', queue: 'storefront_review' },
  'storefront_review.decide': { type: 'storefront_review', organizationId: ORGANIZATION },
  'storefront_content_standard.create': { type: 'platform_setting' },
} as const;

describe('storefront policies (ADS-001 to ADS-006)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as StorefrontAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    const decision = evaluate(CALLERS[who], action as Action, RESOURCES[action] as never, NOW);
    expect(decision.allowed ? 'allow' : 'deny').toBe(expected);
  });

  it('conceals an organization’s storefront from anyone outside it', () => {
    for (const action of ['storefront.create', 'storefront.update', 'storefront.read'] as const) {
      expect(evaluate(CALLERS.otherAdmin, action, THE_ORGANIZATION, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    }
  });

  it('never edits a storefront, decides its content or adds a standard through someone else’s session', () => {
    const impersonatedMember = caller(PERSON, {
      memberships: [[ORGANIZATION, OrganizationRole.Administrator]],
      impersonatorId: STAFF,
    });
    for (const action of ['storefront.create', 'storefront.update'] as const) {
      expect(evaluate(impersonatedMember, action, THE_ORGANIZATION, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.ImpersonationForbidden,
      });
    }
    const impersonatedModerator = caller(STAFF, {
      platformRoles: [PlatformRole.Moderator],
      impersonatorId: PERSON,
    });
    expect(
      evaluate(
        impersonatedModerator,
        'storefront_review.decide',
        RESOURCES['storefront_review.decide'],
        NOW,
      ),
    ).toMatchObject({ allowed: false, reason: DenialReason.ImpersonationForbidden });
    const impersonatedAdmin = caller(STAFF, {
      platformRoles: [PlatformRole.Administrator],
      impersonatorId: PERSON,
    });
    expect(
      evaluate(
        impersonatedAdmin,
        'storefront_content_standard.create',
        RESOURCES['storefront_content_standard.create'],
        NOW,
      ),
    ).toMatchObject({ allowed: false, reason: DenialReason.ImpersonationForbidden });
  });
});
