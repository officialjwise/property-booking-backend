import {
  AssuranceLevel,
  AuthenticationMethod,
  OrganizationRole,
  PartnerScope,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { ALL_ACTIONS, Action } from './actions';
import { DenialReason } from './decision';
import { evaluate } from './evaluate';
import type { ResourceFor } from './resources';
import {
  STEP_UP_ACTIONS,
  STEP_UP_WINDOW_SECONDS,
  isStepUpFresh,
  stepUpValidUntil,
} from './step-up';
import {
  ANONYMOUS,
  holdsEffectiveRole,
  holdsInertRole,
  userSubject,
  type PartnerSubject,
  type Subject,
  type UserSubject,
} from './subject';

/**
 * ADM-003 and NFR-026, at the level where they are cheapest to prove: the
 * decision function, over the full matrix of subject kinds, relationships to
 * the resource and actions. The end-to-end suite repeats the important cells
 * over HTTP; this file is where every cell is covered.
 */

const NOW = new Date('2026-06-01T12:00:00.000Z');
const OWNER = '11111111-1111-4111-8111-111111111111';
const STRANGER = '22222222-2222-4222-8222-222222222222';
const COLLEAGUE = '33333333-3333-4333-8333-333333333333';
const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION = '44444444-4444-4444-8444-444444444444';

function user(
  userId: string,
  overrides: Partial<Parameters<typeof userSubject>[0]> = {},
): UserSubject {
  return userSubject({
    userId,
    sessionId: SESSION,
    userStatus: UserStatus.Active,
    assignedPlatformRoles: [],
    memberships: [],
    authentication: {
      assuranceLevel: AssuranceLevel.SingleFactor,
      methods: [AuthenticationMethod.Password],
      authenticatedAt: new Date(NOW.getTime() - 3_600_000),
      stepUpAt: null,
    },
    ...overrides,
  });
}

const multiFactor = {
  assuranceLevel: AssuranceLevel.MultiFactor,
  methods: [AuthenticationMethod.Password, AuthenticationMethod.Totp],
  authenticatedAt: new Date(NOW.getTime() - 3_600_000),
  stepUpAt: null,
};

const partner: PartnerSubject = {
  kind: 'partner',
  partnerId: '55555555-5555-4555-8555-555555555555',
  scopes: [PartnerScope.ListingsRead],
};

/** Every resource in its "belongs to OWNER" form, keyed by action. */
function ownersResource<A extends Action>(action: A): ResourceFor<A> {
  const resources: { [K in Action]: ResourceFor<K> } = {
    'profile.read': { type: 'user', id: OWNER },
    'profile.update': { type: 'user', id: OWNER },
    'session.list': { type: 'user', id: OWNER },
    'session.revoke': { type: 'session', id: SESSION, ownerId: OWNER },
    'session.step_up': { type: 'session', id: SESSION, ownerId: OWNER },
    'credential.change': { type: 'user', id: OWNER },
    'personal_data.export': { type: 'user', id: OWNER },
  };
  return resources[action];
}

/** Signed in a minute ago: inside the step-up window. */
const freshly = {
  assuranceLevel: AssuranceLevel.SingleFactor,
  methods: [AuthenticationMethod.Password],
  authenticatedAt: new Date(NOW.getTime() - 60_000),
  stepUpAt: null,
};

describe('authorization decision (ADM-003, NFR-026)', () => {
  describe.each(ALL_ACTIONS)('%s on the owner’s resource', (action) => {
    const resource = ownersResource(action);

    it('is allowed for the owner, freshly authenticated', () => {
      expect(evaluate(user(OWNER, { authentication: freshly }), action, resource, NOW)).toEqual({
        allowed: true,
      });
    });

    it(
      STEP_UP_ACTIONS.has(action)
        ? 'needs a fresh step-up from an owner who signed in long ago'
        : 'needs no step-up from an owner who signed in long ago',
      () => {
        expect(evaluate(user(OWNER), action, resource, NOW)).toEqual(
          STEP_UP_ACTIONS.has(action)
            ? { allowed: false, reason: DenialReason.StepUpRequired, concealExistence: false }
            : { allowed: true },
        );
      },
    );

    it('is unauthenticated for an anonymous caller', () => {
      expect(evaluate(ANONYMOUS, action, resource, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.Unauthenticated,
      });
    });

    it('is concealed from another user', () => {
      expect(evaluate(user(STRANGER), action, resource, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.NotPermitted,
        concealExistence: true,
      });
    });

    it('is concealed from another organization’s administrator', () => {
      const otherOrgAdmin = user(STRANGER, {
        memberships: [{ organizationId: ORG_B, role: OrganizationRole.Administrator }],
      });
      expect(evaluate(otherOrgAdmin, action, resource, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    });

    it('is concealed even from an administrator of the owner’s own organization', () => {
      // Organization roles govern organization resources. They never reach
      // into a member's personal account, sessions or factors.
      const sameOrgAdmin = user(COLLEAGUE, {
        memberships: [{ organizationId: ORG_A, role: OrganizationRole.Administrator }],
      });
      expect(evaluate(sameOrgAdmin, action, resource, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    });

    it('is concealed from platform staff acting on someone else’s account', () => {
      const administrator = user(STRANGER, {
        assignedPlatformRoles: [PlatformRole.Administrator, PlatformRole.SupportAgent],
        authentication: multiFactor,
      });
      expect(evaluate(administrator, action, resource, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    });

    it('is refused to a partner without revealing the resource', () => {
      expect(evaluate(partner, action, resource, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    });
  });

  describe('impersonation', () => {
    const impersonated = user(OWNER, { impersonatorId: STRANGER });

    it.each([Action.ProfileRead, Action.SessionList])('still allows %s', (action) => {
      expect(evaluate(impersonated, action, ownersResource(action), NOW)).toEqual({
        allowed: true,
      });
    });

    it.each([
      Action.ProfileUpdate,
      Action.SessionRevoke,
      Action.SessionStepUp,
      Action.CredentialChange,
      Action.PersonalDataExport,
    ])('refuses %s: support may look, never act as the person', (action) => {
      expect(evaluate(impersonated, action, ownersResource(action), NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.ImpersonationForbidden,
        concealExistence: false,
      });
    });
  });

  it('refuses a resource of the wrong type rather than coercing it', () => {
    const wrong = { type: 'user', id: OWNER } as unknown as ResourceFor<'session.revoke'>;

    expect(evaluate(user(OWNER), Action.SessionRevoke, wrong, NOW)).toMatchObject({
      allowed: false,
      reason: DenialReason.ResourceMismatch,
    });
  });

  it('covers every action in the catalogue', () => {
    // A new action without a matrix entry fails to compile in ownersResource;
    // this guards the runtime list against drifting from the type.
    expect(new Set(ALL_ACTIONS)).toEqual(new Set(Object.values(Action)));
  });
});

describe('effective platform roles (ACC-025, ADM-002)', () => {
  it('grants staff roles only in a multi-factor session', () => {
    const passwordOnly = user(OWNER, { assignedPlatformRoles: [PlatformRole.Administrator] });
    const twoFactor = user(OWNER, {
      assignedPlatformRoles: [PlatformRole.Administrator],
      authentication: multiFactor,
    });

    expect(passwordOnly.platformRoles).toEqual([]);
    expect(holdsEffectiveRole(passwordOnly, [PlatformRole.Administrator])).toBe(false);
    expect(holdsInertRole(passwordOnly, [PlatformRole.Administrator])).toBe(true);

    expect(twoFactor.platformRoles).toEqual([PlatformRole.Administrator]);
    expect(holdsEffectiveRole(twoFactor, [PlatformRole.Administrator])).toBe(true);
    expect(holdsInertRole(twoFactor, [PlatformRole.Administrator])).toBe(false);
  });

  it('reports neither for a role not held at all', () => {
    const plain = user(OWNER, { authentication: multiFactor });

    expect(holdsEffectiveRole(plain, [PlatformRole.Moderator])).toBe(false);
    expect(holdsInertRole(plain, [PlatformRole.Moderator])).toBe(false);
  });

  it('freezes the subject so a handler cannot grant itself a role', () => {
    // Deliberately defeating the readonly type to prove the runtime freeze.
    const subject = user(OWNER) as unknown as { platformRoles: PlatformRole[] };

    expect(() => subject.platformRoles.push(PlatformRole.Administrator)).toThrow(TypeError);
  });
});

describe('step-up freshness (ACC-029)', () => {
  const signedIn = (minutesAgo: number, stepUpMinutesAgo: number | null): Subject =>
    user(OWNER, {
      authentication: {
        assuranceLevel: AssuranceLevel.SingleFactor,
        methods: [AuthenticationMethod.Password],
        authenticatedAt: new Date(NOW.getTime() - minutesAgo * 60_000),
        stepUpAt:
          stepUpMinutesAgo === null ? null : new Date(NOW.getTime() - stepUpMinutesAgo * 60_000),
      },
    });

  it('counts a fresh sign-in as a step-up', () => {
    expect(isStepUpFresh(signedIn(1, null) as UserSubject, NOW)).toBe(true);
  });

  it('expires at exactly the window boundary, and not a millisecond later', () => {
    const subject = signedIn(STEP_UP_WINDOW_SECONDS / 60, null) as UserSubject;

    expect(isStepUpFresh(subject, NOW)).toBe(true);
    expect(isStepUpFresh(subject, new Date(NOW.getTime() + 1))).toBe(false);
  });

  it('uses the later of the sign-in and the last step-up', () => {
    const subject = signedIn(120, 2) as UserSubject;

    expect(isStepUpFresh(subject, NOW)).toBe(true);
    expect(stepUpValidUntil(subject).toISOString()).toBe('2026-06-01T12:03:00.000Z');
  });

  it('is stale long after sign-in with no step-up since', () => {
    expect(isStepUpFresh(signedIn(30, null) as UserSubject, NOW)).toBe(false);
  });

  it('is required for exactly the operations ACC-029 and ASVS 3.3.4 name', () => {
    expect([...STEP_UP_ACTIONS].sort()).toEqual([
      Action.CredentialChange,
      Action.PersonalDataExport,
      Action.SessionRevoke,
    ]);
  });

  it('is never asked of someone who could not act anyway: concealment comes first', () => {
    for (const action of STEP_UP_ACTIONS) {
      expect(evaluate(user(STRANGER), action, ownersResource(action), NOW)).toMatchObject({
        reason: DenialReason.NotPermitted,
        concealExistence: true,
      });
    }
  });

  it('applies to no action that has no step-up requirement', () => {
    for (const action of ALL_ACTIONS) {
      if (!STEP_UP_ACTIONS.has(action)) {
        expect(evaluate(signedIn(600, null), action, ownersResource(action), NOW)).toEqual({
          allowed: true,
        });
      }
    }
  });
});
