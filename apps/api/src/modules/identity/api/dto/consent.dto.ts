import { ApiProperty } from '@nestjs/swagger';
import {
  ConsentCaptureMechanism,
  ConsentDecision,
  ConsentPurpose,
  LawfulBasis,
  RetiredConsentPurpose,
  type ConsentDecisionRequest,
  type ConsentRecordView,
  type ConsentState,
  type ConsentStateResponse,
  type CursorPage,
  type IsoDateTime,
  type RecordedConsentPurpose,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { IsIn } from 'class-validator';
import { PageInfoDto } from './account.dto';
import { IsNoticeVersion } from './validators';

export class ConsentStateDto implements ConsentState {
  @ApiProperty({
    enum: Object.values(ConsentDecision),
    nullable: true,
    description: 'Null when never asked.',
  })
  decision!: ConsentDecision | null;

  @ApiProperty({ nullable: true, type: String, example: '2026-12-01' })
  noticeVersion!: string | null;

  @ApiProperty({ nullable: true, type: String, example: '2026-12-02T09:41:00.000Z' })
  decidedAt!: IsoDateTime | null;

  @ApiProperty({ enum: Object.values(LawfulBasis) })
  lawfulBasis!: LawfulBasis;

  @ApiProperty({
    example: '2026-12-01',
    description: 'The version in force. A grant on an older one means asking again.',
  })
  currentNoticeVersion!: string;

  @ApiProperty({
    description: 'Marketing can be withdrawn here; the terms and privacy notice cannot.',
  })
  isWithdrawable!: boolean;
}

export class ConsentStateResponseDto implements ConsentStateResponse {
  @ApiProperty({ type: ConsentStateDto })
  termsOfService!: ConsentStateDto;

  @ApiProperty({ type: ConsentStateDto })
  privacyNotice!: ConsentStateDto;

  @ApiProperty({ type: ConsentStateDto })
  marketingEmail!: ConsentStateDto;
}

export class ConsentRecordViewDto implements ConsentRecordView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({
    enum: [...Object.values(ConsentPurpose), ...Object.values(RetiredConsentPurpose)],
    description:
      '`marketing_sms` is retired: SMS was withdrawn (CR-002). It appears only in a decision ' +
      'made before then. Show it as history; never offer it.',
  })
  purpose!: RecordedConsentPurpose;

  @ApiProperty({ enum: Object.values(ConsentDecision) })
  decision!: ConsentDecision;

  @ApiProperty({ enum: Object.values(LawfulBasis) })
  lawfulBasis!: LawfulBasis;

  @ApiProperty({ example: '2026-12-01' })
  noticeVersion!: string;

  @ApiProperty({ enum: Object.values(ConsentCaptureMechanism) })
  captureMechanism!: ConsentCaptureMechanism;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  recordedAt!: IsoDateTime;
}

export class ConsentRecordPageDto implements CursorPage<ConsentRecordView> {
  @ApiProperty({ type: [ConsentRecordViewDto] })
  items!: ConsentRecordViewDto[];

  @ApiProperty({ type: PageInfoDto })
  pageInfo!: PageInfoDto;
}

export class ConsentDecisionRequestDto implements ConsentDecisionRequest {
  @ApiProperty({
    enum: [
      ConsentPurpose.TermsOfService,
      ConsentPurpose.PrivacyNotice,
      ConsentPurpose.MarketingEmail,
    ],
  })
  @IsIn(Object.values(ConsentPurpose))
  purpose!: ConsentPurpose;

  @ApiProperty({
    enum: Object.values(ConsentDecision),
    description: 'Withdrawn is accepted for marketing only.',
  })
  @IsIn(Object.values(ConsentDecision))
  decision!: ConsentDecision;

  @ApiProperty({
    example: '2026-12-01',
    description: 'The version in force, from GET /legal-notices.',
  })
  @IsNoticeVersion()
  noticeVersion!: string;
}
