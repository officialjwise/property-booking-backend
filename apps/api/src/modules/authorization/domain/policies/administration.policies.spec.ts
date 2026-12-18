import {
  AssuranceLevel,
  AuthenticationMethod,
  OrganizationRole,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { evaluate } from '../evaluate';
import type { ResourceFor } from '../resources';
import { userSubject, type UserSubject } from '../subject';

/**
 * ACC-030: who may ask for a reset of someone's two-step verification, who
 * may complete one, and who may refuse one. Asking is an enforcer's, under
 * a suspension's rules; completing is a second administrator's, never the
 * asker's and never the person's own; nobody impersonating does any of it.
 */
const NOW = new Date('2026-06-01T12:00:00.000Z');
const CALLER = '11111111-1111-4111-8111-111111111111';
const PERSON = '22222222-2222-4222-8222-222222222222';
const ASKER = '33333333-3333-4333-8333-333333333333';
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function caller(
  platformRoles: PlatformRole[] = [],
  options: { impersonatorId?: string; userId?: string; organizationRole?: OrganizationRole } = {},
): UserSubject {
  return userSubject({
    userId: options.userId ?? CALLER,
    sessionId: '44444444-4444-4444-8444-444444444444',
    userStatus: UserStatus.Active,
    assignedPlatformRoles: platformRoles,
    memberships: options.organizationRole
      ? [{ organizationId: ORG, role: options.organizationRole }]
      : [],
    impersonatorId: options.impersonatorId ?? null,
    authentication: {
      assuranceLevel: AssuranceLevel.MultiFactor,
      methods: [AuthenticationMethod.Password, AuthenticationMethod.Totp],
      authenticatedAt: NOW,
      stepUpAt: null,
    },
  });
}

type ResetAction =
  'mfa_reset.request' | 'mfa_reset.approve' | 'mfa_reset.refuse' | 'mfa_reset.read';
const RESOURCES: { [A in ResetAction]: ResourceFor<A> } = {
  'mfa_reset.request': { type: 'managed_account', id: PERSON, platformRoles: [] },
  'mfa_reset.approve': {
    type: 'mfa_reset_request',
    userId: PERSON,
    requestedBy: ASKER,
    platformRoles: [],
  },
  'mfa_reset.refuse': {
    type: 'mfa_reset_request',
    userId: PERSON,
    requestedBy: ASKER,
    platformRoles: [],
  },
  'mfa_reset.read': { type: 'platform_setting' },
};

const CALLERS = {
  plain: caller(),
  organizationAdmin: caller([], { organizationRole: OrganizationRole.Administrator }),
  moderator: caller([PlatformRole.Moderator]),
  support: caller([PlatformRole.SupportAgent]),
  administrator: caller([PlatformRole.Administrator]),
  impersonating: caller([PlatformRole.Administrator], { impersonatorId: ASKER }),
} as const;

const A = true;
const R = false;
//                                    plain orgAdmin moderator support administrator impersonating
const MATRIX: { [K in ResetAction]: readonly boolean[] } = {
  'mfa_reset.request': [R, R, R, A, A, R],
  'mfa_reset.approve': [R, R, R, R, A, R],
  'mfa_reset.refuse': [R, R, R, A, A, R],
  'mfa_reset.read': [R, R, R, A, A, A],
};

describe('resetting two-step verification (ACC-030)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as ResetAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    expect(evaluate(CALLERS[who], action, RESOURCES[action] as never, NOW).allowed).toBe(expected);
  });

  it('never lets the administrator who asked complete it, nor the person', () => {
    const asker = caller([PlatformRole.Administrator], { userId: ASKER });
    const person = caller([PlatformRole.Administrator], { userId: PERSON });
    for (const who of [asker, person]) {
      expect(evaluate(who, 'mfa_reset.approve', RESOURCES['mfa_reset.approve'], NOW).allowed).toBe(
        false,
      );
    }
  });

  it('lets the support agent who asked withdraw it, but never complete it', () => {
    const asker = caller([PlatformRole.SupportAgent], { userId: ASKER });
    expect(evaluate(asker, 'mfa_reset.refuse', RESOURCES['mfa_reset.refuse'], NOW).allowed).toBe(
      true,
    );
    expect(evaluate(asker, 'mfa_reset.approve', RESOURCES['mfa_reset.approve'], NOW).allowed).toBe(
      false,
    );
  });

  it('leaves a staff account to administrators, and one’s own account to nobody', () => {
    const staff = {
      type: 'managed_account',
      id: PERSON,
      platformRoles: [PlatformRole.Moderator],
    } as const;
    expect(evaluate(CALLERS.support, 'mfa_reset.request', staff, NOW).allowed).toBe(false);
    expect(evaluate(CALLERS.administrator, 'mfa_reset.request', staff, NOW).allowed).toBe(true);
    const own = { type: 'managed_account', id: CALLER, platformRoles: [] } as const;
    expect(evaluate(CALLERS.administrator, 'mfa_reset.request', own, NOW).allowed).toBe(false);
  });

  it('needs a fresh re-authentication to ask and to complete, and not to refuse or read', () => {
    const stale = userSubject({
      ...CALLERS.administrator,
      authentication: {
        ...CALLERS.administrator.authentication,
        authenticatedAt: new Date(NOW.getTime() - 301_000),
      },
    });
    expect(evaluate(stale, 'mfa_reset.request', RESOURCES['mfa_reset.request'], NOW).allowed).toBe(
      false,
    );
    expect(evaluate(stale, 'mfa_reset.approve', RESOURCES['mfa_reset.approve'], NOW).allowed).toBe(
      false,
    );
    expect(evaluate(stale, 'mfa_reset.refuse', RESOURCES['mfa_reset.refuse'], NOW).allowed).toBe(
      true,
    );
    expect(evaluate(stale, 'mfa_reset.read', RESOURCES['mfa_reset.read'], NOW).allowed).toBe(true);
  });
});

/**
 * ADM-019, ADM-023: a warning is given and withdrawn under a restriction's
 * rules, and read by the staff who may give one.
 */
describe('warnings (ADM-019, ADM-023)', () => {
  type WarningAction = 'user.warn' | 'warning.withdraw' | 'warning.read';
  const account = { type: 'managed_account', id: PERSON, platformRoles: [] } as const;
  const resources: { [A in WarningAction]: ResourceFor<A> } = {
    'user.warn': account,
    'warning.withdraw': account,
    'warning.read': { type: 'platform_setting' },
  };
  //                                  plain orgAdmin moderator support administrator impersonating
  const matrix: { [K in WarningAction]: readonly boolean[] } = {
    'user.warn': [R, R, R, A, A, R],
    'warning.withdraw': [R, R, R, A, A, R],
    'warning.read': [R, R, R, A, A, A],
  };
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(matrix) as WarningAction[]).flatMap((action) =>
    matrix[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    expect(evaluate(CALLERS[who], action, resources[action] as never, NOW).allowed).toBe(expected);
  });

  it('leaves a staff account to administrators, and one’s own warnings to nobody', () => {
    const staff = {
      type: 'managed_account',
      id: PERSON,
      platformRoles: [PlatformRole.SupportAgent],
    } as const;
    const own = { type: 'managed_account', id: CALLER, platformRoles: [] } as const;
    for (const action of ['user.warn', 'warning.withdraw'] as const) {
      expect(evaluate(CALLERS.support, action, staff, NOW).allowed).toBe(false);
      expect(evaluate(CALLERS.administrator, action, staff, NOW).allowed).toBe(true);
      expect(evaluate(CALLERS.administrator, action, own, NOW).allowed).toBe(false);
    }
  });
});
