import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AssuranceLevel,
  AuthenticationMethod,
  type AcceptedResponse,
  type AuthTokensResponse,
  type EmailVerificationRequest,
  type IsoDateTime,
  type LoginRequest,
  type MfaChallengeResponse,
  type MfaVerificationRequest,
  type PasswordResetConfirmationRequest,
  type PasswordResetRequest,
  type RegistrationRequest,
  type TokenRefreshRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { IsBoolean, IsOptional } from 'class-validator';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../domain/password-policy';
import {
  EMAIL_MAX_LENGTH,
  IsDisplayName,
  IsE164Phone,
  IsEmailAddress,
  IsIanaTimeZone,
  IsLocaleTag,
  IsNoticeVersion,
  IsPasswordInput,
  IsRecoveryCodeInput,
  IsSignInIdentifier,
  IsTokenInput,
  IsTotpCode,
} from './validators';

/* ------------------------------------------------------------ registration */

export class RegistrationRequestDto implements RegistrationRequest {
  @ApiProperty({ example: 'ama.mensah@example.test', maxLength: EMAIL_MAX_LENGTH })
  @IsEmailAddress()
  email!: string;

  @ApiPropertyOptional({ example: 'en-GH', description: 'BCP 47. Defaults to en-GH.' })
  @IsOptional()
  @IsLocaleTag()
  locale?: string;

  @ApiPropertyOptional({ example: 'Africa/Accra', description: 'IANA. Defaults to Africa/Accra.' })
  @IsOptional()
  @IsIanaTimeZone()
  timeZone?: string;
}

export class AcceptedResponseDto implements AcceptedResponse {
  @ApiProperty({ enum: ['accepted'], example: 'accepted' })
  status!: 'accepted';
}

export class EmailVerificationRequestDto implements EmailVerificationRequest {
  @ApiProperty({ description: 'The token from the emailed link.' })
  @IsTokenInput()
  token!: string;

  @ApiProperty({
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    description: 'Not a known breached password, and not containing the email address.',
  })
  @IsPasswordInput()
  password!: string;

  @ApiProperty({ example: 'Ama Mensah', minLength: 1, maxLength: 100 })
  @IsDisplayName()
  displayName!: string;

  @ApiPropertyOptional({ example: '+233201234567', description: 'E.164.' })
  @IsOptional()
  @IsE164Phone()
  phone?: string;

  @ApiProperty({ example: '2026-12-01', description: 'From GET /legal-notices.' })
  @IsNoticeVersion()
  acceptedTermsVersion!: string;

  @ApiProperty({ example: '2026-12-01', description: 'From GET /legal-notices.' })
  @IsNoticeVersion()
  acceptedPrivacyVersion!: string;

  @ApiPropertyOptional({
    description: 'Opt-in to marketing email. Absent or false records nothing.',
  })
  @IsOptional()
  @IsBoolean()
  marketingEmailConsent?: boolean;

  @ApiPropertyOptional({ description: 'Opt-in to marketing SMS. Absent or false records nothing.' })
  @IsOptional()
  @IsBoolean()
  marketingSmsConsent?: boolean;
}

/* ---------------------------------------------------------------- sessions */

export class LoginRequestDto implements LoginRequest {
  @ApiProperty({ example: 'ama.mensah@example.test', maxLength: EMAIL_MAX_LENGTH })
  @IsSignInIdentifier()
  email!: string;

  @ApiProperty()
  @IsPasswordInput()
  password!: string;
}

export class TokenRefreshRequestDto implements TokenRefreshRequest {
  @ApiProperty({ description: 'The refresh token from the last token response. Single use.' })
  @IsTokenInput()
  refreshToken!: string;
}

export class AuthTokensResponseDto implements AuthTokensResponse {
  @ApiProperty({ enum: ['authenticated'] })
  outcome!: 'authenticated';

  @ApiProperty({ enum: ['Bearer'] })
  tokenType!: 'Bearer';

  @ApiProperty({ description: 'Send as `Authorization: Bearer <accessToken>`.' })
  accessToken!: string;

  @ApiProperty({ example: 900 })
  accessTokenExpiresInSeconds!: number;

  @ApiProperty({
    description:
      'Single use. Exchange at POST /auth/tokens and discard. Presenting a used one again revokes the session.',
  })
  refreshToken!: string;

  @ApiProperty({ example: '2027-01-01T09:41:00.000Z' })
  refreshTokenExpiresAt!: IsoDateTime;

  @ApiProperty({ format: 'uuid' })
  sessionId!: Uuid;

  @ApiProperty({ enum: Object.values(AssuranceLevel) })
  assuranceLevel!: AssuranceLevel;
}

export class MfaChallengeResponseDto implements MfaChallengeResponse {
  @ApiProperty({ enum: ['mfa_required'] })
  outcome!: 'mfa_required';

  @ApiProperty({
    description:
      'Send back to POST /auth/mfa-verifications with a code. Single use; dies after five wrong answers.',
  })
  challengeToken!: string;

  @ApiProperty({ example: '2026-12-02T09:46:00.000Z' })
  challengeExpiresAt!: IsoDateTime;

  @ApiProperty({ enum: Object.values(AuthenticationMethod), isArray: true })
  methods!: AuthenticationMethod[];
}

/** Exactly one of `code` and `recoveryCode`. */
export class MfaVerificationRequestDto implements MfaVerificationRequest {
  @ApiProperty({ description: 'From the 202 answer of POST /auth/sessions.' })
  @IsTokenInput()
  challengeToken!: string;

  @ApiPropertyOptional({
    example: '492039',
    description: 'The six digits from the authenticator app.',
  })
  @IsOptional()
  @IsTotpCode()
  code?: string;

  @ApiPropertyOptional({
    example: 'K7QM-2W9D-XH4C-9RTA-M3PZ-6VEN',
    description: 'One unused recovery code, in place of `code`. Works once.',
  })
  @IsOptional()
  @IsRecoveryCodeInput()
  recoveryCode?: string;
}

/* ---------------------------------------------------------------- recovery */

export class PasswordResetRequestDto implements PasswordResetRequest {
  @ApiProperty({ example: 'ama.mensah@example.test', maxLength: EMAIL_MAX_LENGTH })
  @IsSignInIdentifier()
  email!: string;
}

export class PasswordResetConfirmationRequestDto implements PasswordResetConfirmationRequest {
  @ApiProperty({ description: 'The token from the emailed link.' })
  @IsTokenInput()
  token!: string;

  @ApiProperty({
    minLength: PASSWORD_MIN_LENGTH,
    maxLength: PASSWORD_MAX_LENGTH,
    description: 'Not a known breached password, and not containing the email address.',
  })
  @IsPasswordInput()
  newPassword!: string;
}
