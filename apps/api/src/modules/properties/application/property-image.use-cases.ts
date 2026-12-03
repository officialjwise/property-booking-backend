import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  PROPERTY_GALLERY_MAX_IMAGES,
  PropertyImageStatus,
  asIsoDateTime,
  type CursorPage,
  type CursorPageQuery,
  type ImageContentType,
  type PropertyImageView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource, IsNull, Not, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { ProfileImageFiles } from '@/modules/identity/public';
import { scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import type { PropertyImageEntity } from '../infrastructure/property.entities';
import { PropertyTables } from '../infrastructure/property-tables';
import { CATALOGUE_STAFF_READERS } from './property.use-cases';

const uuid = (value: string): Uuid => value as Uuid;

/** Which gallery: a property's own, or one unit's. */
export type GalleryTarget =
  | { readonly kind: 'property'; readonly propertyId: string }
  | { readonly kind: 'unit'; readonly unitId: string };

export function presentPropertyImage(image: PropertyImageEntity): PropertyImageView {
  return {
    id: uuid(image.id),
    propertyId: uuid(image.propertyId),
    unitId: image.unitId ? uuid(image.unitId) : null,
    status: image.status,
    contentType: image.contentType,
    byteSize: image.byteSize,
    caption: image.caption,
    uploadedAt: asIsoDateTime(image.uploadedAt),
    removedAt: image.removedAt ? asIsoDateTime(image.removedAt) : null,
    url:
      image.status === PropertyImageStatus.Approved ? `/property-images/${image.id}/content` : null,
  };
}

/** The database keeps the cap; this turns its refusal into the API's answer. */
function limitReached(): AppError {
  return new AppError(
    ErrorCode.MEDIA_LIMIT_REACHED,
    `A gallery holds at most ${PROPERTY_GALLERY_MAX_IMAGES} photos. Remove one to add another.`,
  );
}

function isConstraint(error: unknown, name: string): boolean {
  const e = error as { constraint?: string; driverError?: { constraint?: string } } | null;
  return e?.constraint === name || e?.driverError?.constraint === name;
}

interface GalleryOwner {
  readonly organizationId: string;
  readonly propertyId: string;
  readonly unitId: string | null;
  readonly archived: boolean;
}

/** The property or unit a gallery belongs to, inside the scope, optionally locked. */
async function ownerOf(
  manager: EntityManager,
  scope: OrganizationScope,
  target: GalleryTarget,
  lock: boolean,
): Promise<GalleryOwner | null> {
  const options = lock ? ({ lock: 'pessimistic_write' } as const) : {};
  if (target.kind === 'property') {
    const property = await PropertyTables.properties.findOne(
      manager,
      scope,
      { id: target.propertyId },
      options,
    );
    return property
      ? {
          organizationId: property.organizationId,
          propertyId: property.id,
          unitId: null,
          archived: property.archivedAt !== null,
        }
      : null;
  }
  const unit = await PropertyTables.units.findOne(manager, scope, { id: target.unitId }, options);
  return unit
    ? {
        organizationId: unit.organizationId,
        propertyId: unit.propertyId,
        unitId: unit.id,
        archived: unit.archivedAt !== null,
      }
    : null;
}

function ensureCanEdit(
  authorization: AuthorizationService,
  subject: UserSubject,
  owner: GalleryOwner,
): void {
  if (owner.unitId) {
    authorization.ensure(subject, Action.UnitUpdate, {
      type: 'unit',
      organizationId: owner.organizationId,
    });
  } else {
    authorization.ensure(subject, Action.PropertyUpdate, {
      type: 'property',
      organizationId: owner.organizationId,
    });
  }
}

function ensureCanRead(
  authorization: AuthorizationService,
  subject: UserSubject,
  owner: Pick<GalleryOwner, 'organizationId' | 'unitId'>,
): void {
  if (owner.unitId) {
    authorization.ensure(subject, Action.UnitRead, {
      type: 'unit',
      organizationId: owner.organizationId,
    });
  } else {
    authorization.ensure(subject, Action.PropertyRead, {
      type: 'property',
      organizationId: owner.organizationId,
    });
  }
}

/**
 * `POST /properties/{propertyId}/images`, `POST /units/{unitId}/images`.
 * Whoever may change the property or unit may add to its gallery. The file
 * is checked, stripped and scanned before anything is stored; at most 50
 * live photos per gallery, which the database enforces.
 */
@Injectable()
export class AddPropertyImageUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(
    subject: UserSubject,
    target: GalleryTarget,
    file: Buffer,
    caption: string | null,
  ): Promise<PropertyImageEntity> {
    // Refused before the file is looked at, and without saying whether the
    // property exists to someone outside its organization.
    const scope = OrganizationScope.ofSubject(subject);
    const found = await ownerOf(this.dataSource.manager, scope, target, false);
    if (!found) {
      throw notFound(target.kind === 'unit' ? 'Unit' : 'Property');
    }
    ensureCanEdit(this.authorization, subject, found);

    const accepted = await this.files.accept(file, this.config.media.maxBytes);
    const key = this.files.newKey('property-images', found.propertyId);
    await this.files.put(key, accepted.content);
    try {
      return await this.dataSource.transaction(async (manager) => {
        const owner = await ownerOf(manager, scope, target, true);
        const actor = await withCurrentMemberships(manager, subject);
        if (!owner) {
          throw notFound(target.kind === 'unit' ? 'Unit' : 'Property');
        }
        ensureCanEdit(this.authorization, actor, owner);
        if (owner.archived) {
          throw conflict(`An archived ${owner.unitId ? 'unit' : 'property'} takes no new photos.`);
        }
        const now = this.clock.now();
        const narrowed = OrganizationScope.forSystem('catalogue-presentation', [
          owner.organizationId,
        ]);
        const image = await PropertyTables.images.insert(manager, narrowed, {
          id: randomUUID(),
          organizationId: owner.organizationId,
          propertyId: owner.propertyId,
          unitId: owner.unitId,
          status: accepted.status as PropertyImageStatus,
          contentType: accepted.contentType,
          byteSize: accepted.content.length,
          caption,
          storageKey: key,
          uploadedBy: actor.userId,
          uploadedAt: now,
          scannedAt: accepted.scannedAt ? now : null,
          removedAt: null,
          removedBy: null,
        });
        await this.audit.record(
          {
            action: AuditAction.PropertyImageAdded,
            actorType: 'user',
            actorId: actor.userId,
            organizationId: owner.organizationId,
            targetType: owner.unitId ? 'unit' : 'property',
            targetId: owner.unitId ?? owner.propertyId,
            metadata: { imageId: image.id, status: image.status, byteSize: image.byteSize },
          },
          manager,
        );
        return image;
      });
    } catch (error) {
      await this.files.remove(key);
      if (isConstraint(error, 'property_images_gallery_limit')) {
        throw limitReached();
      }
      throw error;
    }
  }
}

