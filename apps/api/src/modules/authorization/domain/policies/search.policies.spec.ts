import {
  AssuranceLevel,
  AuthenticationMethod,
  OrganizationRole,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import type { Action } from '../actions';
import { evaluate } from '../evaluate';
import type { ResourceFor } from '../resources';
import { userSubject, type UserSubject } from '../subject';
import { type SEARCH_POLICIES } from './search.policies';

/**
 * SEA-021, SEA-022, NFR-026: paid placement is created, read and ended by
 * platform administrators, in person, and by nobody else; an organization
 * cannot promote even its own listing. SEA-034: a shortlist is its person's.
 */

const NOW = new Date('2026-06-01T12:00:00.000Z');
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ACCOUNT = '11111111-1111-4111-8111-111111111111';

function caller(
  memberships: Array<[string, OrganizationRole]>,
  platformRoles: PlatformRole[] = [],
  impersonatorId: string | null = null,
): UserSubject {
  return userSubject({
    userId: ACCOUNT,
    sessionId: '44444444-4444-4444-8444-444444444444',
    userStatus: UserStatus.Active,
    assignedPlatformRoles: platformRoles,
    memberships: memberships.map(([organizationId, role]) => ({ organizationId, role })),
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
    impersonatorId,
  });
}

type SearchAction = keyof typeof SEARCH_POLICIES;

const RESOURCES: { [A in SearchAction]: ResourceFor<A> } = {
  'search_promotion.create': { type: 'search_promotion', organizationId: null },
  'search_promotion.list': { type: 'search_promotion', organizationId: null },
  'search_promotion.end': { type: 'search_promotion', organizationId: OWNER },
  // Every caller below is this account: the shortlist is their own.
  'saved_listing.list': { type: 'user', id: ACCOUNT },
  'saved_listing.change': { type: 'user', id: ACCOUNT },
};

const CALLERS = {
  platformAdmin: caller([], [PlatformRole.Administrator]),
  orgAdmin: caller([[OWNER, OrganizationRole.Administrator]]),
  moderator: caller([], [PlatformRole.Moderator]),
  support: caller([], [PlatformRole.SupportAgent]),
  analyst: caller([], [PlatformRole.Analyst]),
  impersonatedAdmin: caller(
    [],
    [PlatformRole.Administrator],
    '99999999-9999-4999-8999-999999999999',
  ),
} as const;

type Outcome = 'allow' | 'deny';
const A = 'allow' as const;
const D = 'deny' as const;

//                          platformAdmin orgAdmin moderator support analyst impersonatedAdmin
const MATRIX: { [K in SearchAction]: readonly Outcome[] } = {
  'search_promotion.create': [A, D, D, D, D, D],
  'search_promotion.list': [A, D, D, D, D, A],
  'search_promotion.end': [A, D, D, D, D, D],
  'saved_listing.list': [A, A, A, A, A, A],
  'saved_listing.change': [A, A, A, A, A, D],
};

describe('search policies: paid placement (SEA-021, SEA-022, NFR-026)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as SearchAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    const decision = evaluate(CALLERS[who], action as Action, RESOURCES[action] as never, NOW);
    expect(decision.allowed ? 'allow' : 'deny').toBe(expected);
  });

  it.each(['saved_listing.list', 'saved_listing.change'] as const)(
    '%s: another person’s shortlist does not exist, to staff included (SEA-034)',
    (action) => {
      const decision = evaluate(
        CALLERS.platformAdmin,
        action,
        { type: 'user', id: '22222222-2222-4222-8222-222222222222' },
        NOW,
      );
      expect(decision).toMatchObject({ allowed: false, concealExistence: true });
    },
  );
});
