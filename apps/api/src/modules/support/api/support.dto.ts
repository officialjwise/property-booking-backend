import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  SupportCaseCategory,
  SupportCaseEntryKind,
  SupportCaseEvent,
  SupportCaseState,
  SupportCaseSubjectType,
  type CursorPage,
  type IsoDateTime,
  type MySupportCasesQuery,
  type OpenSupportCaseRequest,
  type SupportCaseEntryView,
  type SupportCaseMessageRequest,
  type SupportCaseSubject,
  type SupportCasesQuery,
  type SupportCaseView,
  type UpdateSupportCaseRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** A query string says `true`, never true. */
const queryBoolean =
  (field: string) =>
  ({ obj }: { obj: Record<string, unknown> }): unknown =>
    obj[field] === 'true' ? true : obj[field] === 'false' ? false : obj[field];

export class SupportCaseSubjectDto implements SupportCaseSubject {
  @ApiProperty({ enum: Object.values(SupportCaseSubjectType) })
  @IsIn(Object.values(SupportCaseSubjectType))
  type!: SupportCaseSubjectType;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: Uuid;
}

export class OpenSupportCaseRequestDto implements OpenSupportCaseRequest {
  @ApiProperty({
    enum: Object.values(SupportCaseCategory),
    description: '`appeal` asks for a warning to be looked at again, and names it as the subject.',
  })
  @IsIn(Object.values(SupportCaseCategory))
  category!: SupportCaseCategory;

  @ApiPropertyOptional({
    type: SupportCaseSubjectDto,
    description:
      'Defaults to your own account. Only something of yours: an organization you belong to, a reservation ' +
      'you made or your organization received, a warning you were given.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => SupportCaseSubjectDto)
  subject?: SupportCaseSubjectDto;

  @ApiProperty({ minLength: 3, maxLength: 200, example: 'I cannot see my reservation' })
  @Transform(trim)
  @IsString()
  @Length(3, 200)
  title!: string;

  @ApiProperty({ minLength: 1, maxLength: 5000, description: 'The first message. Plain text.' })
  @Transform(trim)
  @IsString()
  @Length(1, 5000)
  message!: string;
}

export class SupportCaseViewDto implements SupportCaseView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) requesterId!: Uuid;
  @ApiProperty({ enum: Object.values(SupportCaseCategory) }) category!: SupportCaseCategory;
  @ApiProperty({ type: SupportCaseSubjectDto }) subject!: SupportCaseSubjectDto;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: Object.values(SupportCaseState) }) state!: SupportCaseState;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'Who on staff has it. Always null for the requester.',
  })
  assigneeId!: Uuid | null;

  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;

  @ApiProperty({
    format: 'date-time',
    description: 'The last message, or the last change of state or assignee.',
  })
  lastActivityAt!: IsoDateTime;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  resolvedAt!: IsoDateTime | null;
}

export class SupportCasePageDto implements CursorPage<SupportCaseView> {
  @ApiProperty({ type: [SupportCaseViewDto] }) items!: SupportCaseViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class MySupportCasesQueryDto extends CursorPageQueryDto implements MySupportCasesQuery {
  @ApiPropertyOptional({ enum: Object.values(SupportCaseState) })
  @IsOptional()
  @IsIn(Object.values(SupportCaseState))
  state?: SupportCaseState;
}

export class SupportCasesQueryDto extends CursorPageQueryDto implements SupportCasesQuery {
  @ApiPropertyOptional({ enum: Object.values(SupportCaseState) })
  @IsOptional()
  @IsIn(Object.values(SupportCaseState))
  state?: SupportCaseState;

  @ApiPropertyOptional({ enum: Object.values(SupportCaseCategory) })
  @IsOptional()
  @IsIn(Object.values(SupportCaseCategory))
  category?: SupportCaseCategory;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assigneeId?: Uuid;

  @ApiPropertyOptional({ type: Boolean, description: '`true`: only cases nobody has.' })
  @IsOptional()
  @Transform(queryBoolean('unassigned'))
  @IsBoolean()
  unassigned?: boolean;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  requesterId?: Uuid;

  @ApiPropertyOptional({ enum: Object.values(SupportCaseSubjectType) })
  @IsOptional()
  @IsIn(Object.values(SupportCaseSubjectType))
  subjectType?: SupportCaseSubjectType;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  subjectId?: Uuid;
}

export class UpdateSupportCaseRequestDto implements UpdateSupportCaseRequest {
  @ApiPropertyOptional({ enum: Object.values(SupportCaseState) })
  @IsOptional()
  @IsIn(Object.values(SupportCaseState))
  state?: SupportCaseState;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    type: String,
    description:
      'An active administrator or support agent, not the requester. `null` takes it back.',
  })
  @ValidateIf((request: UpdateSupportCaseRequestDto) => request.assigneeId !== null)
  @IsOptional()
  @IsUUID()
  assigneeId?: Uuid | null;
}

export class SupportCaseMessageRequestDto implements SupportCaseMessageRequest {
  @ApiProperty({ minLength: 1, maxLength: 5000, description: 'Plain text.' })
  @Transform(trim)
  @IsString()
  @Length(1, 5000)
  body!: string;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'Staff only: `true` writes a note the requester never sees.',
  })
  @IsOptional()
  @IsBoolean()
  internal?: boolean;
}

export class SupportCaseEntryViewDto implements SupportCaseEntryView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ enum: Object.values(SupportCaseEntryKind) }) kind!: SupportCaseEntryKind;
  @ApiProperty({ description: 'True for anything staff wrote or did.' }) fromStaff!: boolean;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'Who wrote it. Null for a member of staff, to the requester.',
  })
  authorId!: Uuid | null;

  @ApiProperty({ nullable: true, type: String }) body!: string | null;

  @ApiProperty({ enum: Object.values(SupportCaseEvent), nullable: true, type: String })
  event!: SupportCaseEvent | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    description:
      '`state` on a state change, or on a requester’s message that opened the case again; `assigneeId` on an ' +
      'assignment, to staff.',
  })
  details!: Readonly<Record<string, string>>;

  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
}

export class SupportCaseEntryPageDto implements CursorPage<SupportCaseEntryView> {
  @ApiProperty({ type: [SupportCaseEntryViewDto] }) items!: SupportCaseEntryViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}
