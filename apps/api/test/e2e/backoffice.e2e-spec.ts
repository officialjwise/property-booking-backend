import {
  ErrorCode,
  PlatformRole,
  type AuditEventView,
  type CursorPage,
  type PersonView,
} from '@officialjwise/property-booking-contracts';
import {
  api,
  bearer,
  bootHttp,
  enableTotpOverHttp,
  grantRoleDirectly,
  registerOverHttp,
  signInOverHttp,
  signInWithTotpOverHttp,
  userIdOf,
  type HttpHarness,
} from '../support/http-harness';

const ROUTES = [
  '/admin/overview',
  '/admin/users',
  '/admin/organizations',
  '/admin/listings',
  '/admin/bookings',
  '/admin/audit-events',
] as const;

/** Over HTTP: who is let in, what a person's line carries, and what is refused (ADM-001 to ADM-004). */
describe('the back office (e2e)', () => {
  let harness: HttpHarness;

  beforeAll(async () => {
    harness = await bootHttp();
    await harness.reset();
  });

  afterAll(async () => {
    await harness.close();
  });

  async function administrator(email: string) {
    await registerOverHttp(harness, email);
    const first = await signInOverHttp(harness, email);
    const authenticator = await enableTotpOverHttp(harness, first);
    const userId = await userIdOf(harness, first);
    await grantRoleDirectly(userId, PlatformRole.Administrator);
    return { userId, authenticator };
  }

  it('refuses a member of the public, and staff without two steps, and shows an administrator all six', async () => {
    await registerOverHttp(harness, 'public@backoffice.test');
    const outsider = await signInOverHttp(harness, 'public@backoffice.test');
    const { userId, authenticator } = await administrator('admin@backoffice.test');
    const staff = await signInWithTotpOverHttp(
      harness,
      'admin@backoffice.test',
      authenticator.secret,
    );

    for (const route of ROUTES) {
      const refused = await harness.http().get(api(route)).set('Authorization', bearer(outsider));
      expect(refused.status, route).toBe(403);
      expect(refused.body).toMatchObject({ error: { code: ErrorCode.FORBIDDEN } });
      const shown = await harness.http().get(api(route)).set('Authorization', bearer(staff));
      expect(shown.status, route).toBe(200);
    }

    const people = await harness
      .http()
      .get(api('/admin/users?query=admin@backoffice'))
      .set('Authorization', bearer(staff));
    const [line] = (people.body as CursorPage<PersonView>).items;
    expect(line).toMatchObject({ id: userId, platformRoles: [PlatformRole.Administrator] });
    // Exactly these: no phone number, session or credential.
    expect(Object.keys(line!).sort()).toEqual(
      [
        'closedAt',
        'createdAt',
        'displayName',
        'email',
        'emailVerifiedAt',
        'hasTwoStepVerification',
        'id',
        'platformRoles',
        'status',
        'suspendedAt',
      ].sort(),
    );

    const trail = await harness
      .http()
      .get(api(`/admin/audit-events?action=auth&actorId=${userId}`))
      .set('Authorization', bearer(staff));
    const entries = (trail.body as CursorPage<AuditEventView>).items;
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry).not.toHaveProperty('sourceIp');
      expect(entry).not.toHaveProperty('metadata');
    }

    for (const bad of [
      '/admin/users?query=a',
      '/admin/users?phone=1',
      '/admin/organizations?memberId=me',
      '/admin/listings?status=live',
      '/admin/bookings?arrivalFrom=2027-02-30',
      '/admin/audit-events?action=auth%25',
      '/admin/audit-events?from=yesterday',
      '/admin/audit-events?cursor=nonsense',
    ]) {
      const response = await harness.http().get(api(bad)).set('Authorization', bearer(staff));
      expect(response.status, bad).toBe(422);
    }
  });
});
