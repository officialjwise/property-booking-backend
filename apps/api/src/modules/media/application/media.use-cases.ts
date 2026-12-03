import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  LISTING_MAX_MEDIA,
  ListingStatus,
  ListingWithdrawalCause,
  MediaKind,
  MediaRejection,
  MediaStatus,
  ModeratedContentType,
  PlatformRole,
  type AddMediaLinkRequest,
  type CursorPage,
  type CursorPageQuery,
  type ImageContentType,
  type RequestMediaUploadRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { ListingDirectory, ListingLifecycle } from '@/modules/listings/public';
import { ModerationQueries } from '@/modules/moderation/public';
import { scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { OutboxService } from '@/modules/outbox/public';
import { PropertyGallery } from '@/modules/properties/public';
import { MalformedImageError, stripImageMetadata } from '@/modules/verification/public';
import { detectImageType, linkProvider, newUploadToken, tokenDigest } from '../domain/media-rules';
import {
  MEDIA_STORE,
  MEDIA_VARIANT_GENERATOR,
  type MediaStore,
  type VariantGenerator,
} from '../domain/ports';
import type { MediaItemEntity, MediaVariantEntity } from '../infrastructure/media.entities';
import { MediaTables } from '../infrastructure/media-tables';

/** Staff who see any organization's media. Kept in step with `catalogue.policies.ts`. */
const MEDIA_STAFF_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent] as const;

export const MEDIA_AGGREGATE = 'media';
export const MediaEvent = {
  /** `{ mediaId, organizationId }`: a photo arrived and waits in quarantine for its scan. */
  Uploaded: 'media.uploaded',
} as const;

const SETTLED: readonly ListingStatus[] = [ListingStatus.Archived, ListingStatus.LetOrSold];

/** A media item with its served variants beside it. */
export interface MediaRecord {
  readonly media: MediaItemEntity;
  readonly variants: readonly MediaVariantEntity[];
}

/**
 * A listing holds at most 50 media items, not counting rejected or removed
 * ones, nor an upload intent that expired unused. Checked under the listing's lock, which the database's own trigger
 * also takes, so the answer cannot go stale before the insert.
 */
async function assertMediaRoom(
  manager: EntityManager,
  listingId: string,
  organizationId: string,
): Promise<void> {
  const live = await MediaTables.items
    .createQueryBuilder(
      manager,
      OrganizationScope.forSystem('event-reaction', [organizationId]),
      'item',
    )
    .andWhere('item.listingId = :listingId', { listingId })
    .andWhere('item.removedAt IS NULL')
    .andWhere('item.status <> :rejected', { rejected: MediaStatus.Rejected })
    .andWhere('NOT (item.status = :awaiting AND item.uploadExpiresAt < now())', {
      awaiting: MediaStatus.AwaitingUpload,
    })
    .getCount();
  if (live >= LISTING_MAX_MEDIA) {
    throw new AppError(
      ErrorCode.MEDIA_LIMIT_REACHED,
      `A listing holds at most ${LISTING_MAX_MEDIA} media items. Remove one to add another.`,
    );
  }
}

async function approvedCount(manager: EntityManager, listingId: string, organizationId: string) {
  return MediaTables.items.count(
    manager,
    OrganizationScope.forSystem('event-reaction', [organizationId]),
    { listingId, status: MediaStatus.Approved, removedAt: IsNull() },
  );
}

