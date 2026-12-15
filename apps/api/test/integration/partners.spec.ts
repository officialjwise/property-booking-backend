import { createHash, randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  ListingIntent,
  PartnerAccessRefusal,
  PartnerCredentialStatus,
  PartnerEnvironment,
  PartnerFeedField,
  PartnerState,
  PartnerType,
  PlatformRole,
} from '@officialjwise/property-booking-contracts';
import { presentCredential, presentPartner } from '../../src/modules/partners/api/presenters';
import {
  ApprovePartnerScopeUseCase,
  CreatePartnerUseCase,
  IssuePartnerCredentialUseCase,
  ListPartnerAccessLogUseCase,
  ListPartnerCredentialsUseCase,
  ReadPartnersUseCase,
  RevokePartnerCredentialUseCase,
  UpdatePartnerUseCase,
} from '../../src/modules/partners/application/partner-registry.use-cases';
import { truncateAll } from '../database-harness';
import { feeAdministrator } from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { staffPerson, type Person } from '../support/organization-flows';
import { catalogueWorld, moderatorOf, publish, readyListing } from '../support/catalogue-flows';
import {
  ALL_FIELDS,
  contractedPartner,
  partnerProfile,
  readFeed,
  syncFeeds,
  type Partner,
} from '../support/partner-flows';
import { entitled } from '../support/subscription-flows';

interface Refusal {
  readonly code?: string;
  readonly httpStatus?: number;
  readonly constraint?: string;
  readonly retryAfterSeconds?: number;
  readonly details?: ReadonlyArray<{ field: string; rule: string; message: string }>;
}

const START = '2027-05-03T09:00:00.000Z';
const DAY_MS = 86_400_000;

const PARTNER_TABLES = [
  'partners',
  'partner_scopes',
  'partner_credentials',
  'partner_access_log',
  'partner_feed_items',
  'partner_feed_changes',
  'partner_alerts',
] as const;

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * Phase 8 slice 4: partners (PRT-001 to PRT-007, PRT-013). The registry,
 * credentials, access at the instant of each request, the access log, the
 * rate limit and the agreed volume, and the database's guards over them.
 * The feed itself is `partner-feed.spec.ts`.
 */
