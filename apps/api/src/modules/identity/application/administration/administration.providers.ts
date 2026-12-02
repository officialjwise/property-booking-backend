import type { Provider } from '@nestjs/common';
import { AccountStatusChanger } from './account-status-changer';
import { GrantPlatformRoleUseCase } from './grant-platform-role.use-case';
import { ReinstateAccountUseCase } from './reinstate-account.use-case';
import { RevokePlatformRoleUseCase } from './revoke-platform-role.use-case';
import { StaffActions } from './staff-actions';
import { SuspendAccountUseCase } from './suspend-account.use-case';

/** Platform staff acting on accounts: suspension, reinstatement and staff roles. */
export const ADMINISTRATION_PROVIDERS: Provider[] = [
  StaffActions,
  AccountStatusChanger,
  SuspendAccountUseCase,
  ReinstateAccountUseCase,
  GrantPlatformRoleUseCase,
  RevokePlatformRoleUseCase,
];
