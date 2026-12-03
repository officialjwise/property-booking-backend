import { createHash, createHmac, hkdfSync, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  API_BASE_PATH,
  AuditAction,
  ErrorCode,
  PlatformRole,
  type EvidenceKind,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { getCorrelationId } from '@/common/correlation/request-context';
import { AppError, notFound } from '@/common/errors/app-error';
import { holdsClaim, isClaimLive } from '@/common/queues/work-claims';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import {
  OutboxHandlerRegistry,
  OutboxService,
  type OutboxEventEntity,
} from '@/modules/outbox/public';
import {
  MAX_EVIDENCE_BYTES,
  MalformedImageError,
  detectEvidenceType,
  type EvidenceContentType,
} from '../domain/evidence-content';
import {
  EVIDENCE_STORE,
  IMAGE_METADATA_STRIPPER,
  MALWARE_SCANNER,
  type EvidenceStore,
  type ImageMetadataStripper,
  type MalwareScanner,
} from '../domain/ports';
import { acceptsEvidence } from '../domain/verification-lifecycle';
import {
  EvidenceAccessGrantEntity,
  type VerificationEvidenceEntity,
} from '../infrastructure/verification.entities';
import { VerificationTables } from '../infrastructure/verification-tables';
import { caseScope } from './case.use-cases';
import { VERIFICATION_AGGREGATE, VerificationEvent } from './verification-support';

/** Enough for any real case, small enough that a case's evidence list is always bounded. */
export const MAX_EVIDENCE_PER_CASE = 20;
/** TRU-010: how long an issued link works. The database allows five minutes at most. */
export const ACCESS_GRANT_SECONDS = 120;
const OFFICERS = [PlatformRole.VerificationOfficer];
const DAY_MS = 86_400_000;

export interface UploadedEvidence {
  readonly content: Buffer;
  readonly kind: EvidenceKind;
}

function rejected(message: string): AppError {
  return new AppError(ErrorCode.EVIDENCE_REJECTED, message);
}

/**
 * `POST /verification-cases/{caseId}/evidence`. TRU-009, TRU-011, TRU-012,
 * TRU-016. The content is identified by its bytes, never by its name or
 * declared type; an image loses its location and device metadata before
 * anything is stored; and the file is quarantined until the scan passes.
 */
@Injectable()
export class UploadEvidenceUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
    @Inject(IMAGE_METADATA_STRIPPER) private readonly stripper: ImageMetadataStripper,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async execute(
    subject: UserSubject,
    caseId: string,
    upload: UploadedEvidence,
  ): Promise<VerificationEvidenceEntity> {
    const scope = OrganizationScope.ofSubject(subject);
    const found = await VerificationTables.cases.findOne(this.dataSource.manager, scope, {
      id: caseId,
    });
    if (!found) {
      throw notFound('Verification case');
    }
    this.authorization.ensure(subject, Action.VerificationEvidenceUpload, {
      type: 'verification_case',
      organizationId: found.organizationId,
    });

    if (upload.content.length === 0) {
      throw rejected('The file is empty.');
    }
    if (upload.content.length > MAX_EVIDENCE_BYTES) {
      throw new AppError(ErrorCode.PAYLOAD_TOO_LARGE, 'Evidence files are limited to 10 MiB.');
    }
    const contentType = detectEvidenceType(upload.content);
    if (contentType === null) {
      throw rejected('Only PDF, JPEG and PNG files are accepted, judged by their content.');
    }
    const stored = this.withoutMetadata(upload.content, contentType);

    const id = randomUUID();
    const key = `${found.organizationId}/${caseId}/${id}`;
    await this.store.put(key, stored);
    try {
      return await this.dataSource.transaction(async (manager) => {
        const verificationCase = await VerificationTables.cases.findOne(
          manager,
          scope,
          { id: caseId },
          { lock: 'pessimistic_write' },
        );
        if (!verificationCase || !acceptsEvidence(verificationCase.status)) {
          throw new AppError(
            ErrorCode.VERIFICATION_STATE_INVALID,
            'Evidence can be added only while the case is a draft or more information was asked for.',
          );
        }
        const existing = await VerificationTables.evidence.count(manager, scope, { caseId });
        if (existing >= MAX_EVIDENCE_PER_CASE) {
          throw new AppError(
            ErrorCode.VERIFICATION_STATE_INVALID,
            `A case holds at most ${MAX_EVIDENCE_PER_CASE} files.`,
          );
        }
        const now = this.clock.now();
        const evidence = await VerificationTables.evidence.insert(manager, scope, {
          id,
          caseId,
          organizationId: verificationCase.organizationId,
          kind: upload.kind,
          status: 'quarantined',
          contentType,
          sizeBytes: stored.length,
          sha256: createHash('sha256').update(stored).digest('hex'),
          metadataStripped: contentType !== 'application/pdf',
          storageKey: key,
          uploadedBy: subject.userId,
          uploadedAt: now,
          scannedAt: null,
          rejectionReason: null,
          // Until the case is decided, which resets it from the decision.
          retainUntil: new Date(
            now.getTime() + this.config.verification.evidenceRetentionDays * DAY_MS,
          ),
          deletedAt: null,
          deletedByRun: null,
        });
        // References only: no name, no content, nothing read from it.
        await this.audit.record(
          {
            action: AuditAction.EvidenceUploaded,
            actorType: 'user',
            actorId: subject.userId,
            organizationId: verificationCase.organizationId,
            targetType: 'evidence',
            targetId: id,
            metadata: { caseId, kind: upload.kind, contentType, sizeBytes: stored.length },
          },
          manager,
        );
        // The case, not the file: no evidence identifier ever travels on
        // the event bus, which search, partner feeds and analytics will
        // read (TRU-014, INV-D7). The handler scans what the case holds.
        await this.outbox.publish(
          {
            aggregateType: VERIFICATION_AGGREGATE,
            aggregateId: caseId,
            eventType: VerificationEvent.EvidenceReceived,
            payload: { caseId, organizationId: verificationCase.organizationId },
          },
          manager,
        );
        return evidence;
      });
    } catch (error) {
      // Nothing half-stored: the row never committed, so the file goes too.
      await this.store.remove(key);
      throw error;
    }
  }

  private withoutMetadata(content: Buffer, type: EvidenceContentType): Buffer {
    try {
      return this.stripper.strip(content, type);
    } catch (error) {
      if (error instanceof MalformedImageError) {
        throw rejected('The image is malformed.');
      }
      throw error;
    }
  }
}

