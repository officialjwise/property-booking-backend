import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  PropertyType,
  type CreateUnitRequest,
  type CursorPage,
  type CursorPageQuery,
  type UpdateUnitRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { conflict, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { floorAreaProblems, toNumeric } from '../domain/property-model';
import type { UnitEntity } from '../infrastructure/property.entities';
import { PropertyTables } from '../infrastructure/property-tables';
import { PropertyChangeHooks } from './property-change-hooks';
import { CATALOGUE_STAFF_READERS, lockProperty } from './property.use-cases';

function lockUnit(
  manager: EntityManager,
  subject: UserSubject,
  unitId: string,
): Promise<UnitEntity | null> {
  return PropertyTables.units.findOne(
    manager,
    OrganizationScope.ofSubject(subject),
    { id: unitId },
    { lock: 'pessimistic_write' },
  );
}

/**
 * `POST /properties/{propertyId}/units`. PROP-006, PROP-007. A single
 * dwelling has its one unit already, and the database holds that even if
 * this check were skipped (`units_single_dwelling_one_unit`).
 */
@Injectable()
export class CreateUnitUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    propertyId: string,
    request: CreateUnitRequest,
  ): Promise<UnitEntity> {
    const problems = floorAreaProblems(request.floorArea);
    return this.dataSource.transaction(async (manager) => {
      const property = await lockProperty(manager, subject, propertyId);
      if (!property) {
        throw notFound('Property');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.UnitCreate, {
        type: 'property',
        organizationId: property.organizationId,
      });
      if (problems.length > 0) {
        throw validationFailed(problems);
      }
      if (property.archivedAt) {
        throw conflict('An archived property takes no new unit.');
      }
      if (property.type === null) {
        throw conflict('This property was recorded with its identity only and takes no unit.');
      }
      if (property.type === PropertyType.SingleDwelling) {
        throw conflict('A single dwelling has exactly one unit, made with it.');
      }
      const now = this.clock.now();
      const unit = await PropertyTables.units.insert(manager, OrganizationScope.ofSubject(actor), {
        id: randomUUID(),
        organizationId: property.organizationId,
        propertyId: property.id,
        reference: request.reference,
        type: request.type,
        bedrooms: request.bedrooms ?? null,
        bathrooms: request.bathrooms ?? null,
        floorArea: toNumeric(request.floorArea?.value),
        floorAreaUnit: request.floorArea?.unit ?? null,
        floorLevel: request.floorLevel ?? null,
        maxOccupancy: request.maxOccupancy ?? null,
        capacity: request.capacity ?? 1,
        createdBy: actor.userId,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        archivedBy: null,
      });
      await this.audit.record(
        {
          action: AuditAction.UnitCreated,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: property.organizationId,
          targetType: 'unit',
          targetId: unit.id,
          metadata: { propertyId: property.id },
        },
        manager,
      );
      return unit;
    });
  }
}

/** `PATCH /units/{unitId}`. */
@Injectable()
export class UpdateUnitUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly hooks: PropertyChangeHooks,
  ) {}

  async execute(
    subject: UserSubject,
    unitId: string,
    request: UpdateUnitRequest,
  ): Promise<UnitEntity> {
    return this.dataSource.transaction(async (manager) => {
      const unit = await lockUnit(manager, subject, unitId);
      if (!unit) {
        throw notFound('Unit');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.UnitUpdate, {
        type: 'unit',
        organizationId: unit.organizationId,
      });
      const problems = floorAreaProblems(request.floorArea);
      if (problems.length > 0) {
        throw validationFailed(problems);
      }
      if (unit.archivedAt) {
        throw conflict('An archived unit cannot change.');
      }
      const patch: QueryDeepPartialEntity<UnitEntity> = {};
      const changed: string[] = [];
      const set = <K extends keyof UnitEntity>(key: K, value: UnitEntity[K] | undefined): void => {
        if (value !== undefined) {
          (patch as Record<string, unknown>)[key] = value;
          changed.push(key);
        }
      };
      set('reference', request.reference);
      set('type', request.type);
      set('bedrooms', request.bedrooms);
      set('bathrooms', request.bathrooms);
      set('floorLevel', request.floorLevel);
      set('maxOccupancy', request.maxOccupancy);
      set('capacity', request.capacity);
      if (request.floorArea !== undefined) {
        patch.floorArea = toNumeric(request.floorArea?.value);
        patch.floorAreaUnit = request.floorArea?.unit ?? null;
        changed.push('floorArea');
      }
      if (changed.length === 0) {
        return unit;
      }
      const now = this.clock.now();
      patch.updatedAt = now;
      const scope = OrganizationScope.ofSubject(actor);
      await PropertyTables.units.update(manager, scope, { id: unit.id }, patch);
      await this.audit.record(
        {
          action: AuditAction.UnitUpdated,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: unit.organizationId,
          targetType: 'unit',
          targetId: unit.id,
          metadata: { changed },
        },
        manager,
      );
      const after = await PropertyTables.units.findOne(manager, scope, { id: unit.id });
      if (!after) {
        throw notFound('Unit');
      }
      await this.hooks.unitUpdated(manager, {
        unit: after,
        changed,
        actorId: actor.userId,
        at: now,
      });
      return after;
    });
  }
}

