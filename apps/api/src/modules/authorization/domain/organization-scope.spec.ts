import {
  AssuranceLevel,
  AuthenticationMethod,
  OrganizationRole,
  PlatformRole,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import { OrganizationScope } from './organization-scope';
import { ANONYMOUS, userSubject, type UserSubjectInput } from './subject';

/** ORG-006. The scope is what the data access layer filters by. */
describe('OrganizationScope', () => {
  const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const ORG_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  const base: UserSubjectInput = {
    userId: '11111111-1111-4111-8111-111111111111',
    sessionId: '44444444-4444-4444-8444-444444444444',
    userStatus: UserStatus.Active,
    assignedPlatformRoles: [],
    memberships: [
      { organizationId: ORG_B, role: OrganizationRole.Agent },
      { organizationId: ORG_A, role: OrganizationRole.Administrator },
    ],
    authentication: {
      assuranceLevel: AssuranceLevel.SingleFactor,
      methods: [AuthenticationMethod.Password],
      authenticatedAt: new Date('2026-06-01T12:00:00.000Z'),
      stepUpAt: null,
    },
  };

  it('covers every membership, sorted for deterministic queries', () => {
    const scope = OrganizationScope.ofSubject(userSubject(base));

    expect(scope.organizationIds).toEqual([ORG_A, ORG_B]);
    expect(scope.isEmpty).toBe(false);
    expect(scope.includes(ORG_C)).toBe(false);
  });

  it('can be limited to the organizations where a role is held', () => {
    const scope = OrganizationScope.ofSubject(userSubject(base), [OrganizationRole.Administrator]);

    expect(scope.organizationIds).toEqual([ORG_A]);
  });

  it('is empty, and so matches nothing, for a subject with no memberships', () => {
    expect(OrganizationScope.ofSubject(userSubject({ ...base, memberships: [] })).isEmpty).toBe(
      true,
    );
    expect(OrganizationScope.ofSubject(ANONYMOUS).isEmpty).toBe(true);
  });

  it('narrows within the scope and empties outside it, never widening', () => {
    const scope = OrganizationScope.ofSubject(userSubject(base));

    expect(scope.narrowTo(ORG_A).organizationIds).toEqual([ORG_A]);
    expect(scope.narrowTo(ORG_C).isEmpty).toBe(true);
  });

  it('allows a platform-wide scope only to an effective platform role', () => {
    const passwordOnlyStaff = userSubject({
      ...base,
      assignedPlatformRoles: [PlatformRole.Moderator],
    });
    const multiFactorStaff = userSubject({
      ...base,
      assignedPlatformRoles: [PlatformRole.Moderator],
      authentication: {
        ...base.authentication,
        assuranceLevel: AssuranceLevel.MultiFactor,
        methods: [AuthenticationMethod.Password, AuthenticationMethod.Totp],
      },
    });

    expect(() =>
      OrganizationScope.platformWide(passwordOnlyStaff, [PlatformRole.Moderator]),
    ).toThrow();
    expect(() => OrganizationScope.platformWide(ANONYMOUS, [PlatformRole.Moderator])).toThrow();

    const wide = OrganizationScope.platformWide(multiFactorStaff, [PlatformRole.Moderator]);
    expect(wide.isPlatformWide).toBe(true);
    expect(wide.includes(ORG_C)).toBe(true);
    // Narrowing a platform-wide scope gives an ordinary single-tenant scope.
    expect(wide.narrowTo(ORG_C).isPlatformWide).toBe(false);
    expect(wide.narrowTo(ORG_C).organizationIds).toEqual([ORG_C]);
  });
});
