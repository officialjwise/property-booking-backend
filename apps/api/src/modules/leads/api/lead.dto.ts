import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ContactTextPolicy,
  ConversationContext,
  ConversationSide,
  EnquiryChannel,
  LeadEventType,
  LeadLostReason,
  LeadRoutingMode,
  LeadStatus,
  ListingIntent,
  OfferResponse,
  OfferSide,
  OfferStatus,
  type AssignLeadRequest,
  type ContactDisclosureView,
  type ContactTextCheck,
  type ConversationMessageView,
  type ConversationMessagesQuery,
  type ConversationPreview,
  type ConversationView,
  type ConversationsQuery,
  type CounterOfferRequest,
  type CreateContactDisclosureRequest,
  type CreateEnquiryRequest,
  type CreateOfferAcceptanceNoticeRequest,
  type CreateOfferRequest,
  type CurrencyCode,
  type CursorPage,
  type EnquiryView,
  type IsoDateTime,
  type LeadEnquiryView,
  type LeadEventView,
  type LeadSettingsView,
  type LeadStatisticsView,
  type LeadView,
  type Money,
  type MyEnquiriesQuery,
  type MyEnquiryView,
  type OfferAcceptanceNoticeView,
  type OfferView,
  type OffersQuery,
  type ReadMarkerRequest,
  type RespondToOfferRequest,
  type SendMessageRequest,
  type SentMessageView,
  type UpdateLeadRequest,
  type UpdateLeadSettingsRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { ListFilter } from '@/common/validation/list-filter';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/* ----------------------------------------------------------------- shared */

export class LeadMoneyDto implements Money {
  @ApiProperty({ example: 45_000_000, description: 'Integer minor units.' })
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  amountMinor!: number;

  @ApiProperty({ example: 'GHS', description: 'ISO 4217.' })
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an ISO 4217 code' })
  currency!: CurrencyCode;
}

export class ContactTextCheckDto implements ContactTextCheck {
  @ApiProperty({ enum: Object.values(ContactTextPolicy) })
  policy!: ContactTextPolicy;

  @ApiProperty({ description: 'Contact details were found in the text.' })
  detected!: boolean;

  @ApiProperty({ type: String, nullable: true })
  warning!: string | null;
}

/* -------------------------------------------------------------- enquiries */

export class CreateEnquiryRequestDto implements CreateEnquiryRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  listingId!: Uuid;

  @ApiProperty({ minLength: 1, maxLength: 2000, description: 'Plain text.' })
  @Transform(trim)
  @IsString()
  @Length(1, 2000)
  message!: string;

  @ApiProperty({ enum: Object.values(EnquiryChannel) })
  @IsIn(Object.values(EnquiryChannel))
  channel!: EnquiryChannel;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 64 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 64)
  referralCode?: string | null;
}

export class EnquiryViewDto implements EnquiryView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ format: 'uuid' }) conversationId!: Uuid;
  @ApiProperty({ description: 'The listing revision the enquiry was about (LEAD-003).' })
  listingVersion!: number;
  @ApiProperty({ enum: Object.values(EnquiryChannel) }) channel!: EnquiryChannel;
  @ApiProperty({ type: String, nullable: true }) referralCode!: string | null;
  @ApiProperty({ description: 'As stored: masked where the market masks contact details.' })
  message!: string;
  @ApiProperty({ type: ContactTextCheckDto }) contactCheck!: ContactTextCheckDto;
  @ApiProperty({ description: 'Joined the person’s earlier enquiry on this listing (LEAD-004).' })
  joinedEarlierEnquiry!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
}

export class MyEnquiryViewDto implements MyEnquiryView {
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty() listingTitle!: string;
  @ApiProperty({ format: 'uuid' }) conversationId!: Uuid;
  @ApiProperty() enquiryCount!: number;
  @ApiProperty({ format: 'date-time' }) firstEnquiredAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) lastEnquiredAt!: IsoDateTime;
  @ApiProperty({ description: 'The organization is still working on it.' }) open!: boolean;
}

export class MyEnquiryPageDto implements CursorPage<MyEnquiryView> {
  @ApiProperty({ type: [MyEnquiryViewDto] }) items!: MyEnquiryViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class LeadEnquiryViewDto implements LeadEnquiryView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty() listingVersion!: number;
  @ApiProperty({ enum: Object.values(EnquiryChannel) }) channel!: EnquiryChannel;
  @ApiProperty({ type: String, nullable: true }) referralCode!: string | null;
  @ApiProperty() message!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
}

