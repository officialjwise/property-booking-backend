import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  PartnerState,
  type ApprovePartnerScopeRequest,
  type PartnerAccessRefusal,
  type CreatePartnerRequest,
  type CursorPage,
  type CursorPageQuery,
  type IssuePartnerCredentialRequest,
  type UpdatePartnerRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { PlatformSettings } from '@/modules/settings/public';
import { mintPartnerKey, normalisedScope, partnerAccessRefusal } from '../domain/partner-rules';
import {
  PartnerAccessLogEntity,
  PartnerCredentialEntity,
  PartnerEntity,
  PartnerScopeEntity,
} from '../infrastructure/partner.entities';
import { PLATFORM_SETTING, currentScope, scopeFacts } from './partner-support';

/** A partner with the scope in force and whether it may read now: what every view of one shows. */
export interface PartnerRecord {
  readonly partner: PartnerEntity;
  readonly scope: PartnerScopeEntity | null;
  readonly accessRefusal: PartnerAccessRefusal | null;
}

/** Builds a partner's record at this instant, by the rule every request is judged by. */
@Injectable()
export class PartnerRecords {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly settings: PlatformSettings,
  ) {}

  async of(manager: EntityManager, partner: PartnerEntity): Promise<PartnerRecord> {
    const scope = await currentScope(manager, partner.id);
    return {
      partner,
      scope,
      accessRefusal: partnerAccessRefusal(
        partner,
        scopeFacts(scope),
        await this.settings.featureOn('partnerFeed', manager),
        this.clock.now(),
      ),
    };
  }
}

async function partnerOrNotFound(manager: EntityManager, partnerId: string, lock = false) {
  const partner = await manager.getRepository(PartnerEntity).findOne({
    where: { id: partnerId },
    ...(lock ? { lock: { mode: 'pessimistic_write' } } : {}),
  });
  if (partner === null) throw notFound('The partner');
  return partner;
}

/**
 * `POST /admin/partners` (PRT-001). A platform administrator, in person and
 * freshly re-authenticated. Born with no contract and no scope, so it can
 * read nothing (PRT-005). Audited.
 */
@Injectable()
export class CreatePartnerUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly records: PartnerRecords,
  ) {}

  async execute(subject: UserSubject, input: CreatePartnerRequest): Promise<PartnerRecord> {
    this.authorization.ensure(subject, Action.PartnerManage, PLATFORM_SETTING);
    const now = this.clock.now();
    const partner: PartnerEntity = {
      id: randomUUID(),
      legalName: input.legalName,
      type: input.type,
      contactName: input.contactName,
      contactEmail: input.contactEmail,
      contractReference: null,
      contractStartsAt: null,
      contractEndsAt: null,
      rateLimitPerMinute: input.rateLimitPerMinute,
      dailyItemVolume: input.dailyItemVolume,
      state: PartnerState.Active,
      createdBy: subject.userId,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    return this.dataSource.transaction(async (manager) => {
      await manager.getRepository(PartnerEntity).insert(partner);
      await this.audit.record(
        {
          action: AuditAction.PartnerCreated,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'partner',
          targetId: partner.id,
          metadata: { type: partner.type },
        },
        manager,
      );
      return this.records.of(manager, partner);
    });
  }
}

/**
 * `PATCH /admin/partners/{partnerId}` (PRT-001, PRT-007). The contract, its
 * dates, the limits, the contact and the state. In person, freshly
 * re-authenticated, against the version last read. Audited, with what
 * changed and never the contact's details.
 */
@Injectable()
export class UpdatePartnerUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly records: PartnerRecords,
  ) {}

  async execute(
    subject: UserSubject,
    partnerId: string,
    input: UpdatePartnerRequest,
  ): Promise<PartnerRecord> {
    this.authorization.ensure(subject, Action.PartnerManage, PLATFORM_SETTING);
    if (
      input.contract &&
      Date.parse(input.contract.endsAt) <= Date.parse(input.contract.startsAt)
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, undefined, {
        details: [
          { field: 'contract.endsAt', rule: 'after', message: 'endsAt must be after startsAt' },
        ],
      });
    }
    return this.dataSource.transaction(async (manager) => {
      const partner = await partnerOrNotFound(manager, partnerId, true);
      if (partner.version !== input.version) {
        throw new AppError(ErrorCode.STALE_VERSION, 'The partner changed since it was read.');
      }
      const changed: string[] = [];
      const next: PartnerEntity = { ...partner };
      if (input.contactName !== undefined) {
        next.contactName = input.contactName;
        changed.push('contactName');
      }
      if (input.contactEmail !== undefined) {
        next.contactEmail = input.contactEmail;
        changed.push('contactEmail');
      }
      if (input.contract !== undefined) {
        next.contractReference = input.contract.reference;
        next.contractStartsAt = new Date(input.contract.startsAt);
        next.contractEndsAt = new Date(input.contract.endsAt);
        changed.push('contract');
      }
      if (input.rateLimitPerMinute !== undefined) {
        next.rateLimitPerMinute = input.rateLimitPerMinute;
        changed.push('rateLimitPerMinute');
      }
      if (input.dailyItemVolume !== undefined) {
        next.dailyItemVolume = input.dailyItemVolume;
        changed.push('dailyItemVolume');
      }
      if (input.state !== undefined) {
        next.state = input.state;
        changed.push('state');
      }
      next.updatedAt = this.clock.now();
      next.version = partner.version + 1;
      await manager.getRepository(PartnerEntity).update(
        { id: partner.id },
        {
          contactName: next.contactName,
          contactEmail: next.contactEmail,
          contractReference: next.contractReference,
          contractStartsAt: next.contractStartsAt,
          contractEndsAt: next.contractEndsAt,
          rateLimitPerMinute: next.rateLimitPerMinute,
          dailyItemVolume: next.dailyItemVolume,
          state: next.state,
          updatedAt: next.updatedAt,
          version: next.version,
        },
      );
      await this.audit.record(
        {
          action: AuditAction.PartnerUpdated,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'partner',
          targetId: partner.id,
          metadata: {
            changed,
            contractReference: next.contractReference,
            contractEndsAt: next.contractEndsAt?.toISOString() ?? null,
            state: next.state,
          },
        },
        manager,
      );
      return this.records.of(manager, next);
    });
  }
}