/**
 * Scans quarantined evidence, after the upload has committed. TRU-011,
 * TRU-020: clean releases it to officers; infected destroys the content and
 * says why; a scan that cannot complete leaves it quarantined and retries,
 * then dead-letters, and is never read as clean.
 */
@Injectable()
export class EvidenceScanHandler implements OnModuleInit {
  private readonly logger = new Logger(EvidenceScanHandler.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
    @Inject(MALWARE_SCANNER) private readonly scanner: MalwareScanner,
    private readonly registry: OutboxHandlerRegistry,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.registry.register(VerificationEvent.EvidenceReceived, (event) => this.handle(event));
  }

  async handle(event: OutboxEventEntity): Promise<void> {
    const { caseId, organizationId } = event.payload as {
      caseId: string;
      organizationId: string;
    };
    const scope = OrganizationScope.forSystem('event-reaction', [organizationId]);
    // Everything on the case still waiting: what is scanned already is not
    // quarantined, so a redelivery, or the event of a later file, changes
    // nothing for it.
    const waiting = await VerificationTables.evidence.find(this.dataSource.manager, scope, {
      where: { caseId, status: 'quarantined' },
      order: { uploadedAt: 'ASC', id: 'ASC' },
    });
    // One file the scanner cannot take does not hold up the others; the
    // event is retried, then dead-lettered, for what is left quarantined.
    const incomplete: string[] = [];
    for (const evidence of waiting) {
      const unfinished = await this.scan(evidence, scope, organizationId);
      if (unfinished !== null) {
        incomplete.push(unfinished);
      }
    }
    if (incomplete.length > 0) {
      throw new Error(`Scan could not complete: ${incomplete.join('; ')}`);
    }
  }

