import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  OrganizationRole,
  PlatformRole,
  ProfileImageStatus,
  UserStatus,
  asIsoDateTime,
  type ImageContentType,
  type ProfileImageView,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  MembershipResolverRegistry,
  type Subject,
  type UserSubject,
} from '@/modules/authorization/public';
import { UserPhotoEntity } from '../../infrastructure/entities/user-photo.entity';
import { UserEntity } from '../../infrastructure/entities/user.entity';
import { ProfileImageFiles } from '../../infrastructure/profile-image-files';

/** Platform staff who may see any person's photo: to support them. */
const PHOTO_READERS: readonly PlatformRole[] = [
  PlatformRole.SupportAgent,
  PlatformRole.Administrator,
];

export function presentUserPhoto(photo: UserPhotoEntity): ProfileImageView {
  return {
    status: photo.status,
    contentType: photo.contentType,
    byteSize: photo.byteSize,
    uploadedAt: asIsoDateTime(photo.uploadedAt),
    url: photo.status === ProfileImageStatus.Approved ? `/users/${photo.userId}/photo` : null,
  };
}

/**
 * `PUT /me/photo`. Sets or replaces the signed-in person's profile photo.
 * The file is checked, stripped and scanned before anything is stored; the
 * replaced file is removed once the new one is committed.
 */
@Injectable()
export class PutProfilePhotoUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(subject: UserSubject, file: Buffer): Promise<UserPhotoEntity> {
    this.authorization.ensure(subject, Action.ProfileUpdate, { type: 'user', id: subject.userId });
    const accepted = await this.files.accept(file);
    const key = this.files.newKey('user-photos', subject.userId);
    await this.files.put(key, accepted.content);
    let replaced: string | null = null;
    let saved: UserPhotoEntity;
    try {
      saved = await this.dataSource.transaction(async (manager) => {
        const photos = manager.getRepository(UserPhotoEntity);
        const existing = await photos.findOne({
          where: { userId: subject.userId },
          lock: { mode: 'pessimistic_write' },
        });
        replaced = existing?.storageKey ?? null;
        const now = this.clock.now();
        const row = await photos.save(
          photos.create({
            userId: subject.userId,
            status: accepted.status,
            contentType: accepted.contentType,
            byteSize: accepted.content.length,
            storageKey: key,
            uploadedAt: now,
            scannedAt: accepted.scannedAt ? now : null,
          }),
        );
        await this.audit.record(
          {
            action: AuditAction.UserPhotoChanged,
            actorType: 'user',
            actorId: subject.userId,
            targetType: 'user',
            targetId: subject.userId,
            metadata: { status: row.status, contentType: row.contentType, byteSize: row.byteSize },
          },
          manager,
        );
        return row;
      });
    } catch (error) {
      await this.files.remove(key);
      throw error;
    }
    if (replaced) {
      await this.files.remove(replaced);
    }
    return saved;
  }
}

/** `GET /me/photo`. The signed-in person's photo record, approved or not. */
@Injectable()
export class GetMyProfilePhotoUseCase {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async execute(subject: UserSubject): Promise<UserPhotoEntity> {
    const photo = await this.dataSource
      .getRepository(UserPhotoEntity)
      .findOne({ where: { userId: subject.userId } });
    if (!photo) {
      throw notFound('Profile photo');
    }
    return photo;
  }
}

/** `DELETE /me/photo`. Removes the photo, row and file. Removing none changes nothing. */
@Injectable()
export class RemoveProfilePhotoUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(subject: UserSubject): Promise<void> {
    this.authorization.ensure(subject, Action.ProfileUpdate, { type: 'user', id: subject.userId });
    const removed = await this.dataSource.transaction(async (manager) => {
      const photos = manager.getRepository(UserPhotoEntity);
      const existing = await photos.findOne({
        where: { userId: subject.userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!existing) {
        return null;
      }
      await photos.delete({ userId: subject.userId });
      await this.audit.record(
        {
          action: AuditAction.UserPhotoRemoved,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'user',
          targetId: subject.userId,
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
 * `GET /users/{userId}/photo`. The image, to whoever may see it: the person
 * themselves, members of an organization they belong to, platform support
 * staff, and, for an agent, anyone. Everyone else is told it does not exist,
 * so a photo never confirms that an account exists.
 */
@Injectable()
export class ServeUserPhotoUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly memberships: MembershipResolverRegistry,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(
    subject: Subject,
    userId: string,
  ): Promise<{ readonly content: Buffer; readonly contentType: ImageContentType }> {
    const photo = await this.dataSource
      .getRepository(UserPhotoEntity)
      .findOne({ where: { userId } });
    if (!photo || photo.status !== ProfileImageStatus.Approved) {
      throw notFound('Profile photo');
    }
    if (!(await this.mayView(subject, userId))) {
      throw notFound('Profile photo');
    }
    const content = await this.files.get(photo.storageKey);
    if (!content) {
      throw notFound('Profile photo');
    }
    return { content, contentType: photo.contentType };
  }

  private async mayView(subject: Subject, userId: string): Promise<boolean> {
    if (subject.kind === 'user') {
      if (
        subject.userId === userId ||
        subject.platformRoles.some((r) => PHOTO_READERS.includes(r))
      ) {
        return true;
      }
    }
    const user = await this.dataSource.getRepository(UserEntity).findOne({ where: { id: userId } });
    if (user?.status !== UserStatus.Active) {
      return false;
    }
    const theirs = await this.memberships.membershipsOf(userId);
    if (theirs.some((membership) => membership.role === OrganizationRole.Agent)) {
      return true;
    }
    if (subject.kind !== 'user') {
      return false;
    }
    const mine = new Set(subject.memberships.map((membership) => membership.organizationId));
    return theirs.some((membership) => mine.has(membership.organizationId));
  }
}
