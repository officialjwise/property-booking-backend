import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  OrganizationStatus,
  PlatformRole,
  ProfileImageStatus,
  asIsoDateTime,
  type ImageContentType,
  type ProfileImageView,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type Subject,
  type UserSubject,
} from '@/modules/authorization/public';
import { ProfileImageFiles } from '@/modules/identity/public';
import type { OrganizationLogoEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import { lockOrganization, withCurrentMemberships } from '../shared/organization-access';

/** Staff who may see any organization's logo before it is public: to support, verify or run it. */
const LOGO_READERS: readonly PlatformRole[] = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
  PlatformRole.VerificationOfficer,
];

export function presentLogo(logo: OrganizationLogoEntity): ProfileImageView {
  return {
    status: logo.status,
    contentType: logo.contentType,
    byteSize: logo.byteSize,
    uploadedAt: asIsoDateTime(logo.uploadedAt),
    url:
      logo.status === ProfileImageStatus.Approved
        ? `/organizations/${logo.organizationId}/logo`
        : null,
  };
}

/**
 * `PUT /organizations/{organizationId}/logo`. Administrators only. The file
 * is checked, stripped and scanned before it is stored; a closed
 * organization changes nothing.
 */
@Injectable()
export class PutOrganizationLogoUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    file: Buffer,
  ): Promise<OrganizationLogoEntity> {
    // Decided before the file is even looked at, so a refusal costs nothing
    // and never depends on the file.
    this.authorization.ensure(subject, Action.OrganizationLogoUpdate, {
      type: 'organization',
      id: organizationId,
    });
    const accepted = await this.files.accept(file);
    const key = this.files.newKey('org-logos', organizationId);
    await this.files.put(key, accepted.content);
    const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
    let replaced: string | null = null;
    try {
      const saved = await this.dataSource.transaction(async (manager) => {
        const organization = await lockOrganization(manager, scope, organizationId);
        const actor = await withCurrentMemberships(manager, subject);
        this.authorization.ensure(actor, Action.OrganizationLogoUpdate, {
          type: 'organization',
          id: organizationId,
        });
        if (!organization) {
          throw notFound('Organization');
        }
        if (organization.status === OrganizationStatus.Closed) {
          throw new AppError(
            ErrorCode.ORGANIZATION_STATE_INVALID,
            'A closed organization cannot change its logo.',
          );
        }
        const existing = await OrganizationTables.logos.findOne(manager, scope, {});
        replaced = existing?.storageKey ?? null;
        const now = this.clock.now();
        const logo = await OrganizationTables.logos.insert(manager, scope, {
          organizationId,
          status: accepted.status,
          contentType: accepted.contentType,
          byteSize: accepted.content.length,
          storageKey: key,
          uploadedBy: actor.userId,
          uploadedAt: now,
          scannedAt: accepted.scannedAt ? now : null,
        });
        await this.audit.record(
          {
            action: AuditAction.OrganizationLogoChanged,
            actorType: 'user',
            actorId: actor.userId,
            organizationId,
            targetType: 'organization',
            targetId: organizationId,
            metadata: {
              status: logo.status,
              contentType: logo.contentType,
              byteSize: logo.byteSize,
            },
          },
          manager,
        );
        return logo;
      });
      if (replaced) {
        await this.files.remove(replaced);
      }
      return saved;
    } catch (error) {
      await this.files.remove(key);
      throw error;
    }
  }
}

/** `DELETE /organizations/{organizationId}/logo`. Administrators only. Removing none changes nothing. */
@Injectable()
export class RemoveOrganizationLogoUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(subject: UserSubject, organizationId: string): Promise<void> {
    const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
    const removed = await this.dataSource.transaction(async (manager) => {
      const organization = await lockOrganization(manager, scope, organizationId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.OrganizationLogoRemove, {
        type: 'organization',
        id: organizationId,
      });
      if (!organization) {
        throw notFound('Organization');
      }
      const existing = await OrganizationTables.logos.findOne(manager, scope, {});
      if (!existing) {
        return null;
      }
      await OrganizationTables.logos.delete(manager, scope, {});
      await this.audit.record(
        {
          action: AuditAction.OrganizationLogoRemoved,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'organization',
          targetId: organizationId,
        },
        manager,
      );
      return existing.storageKey;
    });
    if (removed) {
      await this.files.remove(removed);
    }
  }
}

/**
 * `GET /organizations/{organizationId}/logo`. Public while the organization
 * is active. Before that, and after a suspension or closure, only its
 * members and platform staff see it; anyone else gets `404`.
 */
@Injectable()
export class ServeOrganizationLogoUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(
    subject: Subject,
    organizationId: string,
  ): Promise<{ readonly content: Buffer; readonly contentType: ImageContentType }> {
    const manager = this.dataSource.manager;
    const scope = OrganizationScope.forSystem('public-read', [organizationId]);
    const organization = await OrganizationTables.organizations.findOne(manager, scope, {});
    const logo = organization ? await OrganizationTables.logos.findOne(manager, scope, {}) : null;
    if (!organization || !logo || logo.status !== ProfileImageStatus.Approved) {
      throw notFound('Logo');
    }
    const visible =
      organization.status === OrganizationStatus.Active ||
      (subject.kind === 'user' &&
        (subject.memberships.some((m) => m.organizationId === organizationId) ||
          subject.platformRoles.some((role) => LOGO_READERS.includes(role))));
    if (!visible) {
      throw notFound('Logo');
    }
    const content = await this.files.get(logo.storageKey);
    if (!content) {
      throw notFound('Logo');
    }
    return { content, contentType: logo.contentType };
  }
}
