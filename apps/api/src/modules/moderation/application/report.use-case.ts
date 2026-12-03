import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  FlagStatus,
  type ModeratedContentType,
  type ReportReason,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { queueKey, severityOf } from '../domain/moderation';
import { ModerationTables } from '../infrastructure/moderation-tables';
import { ModeratedContentRegistry, lockContent } from './moderation-support';
import { ModerationQueries } from './moderation-queries';

export interface ReportInput {
  readonly contentType: ModeratedContentType;
  readonly contentId: string;
  readonly reason: ReportReason;
  readonly details?: string;
}

/**
 * `POST /content-reports`. TRU-026, TRU-027. Anyone signed in reports what
 * is published; anything else, including content already taken down, is
 * not found. Reports of one item collect on its one open flag, which takes
 * the severity of its worst reason and moves up the queue with it. One
 * report per person per flag: repeating a report is received and changes
 * nothing. The reporter learns nothing else, and the organization never
 * learns who reported it.
 */
@Injectable()
export class ReportContentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly contents: ModeratedContentRegistry,
    private readonly moderation: ModerationQueries,
  ) {}

  async execute(subject: UserSubject, input: ReportInput): Promise<{ readonly receivedAt: Date }> {
    return this.dataSource.transaction(async (manager) => {
      await lockContent(manager, input.contentType, input.contentId);
      const content = await this.contents.resolve(manager, input.contentType, input.contentId);
      if (
        !content ||
        (await this.moderation.isTakenDown(manager, input.contentType, input.contentId))
      ) {
        throw notFound('Content');
      }
      this.authorization.ensure(subject, Action.ContentReport, {
        type: 'moderated_content',
        organizationId: content.organizationId,
      });
      const scope = OrganizationScope.forSystem('content-report', [content.organizationId]);
      const now = this.clock.now();
      const open = await ModerationTables.flags.findOne(manager, scope, {
        contentType: input.contentType,
        contentId: input.contentId,
        status: FlagStatus.Open,
      });
      if (
        open &&
        (await ModerationTables.reports.count(manager, scope, {
          flagId: open.id,
          reporterId: subject.userId,
        })) > 0
      ) {
        return { receivedAt: now };
      }

      let flagId: string;
      if (open) {
        const reasons = open.reasons.includes(input.reason)
          ? open.reasons
          : [...open.reasons, input.reason];
        const severity = severityOf(reasons);
        await ModerationTables.flags.update(
          manager,
          scope,
          { id: open.id },
          {
            reasons,
            severity,
            reportCount: open.reportCount + 1,
            lastReportedAt: now,
            queueKey: queueKey(open.firstReportedAt, severity),
          },
        );
        flagId = open.id;
      } else {
        const severity = severityOf([input.reason]);
        const flag = await ModerationTables.flags.insert(manager, scope, {
          id: randomUUID(),
          organizationId: content.organizationId,
          contentType: input.contentType,
          contentId: input.contentId,
          severity,
          reasons: [input.reason],
          status: FlagStatus.Open,
          reportCount: 1,
          firstReportedAt: now,
          lastReportedAt: now,
          queueKey: queueKey(now, severity),
          claimedBy: null,
          claimedUntil: null,
          decidedAt: null,
        });
        flagId = flag.id;
      }
      const report = await ModerationTables.reports.insert(manager, scope, {
        id: randomUUID(),
        flagId,
        organizationId: content.organizationId,
        reporterId: subject.userId,
        reason: input.reason,
        details: input.details ?? null,
        reportedAt: now,
      });
      await this.audit.record(
        {
          action: AuditAction.ContentReported,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: content.organizationId,
          targetType: 'content_report',
          targetId: report.id,
          metadata: {
            flagId,
            contentType: input.contentType,
            contentId: input.contentId,
            reason: input.reason,
          },
        },
        manager,
      );
      return { receivedAt: now };
    });
  }
}
