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
import { type CATALOGUE_POLICIES } from './catalogue.policies';

/**
 * PROP-001 to PROP-009, NFR-026: an organization's properties and units are
 * described by its administrators and agents, read by its members and by
 * support, and hidden from everyone else, moderators included.
 */

const NOW = new Date('2026-06-01T12:00:00.000Z');
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STRANGER_ORG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function caller(
  memberships: Array<[string, OrganizationRole]>,
  platformRoles: PlatformRole[] = [],
  impersonatorId: string | null = null,
): UserSubject {
  return userSubject({
    userId: '11111111-1111-4111-8111-111111111111',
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

type CatalogueAction = keyof typeof CATALOGUE_POLICIES;

const PROPERTY = { type: 'property', organizationId: OWNER } as const;
const UNIT = { type: 'unit', organizationId: OWNER } as const;
const LISTING = { type: 'listing', organizationId: OWNER } as const;
const MEDIA = { type: 'media', organizationId: OWNER } as const;

const RESOURCES: { [A in CatalogueAction]: ResourceFor<A> } = {
  'property.create': { type: 'organization', id: OWNER },
  'property.list': { type: 'organization', id: OWNER },
  'property.read': PROPERTY,
  'property.update': PROPERTY,
  'property.archive': PROPERTY,
  'unit.create': PROPERTY,
  'unit.list': PROPERTY,
  'unit.read': UNIT,
  'unit.update': UNIT,
  'unit.archive': UNIT,
  'listing.create': { type: 'organization', id: OWNER },
  'listing.list': { type: 'organization', id: OWNER },
  'listing.read': LISTING,
  'listing.update': LISTING,
  'listing.submit': LISTING,
  'listing.publish': LISTING,
  'listing.pause': LISTING,
  'listing.withdraw': LISTING,
  'listing.complete': LISTING,
  'listing.archive': LISTING,
  'listing_revision.list': LISTING,
  'media.create': LISTING,
  'media.upload': MEDIA,
  'media.list': LISTING,
  'media.remove': MEDIA,
  'listing_review_queue.read': { type: 'work_queue', queue: 'listing_review' },
  'listing_review.claim': { type: 'listing_review', organizationId: OWNER },
  'listing_review.decide': { type: 'listing_review', organizationId: OWNER },
};

const CALLERS = {
  admin: caller([[OWNER, OrganizationRole.Administrator]]),
  agent: caller([[OWNER, OrganizationRole.Agent]]),
  finance: caller([[OWNER, OrganizationRole.Finance]]),
  readOnly: caller([[OWNER, OrganizationRole.ReadOnly]]),
  stranger: caller([[STRANGER_ORG, OrganizationRole.Administrator]]),
  support: caller([], [PlatformRole.SupportAgent]),
  moderator: caller([], [PlatformRole.Moderator]),
  impersonated: caller(
    [[OWNER, OrganizationRole.Administrator]],
    [],
    '99999999-9999-4999-8999-999999999999',
  ),
} as const;

type Outcome = 'allow' | 'conceal' | 'refuse';
const A = 'allow' as const;
const C = 'conceal' as const;
const R = 'refuse' as const;

//                        admin agent finance readOnly stranger support moderator impersonated
const MATRIX: { [K in CatalogueAction]: readonly Outcome[] } = {
  'property.create': [A, A, R, R, C, C, C, R],
  'property.list': [A, A, A, A, C, A, C, A],
  'property.read': [A, A, A, A, C, A, C, A],
  'property.update': [A, A, R, R, C, C, C, R],
  'property.archive': [A, R, R, R, C, C, C, R],
  'unit.create': [A, A, R, R, C, C, C, R],
  'unit.list': [A, A, A, A, C, A, C, A],
  'unit.read': [A, A, A, A, C, A, C, A],
  'unit.update': [A, A, R, R, C, C, C, R],
  'unit.archive': [A, A, R, R, C, C, C, R],
  'listing.create': [A, A, R, R, C, C, C, R],
  'listing.list': [A, A, A, A, C, A, C, A],
  'listing.read': [A, A, A, A, C, A, C, A],
  'listing.update': [A, A, R, R, C, C, C, R],
  'listing.submit': [A, A, R, R, C, C, C, R],
  'listing.publish': [A, A, R, R, C, C, C, R],
  'listing.pause': [A, A, R, R, C, C, C, R],
  'listing.withdraw': [A, A, R, R, C, C, C, R],
  'listing.complete': [A, A, R, R, C, C, C, R],
  'listing.archive': [A, A, R, R, C, C, C, R],
  'listing_revision.list': [A, A, A, A, C, A, C, A],
  'media.create': [A, A, R, R, C, C, C, R],
  'media.upload': [A, A, R, R, C, C, C, R],
  'media.list': [A, A, A, A, C, A, C, A],
  'media.remove': [A, A, R, R, C, C, C, R],
  'listing_review_queue.read': [R, R, R, R, R, R, A, R],
  'listing_review.claim': [R, R, R, R, R, R, A, R],
  'listing_review.decide': [R, R, R, R, R, R, A, R],
};

describe('catalogue policies: properties and units (PROP-001 to PROP-009, NFR-026)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as CatalogueAction[]).flatMap((action) =>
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
});
