import {
  AssuranceLevel,
  AuthenticationMethod,
  OrganizationRole,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { DenialReason } from '../decision';
import { evaluate } from '../evaluate';
import type { ResourceFor } from '../resources';
import { STEP_UP_WINDOW_SECONDS } from '../step-up';
import { userSubject, type UserSubject } from '../subject';

/**
 * ADM-028 to ADM-032: who reads and changes the platform's settings, and who
 * decides a change that needs a second person. Administrators only, in
 * person; the one who asked never applies their own; nobody impersonating
 * changes anything.
 */
const NOW = new Date('2026-06-01T12:00:00.000Z');
const CALLER = '11111111-1111-4111-8111-111111111111';
const ASKER = '33333333-3333-4333-8333-333333333333';
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function caller(
  platformRoles: PlatformRole[] = [],
  options: {
    impersonatorId?: string;
    userId?: string;
    organizationRole?: OrganizationRole;
    authenticatedAt?: Date;
  } = {},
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
      authenticatedAt: options.authenticatedAt ?? NOW,
      stepUpAt: null,
    },
  });
}

type SettingAction =
  'setting.read' | 'setting.change' | 'setting_change.approve' | 'setting_change.refuse';
const RESOURCES: { [A in SettingAction]: ResourceFor<A> } = {
  'setting.read': { type: 'platform_setting' },
  'setting.change': { type: 'platform_setting' },
  'setting_change.approve': { type: 'setting_change', requestedBy: ASKER },
  'setting_change.refuse': { type: 'setting_change', requestedBy: ASKER },
};

const CALLERS = {
  plain: caller(),
  organizationAdmin: caller([], { organizationRole: OrganizationRole.Administrator }),
  support: caller([PlatformRole.SupportAgent]),
  finance: caller([PlatformRole.FinanceOperator]),
  administrator: caller([PlatformRole.Administrator]),
  impersonating: caller([PlatformRole.Administrator], { impersonatorId: ASKER }),
} as const;

const A = true;
const R = false;
//                                        plain orgAdmin support finance administrator impersonating
const MATRIX: { [K in SettingAction]: readonly boolean[] } = {
  'setting.read': [R, R, R, R, A, A],
  'setting.change': [R, R, R, R, A, R],
  'setting_change.approve': [R, R, R, R, A, R],
  'setting_change.refuse': [R, R, R, R, A, R],
};

describe('platform settings (ADM-028 to ADM-032)', () => {
  const names = Object.keys(CALLERS) as (keyof typeof CALLERS)[];
  const cells = (Object.keys(MATRIX) as SettingAction[]).flatMap((action) =>
    MATRIX[action].map((expected, index) => [action, names[index]!, expected] as const),
  );

  it.each(cells)('%s by %s: %s', (action, who, expected) => {
    expect(evaluate(CALLERS[who], action, RESOURCES[action] as never, NOW).allowed).toBe(expected);
  });

  it('never lets the administrator who asked apply their own change, but lets them withdraw it', () => {
    const asker = caller([PlatformRole.Administrator], { userId: ASKER });
    expect(
      evaluate(asker, 'setting_change.approve', RESOURCES['setting_change.approve'], NOW),
    ).toMatchObject({ allowed: false, reason: DenialReason.NotPermitted });
    expect(
      evaluate(asker, 'setting_change.refuse', RESOURCES['setting_change.refuse'], NOW).allowed,
    ).toBe(true);
  });

  it('asks for a fresh step-up to change a setting or apply a change, and not to read or refuse', () => {
    const stale = caller([PlatformRole.Administrator], {
      authenticatedAt: new Date(NOW.getTime() - (STEP_UP_WINDOW_SECONDS + 60) * 1_000),
    });
    expect(evaluate(stale, 'setting.change', RESOURCES['setting.change'], NOW)).toMatchObject({
      allowed: false,
      reason: DenialReason.StepUpRequired,
    });
    expect(
      evaluate(stale, 'setting_change.approve', RESOURCES['setting_change.approve'], NOW),
    ).toMatchObject({ allowed: false, reason: DenialReason.StepUpRequired });
    expect(evaluate(stale, 'setting.read', RESOURCES['setting.read'], NOW).allowed).toBe(true);
    expect(
      evaluate(stale, 'setting_change.refuse', RESOURCES['setting_change.refuse'], NOW).allowed,
    ).toBe(true);
  });

  it('refuses an impersonating administrator every change, as impersonation', () => {
    for (const action of [
      'setting.change',
      'setting_change.approve',
      'setting_change.refuse',
    ] as const) {
      expect(
        evaluate(CALLERS.impersonating, action, RESOURCES[action] as never, NOW),
      ).toMatchObject({
        allowed: false,
        reason: DenialReason.ImpersonationForbidden,
      });
    }
  });
});
