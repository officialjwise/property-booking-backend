import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuditAction, ErrorCode } from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { StorefrontContentStandardEntity as StandardTable } from '../infrastructure/storefront.entities';

/**
 * The content standard in force (ADS-006, `[GATE-LEGAL]`): the version the
 * deployment names in `STOREFRONT_CONTENT_STANDARD_VERSION`. Missing, it
 * refuses rather than screening against nothing. In production it refuses a
 * placeholder, which the environment schema already refuses at boot; this
 * is the second lock, in case a database names one the deployment did not.
 */
@Injectable()
export class StorefrontContentStandards {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async current(manager: EntityManager): Promise<StandardTable> {
    const standard = await manager
      .getRepository(StandardTable)
      .findOneBy({ version: this.config.storefronts.contentStandardVersion });
    if (!standard) {
      throw new AppError(
        ErrorCode.SERVICE_UNAVAILABLE,
        'Storefront content cannot be submitted until a content standard is configured.',
      );
    }
    if (standard.isPlaceholder && this.config.env === 'production') {
      throw new AppError(
        ErrorCode.SERVICE_UNAVAILABLE,
        'Storefront content cannot be submitted until a reviewed content standard is configured.',
      );
    }
    return standard;
  }
}

/** `GET /storefront-content-standard`: the rules on claims in force, for anyone writing a storefront. */
@Injectable()
export class GetStorefrontContentStandardUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly standards: StorefrontContentStandards,
  ) {}

  async execute(): Promise<StandardTable> {
    return this.standards.current(this.dataSource.manager);
  }
}

/**
 * `POST /admin/storefront-content-standards`. A platform administrator, in
 * person, records counsel's wording as a new version. Versions are never
 * edited, and none added here is a placeholder: the database refuses a
 * version named `placeholder…` that is not marked one, and this marks none.
 * The deployment then names it in `STOREFRONT_CONTENT_STANDARD_VERSION`.
 */
@Injectable()
export class AddStorefrontContentStandardUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    input: { version: string; text: string; screenedPhrases: readonly string[] },
  ): Promise<StandardTable> {
    this.authorization.ensure(subject, Action.StorefrontContentStandardCreate, {
      type: 'platform_setting',
    });
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(StandardTable);
      if (await repository.findOneBy({ version: input.version })) {
        throw conflict(
          'That version already exists. A standard is never changed: add a new version.',
        );
      }
      const standard = repository.create({
        version: input.version,
        text: input.text,
        screenedPhrases: [...new Set(input.screenedPhrases)],
        isPlaceholder: false,
        createdAt: this.clock.now(),
        createdBy: subject.userId,
      });
      await repository.insert(standard);
      await this.audit.record(
        {
          action: AuditAction.StorefrontContentStandardAdded,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'storefront_content_standard',
          targetId: input.version,
          metadata: { phrases: standard.screenedPhrases.length },
        },
        manager,
      );
      return standard;
    });
  }
}
