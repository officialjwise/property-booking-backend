import type { Provider } from '@nestjs/common';
import { ActivateMfaFactorUseCase } from './activate-mfa-factor.use-case';
import { FactorSecrets } from './factor-secrets';
import { ListMfaFactorsUseCase } from './list-mfa-factors.use-case';
import { MfaChangeEffects } from './mfa-change-effects';
import { RecoveryCodesService } from './recovery-codes.service';
import { RegenerateRecoveryCodesUseCase } from './regenerate-recovery-codes.use-case';
import { RemoveMfaFactorUseCase } from './remove-mfa-factor.use-case';
import { SecondFactorVerifier } from './second-factor-verifier';
import { StartTotpEnrolmentUseCase } from './start-totp-enrolment.use-case';

/** Second factors: enrolling, confirming, removing and checking them, and recovery codes. */
export const MFA_PROVIDERS: Provider[] = [
  FactorSecrets,
  RecoveryCodesService,
  SecondFactorVerifier,
  MfaChangeEffects,
  ListMfaFactorsUseCase,
  StartTotpEnrolmentUseCase,
  ActivateMfaFactorUseCase,
  RemoveMfaFactorUseCase,
  RegenerateRecoveryCodesUseCase,
];