/** `POST /listings/{listingId}/media`. An upload intent for one photo. PROP-025, PROP-030. */
@Injectable()
export class RequestMediaUploadUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly listings: ListingDirectory,
  ) {}

  async execute(
    subject: UserSubject,
    listingId: string,
    request: RequestMediaUploadRequest,
  ): Promise<{ readonly media: MediaItemEntity; readonly token: string }> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await this.listings.lockForSubject(manager, subject, listingId);
      if (!listing) {
        throw notFound('Listing');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.MediaCreate, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      if (SETTLED.includes(listing.status)) {
        throw new AppError(
          ErrorCode.LISTING_STATE_INVALID,
          'A settled listing takes no new media.',
        );
      }
      await assertMediaRoom(manager, listing.id, listing.organizationId);
      if (request.rightsConfirmed !== true) {
        throw validationFailed([
          {
            field: 'rightsConfirmed',
            rule: 'required',
            message: 'confirm that you hold the right to publish this photo',
          },
        ]);
      }
      if (request.byteSize > this.config.media.maxBytes) {
        throw validationFailed([
          {
            field: 'byteSize',
            rule: 'max',
            message: `at most ${this.config.media.maxBytes} bytes`,
          },
        ]);
      }
      const now = this.clock.now();
      const token = newUploadToken();
      const scope = OrganizationScope.ofSubject(actor);
      const position = await MediaTables.items.count(manager, scope, { listingId: listing.id });
      const media = await MediaTables.items.insert(manager, scope, {
        id: randomUUID(),
        organizationId: listing.organizationId,
        listingId: listing.id,
        kind: MediaKind.Image,
        status: MediaStatus.AwaitingUpload,
        contentType: request.contentType,
        byteSize: request.byteSize,
        storageKey: null,
        linkUrl: null,
        linkProvider: null,
        caption: request.caption ?? null,
        position,
        rejectionReason: null,
        uploadTokenDigest: tokenDigest(token),
        uploadExpiresAt: new Date(now.getTime() + this.config.media.uploadIntentMinutes * 60_000),
        rightsConfirmedBy: actor.userId,
        rightsConfirmedAt: now,
        createdBy: actor.userId,
        createdAt: now,
        updatedAt: now,
        uploadedAt: null,
        scannedAt: null,
        approvedAt: null,
        removedAt: null,
        removedBy: null,
        removalReason: null,
      });
      await this.audit.record(
        {
          action: AuditAction.MediaUploadRequested,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: listing.organizationId,
          targetType: 'media',
          targetId: media.id,
          metadata: {
            listingId: listing.id,
            contentType: request.contentType,
            rightsConfirmed: true,
          },
        },
        manager,
      );
      return { media, token };
    });
  }
}

/** What one uploaded file is, once looked at. */
type Inspection =
  | { readonly ok: true; readonly media: MediaItemEntity }
  | { readonly ok: false; readonly media: MediaItemEntity; readonly reason: MediaRejection };

const REJECTION_MESSAGES: Readonly<Record<MediaRejection, string>> = {
  [MediaRejection.Corrupted]: 'The file is not a well-formed image.',
  [MediaRejection.UnsupportedContent]: 'The file is not a JPEG or PNG image.',
  [MediaRejection.ContentTypeMismatch]: 'The file is a different format from the one declared.',
  [MediaRejection.Infected]: 'The file did not pass the malware scan.',
  [MediaRejection.UploadExpired]:
    'The upload intent lapsed before the file arrived. Ask for another.',
};

/**
 * `POST /media-uploads/{token}`. The file for an upload intent. Checked by
 * its bytes, not its name or declared type; its location and device
 * metadata stripped; stored privately and quarantined until the scan passes
 * (PROP-026, PROP-027). A refused file leaves the media rejected with a
 * specific reason and nothing stored or published (PROP-033).
 */
