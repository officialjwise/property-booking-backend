import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsLocale,
  IsString,
  IsTimeZone,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

/**
 * Field rules, each written once. A DTO composes these rather than restating
 * `IsString` and `MaxLength` per field, so the same kind of field is
 * validated the same way on every endpoint.
 */

const E164 = /^\+[1-9]\d{6,14}$/;

/** RFC 5321 caps an address at 254 characters. */
export const EMAIL_MAX_LENGTH = 254;

/**
 * Generous enough for any real passphrase, small enough that a request cannot
 * make the hasher chew on megabytes. The password policy enforces the real
 * limits on a new password.
 */
const SECRET_MAX_LENGTH = 1_024;

/** One-time and refresh tokens are under 100 characters; anything near this is not one. */
const TOKEN_MAX_LENGTH = 512;

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** A new address: must look like one. */
export const IsEmailAddress = () =>
  applyDecorators(
    IsString(),
    MaxLength(EMAIL_MAX_LENGTH),
    IsEmail({}, { message: 'email must be an email address' }),
  );

/**
 * An address offered as a sign-in identifier. Not format-checked: a malformed
 * identifier is answered like any other failed sign-in, not with a
 * validation error that tells it apart.
 */
export const IsSignInIdentifier = () => applyDecorators(IsString(), MaxLength(EMAIL_MAX_LENGTH));

/** A password, current or new. */
export const IsPasswordInput = () => applyDecorators(IsString(), MaxLength(SECRET_MAX_LENGTH));

/** An opaque token from an email, a response or the session list. */
export const IsTokenInput = () => applyDecorators(IsString(), MaxLength(TOKEN_MAX_LENGTH));

/** The six digits an authenticator app shows. */
export const IsTotpCode = () =>
  applyDecorators(
    IsString(),
    Matches(/^\d{6}$/, { message: 'code must be the six digits from the authenticator app' }),
  );

/**
 * A recovery code as typed: case, spaces and hyphens are forgiven by the
 * check itself, so only the length is policed here.
 */
export const IsRecoveryCodeInput = () => applyDecorators(IsString(), MaxLength(64));

/** Why staff took an action, for the audit trail. */
export const IsStaffReason = () => applyDecorators(Transform(trim), IsString(), Length(3, 500));

export const IsDisplayName = () => applyDecorators(Transform(trim), IsString(), Length(1, 100));

export const IsE164Phone = () =>
  applyDecorators(
    IsString(),
    Matches(E164, { message: 'phone must be in E.164 form, for example +233201234567' }),
  );

/** BCP 47, for example `en-GH`. */
export const IsLocaleTag = () => applyDecorators(IsString(), MaxLength(35), IsLocale());

/** IANA, for example `Africa/Accra`. */
export const IsIanaTimeZone = () => applyDecorators(IsString(), MaxLength(64), IsTimeZone());

export const IsNoticeVersion = () => applyDecorators(IsString(), Length(1, 64));

/**
 * For `PATCH`: an absent field is left alone, but a present one is validated,
 * including `null`. Unlike `IsOptional`, which would wave `null` through to a
 * column that cannot hold it.
 */
export const UnlessAbsent = () => ValidateIf((_object, value) => value !== undefined);

/** For a field where `null` means "remove it": absent and null both skip validation. */
export const UnlessAbsentOrNull = () =>
  ValidateIf((_object, value) => value !== undefined && value !== null);
