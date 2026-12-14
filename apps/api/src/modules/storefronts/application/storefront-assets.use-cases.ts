import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ProfileImageStatus,
  type ImageContentType,
  type StorefrontAssetKind,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { ProfileImageFiles } from '@/modules/identity/public';
import { scopeOf } from '@/modules/organizations/public';
import type { StorefrontAssetEntity } from '../infrastructure/storefront.entities';
import { StorefrontTables } from '../infrastructure/storefront-tables';
import { STOREFRONT_STAFF, lockForEditing } from './storefront.use-cases';

export interface ServedImage {
  readonly content: Buffer;
  readonly contentType: ImageContentType;
}

/**
 * `POST /organizations/{organizationId}/storefront/logos` and `…/banners`.
 * ADS-003. Administrators, in person. Only these two kinds exist, and each
 * is a JPEG or PNG checked by its content, stripped of metadata, including
 * location, and malware-scanned before it is stored, exactly as a logo is.
 * One the scanner could not clear is kept `quarantined`, and no revision
 * can name it. An asset is never changed: a new image is a new asset.
 */
@Injectable()
export class UploadStorefrontAssetUseCase {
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
    kind: StorefrontAssetKind,
    file: Buffer,
  ): Promise<StorefrontAssetEntity> {
    // Decided before the file is looked at, so a refusal never depends on it.
    this.authorization.ensure(subject, Action.StorefrontUpdate, {
      type: 'organization',
      id: organizationId,
    });
    const accepted = await this.files.accept(file);
    const key = this.files.newKey('storefront-assets', organizationId);
    await this.files.put(key, accepted.content);
    try {
      return await this.dataSource.transaction(async (manager) => {
        const { actor, scope } = await lockForEditing(
          manager,
          this.authorization,
          subject,
          organizationId,
          Action.StorefrontUpdate,
        );
        if (!(await StorefrontTables.storefronts.findOne(manager, scope, {}))) {
          throw notFound('Storefront');
        }
        const now = this.clock.now();
        const asset = await StorefrontTables.assets.insert(manager, scope, {
          id: randomUUID(),
          organizationId,
          kind,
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
            action: AuditAction.StorefrontAssetUploaded,
            actorType: 'user',
            actorId: actor.userId,
            organizationId,
            targetType: 'storefront_asset',
            targetId: asset.id,
            metadata: { kind, status: asset.status, byteSize: asset.byteSize },
          },
          manager,
        );
        return asset;
      });
    } catch (error) {
      await this.files.remove(key);
      throw error;
    }
  }
}

/**
 * `GET /organizations/{organizationId}/storefront/assets/{assetId}`.
 * Members, and moderators, support and administrators: a moderator sees an
 * image before deciding whether the public may. Anyone else gets `404`.
 */
@Injectable()
export class ServeStorefrontAssetUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    assetId: string,
  ): Promise<ServedImage> {
    this.authorization.ensure(subject, Action.StorefrontRead, {
      type: 'organization',
      id: organizationId,
    });
    const asset = await StorefrontTables.assets.findOne(
      this.dataSource.manager,
      scopeOf(subject, STOREFRONT_STAFF).narrowTo(organizationId),
      { id: assetId },
    );
    return serve(this.files, asset);
  }
}

/** An approved asset's bytes, or not found. */
export async function serve(
  files: ProfileImageFiles,
  asset: StorefrontAssetEntity | null,
): Promise<ServedImage> {
  if (!asset || asset.status !== ProfileImageStatus.Approved) {
    throw notFound('Asset');
  }
  const content = await files.get(asset.storageKey);
  if (!content) {
    throw notFound('Asset');
  }
  return { content, contentType: asset.contentType };
}