describe('partners: the registry, credentials and access (PRT-001 to PRT-007, PRT-013)', () => {
  let harness: ApplicationHarness;
  let owner: Person;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const administrator = async () => (await feeAdministrator(harness)).subject();
  const refusalOf = async (work: () => Promise<unknown>): Promise<Refusal> => {
    try {
      await work();
    } catch (error) {
      return (error as { driverError?: Refusal }).driverError ?? (error as Refusal);
    }
    throw new Error('expected a refusal, and the work succeeded');
  };
  const snapshot = async () => {
    const rows: Record<string, unknown> = {};
    for (const table of PARTNER_TABLES) {
      rows[table] = await query(`SELECT to_jsonb(t)::text AS row FROM ${table} t ORDER BY 1`);
    }
    rows.audits = await query(
      `SELECT action, target_id FROM audit_events WHERE action LIKE 'partner.%' ORDER BY 1, 2`,
    );
    return rows;
  };
  /** The tables holding a text anywhere in a row. */
  const tablesHolding = async (text: string): Promise<string[]> => {
    const tables = await query<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    );
    const found: string[] = [];
    for (const { tablename } of tables) {
      const [hit] = await query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM "${tablename}" t WHERE t::text LIKE $1`,
        [`%${text}%`],
      );
      if (hit!.n > 0) found.push(tablename);
    }
    return found;
  };
  const accessLog = (partnerId: string) =>
    query<
      Array<{
        credential_id: string | null;
        route: string;
        status_code: number;
        refusal: string | null;
        items_served: number;
      }>
    >(
      `SELECT credential_id, route, status_code, refusal, items_served FROM partner_access_log
        WHERE partner_id = $1 ORDER BY at, status_code`,
      [partnerId],
    );
  /** Delete changes need no listing to be offered, so a test can have as many as it likes. */
  const appendDeletes = async (partnerId: string, count: number) => {
    const [listing] = await query<Array<{ id: string }>>(`SELECT id FROM listings LIMIT 1`);
    await query(
      `INSERT INTO partner_feed_changes (partner_id, listing_id, change, recorded_at)
       SELECT $1, $2, 'delete', $3 FROM generate_series(1, $4)`,
      [partnerId, listing!.id, harness.clock.now(), count],
    );
  };

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    const world = await catalogueWorld(harness);
    const moderator = await moderatorOf(harness);
    const listingId = await readyListing(harness, world, moderator, 'owner');
    await publish(harness, world.owner, listingId);
    await harness.deliverOutbox();
    await entitled(harness, world.owner, world.ownerOrganization);
    owner = world.owner;
  });

  /* ============================================================ registry */

  it('registers a partner with no contract and an empty scope, so it reads nothing until both are recorded, each change audited (PRT-001, PRT-005, PRT-006)', async () => {
    const admin = await administrator();
    const created = await use(CreatePartnerUseCase).execute(admin, {
      legalName: 'Coastal Homes Portal Ltd',
      type: PartnerType.Distribution,
      contactName: 'Partner Desk',
      contactEmail: 'feeds@partner.test',
      rateLimitPerMinute: 60,
      dailyItemVolume: 1_000,
    });
    expect(presentPartner(created)).toMatchObject({
      legalName: 'Coastal Homes Portal Ltd',
      contractReference: null,
      contractStartsAt: null,
      contractEndsAt: null,
      scope: null,
      state: PartnerState.Active,
      accessRefusal: PartnerAccessRefusal.NoContract,
      version: 1,
    });
    const partnerId = created.partner.id;
    const issued = await use(IssuePartnerCredentialUseCase).execute(admin, partnerId, {
      environment: PartnerEnvironment.Sandbox,
      integration: 'listing-sync',
    });
    await syncFeeds(harness);
    const refusedFor = async (rule: PartnerAccessRefusal) =>
      expect(await refusalOf(() => readFeed(harness, issued.key))).toMatchObject({
        code: ErrorCode.PARTNER_ACCESS_REFUSED,
        httpStatus: 403,
        details: [{ field: 'partner', rule }],
      });
    await refusedFor(PartnerAccessRefusal.NoContract);

    const contracted = await use(UpdatePartnerUseCase).execute(admin, partnerId, {
      contract: {
        reference: 'PA-2027-014',
        startsAt: START as never,
        endsAt: new Date(Date.parse(START) + 365 * DAY_MS).toISOString() as never,
      },
      version: 1,
    });
    expect(contracted.accessRefusal).toBe(PartnerAccessRefusal.NoScope);
    await refusedFor(PartnerAccessRefusal.NoScope);

    // An approved scope naming no field, or no intent, is the empty scope still.
    for (const empty of [
      { fields: [], intents: [] },
      { fields: [PartnerFeedField.Title], intents: [] },
      { fields: [], intents: [ListingIntent.LongTermRent] },
    ]) {
      await use(ApprovePartnerScopeUseCase).execute(admin, partnerId, {
        ...empty,
        reason: 'Nothing agreed yet.',
      });
      await refusedFor(PartnerAccessRefusal.NoScope);
    }
    // Nothing was offered while it could not read.
    expect(await query(`SELECT 1 FROM partner_feed_changes`)).toEqual([]);

    await use(ApprovePartnerScopeUseCase).execute(admin, partnerId, {
      fields: [PartnerFeedField.Title, PartnerFeedField.Title, PartnerFeedField.Intent],
      intents: [ListingIntent.LongTermRent],
      reason: 'Schedule 2 of the distribution agreement.',
    });
    const now = await use(ReadPartnersUseCase).one(admin, partnerId);
    expect(presentPartner(now)).toMatchObject({
      accessRefusal: null,
      // Each field once, in the catalogue’s order.
      scope: { version: 4, fields: ['intent', 'title'], intents: ['long_term_rent'] },
    });
    await syncFeeds(harness);
    expect((await readFeed(harness, issued.key)).items).toHaveLength(1);

    // PRT-006: every change audited, by its actor; the key id recorded, never the secret.
    const audits = await query<Array<{ action: string; actor_id: string }>>(
      `SELECT action, actor_id FROM audit_events WHERE action LIKE 'partner.%' ORDER BY occurred_at, action`,
    );
    expect(audits.map((row) => row.action).sort()).toEqual(
      [
        AuditAction.PartnerCreated,
        AuditAction.PartnerCredentialIssued,
        AuditAction.PartnerUpdated,
        AuditAction.PartnerScopeApproved,
        AuditAction.PartnerScopeApproved,
        AuditAction.PartnerScopeApproved,
        AuditAction.PartnerScopeApproved,
      ].sort(),
    );
    expect(new Set(audits.map((row) => row.actor_id))).toEqual(new Set([admin.userId]));
    expect(
      await query(
        `SELECT metadata->>'keyId' AS key_id FROM audit_events WHERE action = 'partner.credential_issued'`,
      ),
    ).toEqual([{ key_id: issued.credential.keyId }]);
  });

  it('issues credentials of the partner’s own, per environment and integration, shows the secret once and stores only its hash (PRT-002, PRT-003)', async () => {
    const partner = await contractedPartner(harness);
    expect(partner.key).toMatch(/^ppk_[0-9a-f]{16}_[0-9a-f]{64}$/);
    const secret = partner.key.split('_')[2]!;
    expect(
      await query(`SELECT key_id, secret_hash FROM partner_credentials WHERE id = $1`, [
        partner.credentialId,
      ]),
    ).toEqual([{ key_id: partner.keyId, secret_hash: sha256(secret) }]);
    // The secret is nowhere: not the credential, the audit trail, the outbox or any log.
    expect(await tablesHolding(secret)).toEqual([]);
    expect(await tablesHolding(partner.key)).toEqual([]);

    // The list shows the credential, never a secret or its hash.
    const admin = await administrator();
    const [listed] = (
      await use(ListPartnerCredentialsUseCase).execute(admin, partner.id, {})
    ).items.map((credential) => presentCredential(credential, harness.clock.now()));
    expect(Object.keys(listed!).sort()).toEqual(
      [
        'createdAt',
        'environment',
        'id',
        'integration',
        'keyId',
        'partnerId',
        'replacesCredentialId',
        'retiresAt',
        'revokedAt',
        'status',
      ].sort(),
    );
    expect(listed).toMatchObject({ status: PartnerCredentialStatus.Live, keyId: partner.keyId });

    // One live credential per environment and integration: a second must name the first.
    expect(
      await refusalOf(() =>
        use(IssuePartnerCredentialUseCase).execute(admin, partner.id, {
          environment: PartnerEnvironment.Sandbox,
          integration: 'listing-sync',
        }),
      ),
    ).toMatchObject({ code: ErrorCode.PARTNER_CREDENTIAL_STATE_INVALID, httpStatus: 409 });
    // Another environment, or another integration, has its own. Issuing one
    // makes no account of any kind: a partner is not a user.
    const accounts = () =>
      query(
        `SELECT (SELECT count(*) FROM users)::int AS users, (SELECT count(*) FROM sessions)::int AS sessions,
                (SELECT count(*) FROM organization_memberships)::int AS memberships`,
      );
    const before = await accounts();
    const production = await use(IssuePartnerCredentialUseCase).execute(admin, partner.id, {
      environment: PartnerEnvironment.Production,
      integration: 'listing-sync',
    });
    const reporting = await use(IssuePartnerCredentialUseCase).execute(admin, partner.id, {
      environment: PartnerEnvironment.Sandbox,
      integration: 'reporting',
    });
    expect(await accounts()).toEqual(before);
    await syncFeeds(harness);
    for (const key of [partner.key, production.key, reporting.key]) {
      expect((await readFeed(harness, key)).items).toHaveLength(1);
    }
    expect(await partnerProfile(harness, production.key)).toMatchObject({
      environment: PartnerEnvironment.Production,
    });
  });

  it('rotates with an overlap, after which the replaced key stops, and revokes one key at once leaving the others (PRT-002, PRT-003)', async () => {
    const partner = await contractedPartner(harness);
    const production = await use(IssuePartnerCredentialUseCase).execute(
      await administrator(),
      partner.id,
      { environment: PartnerEnvironment.Production, integration: 'listing-sync' },
    );
    const rotated = await use(IssuePartnerCredentialUseCase).execute(
      await administrator(),
      partner.id,
      {
        environment: PartnerEnvironment.Sandbox,
        integration: 'listing-sync',
        replacesCredentialId: partner.credentialId as never,
      },
    );
    expect(rotated.credential.replacesCredentialId).toBe(partner.credentialId);
    const overlapEnds =
      harness.clock.nowMs() + harness.config.partners.credentialOverlapHours * 3_600_000;

    // Both work through the overlap, to its last instant.
    harness.clock.set(new Date(overlapEnds - 1));
    await readFeed(harness, partner.key);
    await readFeed(harness, rotated.key);
    harness.clock.set(new Date(overlapEnds));
    expect(await refusalOf(() => readFeed(harness, partner.key))).toMatchObject({
      code: ErrorCode.UNAUTHENTICATED,
      httpStatus: 401,
    });
    await readFeed(harness, rotated.key);

    // Revoked: refused at once, and the other environment’s key reads on.
    const admin = await administrator();
    await use(RevokePartnerCredentialUseCase).execute(admin, partner.id, rotated.credential.id);
    expect(await refusalOf(() => readFeed(harness, rotated.key))).toMatchObject({
      code: ErrorCode.UNAUTHENTICATED,
    });
    await readFeed(harness, production.key);
    // Revoking twice changes nothing, and is audited once.
    await use(RevokePartnerCredentialUseCase).execute(admin, partner.id, rotated.credential.id);
    expect(
      await query(`SELECT target_id FROM audit_events WHERE action = 'partner.credential_revoked'`),
    ).toEqual([{ target_id: rotated.credential.id }]);

    const statuses = (await use(ListPartnerCredentialsUseCase).execute(admin, partner.id, {})).items
      .map((credential) => [
        credential.id,
        presentCredential(credential, harness.clock.now()).status,
      ])
      .sort();
    expect(statuses).toEqual(
      [
        [partner.credentialId, PartnerCredentialStatus.Retired],
        [production.credential.id, PartnerCredentialStatus.Live],
        [rotated.credential.id, PartnerCredentialStatus.Revoked],
      ].sort(),
    );
    // A retired or revoked key cannot be named to rotate.
    expect(
      await refusalOf(async () =>
        use(IssuePartnerCredentialUseCase).execute(await administrator(), partner.id, {
          environment: PartnerEnvironment.Sandbox,
          integration: 'listing-sync',
          replacesCredentialId: rotated.credential.id as never,
        }),
      ),
    ).toMatchObject({ code: ErrorCode.PARTNER_CREDENTIAL_STATE_INVALID });
  });

  it('refuses partner administration to anyone but a platform administrator, in person and freshly re-authenticated, and writes nothing (PRT-006)', async () => {
    const partner = await contractedPartner(harness);
    const before = await snapshot();
    const support = await staffPerson(harness, 'support@platform.test', [
      PlatformRole.SupportAgent,
    ]);
    // An organization's administrator: the owner, who administers its own organization.
    const organizationAdministrator = owner;
    // A platform administrator whose sign-in is older than the step-up window.
    const stale = await feeAdministrator(harness);
    harness.clock.advanceMinutes(6);

    const attempts = (subject: Awaited<ReturnType<Person['subject']>>) => [
      () =>
        use(CreatePartnerUseCase).execute(subject, {
          legalName: 'Rival Ltd',
          type: PartnerType.Affiliate,
          contactName: 'Rival',
          contactEmail: 'rival@partner.test',
          rateLimitPerMinute: 60,
          dailyItemVolume: 10,
        }),
      () =>
        use(UpdatePartnerUseCase).execute(subject, partner.id, {
          state: PartnerState.Suspended,
          version: 2,
        }),
      () =>
        use(ApprovePartnerScopeUseCase).execute(subject, partner.id, {
          fields: ALL_FIELDS,
          intents: [ListingIntent.Sale],
          reason: 'Widening.',
        }),
      () =>
        use(IssuePartnerCredentialUseCase).execute(subject, partner.id, {
          environment: PartnerEnvironment.Production,
          integration: 'listing-sync',
        }),
      () => use(RevokePartnerCredentialUseCase).execute(subject, partner.id, partner.credentialId),
    ];
    for (const [who, code] of [
      [support, ErrorCode.FORBIDDEN],
      [organizationAdministrator, ErrorCode.FORBIDDEN],
      // A platform administrator who signed in six minutes ago: every change
      // needs a fresh sign-in (PRT-006).
      [stale, ErrorCode.STEP_UP_REQUIRED],
    ] as const) {
      const subject = await who.subject();
      for (const attempt of attempts(subject)) {
        expect(await refusalOf(attempt)).toMatchObject({ code, httpStatus: 403 });
      }
    }
    // Reading is a platform administrator’s too, without a fresh sign-in; no one else’s.
    const reads = (subject: Awaited<ReturnType<Person['subject']>>) => [
      () => use(ReadPartnersUseCase).list(subject, {}),
      () => use(ReadPartnersUseCase).one(subject, partner.id),
      () => use(ListPartnerCredentialsUseCase).execute(subject, partner.id, {}),
      () => use(ListPartnerAccessLogUseCase).execute(subject, partner.id, {}),
    ];
    for (const who of [support, organizationAdministrator]) {
      for (const read of reads(await who.subject())) {
        expect(await refusalOf(read)).toMatchObject({ code: ErrorCode.FORBIDDEN });
      }
    }
    for (const read of reads(await stale.subject())) {
      await read();
    }
    expect(await snapshot()).toEqual(before);
  });

  /* ================================================= access at the instant */

  it('ends every credential’s access at the contract’s end, with nobody acting and no job running, and begins it only at the start (PRT-007)', async () => {
    const startsAt = new Date(harness.clock.nowMs() + DAY_MS);
    const endsAt = new Date(harness.clock.nowMs() + 30 * DAY_MS);
    const partner = await contractedPartner(harness, { contract: { startsAt, endsAt } });
    const production = await use(IssuePartnerCredentialUseCase).execute(
      await administrator(),
      partner.id,
      { environment: PartnerEnvironment.Production, integration: 'listing-sync' },
    );
    const keys = [partner.key, production.key];
    const refusedFor = async (rule: PartnerAccessRefusal) => {
      for (const key of keys) {
        expect(await refusalOf(() => readFeed(harness, key))).toMatchObject({
          code: ErrorCode.PARTNER_ACCESS_REFUSED,
          details: [{ rule }],
        });
      }
    };
    await refusedFor(PartnerAccessRefusal.ContractNotStarted);
    harness.clock.set(startsAt);
    for (const key of keys) await readFeed(harness, key);
    harness.clock.set(new Date(endsAt.getTime() - 1));
    for (const key of keys) await readFeed(harness, key);
    harness.clock.set(endsAt);
    await refusedFor(PartnerAccessRefusal.ContractEnded);
    // The job skips it too, and writes nothing for it.
    await syncFeeds(harness);
    expect(await query(`SELECT count(*)::int AS n FROM partner_feed_changes`)).toEqual([{ n: 0 }]);
    // Nobody revoked anything: the contract’s end did it.
    expect(
      await query(`SELECT revoked_at, retires_at FROM partner_credentials WHERE partner_id = $1`, [
        partner.id,
      ]),
    ).toEqual([
      { revoked_at: null, retires_at: null },
      { revoked_at: null, retires_at: null },
    ]);
    expect(
      presentPartner(await use(ReadPartnersUseCase).one(await administrator(), partner.id)),
    ).toMatchObject({ accessRefusal: PartnerAccessRefusal.ContractEnded });
  });

  it('refuses a suspended partner at once, and reads again when it is reinstated (PRT-001)', async () => {
    const partner = await contractedPartner(harness);
    const admin = await administrator();
    const suspended = await use(UpdatePartnerUseCase).execute(admin, partner.id, {
      state: PartnerState.Suspended,
      version: 2,
    });
    expect(suspended.accessRefusal).toBe(PartnerAccessRefusal.Suspended);
    expect(await refusalOf(() => readFeed(harness, partner.key))).toMatchObject({
      code: ErrorCode.PARTNER_ACCESS_REFUSED,
      details: [{ rule: PartnerAccessRefusal.Suspended }],
    });
    // Against the version last read, so two administrators cannot overwrite each other.
    expect(
      await refusalOf(() =>
        use(UpdatePartnerUseCase).execute(admin, partner.id, {
          state: PartnerState.Active,
          version: 2,
        }),
      ),
    ).toMatchObject({ code: ErrorCode.STALE_VERSION });
    await use(UpdatePartnerUseCase).execute(admin, partner.id, {
      state: PartnerState.Active,
      version: 3,
    });
    await readFeed(harness, partner.key);
  });

  /* ======================================================== the access log */

  it('logs every request it can attribute, served or refused, with its credential, route, status and items, and keeps the log unaltered (PRT-004)', async () => {
    const partner = await contractedPartner(harness, { rateLimitPerMinute: 3 });
    await syncFeeds(harness);
    const forged = `ppk_${partner.keyId}_${'0'.repeat(64)}`;
    await readFeed(harness, partner.key, { limit: 10 });
    harness.clock.advanceSeconds(1);
    await partnerProfile(harness, partner.key);
    harness.clock.advanceSeconds(1);
    expect(
      await refusalOf(() => readFeed(harness, partner.key, { cursor: 'not-a-cursor' })),
    ).toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    harness.clock.advanceSeconds(1);
    expect(await refusalOf(() => readFeed(harness, forged))).toMatchObject({
      code: ErrorCode.UNAUTHENTICATED,
    });
    harness.clock.advanceSeconds(1);
    expect(await refusalOf(() => readFeed(harness, partner.key))).toMatchObject({
      code: ErrorCode.RATE_LIMITED,
      httpStatus: 429,
    });
    // A key naming no credential, or none, is attributable to no partner: no row.
    for (const key of [`ppk_${'f'.repeat(16)}_${'0'.repeat(64)}`, 'Bearer abc', undefined]) {
      expect(await refusalOf(() => readFeed(harness, key))).toMatchObject({
        code: ErrorCode.UNAUTHENTICATED,
      });
    }

    expect(await accessLog(partner.id)).toEqual([
      {
        credential_id: partner.credentialId,
        route: '/api/v1/partner/listing-changes',
        status_code: 200,
        refusal: null,
        items_served: 1,
      },
      {
        credential_id: partner.credentialId,
        route: '/api/v1/partner/profile',
        status_code: 200,
        refusal: null,
        items_served: 0,
      },
      {
        credential_id: partner.credentialId,
        route: '/api/v1/partner/listing-changes',
        status_code: 422,
        refusal: ErrorCode.VALIDATION_FAILED,
        items_served: 0,
      },
      {
        credential_id: partner.credentialId,
        route: '/api/v1/partner/listing-changes',
        status_code: 401,
        refusal: ErrorCode.UNAUTHENTICATED,
        items_served: 0,
      },
      {
        credential_id: partner.credentialId,
        route: '/api/v1/partner/listing-changes',
        status_code: 429,
        refusal: ErrorCode.RATE_LIMITED,
        items_served: 0,
      },
    ]);
    expect(await query(`SELECT count(*)::int AS n FROM partner_access_log`)).toEqual([{ n: 5 }]);
    // Read back for an administrator, newest first, with the key id and never the secret.
    const page = await use(ListPartnerAccessLogUseCase).execute(await administrator(), partner.id, {
      limit: 2,
    });
    expect(page.items.map((record) => [record.entry.statusCode, record.keyId])).toEqual([
      [429, partner.keyId],
      [401, partner.keyId],
    ]);
    // Kept as written: the database refuses a change or a deletion.
    for (const statement of [
      `UPDATE partner_access_log SET status_code = 200, refusal = NULL WHERE status_code = 429`,
      `DELETE FROM partner_access_log`,
    ]) {
      expect(await refusalOf(() => query(statement))).toMatchObject({
        code: '23514',
        constraint: 'partner_access_log_append_only',
      });
    }
  });

  /* ============================================ PRT-013: limits and volume */

  it('rate limits each partner per minute, alone: another partner reads on, and the next minute reads again (PRT-004, PRT-013)', async () => {
    const limited = await contractedPartner(harness, { rateLimitPerMinute: 2 });
    const other = await contractedPartner(harness, {
      rateLimitPerMinute: 2,
      legalName: 'Other Ltd',
    });
    // Signing staff in moved the clock: start at the top of the next minute,
    // so the window is a whole minute long.
    harness.clock.advanceMs(60_000 - (harness.clock.nowMs() % 60_000));
    await readFeed(harness, limited.key);
    await readFeed(harness, limited.key);
    harness.clock.advanceSeconds(20);
    expect(await refusalOf(() => readFeed(harness, limited.key))).toMatchObject({
      code: ErrorCode.RATE_LIMITED,
      httpStatus: 429,
      retryAfterSeconds: 40,
    });
    await readFeed(harness, other.key);
    harness.clock.advanceSeconds(40);
    await readFeed(harness, limited.key);
  });

  it('caps a page at what is left of the agreed volume, then refuses and alerts once a day, until the next UTC day (PRT-013)', async () => {
    const partner = await contractedPartner(harness, { dailyItemVolume: 3 });
    await appendDeletes(partner.id, 5);
    const first = await readFeed(harness, partner.key, { limit: 100 });
    expect(first.items).toHaveLength(3);
    expect(first.pageInfo).toMatchObject({ hasNextPage: true, limit: 3 });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(
        await refusalOf(() =>
          readFeed(harness, partner.key, { cursor: first.pageInfo.nextCursor }),
        ),
      ).toMatchObject({
        code: ErrorCode.PARTNER_VOLUME_EXCEEDED,
        httpStatus: 429,
        // The seconds left to the next UTC day.
        retryAfterSeconds: Math.ceil(
          (Date.parse('2027-05-04T00:00:00.000Z') - harness.clock.nowMs()) / 1_000,
        ),
      });
    }
    // The profile serves no listing, so it is never refused for the volume.
    await partnerProfile(harness, partner.key);
    expect(
      await query(
        `SELECT kind, to_char(day, 'YYYY-MM-DD') AS day FROM partner_alerts WHERE partner_id = $1`,
        [partner.id],
      ),
    ).toEqual([{ kind: 'volume_exceeded', day: '2027-05-03' }]);

    harness.clock.set('2027-05-04T00:00:00.000Z');
    const next = await readFeed(harness, partner.key, { cursor: first.pageInfo.nextCursor });
    expect(next.items).toHaveLength(2);
    expect(next.pageInfo.hasNextPage).toBe(false);
  });

  it('holds the agreed volume when reads race for the last of it, in rounds (PRT-013)', async () => {
    for (let round = 0; round < 3; round += 1) {
      const partner = await contractedPartner(harness, {
        dailyItemVolume: 4,
        legalName: `Racing Portal ${round} Ltd`,
      });
      await appendDeletes(partner.id, 12);
      const results = await Promise.allSettled(
        Array.from({ length: 8 }, () => readFeed(harness, partner.key, { limit: 1 })),
      );
      const served = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value.items.length] : [],
      );
      const refused = results.flatMap((result) =>
        result.status === 'rejected' ? [(result.reason as Refusal).code] : [],
      );
      expect({ round, served: served.reduce((sum, n) => sum + n, 0) }).toEqual({
        round,
        served: 4,
      });
      expect({ round, refused }).toEqual({
        round,
        refused: Array.from({ length: 4 }, () => ErrorCode.PARTNER_VOLUME_EXCEEDED),
      });
      expect(
        await query(
          `SELECT sum(items_served)::int AS served, count(*) FILTER (WHERE status_code = 429)::int AS refused
             FROM partner_access_log WHERE partner_id = $1`,
          [partner.id],
        ),
      ).toEqual([{ served: 4, refused: 4 }]);
      expect(
        await query(`SELECT count(*)::int AS n FROM partner_alerts WHERE partner_id = $1`, [
          partner.id,
        ]),
      ).toEqual([{ n: 1 }]);
    }
  });

  /* ================================================= the database’s guards */

  describe('the database holds the registry’s rules', () => {
    let partner: Partner;
    let adminId: string;

    beforeEach(async () => {
      partner = await contractedPartner(harness);
      adminId = (await query<Array<{ created_by: string }>>(`SELECT created_by FROM partners`))[0]!
        .created_by;
    });

    const insertPartner = (overrides: Record<string, unknown>) => {
      const row = {
        id: randomUUID(),
        legal_name: 'Raw Ltd',
        type: 'distribution',
        contact_name: 'Raw',
        contact_email: 'raw@partner.test',
        contract_reference: 'PA-RAW',
        contract_starts_at: START,
        contract_ends_at: '2028-05-03T09:00:00.000Z',
        rate_limit_per_minute: 60,
        daily_item_volume: 1_000,
        state: 'active',
        created_by: adminId,
        created_at: START,
        updated_at: START,
        version: 1,
        ...overrides,
      };
      const columns = Object.keys(row);
      return query(
        `INSERT INTO partners (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row),
      );
    };

    it('a contract is a reference and two ordered instants, all or none (PRT-001, PRT-005)', async () => {
      for (const overrides of [
        { contract_ends_at: null },
        { contract_starts_at: null },
        { contract_reference: null },
        { contract_reference: '  ' },
        { contract_ends_at: START },
      ]) {
        expect(await refusalOf(() => insertPartner(overrides))).toMatchObject({
          code: '23514',
          constraint: 'partners_contract_complete',
        });
      }
      await insertPartner({
        contract_reference: null,
        contract_starts_at: null,
        contract_ends_at: null,
      });
      expect(await refusalOf(() => insertPartner({ rate_limit_per_minute: 0 }))).toMatchObject({
        constraint: 'partners_limits_valid',
      });
    });

    it('a partner is one of the catalogued types, and active or suspended (PRT-001)', async () => {
      expect(await refusalOf(() => insertPartner({ type: 'marketplace' }))).toMatchObject({
        code: '23514',
        constraint: 'partners_type_valid',
      });
      for (const state of ['pending', 'connected']) {
        expect(await refusalOf(() => insertPartner({ state }))).toMatchObject({
          code: '23514',
          constraint: 'partners_state_valid',
        });
      }
      expect(
        await refusalOf(() =>
          query(`UPDATE partners SET state = 'archived' WHERE id = $1`, [partner.id]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'partners_state_valid' });
      await insertPartner({ type: 'affiliate', state: 'suspended' });
    });

    it('a scope names only catalogued fields and intents, in order, and never changes (PRT-008, PRT-010)', async () => {
      const scope = (version: number, fields: string[], intents: string[] = ['sale']) =>
        query(
          `INSERT INTO partner_scopes (id, partner_id, version, fields, intents, reason, approved_by, approved_at)
           VALUES ($1, $2, $3, $4, $5, 'raw', $6, $7)`,
          [randomUUID(), partner.id, version, fields, intents, adminId, START],
        );
      for (const fields of [
        ['ownerEmail'],
        ['title', 'organizationId'],
        ['title', null as never],
      ]) {
        expect(await refusalOf(() => scope(2, fields))).toMatchObject({
          code: '23514',
          constraint: 'partner_scopes_fields_catalogued',
        });
      }
      expect(await refusalOf(() => scope(2, ['title'], ['auction']))).toMatchObject({
        constraint: 'partner_scopes_intents_valid',
      });
      expect(await refusalOf(() => scope(3, ['title']))).toMatchObject({
        code: '23514',
        constraint: 'partner_scopes_in_order',
      });
      for (const statement of [
        `UPDATE partner_scopes SET fields = ARRAY['title']`,
        `DELETE FROM partner_scopes`,
      ]) {
        expect(await refusalOf(() => query(statement))).toMatchObject({
          code: '23514',
          constraint: 'partner_scopes_immutable',
        });
      }
      await scope(2, []);
    });

    it('a credential is a hash, issued live, revoked once, retired once, one current per environment and integration, and never deleted (PRT-002, PRT-003)', async () => {
      const credential = (overrides: Record<string, unknown> = {}) => {
        const row = {
          id: randomUUID(),
          partner_id: partner.id,
          environment: 'production',
          integration: 'raw',
          key_id: randomUUID().replace(/-/g, '').slice(0, 16),
          secret_hash: sha256(randomUUID()),
          created_by: adminId,
          created_at: harness.clock.now(),
          ...overrides,
        };
        const columns = Object.keys(row);
        return query(
          `INSERT INTO partner_credentials (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
          Object.values(row),
        );
      };
      expect(await refusalOf(() => credential({ secret_hash: partner.key }))).toMatchObject({
        code: '23514',
        constraint: 'partner_credentials_hash_only',
      });
      expect(
        await refusalOf(() => credential({ revoked_at: harness.clock.now(), revoked_by: adminId })),
      ).toMatchObject({ code: '23514', constraint: 'partner_credentials_issued_live' });
      expect(
        await refusalOf(() => credential({ environment: 'sandbox', integration: 'listing-sync' })),
      ).toMatchObject({ code: '23505', constraint: 'partner_credentials_one_current' });
      expect(await refusalOf(() => credential({ key_id: partner.keyId }))).toMatchObject({
        code: '23505',
        constraint: 'partner_credentials_key_once',
      });

      const id = partner.credentialId;
      for (const [statement, constraint] of [
        [
          `UPDATE partner_credentials SET secret_hash = '${sha256('another')}' WHERE id = $1`,
          'partner_credentials_immutable',
        ],
        [
          `UPDATE partner_credentials SET key_id = '0123456789abcdef' WHERE id = $1`,
          'partner_credentials_immutable',
        ],
        [`DELETE FROM partner_credentials WHERE id = $1`, 'partner_credentials_immutable'],
      ] as const) {
        expect(await refusalOf(() => query(statement, [id]))).toMatchObject({
          code: '23514',
          constraint,
        });
      }
      // A revocation names who made it, and a retirement falls after the issue.
      expect(
        await refusalOf(() =>
          query(`UPDATE partner_credentials SET revoked_at = $2 WHERE id = $1`, [
            id,
            harness.clock.now(),
          ]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'partner_credentials_revocation_complete' });
      await credential({ id: '00000000-0000-4000-8000-000000000002', integration: 'early' });
      expect(
        await refusalOf(() =>
          query(`UPDATE partner_credentials SET retires_at = created_at WHERE id = $1`, [
            '00000000-0000-4000-8000-000000000002',
          ]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'partner_credentials_retires_after_issue' });

      await query(`UPDATE partner_credentials SET revoked_at = $2, revoked_by = $3 WHERE id = $1`, [
        id,
        harness.clock.now(),
        adminId,
      ]);
      expect(
        await refusalOf(() =>
          query(
            `UPDATE partner_credentials SET revoked_at = NULL, revoked_by = NULL WHERE id = $1`,
            [id],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'partner_credentials_revoked_once' });

      await credential({ id: '00000000-0000-4000-8000-000000000001', integration: 'retiring' });
      await query(`UPDATE partner_credentials SET retires_at = $2 WHERE id = $1`, [
        '00000000-0000-4000-8000-000000000001',
        new Date(harness.clock.nowMs() + 3_600_000),
      ]);
      expect(
        await refusalOf(() =>
          query(`UPDATE partner_credentials SET retires_at = $2 WHERE id = $1`, [
            '00000000-0000-4000-8000-000000000001',
            new Date(harness.clock.nowMs() + 7_200_000),
          ]),
        ),
      ).toMatchObject({ code: '23514', constraint: 'partner_credentials_retired_once' });
    });

    it('the feed’s changes and the access log are append-only, and an alert is raised once a day (PRT-004, PRT-012, PRT-013)', async () => {
      await appendDeletes(partner.id, 1);
      for (const statement of [
        `UPDATE partner_feed_changes SET change = 'upsert'`,
        `DELETE FROM partner_feed_changes`,
      ]) {
        expect(await refusalOf(() => query(statement))).toMatchObject({
          code: '23514',
          constraint: 'partner_feed_changes_append_only',
        });
      }
      // A change is an upsert or a delete, and nothing else.
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO partner_feed_changes (partner_id, listing_id, change, recorded_at)
             SELECT $1, listing_id, 'moved', $2 FROM partner_feed_changes LIMIT 1`,
            [partner.id, harness.clock.now()],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'partner_feed_changes_change_valid' });
      const log = (statusCode: number, refusal: string | null, items: number) =>
        query(
          `INSERT INTO partner_access_log (id, partner_id, credential_id, method, route, status_code,
             refusal, items_served, correlation_id, at)
           VALUES ($1, $2, $3, 'GET', '/api/v1/partner/profile', $4, $5, $6, 'raw', $7)`,
          [
            randomUUID(),
            partner.id,
            partner.credentialId,
            statusCode,
            refusal,
            items,
            harness.clock.now(),
          ],
        );
      for (const [statusCode, refusal, items] of [
        [200, 'RATE_LIMITED', 0],
        [429, null, 0],
        [429, 'RATE_LIMITED', 3],
      ] as const) {
        expect(await refusalOf(() => log(statusCode, refusal, items))).toMatchObject({
          code: '23514',
        });
      }
      const alert = () =>
        query(
          `INSERT INTO partner_alerts (id, partner_id, kind, day, summary, raised_at)
           VALUES ($1, $2, 'volume_exceeded', '2027-05-03', 'raw', $3)`,
          [randomUUID(), partner.id, harness.clock.now()],
        );
      await alert();
      expect(await refusalOf(alert)).toMatchObject({
        code: '23505',
        constraint: 'partner_alerts_once',
      });
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO partner_feed_items (partner_id, listing_id, item_hash, present, updated_at)
             SELECT $1, id, NULL, true, $2 FROM listings LIMIT 1`,
            [partner.id, harness.clock.now()],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'partner_feed_items_hash_when_present' });
    });
  });
});