export class LeadEnquiryPageDto implements CursorPage<LeadEnquiryView> {
  @ApiProperty({ type: [LeadEnquiryViewDto] }) items!: LeadEnquiryViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

/* ------------------------------------------------------------------ leads */

export class LeadSeekerDto {
  @ApiProperty({ format: 'uuid' }) userId!: Uuid;
  @ApiProperty({ type: String, nullable: true }) displayName!: string | null;
}

export class LeadViewDto implements LeadView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty() listingTitle!: string;
  @ApiProperty({ enum: Object.values(ListingIntent) }) intent!: ListingIntent;
  @ApiProperty({ enum: Object.values(LeadStatus) }) status!: LeadStatus;
  @ApiProperty({ enum: Object.values(LeadLostReason), nullable: true })
  lostReason!: LeadLostReason | null;
  @ApiProperty({ type: LeadSeekerDto }) seeker!: LeadSeekerDto;
  @ApiProperty({ format: 'uuid', type: String, nullable: true }) assigneeUserId!: Uuid | null;
  @ApiProperty({ enum: Object.values(EnquiryChannel) }) channel!: EnquiryChannel;
  @ApiProperty({ type: String, nullable: true }) referralCode!: string | null;
  @ApiProperty() enquiryCount!: number;
  @ApiProperty({ format: 'date-time' }) firstEnquiredAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) lastEnquiredAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) firstResponseDueAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time', type: String, nullable: true })
  firstRespondedAt!: IsoDateTime | null;
  @ApiProperty({ format: 'date-time', type: String, nullable: true })
  escalatedAt!: IsoDateTime | null;
  @ApiProperty({ format: 'uuid' }) conversationId!: Uuid;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) updatedAt!: IsoDateTime;
  @ApiProperty({ description: 'Send it back on PATCH.' }) version!: number;
}

export class LeadPageDto implements CursorPage<LeadView> {
  @ApiProperty({ type: [LeadViewDto] }) items!: LeadViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class ListLeadsQueryDto extends CursorPageQueryDto {
  @ApiPropertyOptional({ enum: Object.values(LeadStatus) })
  @IsOptional()
  @IsIn(Object.values(LeadStatus))
  status?: LeadStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  assigneeUserId?: string;
}

export class UpdateLeadRequestDto implements UpdateLeadRequest {
  @ApiProperty({
    enum: Object.values(LeadStatus).filter((status) => status !== LeadStatus.Assigned),
    description: '`assigned` is reached by assigning someone.',
  })
  @IsIn(Object.values(LeadStatus).filter((status) => status !== LeadStatus.Assigned))
  status!: LeadStatus;

  @ApiPropertyOptional({ enum: Object.values(LeadLostReason), nullable: true })
  @IsOptional()
  @IsIn(Object.values(LeadLostReason))
  lostReason?: LeadLostReason | null;

  @ApiProperty({ description: 'The version last read.' })
  @IsInt()
  @Min(1)
  version!: number;
}

export class AssignLeadRequestDto implements AssignLeadRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  userId!: Uuid;
}

export class LeadEventViewDto implements LeadEventView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ enum: Object.values(LeadEventType) }) type!: LeadEventType;
  @ApiProperty({ enum: Object.values(LeadStatus), nullable: true }) fromStatus!: LeadStatus | null;
  @ApiProperty({ enum: Object.values(LeadStatus), nullable: true }) toStatus!: LeadStatus | null;
  @ApiProperty({ enum: Object.values(LeadLostReason), nullable: true })
  lostReason!: LeadLostReason | null;
  @ApiProperty({ format: 'uuid', type: String, nullable: true }) assigneeUserId!: Uuid | null;
  @ApiProperty({ format: 'uuid', type: String, nullable: true }) actorUserId!: Uuid | null;
  @ApiProperty({ format: 'date-time' }) occurredAt!: IsoDateTime;
}

export class LeadEventPageDto implements CursorPage<LeadEventView> {
  @ApiProperty({ type: [LeadEventViewDto] }) items!: LeadEventViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class LeadSettingsViewDto implements LeadSettingsView {
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ enum: Object.values(LeadRoutingMode) }) routingMode!: LeadRoutingMode;
  @ApiProperty() firstResponseMinutes!: number;
  @ApiProperty({ format: 'date-time', type: String, nullable: true })
  updatedAt!: IsoDateTime | null;
}

export class UpdateLeadSettingsRequestDto implements UpdateLeadSettingsRequest {
  @ApiProperty({ enum: Object.values(LeadRoutingMode) })
  @IsIn(Object.values(LeadRoutingMode))
  routingMode!: LeadRoutingMode;

  @ApiProperty({ minimum: 5, maximum: 10_080 })
  @IsInt()
  @Min(5)
  @Max(10_080)
  firstResponseMinutes!: number;
}

export class LeadStatisticsQueryDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  from!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  to!: string;
}

export class LeadCountsDto {
  @ApiProperty() created!: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' } })
  byStatus!: Record<LeadStatus, number>;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' } })
  byChannel!: Record<EnquiryChannel, number>;
}

export class EnquiryCountsDto {
  @ApiProperty() received!: number;
}

