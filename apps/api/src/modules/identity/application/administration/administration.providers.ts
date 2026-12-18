import type { Provider } from '@nestjs/common';
import { AccountStatusChanger } from './account-status-changer';
import { AccountStatusHooks } from './account-status-hooks';
import { GrantPlatformRoleUseCase } from './grant-platform-role.use-case';
import {
  ApproveMfaResetUseCase,
  ListMfaResetsUseCase,
  RefuseMfaResetUseCase,
  RequestMfaResetUseCase,
} from './mfa-resets';
import { PeopleDirectory } from './people-directory';
import { ReinstateAccountUseCase } from './reinstate-account.use-case';
import { RevokePlatformRoleUseCase } from './revoke-platform-role.use-case';
import { StaffActions } from './staff-actions';
import { SuspendAccountUseCase } from './suspend-account.use-case';

/** Platform staff acting on accounts: suspension, reinstatement, staff roles and resets of two-step verification. */
export const ADMINISTRATION_PROVIDERS: Provider[] = [
  PeopleDirectory,
  StaffActions,
  AccountStatusChanger,
  AccountStatusHooks,
  SuspendAccountUseCase,
  ReinstateAccountUseCase,
  GrantPlatformRoleUseCase,
  RevokePlatformRoleUseCase,
  RequestMfaResetUseCase,
  ApproveMfaResetUseCase,
  RefuseMfaResetUseCase,
  ListMfaResetsUseCase,
];
