import type { Provider } from '@nestjs/common';
import { AccountDirectory } from './account-directory';
import { GetCurrentUserUseCase } from './get-current-user.use-case';
import { GetLegalNoticesUseCase } from './get-legal-notices.use-case';
import { UpdateProfileUseCase } from './update-profile.use-case';

/** The signed-in person's profile, and the notice versions they accept. */
export const ACCOUNT_PROVIDERS: Provider[] = [
  AccountDirectory,
  GetCurrentUserUseCase,
  GetLegalNoticesUseCase,
  UpdateProfileUseCase,
];
