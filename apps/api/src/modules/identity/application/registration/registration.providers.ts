import type { Provider } from '@nestjs/common';
import { RegisterAccountUseCase } from './register-account.use-case';
import { VerifyEmailUseCase } from './verify-email.use-case';

/** Reserving an address, and completing it from the emailed link. */
export const REGISTRATION_PROVIDERS: Provider[] = [RegisterAccountUseCase, VerifyEmailUseCase];