/**
 * `POST /admin/partners/{partnerId}/scopes` (PRT-005, PRT-006, PRT-008). A
 * new version of the scope, replacing the last, numbered in order by the
 * database. Empty lists take everything away. In person, freshly
 * re-authenticated. Audited with the fields and intents approved.
 */
@Injectable()
export class ApprovePartnerScopeUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    partnerId: string,
    input: ApprovePartnerScopeRequest,
  ): Promise<PartnerScopeEntity> {
    this.authorization.ensure(subject, Action.PartnerManage, PLATFORM_SETTING);
    const facts = normalisedScope(input.fields, input.intents);
    return this.dataSource.transaction(async (manager) => {
      await partnerOrNotFound(manager, partnerId, true);
      const last = await currentScope(manager, partnerId);
      const scope: PartnerScopeEntity = {
        id: randomUUID(),
        partnerId,
        version: (last?.version ?? 0) + 1,
        fields: [...facts.fields],
        intents: [...facts.intents],
        reason: input.reason,
        approvedBy: subject.userId,
        approvedAt: this.clock.now(),
      };
      await manager.getRepository(PartnerScopeEntity).insert(scope);
      await this.audit.record(
        {
          action: AuditAction.PartnerScopeApproved,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'partner',
          targetId: partnerId,
          reason: input.reason,
          metadata: { version: scope.version, fields: scope.fields, intents: scope.intents },
        },
        manager,
      );
      return scope;
    });
  }
}

/** The one response that carries a secret. */
export interface IssuedCredential {
  readonly credential: PartnerCredentialEntity;
  readonly key: string;
}

/**
 * `POST /admin/partners/{partnerId}/credentials` (PRT-002, PRT-003,
 * PRT-006). A credential of the partner's own, for one environment and one
 * integration, separate from every user account. The secret is shown in
 * this response alone and stored only as its SHA-256. To rotate, name the
 * credential replaced: it keeps working for the overlap, then stops. In
 * person, freshly re-authenticated. Audited with the key id, never the
 * secret. Not idempotent by key, on purpose: a stored response would be a
 * second copy of the secret.
 */
@Injectable()
export class IssuePartnerCredentialUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    partnerId: string,
    input: IssuePartnerCredentialRequest,
  ): Promise<IssuedCredential> {
    this.authorization.ensure(subject, Action.PartnerManage, PLATFORM_SETTING);
    return this.dataSource.transaction(async (manager) => {
      await partnerOrNotFound(manager, partnerId, true);
      const now = this.clock.now();
      const credentials = manager.getRepository(PartnerCredentialEntity);
      const current = await credentials.findOne({
        where: {
          partnerId,
          environment: input.environment,
          integration: input.integration,
          revokedAt: IsNull(),
          retiresAt: IsNull(),
        },
      });
      if (current !== null && current.id !== input.replacesCredentialId) {
        throw new AppError(
          ErrorCode.PARTNER_CREDENTIAL_STATE_INVALID,
          'A live credential exists for this environment and integration. Name it in replacesCredentialId to rotate it.',
        );
      }
      if (input.replacesCredentialId !== undefined && current === null) {
        throw new AppError(
          ErrorCode.PARTNER_CREDENTIAL_STATE_INVALID,
          'Only the live credential of the same environment and integration can be replaced.',
        );
      }
      let retiresAt: Date | null = null;
      if (current !== null) {
        retiresAt = new Date(
          now.getTime() + this.config.partners.credentialOverlapHours * 3_600_000,
        );
        await credentials.update({ id: current.id }, { retiresAt });
      }
      const minted = mintPartnerKey();
      const credential: PartnerCredentialEntity = {
        id: randomUUID(),
        partnerId,
        environment: input.environment,
        integration: input.integration,
        keyId: minted.keyId,
        secretHash: minted.secretHash,
        replacesCredentialId: current?.id ?? null,
        createdBy: subject.userId,
        createdAt: now,
        retiresAt: null,
        revokedAt: null,
        revokedBy: null,
      };
      await credentials.insert(credential);
      await this.audit.record(
        {
          action: AuditAction.PartnerCredentialIssued,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'partner_credential',
          targetId: credential.id,
          metadata: {
            partnerId,
            environment: credential.environment,
            integration: credential.integration,
            keyId: credential.keyId,
            replacesCredentialId: credential.replacesCredentialId,
            replacedRetiresAt: retiresAt?.toISOString() ?? null,
          },
        },
        manager,
      );
      return { credential, key: minted.key };
    });
  }
}

