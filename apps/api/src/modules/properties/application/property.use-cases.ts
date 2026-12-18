import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  OrganizationStatus,
  PlatformRole,
  PropertyType,
  type ApiErrorDetail,
  type CreatePropertyRequest,
  type CursorPage,
  isUuid,
  type OrganizationPropertiesQuery,
  type LandDetailsInput,
  type StructuredAddressInput,
  type UpdatePropertyRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict, notFound, validationFailed } from '@/common/errors/app-error';
import { containing } from '@/common/database/text-match';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { lockOrganization, scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import {
  SINGLE_DWELLING_UNIT,
  addressProblems,
  coordinateProblems,
  landProblems,
  timeZoneProblems,
  toNumeric,
} from '../domain/property-model';
import type { PropertyEntity } from '../infrastructure/property.entities';
import { PropertyTables } from '../infrastructure/property-tables';
import { PropertyChangeHooks, type PropertyPart } from './property-change-hooks';

/** Staff who read any organization's stock. Kept in step with `catalogue.policies.ts`. */
export const CATALOGUE_STAFF_READERS = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
] as const;

function addressColumns(address: StructuredAddressInput): QueryDeepPartialEntity<PropertyEntity> {
  return {
    houseNumber: address.houseNumber ?? null,
    streetLine: address.streetLine ?? null,
    streetLine2: address.streetLine2 ?? null,
    locality: address.locality,
    administrativeArea: address.administrativeArea,
    postalCode: address.postalCode ?? null,
    country: address.country,
    nationalAddressCode: address.nationalAddressCode ?? null,
  };
}

function landColumns(land: LandDetailsInput | undefined): QueryDeepPartialEntity<PropertyEntity> {
  return {
    landParcelSizeSqm: toNumeric(land?.parcelSizeSqm),
    landBoundaryDescription: land?.boundaryDescription ?? null,
    landTenure: land?.tenure ?? null,
    landTitleReference: land?.titleReference ?? null,
  };
}

/** Locks a property the subject's memberships reach, or null. */
export function lockProperty(
  manager: EntityManager,
  subject: UserSubject,
  propertyId: string,
): Promise<PropertyEntity | null> {
  return PropertyTables.properties.findOne(
    manager,
    OrganizationScope.ofSubject(subject),
    { id: propertyId },
    { lock: 'pessimistic_write' },
  );
}

/** `POST /organizations/{organizationId}/properties`. PROP-001 to PROP-008. */
@Injectable()
export class CreatePropertyUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    request: CreatePropertyRequest,
  ): Promise<PropertyEntity> {
    const problems: ApiErrorDetail[] = [
      ...addressProblems(request.address),
      ...coordinateProblems(request.coordinates),
      ...timeZoneProblems(request.timeZone),
      ...landProblems(request.type, request.land),
    ];
    const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
    return this.dataSource.transaction(async (manager) => {
      const organization = await lockOrganization(manager, scope, organizationId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.PropertyCreate, {
        type: 'organization',
        id: organizationId,
      });
      if (!organization) {
        throw notFound('Organization');
      }
      if (problems.length > 0) {
        throw validationFailed(problems);
      }
      if (organization.status === OrganizationStatus.Closed) {
        throw new AppError(
          ErrorCode.ORGANIZATION_STATE_INVALID,
          'A closed organization cannot record a property.',
        );
      }
      const now = this.clock.now();
      const property = await PropertyTables.properties.insert(manager, scope, {
        id: randomUUID(),
        organizationId,
        createdBy: actor.userId,
        createdAt: now,
        type: request.type,
        ...(addressColumns(request.address) as Partial<PropertyEntity>),
        latitude: toNumeric(request.coordinates.latitude),
        longitude: toNumeric(request.coordinates.longitude),
        timeZone: request.timeZone,
        ...(landColumns(request.land) as Partial<PropertyEntity>),
        updatedAt: now,
        archivedAt: null,
        archivedBy: null,
      });
      // PROP-006: a single dwelling is a property with exactly one unit.
      if (request.type === PropertyType.SingleDwelling) {
        await PropertyTables.units.insert(manager, scope, {
          id: randomUUID(),
          organizationId,
          propertyId: property.id,
          reference: SINGLE_DWELLING_UNIT.reference,
          type: SINGLE_DWELLING_UNIT.type,
          bedrooms: null,
          bathrooms: null,
          floorArea: null,
          floorAreaUnit: null,
          floorLevel: null,
          maxOccupancy: null,
          capacity: SINGLE_DWELLING_UNIT.capacity,
          createdBy: actor.userId,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          archivedBy: null,
        });
      }
      await this.audit.record(
        {
          action: AuditAction.PropertyCreated,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'property',
          targetId: property.id,
          metadata: { type: request.type },
        },
        manager,
      );
      return property;
    });
  }
}

