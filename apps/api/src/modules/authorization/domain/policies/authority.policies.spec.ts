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
import { type AUTHORITY_POLICIES } from './authority.policies';

/**
 * ORG-016 to ORG-028, NFR-026: mandates are visible to both parties and to
 * nobody else; the owner revises and revokes, the holder accepts.
 */
const NOW = new Date('2026-06-01T12:00:00.000Z');
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AGENCY = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const STRANGER_ORG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function caller(
  memberships: Array<[string, OrganizationRole]>,
  platformRoles: PlatformRole[] = [],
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
  });
}

type AuthorityAction = keyof typeof AUTHORITY_POLICIES;
const MANDATE = {
  type: 'mandate',
  grantingOrganizationId: OWNER,
  receivingOrganizationId: AGENCY,
} as const;
const RESOURCES: { [A in AuthorityAction]: ResourceFor<A> } = {
  'mandate.grant': { type: 'organization', id: OWNER },
  'mandate.read': MANDATE,
  'mandate.accept': MANDATE,
  'mandate.revise': MANDATE,
  'mandate.revoke': MANDATE,
  'commercial_terms.read': { type: 'organization', id: AGENCY },
  'commercial_terms.set': { type: 'organization', id: AGENCY },
  'authority.read': { type: 'organization', id: AGENCY },
};

const CALLERS = {
  ownerAdmin: caller([[OWNER, OrganizationRole.Administrator]]),
  ownerAgent: caller([[OWNER, OrganizationRole.Agent]]),
  agencyAdmin: caller([[AGENCY, OrganizationRole.Administrator]]),
  agencyFinance: caller([[AGENCY, OrganizationRole.Finance]]),
  stranger: caller([[STRANGER_ORG, OrganizationRole.Administrator]]),
  finance: caller([], [PlatformRole.FinanceOperator]),
  moderator: caller([], [PlatformRole.Moderator]),
} as const;

type Outcome = 'allow' | 'conceal' | 'refuse';
const A = 'allow' as const;
const C = 'conceal' as const;
const R = 'refuse' as const;

//                       ownerAdmin ownerAgent agencyAdmin agencyFinance stranger finance moderator
const MATRIX: { [K in AuthorityAction]: readonly Outcome[] } = {
  'mandate.grant': [A, R, C, C, C, C, C],
  'mandate.read': [A, A, A, A, C, C, C],
  'mandate.accept': [R, R, A, R, C, C, C],
  'mandate.revise': [A, R, R, R, C, C, C],
  'mandate.revoke': [A, R, R, R, C, C, C],
  'commercial_terms.read': [C, C, A, A, C, A, C],
  'commercial_terms.set': [R, R, R, R, R, A, R],
  'authority.read': [C, C, A, A, C, C, C],
};

describe('authority policies (ORG-016 to ORG-028, NFR-026)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as AuthorityAction[]).flatMap((action) =>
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
