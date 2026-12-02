import {
  ErrorCode,
  OrganizationRole,
  OrganizationType,
  type CursorPage,
  type InvitationView,
  type MembershipView,
  type OrganizationView,
} from '@officialjwise/property-booking-contracts';
import {
  api,
  bearer,
  bootHttp,
  registerOverHttp,
  signInOverHttp,
  type HttpHarness,
} from '../support/http-harness';

/**
 * The prompt's journey, over HTTP: create an organization, invite a member,
 * accept, assign a role, remove the member. ORG-001, ORG-009 to ORG-012.
 */
describe('organizations (e2e)', () => {
  let harness: HttpHarness;

  beforeAll(async () => {
    harness = await bootHttp();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await harness.close();
  });

  async function signedUp(email: string) {
    await registerOverHttp(harness, email);
    return bearer(await signInOverHttp(harness, email));
  }

  it('creates an organization, invites, accepts, assigns a role and removes the member', async () => {
    const founder = await signedUp('founder@example.test');
    const agent = await signedUp('agent@example.test');

    const organization = (
      await harness
        .http()
        .post(api('/organizations'))
        .set('Authorization', founder)
        .send({
          type: OrganizationType.Agency,
          legalName: 'Accra Homes Limited',
          displayName: 'Accra Homes',
          countryCode: 'GH',
        })
        .expect(201)
    ).body as OrganizationView;
    expect(organization).toMatchObject({ status: 'draft', myRole: OrganizationRole.Administrator });

    const invitation = (
      await harness
        .http()
        .post(api(`/organizations/${organization.id}/invitations`))
        .set('Authorization', founder)
        .send({ email: 'agent@example.test', role: OrganizationRole.ReadOnly })
        .expect(201)
    ).body as InvitationView;
    const mine = (
      await harness
        .http()
        .get(api('/me/organization-invitations'))
        .set('Authorization', agent)
        .expect(200)
    ).body as CursorPage<InvitationView>;
    expect(mine.items.map((item) => item.id)).toEqual([invitation.id]);

    const membership = (
      await harness
        .http()
        .post(api(`/organization-invitations/${invitation.id}/acceptances`))
        .set('Authorization', agent)
        .expect(201)
    ).body as MembershipView;
    expect(membership.role).toBe(OrganizationRole.ReadOnly);
    await harness
      .http()
      .get(api(`/organizations/${organization.id}`))
      .set('Authorization', agent)
      .expect(200);

    const promoted = (
      await harness
        .http()
        .patch(api(`/organizations/${organization.id}/memberships/${membership.id}`))
        .set('Authorization', founder)
        .send({ role: OrganizationRole.Agent })
        .expect(200)
    ).body as MembershipView;
    expect(promoted.role).toBe(OrganizationRole.Agent);

    await harness
      .http()
      .delete(api(`/organizations/${organization.id}/memberships/${membership.id}`))
      .set('Authorization', founder)
      .expect(204);
    // Access ends on the very next request.
    await harness
      .http()
      .get(api(`/organizations/${organization.id}`))
      .set('Authorization', agent)
      .expect(404);
    const members = (
      await harness
        .http()
        .get(api(`/organizations/${organization.id}/memberships`))
        .set('Authorization', founder)
        .expect(200)
    ).body as CursorPage<MembershipView>;
    expect(members.items.map((item) => item.role)).toEqual([OrganizationRole.Administrator]);
  });

  it('answers LAST_ADMINISTRATOR when the last administrator would be removed or demoted', async () => {
    const founder = await signedUp('founder@example.test');
    const organization = (
      await harness
        .http()
        .post(api('/organizations'))
        .set('Authorization', founder)
        .send({
          type: OrganizationType.Agency,
          legalName: 'A',
          displayName: 'A',
          countryCode: 'GH',
        })
        .expect(201)
    ).body as OrganizationView;
    const [own] = (
      (
        await harness
          .http()
          .get(api(`/organizations/${organization.id}/memberships`))
          .set('Authorization', founder)
          .expect(200)
      ).body as CursorPage<MembershipView>
    ).items;

    const demotion = await harness
      .http()
      .patch(api(`/organizations/${organization.id}/memberships/${own!.id}`))
      .set('Authorization', founder)
      .send({ role: OrganizationRole.Agent })
      .expect(409);
    const removal = await harness
      .http()
      .delete(api(`/organizations/${organization.id}/memberships/${own!.id}`))
      .set('Authorization', founder)
      .expect(409);

    expect(demotion.body.error.code).toBe(ErrorCode.LAST_ADMINISTRATOR);
    expect(removal.body.error.code).toBe(ErrorCode.LAST_ADMINISTRATOR);
  });

  it('rejects unknown fields and a malformed country', async () => {
    const founder = await signedUp('founder@example.test');

    const response = await harness
      .http()
      .post(api('/organizations'))
      .set('Authorization', founder)
      .send({
        type: 'agency',
        legalName: 'A',
        displayName: 'A',
        countryCode: 'gh',
        status: 'active',
      })
      .expect(422);

    expect(response.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'countryCode' }),
        expect.objectContaining({ field: 'status', rule: 'whitelistValidation' }),
      ]),
    );
  });
});