@Injectable()
export class ReceiveMediaUploadUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MEDIA_STORE) private readonly store: MediaStore,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async execute(
    subject: UserSubject,
    token: string,
    file: { readonly buffer: Buffer; readonly mimetype: string },
  ): Promise<MediaRecord> {
    const inspected = await this.dataSource.transaction(async (manager): Promise<Inspection> => {
      const media = await MediaTables.items.findOne(
        manager,
        OrganizationScope.forSystem('subject-resolution'),
        { uploadTokenDigest: tokenDigest(token) },
        { lock: 'pessimistic_write' },
      );
      if (!media) {
        throw notFound('Upload');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.MediaUpload, {
        type: 'media',
        organizationId: media.organizationId,
      });
      if (media.status !== MediaStatus.AwaitingUpload) {
        throw conflict('This upload has already been received.');
      }
      const now = this.clock.now();
      if (media.uploadExpiresAt && media.uploadExpiresAt.getTime() <= now.getTime()) {
        return { ok: false, media, reason: MediaRejection.UploadExpired };
      }
      const detected = detectImageType(file.buffer);
      if (!detected) {
        return { ok: false, media, reason: MediaRejection.UnsupportedContent };
      }
      // Mislabelled: the bytes are one format, the intent or the part declared another.
      if (detected !== media.contentType || (file.mimetype && file.mimetype !== detected)) {
        return { ok: false, media, reason: MediaRejection.ContentTypeMismatch };
      }
      let stripped: Buffer;
      try {
        stripped = stripImageMetadata(file.buffer, detected);
      } catch (error) {
        if (error instanceof MalformedImageError) {
          return { ok: false, media, reason: MediaRejection.Corrupted };
        }
        throw error;
      }
      // Only the stripped bytes are kept: the location and device metadata
      // never reach storage, let alone a response.
      const storageKey = `${media.organizationId}/${media.id}/original`;
      await this.store.put(storageKey, stripped);
      const scope = OrganizationScope.forSystem('event-reaction', [media.organizationId]);
      await MediaTables.items.update(
        manager,
        scope,
        { id: media.id },
        {
          status: MediaStatus.Scanning,
          storageKey,
          byteSize: stripped.length,
          uploadedAt: now,
          uploadTokenDigest: null,
          uploadExpiresAt: null,
          updatedAt: now,
        },
      );
      await this.outbox.publish(
        {
          aggregateType: MEDIA_AGGREGATE,
          aggregateId: media.id,
          eventType: MediaEvent.Uploaded,
          payload: { mediaId: media.id, organizationId: media.organizationId },
        },
        manager,
      );
      await this.audit.record(
        {
          action: AuditAction.MediaUploaded,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: media.organizationId,
          targetType: 'media',
          targetId: media.id,
          metadata: { contentType: detected, byteSize: stripped.length },
        },
        manager,
      );
      const stored = await MediaTables.items.findOne(manager, scope, { id: media.id });
      return { ok: true, media: stored! };
    });
    if (inspected.ok) {
      return { media: inspected.media, variants: [] };
    }
    // The refusal is recorded in its own transaction, so it stands even though
    // the request fails: the intent is spent and the media cannot be published.
    await this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      await MediaTables.items.update(
        manager,
        OrganizationScope.forSystem('event-reaction', [inspected.media.organizationId]),
        { id: inspected.media.id, status: MediaStatus.AwaitingUpload },
        {
          status: MediaStatus.Rejected,
          rejectionReason: inspected.reason,
          uploadTokenDigest: null,
          uploadExpiresAt: null,
          updatedAt: now,
        },
      );
      await this.audit.record(
        {
          action: AuditAction.MediaRejected,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: inspected.media.organizationId,
          targetType: 'media',
          targetId: inspected.media.id,
          metadata: { reason: inspected.reason },
        },
        manager,
      );
    });
    throw new AppError(ErrorCode.MEDIA_REJECTED, REJECTION_MESSAGES[inspected.reason], {
      details: [
        { field: 'file', rule: inspected.reason, message: REJECTION_MESSAGES[inspected.reason] },
      ],
    });
  }
}

/**
 * `POST /listings/{listingId}/media-links`. A video or tour hosted by an
 * allowlisted provider over HTTPS (PROP-032), with the right to publish it
 * confirmed (PROP-030). Nothing is fetched or stored.
 */