/** `GET /properties/{propertyId}/images`, `GET /units/{unitId}/images`. Live photos, newest first. */
@Injectable()
export class ListPropertyImagesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    target: GalleryTarget,
    query: CursorPageQuery,
  ): Promise<CursorPage<PropertyImageView>> {
    const manager = this.dataSource.manager;
    const scope = scopeOf(subject, CATALOGUE_STAFF_READERS);
    const owner = await ownerOf(manager, scope, target, false);
    if (!owner) {
      throw notFound(target.kind === 'unit' ? 'Unit' : 'Property');
    }
    ensureCanRead(this.authorization, subject, owner);
    const builder = PropertyTables.images
      .createQueryBuilder(manager, scope.narrowTo(owner.organizationId), 'image')
      .andWhere('image.propertyId = :propertyId', { propertyId: owner.propertyId })
      .andWhere("image.status <> 'removed'");
    if (owner.unitId) {
      builder.andWhere('image.unitId = :unitId', { unitId: owner.unitId });
    } else {
      builder.andWhere('image.unitId IS NULL');
    }
    const rows = await keysetPage(builder, 'image', 'uploadedAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.uploadedAt, id: row.id }),
      presentPropertyImage,
    );
  }
}

/** A gallery photo by id, to those who may read its property or unit. */
async function readableImage(
  manager: EntityManager,
  authorization: AuthorizationService,
  subject: UserSubject,
  imageId: string,
): Promise<PropertyImageEntity> {
  const image = await PropertyTables.images.findOne(
    manager,
    scopeOf(subject, CATALOGUE_STAFF_READERS),
    { id: imageId },
  );
  if (!image) {
    throw notFound('Photo');
  }
  ensureCanRead(authorization, subject, image);
  return image;
}

