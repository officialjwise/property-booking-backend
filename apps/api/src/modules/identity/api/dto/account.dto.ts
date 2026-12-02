import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AssuranceLevel,
  AuthenticationMethod,
  PlatformRole,
  UserStatus,
  type CursorPage,
  type CurrentUserResponse,
  type IsoDateTime,
  type LegalNoticeVersion,
  type LegalNoticesResponse,
  type PageInfo,
  type PasswordChangeRequest,
  type SessionView,
  type StepUpRequest,
  type StepUpResponse,
  type UpdateProfileRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../domain/password-policy';
import {
  IsDisplayName,
  IsE164Phone,
  IsIanaTimeZone,
  IsLocaleTag,
  IsPasswordInput,
  UnlessAbsent,
  UnlessAbsentOrNull,
} from './validators';

/* ----------------------------------------------------------------- account */

export class CurrentUserResponseDto implements CurrentUserResponse {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ enum: Object.values(UserStatus) })
  status!: UserStatus;

  @ApiProperty({ example: 'ama.mensah@example.test' })
  email!: string;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  emailVerifiedAt!: IsoDateTime;

  @ApiProperty({ example: 'Ama Mensah' })
  displayName!: string;

  @ApiProperty({ nullable: true, type: String, example: '+233201234567' })
  phone!: string | null;

  @ApiProperty({ example: 'en-GH' })
  locale!: string;

  @ApiProperty({ example: 'Africa/Accra' })
  timeZone!: string;

  @ApiProperty({ example: '2026-12-01' })
  acceptedTermsVersion!: string;

  @ApiProperty({ example: '2026-12-01' })
  acceptedPrivacyVersion!: string;

  @ApiProperty({
    enum: Object.values(PlatformRole),
    isArray: true,
    description: 'Held on the account. Staff roles only take effect in a multi-factor session.',
  })
  platformRoles!: PlatformRole[];

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;
}

/** Absent means unchanged. `phone: null` removes the number. */
export class UpdateProfileRequestDto implements UpdateProfileRequest {
  @ApiPropertyOptional({ example: 'Ama Mensah', minLength: 1, maxLength: 100 })
  @UnlessAbsent()
  @IsDisplayName()
  displayName?: string;

  @ApiPropertyOptional({ nullable: true, type: String, example: '+233201234567' })
  @UnlessAbsentOrNull()
  @IsE164Phone()
  phone?: string | null;

  @ApiPropertyOptional({ example: 'en-GH' })
  @UnlessAbsent()
  @IsLocaleTag()
  locale?: string;

  @ApiPropertyOptional({ example: 'Africa/Accra' })
  @UnlessAbsent()
  @IsIanaTimeZone()
  timeZone?: string;
}

/* ---------------------------------------------------------------- sessions */

export class SessionViewDto implements SessionView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ description: 'The session this request was made with.' })
  isCurrent!: boolean;

  @ApiProperty({ enum: Object.values(AssuranceLevel) })
  assuranceLevel!: AssuranceLevel;

  @ApiProperty({ enum: Object.values(AuthenticationMethod), isArray: true })
  authenticationMethods!: AuthenticationMethod[];

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String, example: '2026-12-02T09:56:00.000Z' })
  lastRefreshedAt!: IsoDateTime | null;

  @ApiProperty({ example: '2027-01-01T09:41:00.000Z' })
  expiresAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String })
  userAgent!: string | null;

  @ApiProperty({ nullable: true, type: String, example: '203.0.113.7' })
  sourceAddress!: string | null;
}

export class PageInfoDto implements PageInfo {
  @ApiProperty({ nullable: true, type: String })
  nextCursor!: string | null;

  @ApiProperty()
  hasNextPage!: boolean;

  @ApiProperty({ example: 20 })
  limit!: number;
}

export class SessionPageDto implements CursorPage<SessionView> {
  @ApiProperty({ type: [SessionViewDto] })
  items!: SessionViewDto[];

  @ApiProperty({ type: PageInfoDto })
  pageInfo!: PageInfoDto;
}

/* ----------------------------------------------------------- legal notices */

export class LegalNoticeVersionDto implements LegalNoticeVersion {
  @ApiProperty({ example: '2026-12-01' })
  version!: string;
}

export class LegalNoticesResponseDto implements LegalNoticesResponse {
  @ApiProperty({ type: LegalNoticeVersionDto })
  termsOfService!: LegalNoticeVersionDto;

  @ApiProperty({ type: LegalNoticeVersionDto })
  privacyNotice!: LegalNoticeVersionDto;

  @ApiProperty({ type: LegalNoticeVersionDto })
  marketing!: LegalNoticeVersionDto;
}

/* -------------------------------------------------- credentials and step-up */

export class PasswordChangeRequestDto implements PasswordChangeRequest {
  @ApiProperty()
  @IsPasswordInput()
  currentPassword!: string;

  @ApiProperty({
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    description: 'Not a known breached password, and not containing the email address.',
  })
  @IsPasswordInput()
  newPassword!: string;
}

export class StepUpRequestDto implements StepUpRequest {
  @ApiProperty({ description: 'The account password.' })
  @IsPasswordInput()
  password!: string;
}

export class StepUpResponseDto implements StepUpResponse {
  @ApiProperty({ example: '2026-12-02T09:46:00.000Z' })
  stepUpValidUntil!: IsoDateTime;
}