@Injectable()
export class AddMediaLinkUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly listings: ListingDirectory,
    private readonly lifecycle: ListingLifecycle,
  ) {}

  async execute(
    subject: UserSubject,
    listingId: string,
    request: AddMediaLinkRequest,
  ): Promise<MediaRecord> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await this.listings.lockForSubject(manager, subject, listingId);
      if (!listing) {
        throw notFound('Listing');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.MediaCreate, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      if (SETTLED.includes(listing.status)) {
        throw new AppError(
          ErrorCode.LISTING_STATE_INVALID,
          'A settled listing takes no new media.',
        );
      }
      await assertMediaRoom(manager, listing.id, listing.organizationId);
      if (request.rightsConfirmed !== true) {
        throw validationFailed([
          {
            field: 'rightsConfirmed',
            rule: 'required',
            message: 'confirm that you hold the right to publish this media',
          },
        ]);
      }
      const provider = linkProvider(request.url, this.config.media.linkProviders);
      if (!provider) {
        throw validationFailed([
          {
            field: 'url',
            rule: 'provider_not_allowed',
            message: `an HTTPS link to one of: ${this.config.media.linkProviders.join(', ')}`,
          },
        ]);
      }
      const now = this.clock.now();
      const scope = OrganizationScope.ofSubject(actor);
      const before = await approvedCount(manager, listing.id, listing.organizationId);
      const media = await MediaTables.items.insert(manager, scope, {
        id: randomUUID(),
        organizationId: listing.organizationId,
        listingId: listing.id,
        kind: request.kind,
        status: MediaStatus.Approved,
        contentType: null,
        byteSize: null,
        storageKey: null,
        linkUrl: request.url,
        linkProvider: provider,
        caption: request.caption ?? null,
        position: await MediaTables.items.count(manager, scope, { listingId: listing.id }),
        rejectionReason: null,
        uploadTokenDigest: null,
        uploadExpiresAt: null,
        rightsConfirmedBy: actor.userId,
        rightsConfirmedAt: now,
        createdBy: actor.userId,
        createdAt: now,
        updatedAt: now,
        uploadedAt: null,
        scannedAt: null,
        approvedAt: now,
        removedAt: null,
        removedBy: null,
        removalReason: null,
      });
      await this.lifecycle.mediaChanged(manager, listing.id, {
        previous: { approvedMedia: before },
        actorId: actor.userId,
      });
      await this.audit.record(
        {
          action: AuditAction.MediaApproved,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: listing.organizationId,
          targetType: 'media',
          targetId: media.id,
          metadata: { kind: request.kind, provider },
        },
        manager,
      );
      return { media, variants: [] };
    });
  }
}

/** `GET /listings/{listingId}/media`. Members of the listing's organization, and support. */
@Injectable()
export class ListListingMediaUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
  ) {}

  async execute(
    subject: UserSubject,
    listingId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<MediaRecord>> {
    const manager = this.dataSource.manager;
    const listing = await this.listings.facts(manager, listingId);
    if (!listing) {
      throw notFound('Listing');
    }
    this.authorization.ensure(subject, Action.MediaList, {
      type: 'listing',
      organizationId: listing.organizationId,
    });
    const scope = scopeOf(subject, MEDIA_STAFF_READERS).narrowTo(listing.organizationId);
    const rows = await keysetPage(
      MediaTables.items
        .createQueryBuilder(manager, scope, 'media')
        .andWhere('media.listingId = :listingId', { listingId }),
      'media',
      'createdAt',
      query,
      'ASC',
    ).getMany();
    const limit = pageLimit(query);
    const shown = rows.slice(0, limit);
    const variants = shown.length
      ? await MediaTables.variants.find(manager, scope, {
          where: shown.map((item) => ({ mediaId: item.id })),
        })
      : [];
    return toCursorPage(
      rows,
      limit,
      (row) => ({ at: row.createdAt, id: row.id }),
      (media) => ({
        media,
        variants: variants.filter((variant) => variant.mediaId === media.id),
      }),
    );
  }
}

/**
 * `DELETE /media/{mediaId}`. Taken off the listing, kept as a record. A
 * published listing left with no approved media leaves publication: that
 * condition of the gate no longer holds (PROP-022).
 */
