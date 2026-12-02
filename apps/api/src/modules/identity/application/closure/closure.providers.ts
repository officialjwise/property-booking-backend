import type { Provider } from '@nestjs/common';
import { AccountClosureBlockerRegistry, StaffRoleClosureCheck } from './closure-blockers';
import { CloseAccountUseCase } from './close-account.use-case';

/** Closing an account, and the open set of reasons that can stop it. */
export const CLOSURE_PROVIDERS: Provider[] = [
  AccountClosureBlockerRegistry,
  StaffRoleClosureCheck,
  CloseAccountUseCase,
];