export class FirstResponseFiguresDto {
  @ApiProperty() responded!: number;
  @ApiProperty() withinTarget!: number;
  @ApiProperty() escalated!: number;
  @ApiProperty({ type: Number, nullable: true }) medianMinutes!: number | null;
}

export class LeadStatisticsViewDto implements LeadStatisticsView {
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ format: 'date-time' }) from!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) to!: IsoDateTime;
  @ApiProperty({ type: LeadCountsDto }) leads!: LeadCountsDto;
  @ApiProperty({ type: EnquiryCountsDto }) enquiries!: EnquiryCountsDto;
  @ApiProperty({ type: FirstResponseFiguresDto }) firstResponse!: FirstResponseFiguresDto;
}

/* ---------------------------------------------------------- conversations */

export class ConversationPreviewDto implements ConversationPreview {
  @ApiProperty({ enum: Object.values(ConversationSide) }) side!: ConversationSide;
  @ApiProperty() sequence!: number;
  @ApiProperty({ description: 'At most 160 characters.' }) excerpt!: string;
}

export class ConversationViewDto implements ConversationView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ enum: Object.values(ConversationContext) }) context!: ConversationContext;
  @ApiProperty({
    format: 'uuid',
    type: String,
    nullable: true,
    description: 'Null when an enquiry opened the conversation.',
  })
  bookingId!: Uuid | null;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty() listingTitle!: string;
  @ApiProperty({ enum: Object.values(ConversationSide), description: 'The caller’s side.' })
  side!: ConversationSide;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The organization’s name for the person who enquired or booked; that person’s name for a member.',
  })
  counterpartName!: string | null;
  @ApiProperty() messageCount!: number;
  @ApiProperty() unreadCount!: number;
  @ApiProperty({ format: 'date-time', type: String, nullable: true })
  lastMessageAt!: IsoDateTime | null;
  @ApiProperty({ type: ConversationPreviewDto, nullable: true })
  lastMessage!: ConversationPreviewDto | null;
}

export class ConversationMessagesQueryDto
  extends CursorPageQueryDto
  implements ConversationMessagesQuery
{
  @ApiPropertyOptional({
    enum: ['asc', 'desc'],
    default: 'asc',
    description: '`desc` opens a chat at its latest messages and pages back.',
  })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @ApiPropertyOptional({
    minimum: 0,
    description: 'Only messages after this sequence: what a client missed.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  afterSequence?: number;
}

export class ConversationPageDto implements CursorPage<ConversationView> {
  @ApiProperty({ type: [ConversationViewDto] }) items!: ConversationViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class ConversationMessageViewDto implements ConversationMessageView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) conversationId!: Uuid;
  @ApiProperty({ minimum: 1, description: 'Its place in the conversation, with no gaps.' })
  sequence!: number;
  @ApiProperty({ enum: Object.values(ConversationSide) }) side!: ConversationSide;
  @ApiProperty({ format: 'uuid' }) authorUserId!: Uuid;
  @ApiProperty() body!: string;
  @ApiProperty({ format: 'date-time' }) sentAt!: IsoDateTime;
}

export class ConversationMessagePageDto implements CursorPage<ConversationMessageView> {
  @ApiProperty({ type: [ConversationMessageViewDto] }) items!: ConversationMessageViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class SendMessageRequestDto implements SendMessageRequest {
  @ApiProperty({ minLength: 1, maxLength: 2000, description: 'Plain text.' })
  @Transform(trim)
  @IsString()
  @Length(1, 2000)
  body!: string;
}

export class SentMessageViewDto extends ConversationMessageViewDto implements SentMessageView {
  @ApiProperty({ type: ContactTextCheckDto }) contactCheck!: ContactTextCheckDto;
}

export class ReadMarkerRequestDto implements ReadMarkerRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  lastReadMessageId!: Uuid;
}

/* ----------------------------------------------------------------- offers */

export class CreateOfferRequestDto implements CreateOfferRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  listingId!: Uuid;

  @ApiProperty({ type: LeadMoneyDto })
  @ValidateNested()
  @Type(() => LeadMoneyDto)
  amount!: LeadMoneyDto;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 2000)
  conditions?: string | null;

  @ApiProperty({ format: 'date-time', description: 'Within 90 days.' })
  @IsISO8601({ strict: true })
  expiresAt!: IsoDateTime;
}

export class CounterOfferRequestDto implements CounterOfferRequest {
  @ApiProperty({ type: LeadMoneyDto })
  @ValidateNested()
  @Type(() => LeadMoneyDto)
  amount!: LeadMoneyDto;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 2000)
  conditions?: string | null;

  @ApiProperty({ format: 'date-time', description: 'Within 90 days.' })
  @IsISO8601({ strict: true })
  expiresAt!: IsoDateTime;
}