  /** Returns why the scan could not complete, or null when it did. */
  private async scan(
    evidence: VerificationEvidenceEntity,
    scope: OrganizationScope,
    organizationId: string,
  ): Promise<string | null> {
    const evidenceId = evidence.id;
    if (evidence.storageKey === null) {
      return null;
    }
    const content = await this.store.get(evidence.storageKey);
    const verdict = content
      ? await this.scanner.scan(content)
      : { verdict: 'infected' as const, signature: 'content missing from storage' };
    if (verdict.verdict === 'unavailable') {
      this.logger.warn(`Evidence ${evidenceId} stays quarantined: ${verdict.detail}`);
      return verdict.detail;
    }
    const now = this.clock.now();
    await this.dataSource.transaction(async (manager) => {
      const changed = await VerificationTables.evidence.update(
        manager,
        scope,
        { id: evidenceId, status: 'quarantined' },
        verdict.verdict === 'clean'
          ? { status: 'clean', scannedAt: now }
          : {
              status: 'rejected',
              scannedAt: now,
              storageKey: null,
              rejectionReason: `Refused by the virus scan (${verdict.signature}).`,
            },
      );
      if (changed > 0) {
        await this.audit.record(
          {
            action: AuditAction.EvidenceScanned,
            actorType: 'system',
            organizationId,
            targetType: 'evidence',
            targetId: evidenceId,
            metadata: { verdict: verdict.verdict },
          },
          manager,
        );
      }
    });
    if (verdict.verdict === 'infected') {
      await this.store.remove(evidence.storageKey);
    }
    return null;
  }
}

/** `GET /verification-cases/{caseId}/evidence`. What was uploaded and how its scan went; never content. */
@Injectable()
export class ListEvidenceUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, caseId: string): Promise<VerificationEvidenceEntity[]> {
    const manager = this.dataSource.manager;
    const scope = caseScope(subject);
    const verificationCase = await VerificationTables.cases.findOne(manager, scope, { id: caseId });
    if (!verificationCase) {
      throw notFound('Verification case');
    }
    this.authorization.ensure(subject, Action.VerificationEvidenceList, {
      type: 'verification_case',
      organizationId: verificationCase.organizationId,
    });
    return VerificationTables.evidence.find(manager, scope, {
      where: { caseId },
      order: { uploadedAt: 'ASC', id: 'ASC' },
      take: MAX_EVIDENCE_PER_CASE,
    });
  }
}

