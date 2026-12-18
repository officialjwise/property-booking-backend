import { ConsentRecordEntity } from './consent-record.entity';
import { LoginAttemptEntity } from './login-attempt.entity';
import { MfaFactorEntity } from './mfa-factor.entity';
import { MfaRecoveryCodeEntity } from './mfa-recovery-code.entity';
import { MfaResetRequestEntity } from './mfa-reset-request.entity';
import { SessionEntity } from './session.entity';
import { AccountWarningEntity } from './account-warning.entity';
import { UserCredentialEntity } from './user-credential.entity';
import { UserPlatformRoleEntity } from './user-platform-role.entity';
import { UserEntity } from './user.entity';
import { UserPhotoEntity } from './user-photo.entity';
import { VerificationTokenEntity } from './verification-token.entity';

/** Registered with the data source by name, never by glob. */
export const IDENTITY_ENTITIES = [
  UserEntity,
  UserCredentialEntity,
  UserPlatformRoleEntity,
  SessionEntity,
  VerificationTokenEntity,
  LoginAttemptEntity,
  ConsentRecordEntity,
  MfaFactorEntity,
  MfaRecoveryCodeEntity,
  MfaResetRequestEntity,
  AccountWarningEntity,
  UserPhotoEntity,
] as const;