export class RespondToOfferRequestDto implements RespondToOfferRequest {
  @ApiProperty({ enum: Object.values(OfferResponse) })
  @IsIn(Object.values(OfferResponse))
  response!: OfferResponse;
}

export class OfferAcceptanceNoticeViewDto implements OfferAcceptanceNoticeView {
  @ApiProperty() version!: string;
  @ApiProperty() text!: string;
  @ApiProperty({ description: 'Placeholder wording, never shown in production.' })
  isPlaceholder!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
}

export class CreateOfferAcceptanceNoticeRequestDto implements CreateOfferAcceptanceNoticeRequest {
  @ApiProperty({ example: 'counsel-2027-01' })
  @IsString()
  @Matches(/^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$/)
  version!: string;

  @ApiProperty({ minLength: 20, maxLength: 4000 })
  @Transform(trim)
  @IsString()
  @Length(20, 4000)
  text!: string;
}

export class OfferAcceptanceDto {
  @ApiProperty({ format: 'date-time' }) acceptedAt!: IsoDateTime;
  @ApiProperty({ type: OfferAcceptanceNoticeViewDto }) notice!: OfferAcceptanceNoticeViewDto;
}

export class OfferViewDto implements OfferView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ format: 'uuid' }) offerorUserId!: Uuid;
  @ApiProperty({ enum: Object.values(OfferSide) }) madeBy!: OfferSide;
  @ApiProperty({ type: LeadMoneyDto }) amount!: LeadMoneyDto;
  @ApiProperty({ type: String, nullable: true }) conditions!: string | null;
  @ApiProperty({ format: 'date-time' }) expiresAt!: IsoDateTime;
  @ApiProperty({ enum: Object.values(OfferStatus) }) status!: OfferStatus;
  @ApiProperty({ format: 'uuid', type: String, nullable: true }) previousOfferId!: Uuid | null;
  @ApiProperty({ format: 'uuid', type: String, nullable: true }) counteredByOfferId!: Uuid | null;
  @ApiProperty({ format: 'date-time', type: String, nullable: true })
  respondedAt!: IsoDateTime | null;
  @ApiProperty({
    type: OfferAcceptanceDto,
    nullable: true,
    description:
      'Set when accepted: the notice it was accepted under. Acceptance begins a process subject to contract, due diligence and legal completion.',
  })
  acceptance!: OfferAcceptanceDto | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
}

export class OfferPageDto implements CursorPage<OfferView> {
  @ApiProperty({ type: [OfferViewDto] }) items!: OfferViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

/* ----------------------------------------------------- contact disclosure */

export class CreateContactDisclosureRequestDto implements CreateContactDisclosureRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  listingId!: Uuid;
}

export class DisclosedContactDto {
  @ApiProperty() organizationName!: string;
  @ApiProperty({ type: String, nullable: true }) agentDisplayName!: string | null;
  @ApiProperty() email!: string;
}

export class ContactDisclosureViewDto implements ContactDisclosureView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ format: 'date-time' }) disclosedAt!: IsoDateTime;
  @ApiProperty({ type: DisclosedContactDto }) contact!: DisclosedContactDto;
}

/* ------------------------------------------------------------ list filters */

const queryBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

/** `GET /me/offers` and `GET /organizations/{organizationId}/offers`. */
export class OffersQueryDto extends CursorPageQueryDto implements OffersQuery {
  @ListFilter(Object.values(OfferStatus), {
    example: 'submitted,under_consideration',
    description:
      'The status each offer shows: an open offer past its expiry is `lapsed`, whether or not the sweep has ' +
      'recorded it yet.',
  })
  status?: OfferStatus[];

  @ApiPropertyOptional({ format: 'uuid', description: 'Offers on this listing.' })
  @IsOptional()
  @IsUUID()
  listingId?: Uuid;
}

/** `GET /me/enquiries`. */
export class MyEnquiriesQueryDto extends CursorPageQueryDto implements MyEnquiriesQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'The enquiry about this listing.' })
  @IsOptional()
  @IsUUID()
  listingId?: Uuid;
}

/** `GET /me/conversations` and `GET /organizations/{organizationId}/conversations`. */
export class ConversationsQueryDto extends CursorPageQueryDto implements ConversationsQuery {
  @ApiPropertyOptional({
    type: Boolean,
    description:
      '`true`: only conversations with a message from the other side the caller has not read. `false`: only ' +
      'those with none.',
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  unread?: boolean;

  @ApiPropertyOptional({
    enum: Object.values(ConversationContext),
    description: 'What opened it: an enquiry or a booking.',
  })
  @IsOptional()
  @IsIn(Object.values(ConversationContext))
  context?: ConversationContext;

  @ApiPropertyOptional({ format: 'uuid', description: 'Conversations about this listing.' })
  @IsOptional()
  @IsUUID()
  listingId?: Uuid;
}