/** Signs and checks evidence links. The key is derived for this purpose alone. */
@Injectable()
export class EvidenceLinkSigner {
  private readonly key: Buffer;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.key = Buffer.from(
      hkdfSync('sha256', config.auth.accessSecret, 'pmtp/verification/v1', 'evidence-link', 32),
    );
  }

  sign(evidenceId: string, grantId: string, expiresAt: Date): string {
    return createHmac('sha256', this.key)
      .update(`${evidenceId}.${grantId}.${expiresAt.getTime()}`)
      .digest('hex');
  }

  verify(evidenceId: string, grantId: string, expiresAt: Date, signature: string): boolean {
    const expected = Buffer.from(this.sign(evidenceId, grantId, expiresAt), 'hex');
    const given = Buffer.from(signature, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  url(evidenceId: string, grantId: string, expiresAt: Date): string {
    const query = new URLSearchParams({
      grant: grantId,
      expires: String(expiresAt.getTime()),
      signature: this.sign(evidenceId, grantId, expiresAt),
    });
    return `${this.config.http.appUrl}${API_BASE_PATH}/verification-evidence/${evidenceId}/content?${query.toString()}`;
  }
}

/**
 * `POST /verification-evidence/{evidenceId}/access-grants`. TRU-010. Only
 * the verification officer holding the case, only for evidence the scan
 * cleared, and every link issued is logged with officer, case, file and time
 * before it is returned.
 */
@Injectable()
export class IssueEvidenceAccessUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly signer: EvidenceLinkSigner,
  ) {}

  async execute(
    subject: UserSubject,
    evidenceId: string,
  ): Promise<{ readonly url: string; readonly expiresAt: Date }> {
    // Officers only, refused before anything is looked up; then decided again
    // against the case the evidence belongs to.
    this.authorization.ensure(subject, Action.VerificationQueueRead, {
      type: 'work_queue',
      queue: 'verification',
    });
    const scope = OrganizationScope.platformWide(subject, OFFICERS);
    return this.dataSource.transaction(async (manager) => {
      const evidence = await VerificationTables.evidence.findOne(manager, scope, {
        id: evidenceId,
      });
      const verificationCase = evidence
        ? await VerificationTables.cases.findOne(manager, scope, { id: evidence.caseId })
        : null;
      if (!evidence || !verificationCase) {
        throw notFound('Evidence');
      }
      this.authorization.ensure(subject, Action.VerificationEvidenceAccess, {
        type: 'verification_case',
        organizationId: verificationCase.organizationId,
      });
      const now = this.clock.now();
      if (!holdsClaim(verificationCase, subject.userId, now)) {
        throw isClaimLive(verificationCase, now)
          ? new AppError(ErrorCode.QUEUE_ITEM_CLAIMED, 'Another officer holds this case.')
          : new AppError(
              ErrorCode.VERIFICATION_STATE_INVALID,
              'Claim the case before opening its evidence.',
            );
      }
      if (evidence.status !== 'clean') {
        throw new AppError(
          ErrorCode.VERIFICATION_STATE_INVALID,
          'Only evidence the virus scan has cleared can be opened.',
        );
      }
      const expiresAt = new Date(now.getTime() + ACCESS_GRANT_SECONDS * 1_000);
      const grant = manager.getRepository(EvidenceAccessGrantEntity).create({
        id: randomUUID(),
        evidenceId,
        caseId: verificationCase.id,
        officerId: subject.userId,
        issuedAt: now,
        expiresAt,
        correlationId: getCorrelationId(),
      });
      await manager.getRepository(EvidenceAccessGrantEntity).insert(grant);
      await this.audit.record(
        {
          action: AuditAction.EvidenceAccessGranted,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: verificationCase.organizationId,
          targetType: 'evidence',
          targetId: evidenceId,
          metadata: {
            caseId: verificationCase.id,
            grantId: grant.id,
            expiresAt: expiresAt.toISOString(),
          },
        },
        manager,
      );
      return { url: this.signer.url(evidenceId, grant.id, expiresAt), expiresAt };
    });
  }
}

/**
 * `GET /verification-evidence/{evidenceId}/content`. The signed link, which
 * is its own credential, as an object store's signed URL would be. Any link
 * that is unsigned, altered, expired, unlogged or for evidence no longer
 * clean is answered exactly as for evidence that does not exist.
 */
@Injectable()
export class ReadEvidenceContentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
    private readonly signer: EvidenceLinkSigner,
  ) {}

  async execute(input: {
    readonly evidenceId: string;
    readonly grantId: string;
    readonly expires: number;
    readonly signature: string;
  }): Promise<{ readonly content: Buffer; readonly contentType: EvidenceContentType }> {
    const expiresAt = new Date(input.expires);
    const gone = notFound('Evidence');
    if (
      Number.isNaN(expiresAt.getTime()) ||
      expiresAt.getTime() <= this.clock.nowMs() ||
      !this.signer.verify(input.evidenceId, input.grantId, expiresAt, input.signature)
    ) {
      throw gone;
    }
    const manager = this.dataSource.manager;
    const grant = await manager
      .getRepository(EvidenceAccessGrantEntity)
      .findOne({ where: { id: input.grantId, evidenceId: input.evidenceId } });
    if (!grant || grant.expiresAt.getTime() !== expiresAt.getTime()) {
      throw gone;
    }
    const evidence = await VerificationTables.evidence.findOne(
      manager,
      OrganizationScope.forSystem('subject-resolution'),
      { id: input.evidenceId, status: In(['clean']) },
    );
    const content = evidence?.storageKey ? await this.store.get(evidence.storageKey) : null;
    if (!evidence || !content) {
      throw gone;
    }
    return { content, contentType: evidence.contentType };
  }
}
