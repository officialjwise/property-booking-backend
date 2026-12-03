import { Injectable, type OnModuleInit } from '@nestjs/common';
import { VerificationSubjectType } from '@officialjwise/property-booking-contracts';
import { In, type EntityManager } from 'typeorm';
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
}
