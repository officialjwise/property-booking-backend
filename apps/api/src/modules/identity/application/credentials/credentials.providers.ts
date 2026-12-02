import type { Provider } from '@nestjs/common';
import { AttemptThrottle } from './attempt-throttle';
import { CredentialVerifier } from './credential-verifier';
import { PasswordPolicyService } from './password-policy.service';

/** Checking credentials uniformly and throttled, and accepting new passwords. */
export const CREDENTIAL_PROVIDERS: Provider[] = [
  AttemptThrottle,
  CredentialVerifier,
  PasswordPolicyService,
];
