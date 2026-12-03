import {
  AssuranceLevel,
  AuthenticationMethod,
  OrganizationRole,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { Action } from '../actions';
import { DenialReason } from '../decision';
import { evaluate } from '../evaluate';
import type { ResourceFor } from '../resources';
import { userSubject, type UserSubject } from '../subject';
import { type ORGANIZATION_POLICIES } from './organization.policies';

/**
 * ORG-001 to ORG-015, NFR-026: every organization action against every kind
 * of caller. An outsider never learns the resource exists; a member without
 * the role is refused openly; staff reach only what their role is for.
 */
const NOW = new Date('2026-06-01T12:00:00.000Z');
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ME = '11111111-1111-4111-8111-111111111111';
const SOMEONE = '22222222-2222-4222-8222-222222222222';

const singleFactor = {
  assuranceLevel: AssuranceLevel.SingleFactor,
  methods: [AuthenticationMethod.Password],
  authenticatedAt: NOW,
  stepUpAt: null,
};
const multiFactor = {
  assuranceLevel: AssuranceLevel.MultiFactor,
  methods: [AuthenticationMethod.Password, AuthenticationMethod.Totp],
  authenticatedAt: NOW,
  stepUpAt: null,
};

function caller(
  role: OrganizationRole | null,
  options: {
    platformRoles?: PlatformRole[];
    organizationId?: string;
    impersonatorId?: string;
  } = {},
): UserSubject {
  return userSubject({
    userId: ME,
    sessionId: '44444444-4444-4444-8444-444444444444',
    userStatus: UserStatus.Active,
    assignedPlatformRoles: options.platformRoles ?? [],
    memberships: role ? [{ organizationId: options.organizationId ?? ORG, role }] : [],
    authentication: options.platformRoles ? multiFactor : singleFactor,
    impersonatorId: options.impersonatorId ?? null,
  });
}

type OrgAction = keyof typeof ORGANIZATION_POLICIES;

/** Each action on a resource of ORG concerning SOMEONE else, or the caller for their own things. */
const RESOURCES: { [A in OrgAction]: ResourceFor<A> } = {
  'organization.create': { type: 'user', id: ME },
  'organization.read': { type: 'organization', id: ORG },
  'organization.notices.read': { type: 'organization', id: ORG },
  'organization.suspend': { type: 'organization', id: ORG },
  'organization.reinstate': { type: 'organization', id: ORG },
  'organization.close': { type: 'organization', id: ORG },
  'membership.list': { type: 'organization', id: ORG },
  'membership.change_role': {
    type: 'organization_membership',
    organizationId: ORG,
    userId: SOMEONE,
    role: OrganizationRole.Agent,
  },
  'membership.remove': {
    type: 'organization_membership',
    organizationId: ORG,
    userId: SOMEONE,
    role: OrganizationRole.Agent,
  },
  'invitation.create': { type: 'organization', id: ORG },
  'invitation.revoke': {
    type: 'organization_invitation',
    organizationId: ORG,
    isAddressedToSubject: false,
  },
  'invitation.list_own': { type: 'user', id: ME },
  'invitation.accept': {
    type: 'organization_invitation',
    organizationId: ORG,
    isAddressedToSubject: true,
  },
  'agent_profile.write': { type: 'agent_profile', organizationId: ORG, userId: SOMEONE },
  'branch.create': { type: 'organization', id: ORG },
  'branch.list': { type: 'organization', id: ORG },
  'organization_logo.update': { type: 'organization', id: ORG },
  'organization_logo.remove': { type: 'organization', id: ORG },
};

type Outcome = 'allow' | 'conceal' | 'refuse';

/** Expected outcome per caller, per action. */
const MATRIX: { [A in OrgAction]: Record<string, Outcome> } = {
  'organization.create': {
    outsider: 'allow',
    agent: 'allow',
    admin: 'allow',
    otherAdmin: 'allow',
    support: 'allow',
    officer: 'allow',
    moderator: 'allow',
    platformAdmin: 'allow',
  },
  'organization.read': {
    outsider: 'conceal',
    agent: 'allow',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'allow',
    officer: 'allow',
    moderator: 'conceal',
    platformAdmin: 'allow',
  },
  'organization.notices.read': {
    outsider: 'conceal',
    agent: 'allow',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'conceal',
    officer: 'conceal',
    moderator: 'conceal',
    platformAdmin: 'conceal',
  },
  'organization.suspend': {
    outsider: 'refuse',
    agent: 'refuse',
    admin: 'refuse',
    otherAdmin: 'refuse',
    support: 'allow',
    officer: 'refuse',
    moderator: 'refuse',
    platformAdmin: 'allow',
  },
  'organization.reinstate': {
    outsider: 'refuse',
    agent: 'refuse',
    admin: 'refuse',
    otherAdmin: 'refuse',
    support: 'allow',
    officer: 'refuse',
    moderator: 'refuse',
    platformAdmin: 'allow',
  },
  'organization.close': {
    outsider: 'refuse',
    agent: 'refuse',
    admin: 'refuse',
    otherAdmin: 'refuse',
    support: 'refuse',
    officer: 'refuse',
    moderator: 'refuse',
    platformAdmin: 'allow',
  },
  'membership.list': {
    outsider: 'conceal',
    agent: 'allow',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'allow',
    officer: 'allow',
    moderator: 'conceal',
    platformAdmin: 'allow',
  },
  'membership.change_role': {
    outsider: 'conceal',
    agent: 'refuse',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'conceal',
    officer: 'conceal',
    moderator: 'conceal',
    platformAdmin: 'allow',
  },
  'membership.remove': {
    outsider: 'conceal',
    agent: 'refuse',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'allow',
    officer: 'conceal',
    moderator: 'conceal',
    platformAdmin: 'allow',
  },
  'invitation.create': {
    outsider: 'conceal',
    agent: 'refuse',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'conceal',
    officer: 'conceal',
    moderator: 'conceal',
    platformAdmin: 'conceal',
  },
  'invitation.revoke': {
    outsider: 'conceal',
    agent: 'refuse',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'conceal',
    officer: 'conceal',
    moderator: 'conceal',
    platformAdmin: 'conceal',
  },
  'invitation.list_own': {
    outsider: 'allow',
    agent: 'allow',
    admin: 'allow',
    otherAdmin: 'allow',
    support: 'allow',
    officer: 'allow',
    moderator: 'allow',
    platformAdmin: 'allow',
  },
  'invitation.accept': {
    outsider: 'allow',
    agent: 'allow',
    admin: 'allow',
    otherAdmin: 'allow',
    support: 'allow',
    officer: 'allow',
    moderator: 'allow',
    platformAdmin: 'allow',
  },
  'agent_profile.write': {
    outsider: 'conceal',
    agent: 'refuse',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'conceal',
    officer: 'conceal',
    moderator: 'conceal',
    platformAdmin: 'conceal',
  },
  'branch.create': {
    outsider: 'conceal',
    agent: 'refuse',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'conceal',
    officer: 'conceal',
    moderator: 'conceal',
    platformAdmin: 'conceal',
  },
  'branch.list': {
    outsider: 'conceal',
    agent: 'allow',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'allow',
    officer: 'allow',
    moderator: 'conceal',
    platformAdmin: 'allow',
  },
  'organization_logo.update': {
    outsider: 'conceal',
    agent: 'refuse',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'conceal',
    officer: 'conceal',
    moderator: 'conceal',
    platformAdmin: 'conceal',
  },
  'organization_logo.remove': {
    outsider: 'conceal',
    agent: 'refuse',
    admin: 'allow',
    otherAdmin: 'conceal',
    support: 'conceal',
    officer: 'conceal',
    moderator: 'conceal',
    platformAdmin: 'conceal',
  },
};

const CALLERS: Record<string, UserSubject> = {
  outsider: caller(null),
  agent: caller(OrganizationRole.Agent),
  admin: caller(OrganizationRole.Administrator),
  otherAdmin: caller(OrganizationRole.Administrator, { organizationId: OTHER_ORG }),
  support: caller(null, { platformRoles: [PlatformRole.SupportAgent] }),
  officer: caller(null, { platformRoles: [PlatformRole.VerificationOfficer] }),
  moderator: caller(null, { platformRoles: [PlatformRole.Moderator] }),
  platformAdmin: caller(null, { platformRoles: [PlatformRole.Administrator] }),
};

function outcomeOf<A extends OrgAction>(subject: UserSubject, action: A): Outcome {
  const decision = evaluate(subject, action as Action, RESOURCES[action] as never, NOW);
  if (decision.allowed) {
    return 'allow';
  }
  return decision.concealExistence ? 'conceal' : 'refuse';
}

describe('organization policies (ORG-001 to ORG-015, NFR-026)', () => {
  const cells = (Object.keys(MATRIX) as OrgAction[]).flatMap((action) =>
    Object.entries(MATRIX[action]).map(([who, expected]) => [action, who, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    expect(outcomeOf(CALLERS[who]!, action)).toBe(expected);
  });

  it('lets a member leave, and keep their own licence details, without the administrator role', () => {
    const agent = caller(OrganizationRole.Agent);
    expect(
      evaluate(
        agent,
        Action.MembershipRemove,
        { ...RESOURCES['membership.remove'], userId: ME },
        NOW,
      ),
    ).toEqual({ allowed: true });
    expect(
      evaluate(
        agent,
        Action.AgentProfileWrite,
        { ...RESOURCES['agent_profile.write'], userId: ME },
        NOW,
      ),
    ).toEqual({ allowed: true });
  });

  it('hides an invitation addressed to someone else', () => {
    expect(
      evaluate(
        caller(null),
        Action.InvitationAccept,
        { ...RESOURCES['invitation.accept'], isAddressedToSubject: false },
        NOW,
      ),
    ).toMatchObject({ allowed: false, concealExistence: true });
  });

  it('refuses every change to an impersonating support agent', () => {
    const impersonated = caller(OrganizationRole.Administrator, { impersonatorId: SOMEONE });
    for (const action of [
      Action.MembershipChangeRole,
      Action.MembershipRemove,
      Action.InvitationCreate,
      Action.InvitationRevoke,
      Action.InvitationAccept,
      Action.AgentProfileWrite,
      Action.BranchCreate,
      Action.OrganizationCreate,
    ] as const) {
      expect(evaluate(impersonated, action, RESOURCES[action] as never, NOW)).toMatchObject({
        allowed: false,
      });
    }
  });

  it('holds a staff role inert in a password-only session', () => {
    const passwordOnly = userSubject({
      ...CALLERS.support!,
      assignedPlatformRoles: [PlatformRole.SupportAgent],
      authentication: singleFactor,
    });
    expect(
      evaluate(passwordOnly, Action.OrganizationSuspend, RESOURCES['organization.suspend'], NOW),
    ).toMatchObject({ allowed: false, reason: DenialReason.MfaEnrolmentRequired });
  });
});
