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
  type MfaSummary,
  type PageInfo,
  type PasswordChangeRequest,
  type SessionView,
  type StepUpRequest,
  type StepUpResponse,
  type UpdateProfileRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../domain/password-policy';
import { IsOptional } from 'class-validator';
import {
  IsDisplayName,
  IsE164Phone,
  IsIanaTimeZone,
  IsLocaleTag,
  IsPasswordInput,
  IsRecoveryCodeInput,
  IsTotpCode,
  UnlessAbsent,
  UnlessAbsentOrNull,
} from './validators';

/* ----------------------------------------------------------------- account */

export class MfaSummaryDto implements MfaSummary {
  @ApiProperty({ description: 'Whether two-step verification is on.' })
  isEnabled!: boolean;

  @ApiProperty({
    example: 10,
    description: 'Unused recovery codes. Regenerate before they run out.',
  })
  recoveryCodesRemaining!: number;
}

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

  @ApiProperty({ type: MfaSummaryDto })
  mfa!: MfaSummaryDto;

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

/** Exactly one field: the one the account takes. */
export class StepUpRequestDto implements StepUpRequest {
  @ApiPropertyOptional({ description: 'For an account without two-step verification.' })
  @IsOptional()
  @IsPasswordInput()
  password?: string;

  @ApiPropertyOptional({
    example: '492039',
    description: 'For an account with two-step verification: the code from the authenticator app.',
  })
  @IsOptional()
  @IsTotpCode()
  code?: string;

  @ApiPropertyOptional({
    example: 'K7QM-2W9D-XH4C-9RTA-M3PZ-6VEN',
    description:
      'For an account with two-step verification, without the authenticator. Works once.',
  })
  @IsOptional()
  @IsRecoveryCodeInput()
  recoveryCode?: string;
}

export class StepUpResponseDto implements StepUpResponse {
  @ApiProperty({ example: '2026-12-02T09:46:00.000Z' })
  stepUpValidUntil!: IsoDateTime;
}
