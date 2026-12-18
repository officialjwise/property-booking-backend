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
import { StaffRoster } from './staff-roster';
import { SuspendAccountUseCase } from './suspend-account.use-case';
import {
  AccountWarnings,
  ListMyWarningsUseCase,
  ListWarningsUseCase,
  WarnAccountUseCase,
  WithdrawWarningUseCase,
} from './warnings';

/** Platform staff acting on accounts: suspension, reinstatement, staff roles, resets of two-step verification and warnings. */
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
  WarnAccountUseCase,
  WithdrawWarningUseCase,
  ListWarningsUseCase,
  ListMyWarningsUseCase,
  AccountWarnings,
  StaffRoster,
];
