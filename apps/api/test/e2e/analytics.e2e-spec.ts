import {
  AnalyticsDepth,
  ErrorCode,
  MetricName,
  MetricTransactionType,
  OrganizationRole,
  PlatformRole,
  type OrganizationAnalyticsView,
  type PlatformRevenueView,
} from '@officialjwise/property-booking-contracts';
import { buildOpenApiDocument } from '../../src/bootstrap/swagger';
import { truncateAll } from '../database-harness';
import { catalogueWorld, type CatalogueWorld } from '../support/catalogue-flows';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { addMember, person, staffPerson } from '../support/organization-flows';

const START = '2027-05-03T09:00:00.000Z';
const MAY = 'from=2027-05-01&until=2027-06-01';

/**
 * Analytics over HTTP (ANL-007 to ANL-010, ANL-019): an organization's own
 * figures, each with its definition, to its administrators alone; the
 * platform's revenue to its administrators and finance; the period checked
 * at the edge. Who may read what is driven off the generated API document,
 * so an analytics route added later is covered.
 */
describe('analytics over HTTP (ANL-007 to ANL-010, ANL-019)', () => {
  let harness: HttpApplicationHarness;
  let world: CatalogueWorld;
  let agent: string;
  let owner: string;

  const http = () => harness.http();
  const organizationAnalytics = (organizationId: string, query = MAY) =>
    api(`/organizations/${organizationId}/analytics?${query}`);

  beforeAll(async () => {
    harness = await bootHttpApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await catalogueWorld(harness);
    agent = `Bearer ${world.agent.accessToken}`;
    owner = `Bearer ${world.owner.accessToken}`;
  });

  it('serves an organization’s administrator its figures with their definitions, and refuses a period it cannot read', async () => {
    const response = await http()
      .get(organizationAnalytics(world.agency))
      .set('Authorization', agent)
      .expect(200);
    const view = response.body as OrganizationAnalyticsView;
    expect(view).toMatchObject({
      organizationId: world.agency,
      from: '2027-05-01',
      until: '2027-06-01',
      depth: AnalyticsDepth.Basic,
    });
    expect(response.headers['x-correlation-id']).toEqual(expect.any(String));
    expect(
      view.figures.find(
        (figure) =>
          figure.metric === MetricName.EnquiriesReceived &&
          figure.transactionType === MetricTransactionType.LongTermRent,
      ),
    ).toMatchObject({ value: 0, provisional: true });
    expect(view.definitions.map((definition) => definition.name).sort()).toEqual(
      [...new Set(view.figures.map((figure) => figure.metric))].sort(),
    );
    expect(view.withheld.map((held) => held.metric).sort()).toEqual(
      [MetricName.BookingRequestToAcceptanceConversion, MetricName.LeadToViewingConversion].sort(),
    );

    for (const query of [
      '',
      'from=2027-05-01',
      'until=2027-06-01',
      'from=05/01/2027&until=2027-06-01',
      'from=2027-02-30&until=2027-06-01',
      `${MAY}&depth=advanced`,
      `${MAY}&organizationId=${world.ownerOrganization}`,
      'from=2027-06-01&until=2027-05-01',
      'from=2026-01-01&until=2027-06-01',
    ]) {
      const refused = await http()
        .get(organizationAnalytics(world.agency, query))
        .set('Authorization', agent);
      expect({ query, status: refused.status, code: refused.body.error?.code as unknown }).toEqual({
        query,
        status: 422,
        code: ErrorCode.VALIDATION_FAILED,
      });
    }
  });

  it('refuses, on every analytics route, everyone but whom it is for: another organization’s administrator, a member who is not an administrator, and anyone signed out', async () => {
    const document = buildOpenApiDocument(harness.app);
    const operations = Object.entries(document.paths).flatMap(([path, item]) =>
      path.includes('/analytics')
        ? (['get', 'post', 'put', 'patch', 'delete'] as const)
            .filter((method) => item[method])
            .map((method) => `${method.toUpperCase()} ${path}`)
        : [],
    );
    expect(operations.sort()).toEqual([
      'GET /api/v1/admin/analytics/revenue',
      'GET /api/v1/organizations/{organizationId}/analytics',
    ]);

    const colleague = await person(harness, 'colleague@agency.test');
    await addMember(harness, world.agent, world.agency, colleague, OrganizationRole.Agent);
    const finance = await staffPerson(harness, 'finance@platform.test', [
      PlatformRole.FinanceOperator,
    ]);
    const administrator = await staffPerson(harness, 'admin@platform.test', [
      PlatformRole.Administrator,
    ]);
    const as = (token: string) => `Bearer ${token}`;

    // An organization's figures: its administrators alone. Another
    // organization's administrator, and platform staff, are told it is not there.
    const agency = organizationAnalytics(world.agency);
    for (const [who, status, code] of [
      [owner, 404, ErrorCode.NOT_FOUND],
      [as(finance.accessToken), 404, ErrorCode.NOT_FOUND],
      [as(administrator.accessToken), 404, ErrorCode.NOT_FOUND],
      [as(colleague.accessToken), 403, ErrorCode.FORBIDDEN],
    ] as const) {
      const response = await http().get(agency).set('Authorization', who);
      expect({ status: response.status, code: response.body.error?.code as unknown }).toEqual({
        status,
        code,
      });
    }
    const signedOut = await http().get(agency).expect(401);
    expect(signedOut.body.error.code).toBe(ErrorCode.UNAUTHENTICATED);
    await http()
      .get(organizationAnalytics(world.ownerOrganization))
      .set('Authorization', owner)
      .expect(200);

    // The platform's revenue: its administrators and finance.
    const revenue = api(`/admin/analytics/revenue?${MAY}`);
    for (const who of [agent, owner, as(colleague.accessToken)]) {
      const response = await http().get(revenue).set('Authorization', who).expect(403);
      expect(response.body.error.code).toBe(ErrorCode.FORBIDDEN);
    }
    await http().get(revenue).expect(401);
    for (const who of [finance, administrator]) {
      const response = await http()
        .get(revenue)
        .set('Authorization', as(who.accessToken))
        .expect(200);
      const view = response.body as PlatformRevenueView;
      expect(view).toMatchObject({ from: '2027-05-01', until: '2027-06-01', figures: [] });
      expect(view.definitions.map((definition) => definition.name)).toEqual([
        MetricName.PlatformRevenue,
      ]);
    }
  });
});
