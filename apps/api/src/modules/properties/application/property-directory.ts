import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  PropertyType,
  VerificationSubjectType,
  type FloorArea,
  type LandTenure,
  type UnitType,
} from '@officialjwise/property-booking-contracts';
import { In, IsNull, type EntityManager } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import { VerificationSubjectRegistry } from '@/modules/verification/public';
import type { PropertyEntity } from '../infrastructure/property.entities';
import { PropertyTables } from '../infrastructure/property-tables';

const properties = PropertyTables.properties;

/**
 * Who owns a property. Phase 2 needs nothing else of one: a mandate is
 * granted by the owning organization, and a property authority verification
 * proves that ownership (TRU-002, TRU-007).
 */
@Injectable()
export class PropertyDirectory implements OnModuleInit {
  constructor(private readonly subjects: VerificationSubjectRegistry) {}

  onModuleInit(): void {
    // A property authority case is opened by the organization that owns it.
    this.subjects.register(
      VerificationSubjectType.PropertyAuthority,
      async (manager, propertyId, organizationId) =>
        (await this.ownerOf(manager, propertyId)) === organizationId
          ? { approvalCeiling: null }
          : null,
    );
  }

  async ownerOf(manager: EntityManager, propertyId: string): Promise<string | null> {
    const property = await properties.findOne(
      manager,
      OrganizationScope.forSystem('subject-resolution'),
      { id: propertyId },
    );
    return property?.organizationId ?? null;
  }

  async ownersOf(
    manager: EntityManager,
    propertyIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    if (propertyIds.length === 0) {
      return new Map();
    }
    const rows = await properties.find(manager, OrganizationScope.forSystem('subject-resolution'), {
      where: { id: In([...propertyIds]) },
    });
    return new Map(rows.map((row) => [row.id, row.organizationId]));
  }

  /**
   * Locks the properties' rows, in id order, for the caller's transaction.
   * Mandates over a property are granted and extended under this lock, so
   * two offers for one property queue rather than meet inside the exclusion
   * constraint, where each would wait on the other's uncommitted row and one
   * would be aborted as a deadlock instead of refused as a conflict.
   */
  async lockForAuthorityChange(
    manager: EntityManager,
    owner: string,
    propertyIds: readonly string[],
  ): Promise<void> {
    if (propertyIds.length === 0) {
      return;
    }
    await properties.find(manager, OrganizationScope.forSystem('event-reaction', [owner]), {
      where: { id: In([...propertyIds]) },
      order: { id: 'ASC' },
      lock: 'pessimistic_write',
    });
  }

  /**
   * Records a property's identity for its owner. No endpoint creates
   * properties in phase 2; phase 3's catalogue will, through this.
   */
  async register(
    manager: EntityManager,
    owner: { readonly organizationId: string; readonly createdBy: string },
    id: string,
    now: Date,
  ): Promise<PropertyEntity> {
    return properties.insert(
      manager,
      OrganizationScope.forSystem('event-reaction', [owner.organizationId]),
      { id, organizationId: owner.organizationId, createdBy: owner.createdBy, createdAt: now },
    );
  }

  /**
   * A property's model, for the listings on it, whichever organization lists
   * them. Never the land title reference. Null when there is no such property.
   */
  async describe(manager: EntityManager, propertyId: string): Promise<PropertyFacts | null> {
    const property = await properties.findOne(
      manager,
      OrganizationScope.forSystem('catalogue-presentation'),
      { id: propertyId },
    );
    return property ? factsOf(property) : null;
  }

  /** A unit's facts, for the listings on it. */
  async unitFacts(manager: EntityManager, unitId: string): Promise<UnitFacts | null> {
    const unit = await PropertyTables.units.findOne(
      manager,
      OrganizationScope.forSystem('catalogue-presentation'),
      { id: unitId },
    );
    return unit
      ? {
          id: unit.id,
          propertyId: unit.propertyId,
          organizationId: unit.organizationId,
          type: unit.type,
          bedrooms: unit.bedrooms,
          bathrooms: unit.bathrooms,
          floorArea:
            unit.floorArea !== null && unit.floorAreaUnit !== null
              ? { value: Number(unit.floorArea), unit: unit.floorAreaUnit }
              : null,
          maxOccupancy: unit.maxOccupancy,
          capacity: unit.capacity,
          archived: unit.archivedAt !== null,
        }
      : null;
  }

  /** A single dwelling's one live unit, or null for anything else. PROP-006. */
  async singleDwellingUnit(manager: EntityManager, propertyId: string): Promise<string | null> {
    const scope = OrganizationScope.forSystem('catalogue-presentation');
    const property = await properties.findOne(manager, scope, { id: propertyId });
    if (property?.type !== PropertyType.SingleDwelling) {
      return null;
    }
    const unit = await PropertyTables.units.findOne(manager, scope, {
      propertyId,
      archivedAt: IsNull(),
    });
    return unit?.id ?? null;
  }
}

/** What a listing needs to know about its property. No title reference. */
export interface PropertyFacts {
  readonly id: string;
  readonly organizationId: string;
  readonly type: PropertyType | null;
  readonly archived: boolean;
  readonly houseNumber: string | null;
  readonly streetLine: string | null;
  readonly streetLine2: string | null;
  readonly locality: string | null;
  readonly administrativeArea: string | null;
  readonly postalCode: string | null;
  readonly country: string | null;
  readonly nationalAddressCode: string | null;
  /** Canonical, exact. Never leaves the server for a listing whose policy forbids it. */
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly timeZone: string | null;
  /** Land only. Never the title reference, which no other module reads. */
  readonly landParcelSizeSqm: number | null;
  readonly landTenure: LandTenure | null;
}

export interface UnitFacts {
  readonly id: string;
  readonly propertyId: string;
  readonly organizationId: string;
  readonly type: UnitType;
  readonly bedrooms: number | null;
  readonly bathrooms: number | null;
  readonly floorArea: FloorArea | null;
  readonly maxOccupancy: number | null;
  readonly capacity: number;
  readonly archived: boolean;
}

function factsOf(property: PropertyEntity): PropertyFacts {
  return {
    id: property.id,
    organizationId: property.organizationId,
    type: property.type,
    archived: property.archivedAt !== null,
    houseNumber: property.houseNumber,
    streetLine: property.streetLine,
    streetLine2: property.streetLine2,
    locality: property.locality,
    administrativeArea: property.administrativeArea,
    postalCode: property.postalCode,
    country: property.country,
    nationalAddressCode: property.nationalAddressCode,
    latitude: property.latitude === null ? null : Number(property.latitude),
    longitude: property.longitude === null ? null : Number(property.longitude),
    timeZone: property.timeZone,
    landParcelSizeSqm:
      property.landParcelSizeSqm === null ? null : Number(property.landParcelSizeSqm),
    landTenure: property.landTenure,
  };
}
