import {
  ErrorCode,
  OrganizationType,
  PlatformRole,
  ProfileImageStatus,
  type OrganizationView,
  type ProfileImageView,
} from '@officialjwise/property-booking-contracts';
import { api, bootHttp, type HttpHarness } from '../support/http-harness';
import {
  activeOrganizationOverHttp,
  signedUpOverHttp,
  staffOverHttp,
} from '../support/http-trust-flows';

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

function png(pixels = Buffer.from([0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1])): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
    chunk('tEXt', Buffer.from('Location\0East Legon, Accra', 'latin1')),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Profile photos and organization logos over HTTP: upload, the checks every
 * file passes, and who may see what. Agents' photos and active
 * organizations' logos are public; everything else is shown only to the
 * people it concerns and to support staff, and is otherwise `404`.
 */
describe('profile photos and organization logos over HTTP', () => {
  let harness: HttpHarness;
  let officer: string;
  let support: string;
  let administrator: string;
  let agent: string;
  let member: string;
  let stranger: string;
  const ids: Record<string, string> = {};
  let organization: OrganizationView;

  const http = () => harness.http();
  const idOf = async (token: string): Promise<string> =>
    ((await http().get(api('/me')).set('Authorization', token).expect(200)).body as { id: string })
      .id;
  const putPhoto = (token: string, file: Buffer, name = 'photo.png') =>
    http().put(api('/me/photo')).set('Authorization', token).attach('file', file, name);
  const photoOf = (userId: string, token?: string) => {
    const request = http().get(api(`/users/${userId}/photo`));
    return token ? request.set('Authorization', token) : request;
  };
  const logoOf = (organizationId: string, token?: string) => {
    const request = http().get(api(`/organizations/${organizationId}/logo`));
    return token ? request.set('Authorization', token) : request;
  };

  async function join(token: string, email: string, role: string): Promise<void> {
    const invitation = (
      await http()
        .post(api(`/organizations/${organization.id}/invitations`))
        .set('Authorization', administrator)
        .send({ email, role })
        .expect(201)
    ).body as { id: string };
    await http()
      .post(api(`/organization-invitations/${invitation.id}/acceptances`))
      .set('Authorization', token)
      .expect(201);
  }

  beforeAll(async () => {
    harness = await bootHttp();
    await harness.reset();
    officer = await staffOverHttp(
      harness,
      'photo-officer@example.test',
      PlatformRole.VerificationOfficer,
    );
    support = await staffOverHttp(harness, 'photo-support@example.test', PlatformRole.SupportAgent);
    administrator = await signedUpOverHttp(harness, 'photo-admin@example.test');
    agent = await signedUpOverHttp(harness, 'photo-agent@example.test');
    member = await signedUpOverHttp(harness, 'photo-member@example.test');
    stranger = await signedUpOverHttp(harness, 'photo-stranger@example.test');
    for (const [key, token] of Object.entries({ administrator, agent, member, stranger })) {
      ids[key] = await idOf(token);
    }
    ({ organization } = await activeOrganizationOverHttp(
      harness,
      administrator,
      officer,
      'Photo Homes',
    ));
    await join(agent, 'photo-agent@example.test', 'org_agent');
    await join(member, 'photo-member@example.test', 'org_read_only');
  });

  afterAll(async () => {
    await harness.close();
  });

  it('sets a photo, checked and scanned, and reports where it is served', async () => {
    const response = await putPhoto(stranger, png()).expect(200);
    const view = response.body as ProfileImageView;
    expect(view).toMatchObject({
      status: ProfileImageStatus.Approved,
      contentType: 'image/png',
      url: `/users/${ids.stranger}/photo`,
    });
    expect(
      (await http().get(api('/me/photo')).set('Authorization', stranger).expect(200)).body,
    ).toEqual(view);
    const image = await photoOf(ids.stranger!, stranger).expect(200);
    expect(image.headers['content-type']).toBe('image/png');
    expect(image.headers['cache-control']).toBe('private, no-store');
    // Served stripped: the location text chunk is gone.
    expect(Buffer.from(image.body as Buffer).toString('latin1')).not.toContain('East Legon');
  });

  it("hides a non-agent's photo from everyone but them and support staff", async () => {
    await photoOf(ids.stranger!).expect(404);
    await photoOf(ids.stranger!, administrator).expect(404);
    await photoOf(ids.stranger!, support).expect(200);
  });

  it("shows an agent's photo to anyone, signed in or not", async () => {
    await putPhoto(agent, png()).expect(200);
    await photoOf(ids.agent!).expect(200);
    await photoOf(ids.agent!, stranger).expect(200);
  });

  it("shows a member's photo to the other members of their organization only", async () => {
    await putPhoto(member, png()).expect(200);
    await photoOf(ids.member!, administrator).expect(200);
    await photoOf(ids.member!, agent).expect(200);
    await photoOf(ids.member!, stranger).expect(404);
    await photoOf(ids.member!).expect(404);
  });

  it('refuses a token that is sent but not valid, rather than treating the caller as anonymous', async () => {
    await photoOf(ids.agent!, 'Bearer not.a.jwt').expect(401);
  });

  it('refuses anything that is not a clean JPEG or PNG, and stores nothing of it', async () => {
    const refused = async (file: Buffer, rule: string) => {
      const response = await putPhoto(member, file, 'innocent.png').expect(422);
      const { error } = response.body as {
        error: { code: string; details: Array<{ rule: string }> };
      };
      expect(error.code).toBe(ErrorCode.MEDIA_REJECTED);
      expect(error.details[0]!.rule).toBe(rule);
    };
    await refused(Buffer.from('%PDF-1.4\n%%EOF\n'), 'unsupported_content');
    await refused(png(Buffer.from(EICAR, 'latin1')), 'infected');
    await http().put(api('/me/photo')).set('Authorization', member).expect(422);
    await putPhoto(member, Buffer.concat([png(), Buffer.alloc(6 * 1024 * 1024)])).expect(413);
    // The earlier, clean photo is still the one served.
    await photoOf(ids.member!, administrator).expect(200);
  });

  it('removes a photo: the record and the image are gone', async () => {
    await http().delete(api('/me/photo')).set('Authorization', member).expect(204);
    await http().get(api('/me/photo')).set('Authorization', member).expect(404);
    await photoOf(ids.member!, administrator).expect(404);
    // Removing none changes nothing.
    await http().delete(api('/me/photo')).set('Authorization', member).expect(204);
  });

  it("lets an organization's administrators, and nobody else, set its logo", async () => {
    const view = (
      await http()
        .put(api(`/organizations/${organization.id}/logo`))
        .set('Authorization', administrator)
        .attach('file', png(), 'logo.png')
        .expect(200)
    ).body as ProfileImageView;
    expect(view).toMatchObject({
      status: 'approved',
      url: `/organizations/${organization.id}/logo`,
    });
    await http()
      .put(api(`/organizations/${organization.id}/logo`))
      .set('Authorization', agent)
      .attach('file', png(), 'logo.png')
      .expect(403);
    await http()
      .put(api(`/organizations/${organization.id}/logo`))
      .set('Authorization', stranger)
      .attach('file', png(), 'logo.png')
      .expect(404);
  });

  it("serves an active organization's logo publicly", async () => {
    await logoOf(organization.id).expect(200);
    await logoOf(organization.id, stranger).expect(200);
  });

  it('shows a logo only to members and staff until the organization is active', async () => {
    const pending = (
      await http()
        .post(api('/organizations'))
        .set('Authorization', stranger)
        .send({
          type: OrganizationType.Agency,
          legalName: 'Pending Estates Limited',
          displayName: 'Pending Estates',
          countryCode: 'GH',
        })
        .expect(201)
    ).body as OrganizationView;
    await http()
      .put(api(`/organizations/${pending.id}/logo`))
      .set('Authorization', stranger)
      .attach('file', png(), 'logo.png')
      .expect(200);
    await logoOf(pending.id).expect(404);
    await logoOf(pending.id, administrator).expect(404);
    await logoOf(pending.id, stranger).expect(200);
    await logoOf(pending.id, support).expect(200);
  });

  it('removes a logo', async () => {
    await http()
      .delete(api(`/organizations/${organization.id}/logo`))
      .set('Authorization', agent)
      .expect(403);
    await http()
      .delete(api(`/organizations/${organization.id}/logo`))
      .set('Authorization', administrator)
      .expect(204);
    await logoOf(organization.id).expect(404);
  });
});