/**
 * `DELETE /units/{unitId}`. Archives, never deletes (PROP-009). A single
 * dwelling's unit goes only with the dwelling.
 */
@Injectable()
export class ArchiveUnitUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly hooks: PropertyChangeHooks,
  ) {}

  async execute(subject: UserSubject, unitId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const unit = await lockUnit(manager, subject, unitId);
      if (!unit) {
        throw notFound('Unit');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.UnitArchive, {
        type: 'unit',
        organizationId: unit.organizationId,
      });
      if (unit.archivedAt) {
        return;
      }
      const scope = OrganizationScope.ofSubject(actor);
      const property = await PropertyTables.properties.findOne(manager, scope, {
        id: unit.propertyId,
      });
      if (property?.type === PropertyType.SingleDwelling && !property.archivedAt) {
        throw conflict('A single dwelling keeps its one unit; archive the property instead.');
      }
      const now = this.clock.now();
      await PropertyTables.units.update(
        manager,
        scope,
        { id: unit.id },
        { archivedAt: now, archivedBy: actor.userId, updatedAt: now },
      );
      await this.hooks.unitArchived(manager, {
        unit: { ...unit, archivedAt: now, archivedBy: actor.userId, updatedAt: now },
        actorId: actor.userId,
        at: now,
      });
      await this.audit.record(
        {
          action: AuditAction.UnitArchived,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: unit.organizationId,
          targetType: 'unit',
          targetId: unit.id,
        },
        manager,
      );
    });
  }
}

/** `GET /units/{unitId}`. */
@Injectable()
export class GetUnitUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, unitId: string): Promise<UnitEntity> {
    const unit = await PropertyTables.units.findOne(
      this.dataSource.manager,
      scopeOf(subject, CATALOGUE_STAFF_READERS),
      { id: unitId },
    );
    if (!unit) {
      throw notFound('Unit');
    }
    this.authorization.ensure(subject, Action.UnitRead, {
      type: 'unit',
      organizationId: unit.organizationId,
    });
    return unit;
  }
}

/** `GET /properties/{propertyId}/units`. Not archived, oldest first. */
@Injectable()
export class ListUnitsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    propertyId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<UnitEntity>> {
    const scope = scopeOf(subject, CATALOGUE_STAFF_READERS);
    const property = await PropertyTables.properties.findOne(this.dataSource.manager, scope, {
      id: propertyId,
    });
    if (!property) {
      throw notFound('Property');
    }
    this.authorization.ensure(subject, Action.UnitList, {
      type: 'property',
      organizationId: property.organizationId,
    });
    const rows = await keysetPage(
      PropertyTables.units
        .createQueryBuilder(
          this.dataSource.manager,
          scope.narrowTo(property.organizationId),
          'unit',
        )
        .andWhere('unit.propertyId = :propertyId', { propertyId })
        .andWhere('unit.archivedAt IS NULL'),
      'unit',
      'createdAt',
      query,
      'ASC',
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
  }
}