/**
 * `DELETE /admin/partners/{partnerId}/credentials/{credentialId}` (PRT-002,
 * PRT-006). Revokes it at once; the record is kept, never deleted. Revoking
 * a revoked credential changes nothing. In person, freshly re-authenticated.
 * Audited.
 */
@Injectable()
export class RevokePartnerCredentialUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, partnerId: string, credentialId: string): Promise<void> {
    this.authorization.ensure(subject, Action.PartnerManage, PLATFORM_SETTING);
    await this.dataSource.transaction(async (manager) => {
      const credentials = manager.getRepository(PartnerCredentialEntity);
      const credential = await credentials.findOne({
        where: { id: credentialId, partnerId },
        lock: { mode: 'pessimistic_write' },
      });
      if (credential === null) throw notFound('The credential');
      if (credential.revokedAt !== null) return;
      const now = this.clock.now();
      await credentials.update(
        { id: credential.id },
        { revokedAt: now, revokedBy: subject.userId },
      );
      await this.audit.record(
        {
          action: AuditAction.PartnerCredentialRevoked,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'partner_credential',
          targetId: credential.id,
          metadata: { partnerId, keyId: credential.keyId },
        },
        manager,
      );
    });
  }
}

/** `GET /admin/partners` and `GET /admin/partners/{partnerId}`. Platform administrators. */
@Injectable()
export class ReadPartnersUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly records: PartnerRecords,
  ) {}

  async list(subject: UserSubject, query: CursorPageQuery): Promise<CursorPage<PartnerRecord>> {
    this.authorization.ensure(subject, Action.PartnerRead, PLATFORM_SETTING);
    const manager = this.dataSource.manager;
    const builder = manager.getRepository(PartnerEntity).createQueryBuilder('partner');
    const rows = await keysetPage(builder, 'partner', 'createdAt', query).getMany();
    const records = new Map<string, PartnerRecord>();
    for (const row of rows) records.set(row.id, await this.records.of(manager, row));
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => records.get(row.id)!,
    );
  }

  async one(subject: UserSubject, partnerId: string): Promise<PartnerRecord> {
    this.authorization.ensure(subject, Action.PartnerRead, PLATFORM_SETTING);
    const manager = this.dataSource.manager;
    return this.records.of(manager, await partnerOrNotFound(manager, partnerId));
  }
}

/** `GET /admin/partners/{partnerId}/credentials`. Never a secret, never a hash. */
@Injectable()
export class ListPartnerCredentialsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    partnerId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<PartnerCredentialEntity>> {
    this.authorization.ensure(subject, Action.PartnerRead, PLATFORM_SETTING);
    const manager = this.dataSource.manager;
    await partnerOrNotFound(manager, partnerId);
    const builder = manager
      .getRepository(PartnerCredentialEntity)
      .createQueryBuilder('credential')
      .where('credential.partnerId = :partnerId', { partnerId });
    const rows = await keysetPage(builder, 'credential', 'createdAt', query).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
  }
}

/** One access log entry, with the key id of the credential it was made with. */
export interface AccessLogRecord {
  readonly entry: PartnerAccessLogEntity;
  readonly keyId: string | null;
}

/** `GET /admin/partners/{partnerId}/access-log` (PRT-004). Newest first. */
@Injectable()
export class ListPartnerAccessLogUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    partnerId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<AccessLogRecord>> {
    this.authorization.ensure(subject, Action.PartnerRead, PLATFORM_SETTING);
    const manager = this.dataSource.manager;
    await partnerOrNotFound(manager, partnerId);
    const builder = manager
      .getRepository(PartnerAccessLogEntity)
      .createQueryBuilder('entry')
      .where('entry.partnerId = :partnerId', { partnerId });
    const rows = await keysetPage(builder, 'entry', 'at', query).getMany();
    const credentials = await manager
      .getRepository(PartnerCredentialEntity)
      .find({ where: { partnerId }, select: { id: true, keyId: true } });
    const keyIds = new Map(credentials.map((credential) => [credential.id, credential.keyId]));
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.at, id: row.id }),
      (row) => ({
        entry: row,
        keyId: row.credentialId ? (keyIds.get(row.credentialId) ?? null) : null,
      }),
    );
  }
}
