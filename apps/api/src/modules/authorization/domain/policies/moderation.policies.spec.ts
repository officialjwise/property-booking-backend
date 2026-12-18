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
import { type MODERATION_POLICIES } from './moderation.policies';

/**
 * TRU-026 to TRU-033, NFR-026: every moderation action against every kind of
 * caller. Moderators, and nobody else on the platform, work the queue; the
 * organization sees its decisions and its administrators appeal; the
 * moderator who decided never decides the appeal.
 */
const NOW = new Date('2026-06-01T12:00:00.000Z');
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CALLER = '11111111-1111-4111-8111-111111111111';
const ANOTHER_MODERATOR = '22222222-2222-4222-8222-222222222222';

function caller(
  role: OrganizationRole | null,
  platformRoles: PlatformRole[] = [],
  impersonatorId: string | null = null,
): UserSubject {
  return userSubject({
    userId: CALLER,
    sessionId: '44444444-4444-4444-8444-444444444444',
    userStatus: UserStatus.Active,
    assignedPlatformRoles: platformRoles,
    memberships: role ? [{ organizationId: ORG, role }] : [],
    impersonatorId,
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

type ModerationAction = keyof typeof MODERATION_POLICIES;
const RESOURCES: { [A in ModerationAction]: ResourceFor<A> } = {
  'content.report': { type: 'moderated_content', organizationId: ORG },
  'moderation_queue.read': { type: 'work_queue', queue: 'moderation' },
  'moderation_flag.read': { type: 'moderation_flag', organizationId: ORG },
  'moderation_flag.claim': { type: 'moderation_flag', organizationId: ORG },
  'moderation_flag.decide': { type: 'moderation_flag', organizationId: ORG },
  'moderation.take_down': { type: 'moderated_content', organizationId: ORG },
  'moderation_decision.list': { type: 'organization', id: ORG },
  'moderation_appeal.create': { type: 'moderation_decision', organizationId: ORG },
  'moderation_appeal.decide': {
    type: 'moderation_appeal',
    organizationId: ORG,
    originalDeciderId: ANOTHER_MODERATOR,
  },
};

const CALLERS = {
  outsider: caller(null),
  member: caller(OrganizationRole.Agent),
  admin: caller(OrganizationRole.Administrator),
  moderator: caller(null, [PlatformRole.Moderator]),
  officer: caller(null, [PlatformRole.VerificationOfficer]),
  platformAdmin: caller(null, [PlatformRole.Administrator]),
  support: caller(null, [PlatformRole.SupportAgent]),
  impersonatedAdmin: caller(OrganizationRole.Administrator, [], ANOTHER_MODERATOR),
} as const;

type Outcome = 'allow' | 'conceal' | 'refuse';
const A = 'allow' as const;
const C = 'conceal' as const;
const R = 'refuse' as const;

//                             outsider member admin moderator officer platformAdmin support impersonated
const MATRIX: { [K in ModerationAction]: readonly Outcome[] } = {
  'content.report': [A, A, A, A, A, A, A, R],
  'moderation_queue.read': [R, R, R, A, R, R, R, R],
  'moderation_flag.read': [R, R, R, A, R, R, R, R],
  'moderation_flag.claim': [R, R, R, A, R, R, R, R],
  'moderation_flag.decide': [R, R, R, A, R, R, R, R],
  // ADM-019: a moderator or a platform administrator, at once and in person.
  'moderation.take_down': [R, R, R, A, R, A, R, R],
  'moderation_decision.list': [C, A, A, A, C, C, C, A],
  'moderation_appeal.create': [C, R, A, C, C, C, C, R],
  'moderation_appeal.decide': [R, R, R, A, R, R, R, R],
};

describe('moderation policies (TRU-026 to TRU-033)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as ModerationAction[]).flatMap((action) =>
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

  it('refuses the moderator who made a decision the appeal against it (TRU-030)', () => {
    const decider = userSubject({
      ...caller(null, [PlatformRole.Moderator]),
      userId: ANOTHER_MODERATOR,
    });
    const decision = evaluate(
      decider,
      'moderation_appeal.decide',
      RESOURCES['moderation_appeal.decide'],
      NOW,
    );
    expect(decision).toMatchObject({ allowed: false, concealExistence: false });
  });

  it('gives a moderator nothing on verification or its evidence (SRS 3.1, INV-D7)', () => {
    const verificationActions: Action[] = [
      'verification_case.read',
      'verification_evidence.list',
      'verification_evidence.access',
      'verification_queue.read',
      'verification_case.claim',
      'verification_case.decide',
    ];
    for (const action of verificationActions) {
      const resource =
        action === 'verification_queue.read'
          ? ({ type: 'work_queue', queue: 'verification' } as const)
          : ({ type: 'verification_case', organizationId: ORG } as const);
      expect(evaluate(CALLERS.moderator, action, resource as never, NOW).allowed).toBe(false);
    }
  });

  it('refuses an anonymous caller and a partner every moderation action', () => {
    for (const action of Object.keys(MATRIX) as ModerationAction[]) {
      expect(
        evaluate({ kind: 'anonymous' }, action as Action, RESOURCES[action] as never, NOW).allowed,
      ).toBe(false);
      expect(
        evaluate(
          { kind: 'partner', partnerId: CALLER, scopes: [] },
          action as Action,
          RESOURCES[action] as never,
          NOW,
        ),
      ).toMatchObject({ allowed: false, concealExistence: true });
    }
  });
});
