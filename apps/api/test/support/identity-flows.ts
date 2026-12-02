import type { AuthTokensResponse } from '@officialjwise/property-booking-contracts';
import { RegisterAccountUseCase } from '../../src/modules/identity/application/registration/register-account.use-case';
import { SignInUseCase } from '../../src/modules/identity/application/sessions/sign-in.use-case';
import { VerifyEmailUseCase } from '../../src/modules/identity/application/registration/verify-email.use-case';
import { UserEntity } from '../../src/modules/identity/infrastructure/entities/user.entity';
import { ORIGIN, latestLinkToken, type ApplicationHarness } from './identity-harness';

/** Long, uncommon and free of the address: passes the password policy. */
export const PASSWORD = 'tangerine osprey velvet harbour';

/** Registers and verifies through the real use-cases. Returns the user id. */
export async function createActiveUser(
  harness: ApplicationHarness,
  email: string,
  password = PASSWORD,
  extras: { marketingEmailConsent?: boolean; marketingSmsConsent?: boolean } = {},
): Promise<string> {
  await harness.moduleRef.get(RegisterAccountUseCase).execute({ email, origin: ORIGIN });
  await harness.deliverOutbox();
  await harness.moduleRef.get(VerifyEmailUseCase).execute({
    token: latestLinkToken(harness.mail, email, 'email_verification'),
    password,
    displayName: 'Test Person',
    acceptedTermsVersion: harness.config.legal.termsOfServiceVersion,
    acceptedPrivacyVersion: harness.config.legal.privacyNoticeVersion,
    ...extras,
    origin: ORIGIN,
  });
  const user = await harness.dataSource
    .getRepository(UserEntity)
    .findOneByOrFail({ emailNormalized: email.toLowerCase() });
  return user.id;
}

/** Registers without completing verification. Returns the user id. */
export async function createPendingUser(
  harness: ApplicationHarness,
  email: string,
): Promise<string> {
  await harness.moduleRef.get(RegisterAccountUseCase).execute({ email, origin: ORIGIN });
  const user = await harness.dataSource
    .getRepository(UserEntity)
    .findOneByOrFail({ emailNormalized: email.toLowerCase() });
  return user.id;
}

export function signIn(
  harness: ApplicationHarness,
  email: string,
  password = PASSWORD,
): Promise<AuthTokensResponse> {
  return harness.moduleRef.get(SignInUseCase).execute({ email, password, origin: ORIGIN });
}