/** `PATCH /properties/{propertyId}`. The type never changes. */
@Injectable()
export class UpdatePropertyUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly hooks: PropertyChangeHooks,
  ) {}

  async execute(
    subject: UserSubject,
    propertyId: string,
    request: UpdatePropertyRequest,
  ): Promise<PropertyEntity> {
    return this.dataSource.transaction(async (manager) => {
      const property = await lockProperty(manager, subject, propertyId);
      if (!property) {
        throw notFound('Property');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.PropertyUpdate, {
        type: 'property',
        organizationId: property.organizationId,
      });
      if (property.archivedAt) {
        throw conflict('An archived property cannot change.');
      }
      if (property.type === null) {
        throw conflict(
          'This property was recorded with its identity only; it has no model to change.',
        );
      }
      const problems: ApiErrorDetail[] = [
        ...(request.address ? addressProblems(request.address) : []),
        ...(request.coordinates ? coordinateProblems(request.coordinates) : []),
        ...(request.timeZone !== undefined ? timeZoneProblems(request.timeZone) : []),
        ...landProblems(property.type, request.land),
      ];
      if (problems.length > 0) {
        throw validationFailed(problems);
      }

      const before: PropertyEntity = { ...property };
      const patch: QueryDeepPartialEntity<PropertyEntity> = {};
      const changed: PropertyPart[] = [];
      if (request.address) {
        Object.assign(patch, addressColumns(request.address));
        changed.push('address');
      }
      if (request.coordinates) {
        patch.latitude = toNumeric(request.coordinates.latitude);
        patch.longitude = toNumeric(request.coordinates.longitude);
        changed.push('coordinates');
      }
      if (request.timeZone !== undefined) {
        patch.timeZone = request.timeZone;
        changed.push('timeZone');
      }
      if (request.land) {
        // Partial: only what is given changes.
        const land = request.land;
        if (land.parcelSizeSqm !== undefined) {
          patch.landParcelSizeSqm = toNumeric(land.parcelSizeSqm);
        }
        if (land.boundaryDescription !== undefined) {
          patch.landBoundaryDescription = land.boundaryDescription;
        }
        if (land.tenure !== undefined) {
          patch.landTenure = land.tenure;
        }
        if (land.titleReference !== undefined) {
          patch.landTitleReference = land.titleReference;
        }
        changed.push('land');
      }
      if (changed.length === 0) {
        return property;
      }
      const now = this.clock.now();
      patch.updatedAt = now;
      const scope = OrganizationScope.ofSubject(actor);
      await PropertyTables.properties.update(manager, scope, { id: property.id }, patch);
      const after = await PropertyTables.properties.findOne(manager, scope, { id: property.id });
      if (!after) {
        throw notFound('Property');
      }
      await this.hooks.propertyChanged(manager, {
        kind: 'updated',
        before,
        after,
        changed,
        actorId: actor.userId,
        at: now,
      });
      await this.audit.record(
        {
          action: AuditAction.PropertyUpdated,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: property.organizationId,
          targetType: 'property',
          targetId: property.id,
          // Which parts, never their values: a precise location is not audit material.
          metadata: { changed },
        },
        manager,
      );
      return after;
    });
  }
}

/**
 * `DELETE /properties/{propertyId}`. Archives: a property is never
 * hard-deleted through the API, and the database refuses a DELETE outright
 * (`properties_no_delete`). Its units are archived with it, and whatever it
 * carried is withdrawn by the modules that depend on it. PROP-009.
 */
@Injectable()
export class ArchivePropertyUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly hooks: PropertyChangeHooks,
  ) {}

  async execute(subject: UserSubject, propertyId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const property = await lockProperty(manager, subject, propertyId);
      if (!property) {
        throw notFound('Property');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.PropertyArchive, {
        type: 'property',
        organizationId: property.organizationId,
      });
      if (property.archivedAt) {
        return; // already archived: the same outcome again
      }
      const now = this.clock.now();
      const scope = OrganizationScope.ofSubject(actor);
      const before: PropertyEntity = { ...property };
      await PropertyTables.properties.update(
        manager,
        scope,
        { id: property.id },
        { archivedAt: now, archivedBy: actor.userId, updatedAt: now },
      );
      await PropertyTables.units.update(
        manager,
        scope,
        { propertyId: property.id, archivedAt: IsNull() },
        { archivedAt: now, archivedBy: actor.userId, updatedAt: now },
      );
      await this.hooks.propertyChanged(manager, {
        kind: 'archived',
        before,
        after: { ...property, archivedAt: now, archivedBy: actor.userId, updatedAt: now },
        changed: [],
        actorId: actor.userId,
        at: now,
      });
      await this.audit.record(
        {
          action: AuditAction.PropertyArchived,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: property.organizationId,
          targetType: 'property',
          targetId: property.id,
        },
        manager,
      );
    });
  }
}

/** `GET /properties/{propertyId}`. Members, and support staff. */
@Injectable()
export class GetPropertyUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, propertyId: string): Promise<PropertyEntity> {
    const property = await PropertyTables.properties.findOne(
      this.dataSource.manager,
      scopeOf(subject, CATALOGUE_STAFF_READERS),
      { id: propertyId },
    );
    if (!property) {
      throw notFound('Property');
    }
    this.authorization.ensure(subject, Action.PropertyRead, {
      type: 'property',
      organizationId: property.organizationId,
    });
    return property;
  }
}

/** `GET /organizations/{organizationId}/properties`. Not archived, newest first. */
@Injectable()
export class ListPropertiesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: OrganizationPropertiesQuery,
  ): Promise<CursorPage<PropertyEntity>> {
    this.authorization.ensure(subject, Action.PropertyList, {
      type: 'organization',
      id: organizationId,
    });
    const scope = scopeOf(subject, CATALOGUE_STAFF_READERS).narrowTo(organizationId);
    const builder = PropertyTables.properties
      .createQueryBuilder(this.dataSource.manager, scope, 'property')
      .andWhere('property.archivedAt IS NULL');
    if (query.query !== undefined) {
      if (isUuid(query.query)) {
        builder.andWhere('property.id = :propertyId', { propertyId: query.query });
      } else {
        // The address as it reads, so "12 Oxford" finds number 12 on Oxford Street.
        builder.andWhere(
          "concat_ws(' ', property.houseNumber, property.streetLine, property.streetLine2, " +
            'property.locality, property.postalCode, property.nationalAddressCode) ILIKE :address',
          { address: containing(query.query) },
        );
      }
    }
    const rows = await keysetPage(builder, 'property', 'createdAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
  }
}
