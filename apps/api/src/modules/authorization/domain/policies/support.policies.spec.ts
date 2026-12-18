import {
  AssuranceLevel,
  AuthenticationMethod,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { evaluate } from '../evaluate';
import type { SupportCaseResource } from '../resources';
import { userSubject, type UserSubject } from '../subject';

/**
 * ADM-024: who reads, answers, annotates and moves a support case. Its
 * requester reads and answers their own; support staff every case, but never
 * annotate or move their own; nobody impersonating writes anything.
 */
const NOW = new Date('2026-06-01T12:00:00.000Z');
const REQUESTER = '11111111-1111-4111-8111-111111111111';
const STRANGER = '22222222-2222-4222-8222-222222222222';
const STAFF = '33333333-3333-4333-8333-333333333333';
const SUPPORT_AGENT = '55555555-5555-4555-8555-555555555555';

function caller(
  userId: string,
  platformRoles: PlatformRole[] = [],
  impersonatorId: string | null = null,
): UserSubject {
  return userSubject({
    userId,
    sessionId: '44444444-4444-4444-8444-444444444444',
    userStatus: UserStatus.Active,
    assignedPlatformRoles: platformRoles,
    memberships: [],
    impersonatorId,
    authentication: {
      assuranceLevel: AssuranceLevel.MultiFactor,
      methods: [AuthenticationMethod.Password, AuthenticationMethod.Totp],
      authenticatedAt: NOW,
      stepUpAt: null,
    },
  });
}

const CASE: SupportCaseResource = { type: 'support_case', requesterId: REQUESTER };

const CALLERS = {
  stranger: caller(STRANGER),
  requester: caller(REQUESTER),
  moderator: caller(STAFF, [PlatformRole.Moderator]),
  support: caller(SUPPORT_AGENT, [PlatformRole.SupportAgent]),
  administrator: caller(STAFF, [PlatformRole.Administrator]),
  impersonatedRequester: caller(REQUESTER, [], SUPPORT_AGENT),
} as const;

type CaseAction =
  | 'support_case.read'
  | 'support_case.reply'
  | 'support_case.note'
  | 'support_case.manage'
  | 'support_case_queue.read';

const A = true;
const R = false;
//                         stranger requester moderator support administrator impersonatedRequester
const MATRIX: { [K in CaseAction]: readonly boolean[] } = {
  'support_case.read': [R, A, R, A, A, A],
  'support_case.reply': [R, A, R, A, A, R],
  'support_case.note': [R, R, R, A, A, R],
  'support_case.manage': [R, R, R, A, A, R],
  'support_case_queue.read': [R, R, R, A, A, R],
};

describe('support cases (ADM-024)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as CaseAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    const resource = action === 'support_case_queue.read' ? { type: 'platform_setting' } : CASE;
    expect(evaluate(CALLERS[who], action, resource as never, NOW).allowed).toBe(expected);
  });

  it('lets anyone open a case as themselves, never for someone else, and never while impersonated', () => {
    for (const who of [CALLERS.stranger, CALLERS.requester, CALLERS.support]) {
      expect(
        evaluate(who, 'support_case.open', { type: 'user', id: who.userId }, NOW).allowed,
      ).toBe(true);
      expect(evaluate(who, 'support_case.open', { type: 'user', id: STAFF }, NOW).allowed).toBe(
        false,
      );
    }
    expect(
      evaluate(
        CALLERS.impersonatedRequester,
        'support_case.open',
        { type: 'user', id: REQUESTER },
        NOW,
      ).allowed,
    ).toBe(false);
  });

  it('treats a member of staff with a case of their own as its requester', () => {
    const own: SupportCaseResource = { type: 'support_case', requesterId: SUPPORT_AGENT };
    const agent = CALLERS.support;
    expect(evaluate(agent, 'support_case.read', own, NOW).allowed).toBe(true);
    expect(evaluate(agent, 'support_case.reply', own, NOW).allowed).toBe(true);
    expect(evaluate(agent, 'support_case.note', own, NOW).allowed).toBe(false);
    expect(evaluate(agent, 'support_case.manage', own, NOW).allowed).toBe(false);
  });

  it('hides a case from anyone it is not for, rather than refusing them openly', () => {
    const decision = evaluate(CALLERS.stranger, 'support_case.read', CASE, NOW);
    expect(decision.allowed).toBe(false);
    expect(!decision.allowed && decision.concealExistence).toBe(true);
  });
});
