import type { Provider } from '@nestjs/common';
import { AttemptThrottle } from './attempt-throttle';
import { ChangePasswordUseCase } from './change-password.use-case';
import { ConfirmPasswordResetUseCase } from './confirm-password-reset.use-case';
import { CredentialReplacer } from './credential-replacer';
import { CredentialVerifier } from './credential-verifier';
import { PasswordPolicyService } from './password-policy.service';
import { Reauthenticator } from './reauthenticator';
import { RequestPasswordResetUseCase } from './request-password-reset.use-case';

/**
 * Checking credentials uniformly and throttled, accepting new passwords, and
 * replacing one: by reset from an emailed link, or by change from a session.
 */
export const CREDENTIAL_PROVIDERS: Provider[] = [
  AttemptThrottle,
  CredentialVerifier,
  PasswordPolicyService,
  Reauthenticator,
  CredentialReplacer,
  RequestPasswordResetUseCase,
  ConfirmPasswordResetUseCase,
  ChangePasswordUseCase,
];