@Injectable()
export class RemoveMediaUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly lifecycle: ListingLifecycle,
  ) {}

  async execute(subject: UserSubject, mediaId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const media = await MediaTables.items.findOne(
        manager,
        OrganizationScope.ofSubject(subject),
        { id: mediaId },
        { lock: 'pessimistic_write' },
      );
      if (!media) {
        throw notFound('Media');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.MediaRemove, {
        type: 'media',
        organizationId: media.organizationId,
      });
      if (media.removedAt) {
        return;
      }
      await removeMedia(manager, this.clock, this.lifecycle, media, {
        actorId: actor.userId,
        reason: 'Removed by the organization.',
      });
      await this.audit.record(
        {
          action: AuditAction.MediaRemoved,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: media.organizationId,
          targetType: 'media',
          targetId: media.id,
        },
        manager,
      );
    });
  }
}

/**
 * Takes a media item off its listing, and takes the listing out of
 * publication if it was its last approved media. Shared by the organization's
 * removal and a moderator's takedown.
 */
export async function removeMedia(
  manager: EntityManager,
  clock: Clock,
  lifecycle: ListingLifecycle,
  media: MediaItemEntity,
  removal: { readonly actorId: string | null; readonly reason: string },
): Promise<void> {
  const now = clock.now();
  const before = await approvedCount(manager, media.listingId, media.organizationId);
  await MediaTables.items.update(
    manager,
    OrganizationScope.forSystem('event-reaction', [media.organizationId]),
    { id: media.id },
    { removedAt: now, removedBy: removal.actorId, removalReason: removal.reason, updatedAt: now },
  );
  if (media.status !== MediaStatus.Approved) {
    return;
  }
  const listing = await lifecycle.mediaChanged(manager, media.listingId, {
    previous: { approvedMedia: before },
    actorId: removal.actorId,
  });
  const remaining = await approvedCount(manager, media.listingId, media.organizationId);
  if (listing && remaining === 0 && listing.status === ListingStatus.Published) {
    await lifecycle.withdraw(manager, listing, {
      cause: ListingWithdrawalCause.GateFailure,
      reason: 'No approved media remains.',
      actorId: removal.actorId,
      sourceEventId: randomUUID(),
    });
  }
}

/**
 * `GET /media/{mediaId}/variants/{name}`. Public. A variant of an approved
 * photo, only while its listing is public and neither is taken down. The
 * original upload is never served: no route reaches it (PROP-028).
 */
@Injectable()
export class ServeMediaVariantUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(MEDIA_STORE) private readonly store: MediaStore,
    private readonly listings: ListingDirectory,
    private readonly moderation: ModerationQueries,
  ) {}

  async execute(
    mediaId: string,
    name: string,
  ): Promise<{ readonly content: Buffer; readonly contentType: ImageContentType }> {
    const manager = this.dataSource.manager;
    const scope = OrganizationScope.forSystem('public-read');
    const media = await MediaTables.items.findOne(manager, scope, { id: mediaId });
    if (
      !media ||
      media.status !== MediaStatus.Approved ||
      media.removedAt !== null ||
      !(await this.listings.isPublic(manager, media.listingId)) ||
      (await this.moderation.isTakenDown(manager, ModeratedContentType.Media, media.id))
    ) {
      throw notFound('Media');
    }
    const variant = await MediaTables.variants.findOne(manager, scope, {
      mediaId: media.id,
      name: name as MediaVariantEntity['name'],
    });
    const content = variant ? await this.store.get(variant.storageKey) : null;
    if (!variant || !content) {
      throw notFound('Media');
    }
    return { content, contentType: variant.contentType };
  }
}

/**
 * `POST /listings/{listingId}/gallery-photos`. Copies an approved photo from
 * the listing's own property gallery, or its unit's, into the listing as an
 * approved photo: it was checked, stripped and scanned when it entered the
 * gallery. Only the listing's own organization's gallery: an agency lists
 * with photos it uploads itself. The copy is independent of the gallery.
 */