/** `GET /property-images/{imageId}`. */
@Injectable()
export class GetPropertyImageUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  execute(subject: UserSubject, imageId: string): Promise<PropertyImageEntity> {
    return readableImage(this.dataSource.manager, this.authorization, subject, imageId);
  }
}

/** `GET /property-images/{imageId}/content`. The image itself; only once approved. */
@Injectable()
export class ServePropertyImageUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(
    subject: UserSubject,
    imageId: string,
  ): Promise<{ readonly content: Buffer; readonly contentType: ImageContentType }> {
    const image = await readableImage(
      this.dataSource.manager,
      this.authorization,
      subject,
      imageId,
    );
    const content =
      image.status === PropertyImageStatus.Approved && image.storageKey
        ? await this.files.get(image.storageKey)
        : null;
    if (!content) {
      throw notFound('Photo');
    }
    return { content, contentType: image.contentType };
  }
}

/**
 * `DELETE /property-images/{imageId}`. The photo leaves the gallery and its
 * file is deleted; the row stays, with who removed it and when. A listing
 * that copied it keeps its own copy.
 */
@Injectable()
export class RemovePropertyImageUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(subject: UserSubject, imageId: string): Promise<void> {
    const removed = await this.dataSource.transaction(async (manager) => {
      const scope = OrganizationScope.ofSubject(subject);
      const image = await PropertyTables.images.findOne(
        manager,
        scope,
        { id: imageId },
        { lock: 'pessimistic_write' },
      );
      if (!image) {
        throw notFound('Photo');
      }
      const actor = await withCurrentMemberships(manager, subject);
      ensureCanEdit(this.authorization, actor, { ...image, archived: false });
      if (image.status === PropertyImageStatus.Removed) {
        return null;
      }
      const now = this.clock.now();
      await PropertyTables.images.update(
        manager,
        OrganizationScope.forSystem('catalogue-presentation', [image.organizationId]),
        { id: image.id, removedAt: IsNull(), storageKey: Not(IsNull()) },
        {
          status: PropertyImageStatus.Removed,
          storageKey: null,
          removedAt: now,
          removedBy: actor.userId,
        },
      );
      await this.audit.record(
        {
          action: AuditAction.PropertyImageRemoved,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: image.organizationId,
          targetType: image.unitId ? 'unit' : 'property',
          targetId: image.unitId ?? image.propertyId,
          metadata: { imageId: image.id },
        },
        manager,
      );
      return image.storageKey;
    });
    if (removed) {
      await this.files.remove(removed);
    }
  }
}

/** An approved gallery photo, as a listing may copy it. */
export interface GalleryPhoto {
  readonly id: string;
  readonly organizationId: string;
  readonly propertyId: string;
  readonly unitId: string | null;
  readonly contentType: ImageContentType;
  readonly content: Buffer;
}

/**
 * Gallery photos as other modules see them: a listing copies one into its
 * own media. Only an approved photo, with its file, is returned.
 */
@Injectable()
export class PropertyGallery {
  constructor(private readonly files: ProfileImageFiles) {}

  async approvedPhoto(manager: EntityManager, imageId: string): Promise<GalleryPhoto | null> {
    const image = await PropertyTables.images.findOne(
      manager,
      OrganizationScope.forSystem('catalogue-presentation'),
      { id: imageId },
    );
    if (!image || image.status !== PropertyImageStatus.Approved || !image.storageKey) {
      return null;
    }
    const content = await this.files.get(image.storageKey);
    return content
      ? {
          id: image.id,
          organizationId: image.organizationId,
          propertyId: image.propertyId,
          unitId: image.unitId,
          contentType: image.contentType,
          content,
        }
      : null;
  }
}
