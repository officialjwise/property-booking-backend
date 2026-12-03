import {
  AuditAction,
  ErrorCode,
  LandTenure,
  OrganizationRole,
  PropertyType,
  UnitType,
  type CreatePropertyRequest,
} from '@officialjwise/property-booking-contracts';
import {
  ArchivePropertyUseCase,
  CreatePropertyUseCase,
  GetPropertyUseCase,
  UpdatePropertyUseCase,
} from '../../src/modules/properties/application/property.use-cases';
import {
  ArchiveUnitUseCase,
  CreateUnitUseCase,
  ListUnitsUseCase,
} from '../../src/modules/properties/application/unit.use-cases';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { addMember, createOrganization, person, type Person } from '../support/organization-flows';

/** PROP-001 to PROP-009: the property model, its units, and archive rather than delete. */
describe('properties and units (PROP-001 to PROP-009)', () => {
  let harness: ApplicationHarness;
  let admin: Person;
  let agent: Person;
  let readOnly: Person;
  let stranger: Person;
  let organizationId: string;

  const DWELLING: CreatePropertyRequest = {
    type: PropertyType.SingleDwelling,
    address: {
      streetLine: '14 Liberation Road',
      locality: 'Airport Residential Area',
      administrativeArea: 'Greater Accra',
      country: 'GH',
      nationalAddressCode: 'GA-183-8164',
    },
    coordinates: { latitude: 5.603717, longitude: -0.186964 },
    timeZone: 'Africa/Accra',
  };

  const BLOCK: CreatePropertyRequest = { ...DWELLING, type: PropertyType.ApartmentBlock };

  const create = async (who: Person, request: CreatePropertyRequest, org = organizationId) =>
    harness.moduleRef.get(CreatePropertyUseCase).execute(await who.subject(), org, request);

  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
    admin = await person(harness, 'admin@accra-homes.test');
    agent = await person(harness, 'agent@accra-homes.test');
    readOnly = await person(harness, 'reader@accra-homes.test');
    stranger = await person(harness, 'admin@rival.test');
    organizationId = await createOrganization(harness, admin);
    await addMember(harness, admin, organizationId, agent, OrganizationRole.Agent);
    await addMember(harness, admin, organizationId, readOnly, OrganizationRole.ReadOnly);
    await createOrganization(harness, stranger, { legalName: 'Rival Ltd', displayName: 'Rival' });
  });

  afterAll(async () => {
    await harness.close();
  });

  it('records the whole model, with coordinates exactly as given (PROP-001, PROP-003, PROP-004)', async () => {
    const property = await create(agent, DWELLING);
    expect(property).toMatchObject({
      organizationId,
      type: PropertyType.SingleDwelling,
      locality: 'Airport Residential Area',
      country: 'GH',
      nationalAddressCode: 'GA-183-8164',
      timeZone: 'Africa/Accra',
    });
    const [row] = await query<Array<{ latitude: string; longitude: string }>>(
      `SELECT latitude, longitude FROM properties WHERE id = $1`,
      [property.id],
    );
    expect(row).toEqual({ latitude: '5.603717', longitude: '-0.186964' });
  });

  it('keeps the PostGIS point in step with the canonical coordinates, where PostGIS exists (ADR-0005, PROP-004)', async () => {
    const [extension] = await query<unknown[]>(
      `SELECT 1 FROM pg_extension WHERE extname = 'postgis'`,
    );
    const property = await create(agent, DWELLING);
    if (!extension) {
      // Without PostGIS there is no geography column at all: the canonical
      // columns are the whole record, and nothing else needs keeping in step.
      const columns = await query<unknown[]>(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'properties' AND column_name = 'location'`,
      );
      expect(columns).toHaveLength(0);
      return;
    }
    const pointOf = async () =>
      (
        await query<Array<{ lat: number; lng: number }>>(
          `SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng FROM properties WHERE id = $1`,
          [property.id],
        )
      )[0];
    expect(await pointOf()).toEqual({ lat: 5.603717, lng: -0.186964 });
    await query(`UPDATE properties SET latitude = 5.61, longitude = -0.2 WHERE id = $1`, [
      property.id,
    ]);
    expect(await pointOf()).toEqual({ lat: 5.61, lng: -0.2 });
    // A direct write to the derived column is overwritten from the canonical one.
    await query(
      `UPDATE properties SET location = ST_SetSRID(ST_MakePoint(0, 0), 4326)::geography WHERE id = $1`,
      [property.id],
    );
    expect(await pointOf()).toEqual({ lat: 5.61, lng: -0.2 });
  });

  it('refuses a seventh decimal place, a made-up zone and a malformed digital address, all at once', async () => {
    await expect(
      create(agent, {
        ...DWELLING,
        address: { ...DWELLING.address, nationalAddressCode: 'GA1838164' },
        coordinates: { latitude: 5.6037171, longitude: -0.186964 },
        timeZone: 'Mars/Olympus_Mons',
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
      details: expect.arrayContaining([
        expect.objectContaining({ field: 'coordinates.latitude', rule: 'precision' }),
        expect.objectContaining({ field: 'timeZone', rule: 'time_zone' }),
        expect.objectContaining({ field: 'address.nationalAddressCode', rule: 'format' }),
      ]),
    });
    expect(await query<unknown[]>(`SELECT id FROM properties`)).toHaveLength(0);
  });

  it('makes a single dwelling with exactly one unit, and refuses a second (PROP-006)', async () => {
    const property = await create(agent, DWELLING);
    const units = await harness.moduleRef
      .get(ListUnitsUseCase)
      .execute(await agent.subject(), property.id, {});
    expect(units.items).toHaveLength(1);
    expect(units.items[0]).toMatchObject({ reference: 'Main', type: UnitType.House, capacity: 1 });

    await expect(
      harness.moduleRef.get(CreateUnitUseCase).execute(await agent.subject(), property.id, {
        reference: 'Annex',
        type: UnitType.Room,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });

    // The database holds it with the use-case bypassed.
    await expect(
      query(
        `INSERT INTO units (organization_id, property_id, reference, type, created_by, created_at, updated_at)
         VALUES ($1, $2, 'Annex', 'room', $3, now(), now())`,
        [organizationId, property.id, agent.userId],
      ),
    ).rejects.toMatchObject({ constraint: 'units_single_dwelling_one_unit' });
  });

  it('holds a single dwelling to one unit when two arrive at once (PROP-006)', async () => {
    const property = await create(agent, DWELLING);
    // Clear the way: the dwelling's own unit archived, so either newcomer alone would fit.
    await query(`UPDATE units SET archived_at = now(), archived_by = $2 WHERE property_id = $1`, [
      property.id,
      agent.userId,
    ]);
    const insert = (reference: string) =>
      harness.dataSource.transaction(async (manager) => {
        await manager.query(
          `INSERT INTO units (organization_id, property_id, reference, type, created_by, created_at, updated_at)
           VALUES ($1, $2, $3, 'house', $4, now(), now())`,
          [organizationId, property.id, reference, agent.userId],
        );
        await manager.query(`SELECT pg_sleep(0.05)`);
      });
    const outcomes = await Promise.allSettled([insert('First'), insert('Second')]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const [count] = await query<Array<{ live: string }>>(
      `SELECT count(*) AS live FROM units WHERE property_id = $1 AND archived_at IS NULL`,
      [property.id],
    );
    expect(count?.live).toBe('1');
  });

  it('pools identical units with a real capacity, and refuses none or less (PROP-007)', async () => {
    const block = await create(agent, BLOCK);
    const pooled = await harness.moduleRef
      .get(CreateUnitUseCase)
      .execute(await agent.subject(), block.id, {
        reference: 'Standard room',
        type: UnitType.Room,
        capacity: 12,
        floorArea: { value: 18.5, unit: 'sqm' },
        maxOccupancy: 2,
      });
    const [stored] = await query<
      Array<{ capacity: number; floor_area: string; floor_area_unit: string }>
    >(`SELECT capacity, floor_area, floor_area_unit FROM units WHERE id = $1`, [pooled.id]);
    expect(stored).toEqual({ capacity: 12, floor_area: '18.50', floor_area_unit: 'sqm' });
    await expect(query(`UPDATE units SET capacity = 0 WHERE id = $1`, [pooled.id])).rejects.toThrow(
      /units_capacity_positive/,
    );
    await expect(
      query(`UPDATE units SET floor_area_unit = NULL WHERE id = $1`, [pooled.id]),
    ).rejects.toThrow(/units_floor_area_with_unit/);
  });

  it('keeps land details on land, and the title reference to the organization (PROP-008)', async () => {
    const land = await create(agent, {
      ...DWELLING,
      type: PropertyType.Land,
      land: {
        parcelSizeSqm: 650.5,
        boundaryDescription: 'Bounded by the Liberation Road service lane to the east',
        tenure: LandTenure.Leasehold,
        titleReference: 'GA-T-2019/4421',
      },
    });
    expect(land).toMatchObject({ landTitleReference: 'GA-T-2019/4421', landTenure: 'leasehold' });

    await expect(
      create(agent, { ...DWELLING, land: { tenure: LandTenure.Freehold } }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    const dwelling = await create(agent, DWELLING);
    await expect(
      query(`UPDATE properties SET land_title_reference = 'X' WHERE id = $1`, [dwelling.id]),
    ).rejects.toThrow(/properties_land_only/);
  });

  it('refuses a half-described property, a changed type and a bad country in the database', async () => {
    const property = await create(agent, BLOCK);
    await expect(
      query(`UPDATE properties SET time_zone = NULL WHERE id = $1`, [property.id]),
    ).rejects.toThrow(/properties_model_complete/);
    await expect(
      query(`UPDATE properties SET type = 'office' WHERE id = $1`, [property.id]),
    ).rejects.toMatchObject({ constraint: 'properties_type_fixed' });
    await expect(
      query(`UPDATE properties SET country = 'Ghana' WHERE id = $1`, [property.id]),
    ).rejects.toThrow(/properties_country_valid/);
  });

  it('keeps a unit inside its property’s organization (units_property_fk)', async () => {
    const property = await create(agent, BLOCK);
    const [rival] = await query<Array<{ id: string }>>(
      `SELECT id FROM organizations WHERE id <> $1`,
      [organizationId],
    );
    await expect(
      query(
        `INSERT INTO units (organization_id, property_id, reference, type, created_by, created_at, updated_at)
         VALUES ($1, $2, 'Stray', 'room', $3, now(), now())`,
        [rival?.id, property.id, agent.userId],
      ),
    ).rejects.toThrow(/units_property_fk/);
  });

  it('archives rather than deletes, with its units, and takes nothing new after (PROP-009)', async () => {
    const block = await create(agent, BLOCK);
    const unit = await harness.moduleRef
      .get(CreateUnitUseCase)
      .execute(await agent.subject(), block.id, { reference: 'Flat 1', type: UnitType.Apartment });

    await harness.moduleRef.get(ArchivePropertyUseCase).execute(await admin.subject(), block.id);
    await harness.moduleRef.get(ArchivePropertyUseCase).execute(await admin.subject(), block.id);

    const [property] = await query<Array<{ archived_at: Date | null; archived_by: string }>>(
      `SELECT archived_at, archived_by FROM properties WHERE id = $1`,
      [block.id],
    );
    expect(property?.archived_at).not.toBeNull();
    expect(property?.archived_by).toBe(admin.userId);
    const [archivedUnit] = await query<Array<{ archived_at: Date | null }>>(
      `SELECT archived_at FROM units WHERE id = $1`,
      [unit.id],
    );
    expect(archivedUnit?.archived_at).not.toBeNull();

    await expect(query(`DELETE FROM properties WHERE id = $1`, [block.id])).rejects.toThrow();
    await expect(
      harness.moduleRef.get(CreateUnitUseCase).execute(await agent.subject(), block.id, {
        reference: 'Flat 2',
        type: UnitType.Apartment,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
    await expect(
      query(
        `INSERT INTO units (organization_id, property_id, reference, type, created_by, created_at, updated_at)
         VALUES ($1, $2, 'Flat 2', 'apartment', $3, now(), now())`,
        [organizationId, block.id, agent.userId],
      ),
    ).rejects.toMatchObject({ constraint: 'units_property_not_archived' });
    const audit = await query<Array<{ action: string }>>(
      `SELECT action FROM audit_events WHERE target_id = $1 ORDER BY occurred_at`,
      [block.id],
    );
    expect(audit.map((row) => row.action)).toEqual([
      AuditAction.PropertyCreated,
      AuditAction.PropertyArchived,
    ]);
  });

  it('keeps a single dwelling’s unit until the dwelling goes', async () => {
    const dwelling = await create(agent, DWELLING);
    const [unit] = (
      await harness.moduleRef.get(ListUnitsUseCase).execute(await agent.subject(), dwelling.id, {})
    ).items;
    await expect(
      harness.moduleRef.get(ArchiveUnitUseCase).execute(await agent.subject(), unit!.id),
    ).rejects.toMatchObject({ code: ErrorCode.CONFLICT });
  });

  it('records changed parts but never a location in the audit trail', async () => {
    const property = await create(agent, DWELLING);
    harness.clock.advanceMinutes(1);
    const updated = await harness.moduleRef
      .get(UpdatePropertyUseCase)
      .execute(await agent.subject(), property.id, {
        coordinates: { latitude: 5.604, longitude: -0.187 },
        timeZone: 'Africa/Accra',
      });
    expect(updated).toMatchObject({ latitude: '5.604000', longitude: '-0.187000' });
    const [entry] = await query<Array<{ metadata: unknown }>>(
      `SELECT metadata FROM audit_events WHERE action = $1`,
      [AuditAction.PropertyUpdated],
    );
    expect(entry?.metadata).toEqual({ changed: ['coordinates', 'timeZone'] });
    expect(JSON.stringify(entry)).not.toMatch(/5\.60|0\.18/);
  });

  it('lets administrators and agents describe stock, members read it, and outsiders learn nothing (NFR-026)', async () => {
    await expect(create(readOnly, DWELLING)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    const property = await create(agent, DWELLING);
    await expect(
      harness.moduleRef.get(GetPropertyUseCase).execute(await readOnly.subject(), property.id),
    ).resolves.toMatchObject({ id: property.id });
    await expect(
      harness.moduleRef.get(GetPropertyUseCase).execute(await stranger.subject(), property.id),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(
      harness.moduleRef
        .get(UpdatePropertyUseCase)
        .execute(await stranger.subject(), property.id, { timeZone: 'Africa/Accra' }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(
      harness.moduleRef.get(ArchivePropertyUseCase).execute(await agent.subject(), property.id),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
  });
});
