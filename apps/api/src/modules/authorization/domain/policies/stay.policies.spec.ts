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
import type { ResourceFor } from '../resources';
import { userSubject, type UserSubject } from '../subject';
import { type STAY_POLICIES } from './stay.policies';

/**
 * RATE-001 to RATE-034, BOOK-001 to BOOK-044, NFR-026: who may keep a
 * unit's rates and calendar, who may quote, hold and book, and who may see,
 * cancel, amend, record or answer a booking. Every cell, for every kind of
 * caller.
 */

const NOW = new Date('2027-03-01T12:00:00.000Z');
const GUEST = '11111111-1111-4111-8111-111111111111';
const STRANGER = '22222222-2222-4222-8222-222222222222';
const HOST = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SELLER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function caller(
  userId: string,
  memberships: Array<[string, OrganizationRole]>,
  platformRoles: PlatformRole[] = [],
  impersonatorId: string | null = null,
): UserSubject {
  return userSubject({
    userId,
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

type StayAction = keyof typeof STAY_POLICIES;

const BOOKING = {
  type: 'booking',
  organizationId: SELLER,
  hostOrganizationId: HOST,
  guestUserId: GUEST,
} as const;

/** The host owns the unit; the seller listed it; the guest booked it. */
const RESOURCES: { [A in StayAction]: ResourceFor<A> } = {
  'cancellation_policy.create': { type: 'organization', id: HOST },
  'cancellation_policy.read': { type: 'organization', id: HOST },
  'rate_plan.create': { type: 'unit', organizationId: HOST },
  'rate_plan.read': { type: 'unit', organizationId: HOST },
  'rate_plan.update': { type: 'unit', organizationId: HOST },
  'availability.read': { type: 'unit', organizationId: HOST },
  'availability.update': { type: 'unit', organizationId: HOST },
  'tax_rule.manage': { type: 'platform_setting' },
  'tax_rule.read': { type: 'platform_setting' },
  'stay_quote.create': { type: 'listing', organizationId: SELLER },
  'stay_quote.read': { type: 'user', id: GUEST },
  'stay_hold.create': { type: 'user', id: GUEST },
  'stay_hold.read': { type: 'user', id: GUEST },
  'stay_hold.release': { type: 'user', id: GUEST },
  'booking.create': { type: 'user', id: GUEST },
  'booking.list_own': { type: 'user', id: GUEST },
  'booking.list': { type: 'organization', id: HOST },
  'booking.read': BOOKING,
  'booking.cancel': BOOKING,
  'booking.amend': BOOKING,
  'booking.record_stay': BOOKING,
  'booking.respond': BOOKING,
  'reconciliation.read': { type: 'platform_setting' },
};

const CALLERS = {
  guest: caller(GUEST, []),
  impersonatedGuest: caller(GUEST, [], [], STRANGER),
  stranger: caller(STRANGER, []),
  hostAdmin: caller(STRANGER, [[HOST, OrganizationRole.Administrator]]),
  hostAgent: caller(STRANGER, [[HOST, OrganizationRole.Agent]]),
  hostReadOnly: caller(STRANGER, [[HOST, OrganizationRole.ReadOnly]]),
  sellerAgent: caller(STRANGER, [[SELLER, OrganizationRole.Agent]]),
  otherAdmin: caller(STRANGER, [[OTHER, OrganizationRole.Administrator]]),
  support: caller(STRANGER, [], [PlatformRole.SupportAgent]),
  finance: caller(STRANGER, [], [PlatformRole.FinanceOperator]),
  platformAdmin: caller(STRANGER, [], [PlatformRole.Administrator]),
} as const;

type Outcome = 'allow' | 'deny';
const A = 'allow' as const;
const D = 'deny' as const;

// prettier-ignore
//                    guest  impGuest stranger hostAdmin hostAgent hostRO sellerAgent otherAdmin support finance platformAdmin
const MATRIX: { [K in StayAction]: readonly Outcome[] } = {
  'cancellation_policy.create': [D, D, D, A, D, D, D, D, D, D, D],
  'cancellation_policy.read':   [D, D, D, A, A, A, D, D, A, D, A],
  'rate_plan.create':           [D, D, D, A, D, D, D, D, D, D, D],
  'rate_plan.read':             [D, D, D, A, A, A, D, D, A, D, A],
  'rate_plan.update':           [D, D, D, A, D, D, D, D, D, D, D],
  'availability.read':          [D, D, D, A, A, A, D, D, A, D, A],
  'availability.update':        [D, D, D, A, A, D, D, D, D, D, D],
  'tax_rule.manage':            [D, D, D, D, D, D, D, D, D, A, A],
  'tax_rule.read':              [D, D, D, D, D, D, D, D, A, A, A],
  'stay_quote.create':          [A, D, A, A, A, A, A, A, A, A, A],
  'stay_quote.read':            [A, A, D, D, D, D, D, D, D, D, D],
  'stay_hold.create':           [A, D, D, D, D, D, D, D, D, D, D],
  'stay_hold.read':             [A, A, D, D, D, D, D, D, D, D, D],
  'stay_hold.release':          [A, D, D, D, D, D, D, D, D, D, D],
  'booking.create':             [A, D, D, D, D, D, D, D, D, D, D],
  'booking.list_own':           [A, A, D, D, D, D, D, D, D, D, D],
  'booking.list':               [D, D, D, A, A, A, D, D, A, D, A],
  'booking.read':               [A, A, D, A, A, A, A, D, A, A, A],
  'booking.cancel':             [A, D, D, A, A, D, A, D, D, D, A],
  'booking.amend':              [A, D, D, D, D, D, D, D, D, D, D],
  'booking.record_stay':        [D, D, D, A, A, D, A, D, D, D, D],
  // BOOK-044: the listing organization alone, not the unit's (the host).
  'booking.respond':            [D, D, D, D, D, D, A, D, D, D, D],
  'reconciliation.read':        [D, D, D, D, D, D, D, D, D, A, A],
};

describe('stay policies (RATE, BOOK, NFR-026)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as StayAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    const decision = evaluate(CALLERS[who], action as Action, RESOURCES[action] as never, NOW);
    expect(decision.allowed ? 'allow' : 'deny').toBe(expected);
  });

  it('tells a stranger a booking does not exist, rather than that it is not theirs', () => {
    const actions = [
      'booking.read',
      'booking.cancel',
      'booking.amend',
      'booking.record_stay',
      'booking.respond',
    ] as const;
    for (const action of actions) {
      expect(evaluate(CALLERS.stranger, action, BOOKING, NOW)).toMatchObject({
        allowed: false,
        concealExistence: true,
      });
    }
  });

  it('refuses openly anyone who may see the booking but not make that change', () => {
    const refusals = [
      [CALLERS.hostReadOnly, 'booking.cancel'],
      [CALLERS.support, 'booking.cancel'],
      [CALLERS.finance, 'booking.cancel'],
      [CALLERS.hostAdmin, 'booking.amend'],
      [CALLERS.guest, 'booking.record_stay'],
      [CALLERS.guest, 'booking.respond'],
      [CALLERS.hostAdmin, 'booking.respond'],
      [CALLERS.platformAdmin, 'booking.respond'],
    ] as const;
    for (const [who, action] of refusals) {
      expect(evaluate(who, action, BOOKING, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.NotPermitted,
        concealExistence: false,
      });
    }
  });

  it('lets support see as the guest, never act as the guest (ADM-003)', () => {
    for (const action of ['booking.cancel', 'booking.amend'] as const) {
      expect(evaluate(CALLERS.impersonatedGuest, action, BOOKING, NOW)).toMatchObject({
        allowed: false,
        reason: DenialReason.ImpersonationForbidden,
      });
    }
    expect(evaluate(CALLERS.impersonatedGuest, 'booking.read', BOOKING, NOW)).toEqual({
      allowed: true,
    });
  });
});
