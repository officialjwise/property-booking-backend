import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AppealStatus,
  FlagStatus,
  ModeratedContentType,
  ModerationAction,
  ModerationSeverity,
  ReportReason,
  type AppealDecisionRequest,
  type AppealRequest,
  type AppealView,
  type ContentReportReceipt,
  type ContentReportRequest,
  type DirectTakedownRequest,
  type CursorPage,
  type IsoDateTime,
  type ModerationDecisionRequest,
  type ModerationDecisionView,
  type ModerationFlagDetailView,
  type ModerationFlagView,
  type ModerationReportView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { CursorPageInfoDto } from '@/common/pagination/cursor';
import { QueueClaimViewDto } from '@/common/queues/queue-claim.dto';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class ContentReportRequestDto implements ContentReportRequest {
  @ApiProperty({
    enum: Object.values(ModeratedContentType),
    description: 'Only `profile` can be reported until listings, media and reviews exist.',
  })
  @IsIn(Object.values(ModeratedContentType))
  contentType!: ModeratedContentType;

  @ApiProperty({ format: 'uuid', description: 'For a profile, the organization’s id.' })
  @IsUUID('all', { message: 'contentId must be a UUID' })
  contentId!: Uuid;

  @ApiProperty({ enum: Object.values(ReportReason) })
  @IsIn(Object.values(ReportReason))
  reason!: ReportReason;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 1000)
  details?: string;
}

export class ContentReportReceiptDto implements ContentReportReceipt {
  @ApiProperty({ enum: ['received'] })
  status!: 'received';

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  receivedAt!: IsoDateTime;
}

export class ModerationFlagViewDto implements ModerationFlagView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ enum: Object.values(ModeratedContentType) })
  contentType!: ModeratedContentType;

  @ApiProperty({ format: 'uuid' })
  contentId!: Uuid;

  @ApiProperty({ format: 'uuid', description: 'Whose content it is.' })
  organizationId!: Uuid;

  @ApiProperty({
    enum: Object.values(ModerationSeverity),
    description: 'The most severe of its reports’ reasons.',
  })
  severity!: ModerationSeverity;

  @ApiProperty({ enum: Object.values(ReportReason), isArray: true })
  reasons!: ReportReason[];

  @ApiProperty({ enum: Object.values(FlagStatus) })
  status!: FlagStatus;

  @ApiProperty({ example: 3 })
  reportCount!: number;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  firstReportedAt!: IsoDateTime;

  @ApiProperty({ example: '2026-12-02T10:02:00.000Z' })
  lastReportedAt!: IsoDateTime;

  @ApiProperty({ type: QueueClaimViewDto, nullable: true })
  claim!: QueueClaimViewDto | null;
}

export class ModerationFlagPageDto implements CursorPage<ModerationFlagView> {
  @ApiProperty({ type: [ModerationFlagViewDto] })
  items!: ModerationFlagViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class ModerationReportViewDto implements ModerationReportView {
  @ApiProperty({ enum: Object.values(ReportReason) })
  reason!: ReportReason;

  @ApiProperty({ nullable: true, type: String })
  details!: string | null;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  reportedAt!: IsoDateTime;
}

export class ModerationFlagDetailViewDto
  extends ModerationFlagViewDto
  implements ModerationFlagDetailView
{
  @ApiProperty({
    type: [ModerationReportViewDto],
    description: 'The latest fifty, newest first. Never who made them.',
  })
  reports!: ModerationReportViewDto[];
}

export class ModerationDecisionRequestDto implements ModerationDecisionRequest {
  @ApiProperty({ enum: [ModerationAction.Dismiss, ModerationAction.TakeDown] })
  @IsIn([ModerationAction.Dismiss, ModerationAction.TakeDown])
  action!: typeof ModerationAction.Dismiss | typeof ModerationAction.TakeDown;

  @ApiProperty({
    minLength: 3,
    maxLength: 500,
    description: 'Shown to the content’s organization when the content is taken down.',
  })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class DirectTakedownRequestDto implements DirectTakedownRequest {
  @ApiProperty({ enum: Object.values(ModeratedContentType) })
  @IsIn(Object.values(ModeratedContentType))
  contentType!: ModeratedContentType;

  @ApiProperty({
    format: 'uuid',
    description: 'For a listing, its id; for a profile, the organization’s.',
  })
  @IsUUID('all', { message: 'contentId must be a UUID' })
  contentId!: Uuid;

  @ApiProperty({
    enum: Object.values(ReportReason),
    description: 'The category the organization is told (ADM-019, ADM-022).',
  })
  @IsIn(Object.values(ReportReason))
  reasonCode!: ReportReason;

  @ApiProperty({
    minLength: 3,
    maxLength: 500,
    description: 'Shown to the content’s organization, with the category.',
  })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class AppealViewDto implements AppealView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  decisionId!: Uuid;

  @ApiProperty({ enum: Object.values(AppealStatus) })
  status!: AppealStatus;

  @ApiProperty()
  statement!: string;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String })
  decidedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  decisionReason!: string | null;
}

export class ModerationDecisionViewDto implements ModerationDecisionView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ enum: Object.values(ModeratedContentType) })
  contentType!: ModeratedContentType;

  @ApiProperty({ format: 'uuid' })
  contentId!: Uuid;

  @ApiProperty({ enum: Object.values(ModerationAction) })
  action!: ModerationAction;

  @ApiProperty()
  reason!: string;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  decidedAt!: IsoDateTime;

  @ApiProperty({ type: AppealViewDto, nullable: true })
  appeal!: AppealViewDto | null;
}

export class ModerationDecisionPageDto implements CursorPage<ModerationDecisionView> {
  @ApiProperty({ type: [ModerationDecisionViewDto] })
  items!: ModerationDecisionViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class AppealRequestDto implements AppealRequest {
  @ApiProperty({ minLength: 3, maxLength: 1000 })
  @Transform(trim)
  @IsString()
  @Length(3, 1000)
  statement!: string;
}

export class AppealDecisionRequestDto implements AppealDecisionRequest {
  @ApiProperty({ enum: [AppealStatus.Upheld, AppealStatus.Overturned] })
  @IsIn([AppealStatus.Upheld, AppealStatus.Overturned])
  outcome!: typeof AppealStatus.Upheld | typeof AppealStatus.Overturned;

  @ApiProperty({
    minLength: 3,
    maxLength: 500,
    description: 'Shown to the organization.',
  })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason!: string;
}
