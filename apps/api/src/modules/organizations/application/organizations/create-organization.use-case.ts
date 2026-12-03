import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  OrganizationRole,
  OrganizationStatus,
  OrganizationType,
  type OwnerKind,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { validationFailed } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import type { OrganizationRecord } from './organization-record';

export interface CreateOrganizationInput {
  readonly type: OrganizationType;
  readonly legalName: string;
  readonly displayName: string;
  readonly countryCode: string;
  readonly ownerKind?: OwnerKind;
}

/**
 * `POST /organizations`. ORG-001, ORG-002. The organization starts as a
 * draft, with its creator as the first administrator, in one transaction:
 * there is never a moment when it exists without an administrator (ORG-011).
 */
@Injectable()
export class CreateOrganizationUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, input: CreateOrganizationInput): Promise<OrganizationRecord> {
    this.authorization.ensure(subject, Action.OrganizationCreate, {
      type: 'user',
      id: subject.userId,
    });
    const isOwner = input.type === OrganizationType.Owner;
    if (isOwner !== (input.ownerKind !== undefined)) {
      throw validationFailed([
        {
          field: 'ownerKind',
          rule: 'ownerKindForOwners',
          message: 'ownerKind is required for an owner organization and refused for any other type',
        },
      ]);
    }

    const id = randomUUID();
    const now = this.clock.now();
    // No scope can contain an organization before it exists. This one
    // contains exactly the organization being created, and nothing else.
    const scope = OrganizationScope.forSystem('organization-creation', [id]);

    return this.dataSource.transaction(async (manager) => {
      const organization = await OrganizationTables.organizations.insert(manager, scope, {
        id,
        type: input.type,
        status: OrganizationStatus.Draft,
        legalName: input.legalName,
        displayName: input.displayName,
        countryCode: input.countryCode,
        createdBy: subject.userId,
        createdAt: now,
        updatedAt: now,
        activatedAt: null,
        suspendedAt: null,
        closedAt: null,
      });
      if (input.ownerKind !== undefined) {
        await OrganizationTables.ownerProfiles.insert(manager, scope, {
          organizationId: id,
          ownerKind: input.ownerKind,
          createdAt: now,
        });
      }
      await OrganizationTables.memberships.insert(manager, scope, {
        id: randomUUID(),
        organizationId: id,
        userId: subject.userId,
        role: OrganizationRole.Administrator,
        status: 'active',
        invitationId: null,
        joinedAt: now,
        updatedAt: now,
        removedAt: null,
        removedBy: null,
        removalReason: null,
      });
      await this.audit.record(
        {
          action: AuditAction.OrganizationCreated,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: id,
          targetType: 'organization',
          targetId: id,
          metadata: { type: input.type, countryCode: input.countryCode },
        },
        manager,
      );
      return {
        organization,
        ownerKind: input.ownerKind ?? null,
        myRole: OrganizationRole.Administrator,
      };
    });
  }
}