@Injectable()
export class AddGalleryPhotoUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MEDIA_STORE) private readonly store: MediaStore,
    @Inject(MEDIA_VARIANT_GENERATOR) private readonly generator: VariantGenerator,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly listings: ListingDirectory,
    private readonly lifecycle: ListingLifecycle,
    private readonly gallery: PropertyGallery,
  ) {}

  async execute(
    subject: UserSubject,
    listingId: string,
    request: { readonly propertyImageId: string; readonly caption?: string | null },
  ): Promise<MediaRecord> {
    const written: string[] = [];
    try {
      return await this.dataSource.transaction(async (manager) => {
        const listing = await this.listings.lockForSubject(manager, subject, listingId);
        if (!listing) {
          throw notFound('Listing');
        }
        const actor = await withCurrentMemberships(manager, subject);
        this.authorization.ensure(actor, Action.MediaCreate, {
          type: 'listing',
          organizationId: listing.organizationId,
        });
        if (SETTLED.includes(listing.status)) {
          throw new AppError(
            ErrorCode.LISTING_STATE_INVALID,
            'A settled listing takes no new media.',
          );
        }
        await assertMediaRoom(manager, listing.id, listing.organizationId);
        const photo = await this.gallery.approvedPhoto(manager, request.propertyImageId);
        if (!photo || photo.organizationId !== listing.organizationId) {
          throw notFound('Photo');
        }
        if (
          photo.propertyId !== listing.propertyId ||
          (photo.unitId !== null && photo.unitId !== listing.unitId)
        ) {
          throw validationFailed([
            {
              field: 'propertyImageId',
              rule: 'not_of_this_listing',
              message: "a photo from this listing's own property, or its unit",
            },
          ]);
        }
        const now = this.clock.now();
        const scope = OrganizationScope.ofSubject(actor);
        const before = await approvedCount(manager, listing.id, listing.organizationId);
        const id = randomUUID();
        const original = `${listing.organizationId}/${id}/original`;
        await this.store.put(original, photo.content);
        written.push(original);
        const media = await MediaTables.items.insert(manager, scope, {
          id,
          organizationId: listing.organizationId,
          listingId: listing.id,
          kind: MediaKind.Image,
          status: MediaStatus.Approved,
          contentType: photo.contentType,
          byteSize: photo.content.length,
          storageKey: original,
          linkUrl: null,
          linkProvider: null,
          caption: request.caption ?? null,
          position: await MediaTables.items.count(manager, scope, { listingId: listing.id }),
          rejectionReason: null,
          uploadTokenDigest: null,
          uploadExpiresAt: null,
          rightsConfirmedBy: actor.userId,
          rightsConfirmedAt: now,
          createdBy: actor.userId,
          createdAt: now,
          updatedAt: now,
          uploadedAt: now,
          scannedAt: now,
          approvedAt: now,
          removedAt: null,
          removedBy: null,
          removalReason: null,
        });
        const variants: MediaVariantEntity[] = [];
        for (const variant of await this.generator.variants(photo.content, photo.contentType)) {
          const key = `${listing.organizationId}/${id}/variants/${variant.name}`;
          await this.store.put(key, variant.content);
          written.push(key);
          variants.push(
            await MediaTables.variants.insert(manager, scope, {
              id: randomUUID(),
              mediaId: id,
              organizationId: listing.organizationId,
              name: variant.name,
              contentType: variant.contentType,
              byteSize: variant.content.length,
              storageKey: key,
              createdAt: now,
            }),
          );
        }
        await this.lifecycle.mediaChanged(manager, listing.id, {
          previous: { approvedMedia: before },
          actorId: actor.userId,
        });
        await this.audit.record(
          {
            action: AuditAction.MediaAddedFromGallery,
            actorType: 'user',
            actorId: actor.userId,
            organizationId: listing.organizationId,
            targetType: 'media',
            targetId: id,
            metadata: { propertyImageId: photo.id },
          },
          manager,
        );
        return { media, variants };
      });
    } catch (error) {
      for (const key of written) {
        await this.store.remove(key);
      }
      throw error;
    }
  }
}
