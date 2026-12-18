import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { OutboxModule } from '@/modules/outbox/public';
import { AccessTokenGuard } from './api/access-token.guard';
import { AdminMfaResetsController } from './api/admin-mfa-resets.controller';
import { AdminWarningsController } from './api/admin-warnings.controller';
import { MeWarningsController } from './api/me-warnings.controller';
import { AccountWarnings } from './application/administration/warnings';
import { StaffRoster } from './application/administration/staff-roster';
import { StaffActions } from './application/administration/staff-actions';
import { ImpersonationGrounds } from './application/sessions/impersonation-grounds';
import { ImpersonationTokens } from './application/sessions/impersonation-tokens';
import { AdminUsersController } from './api/admin-users.controller';
import { AuthController } from './api/auth.controller';
import { LegalNoticesController } from './api/legal-notices.controller';
import { MeConsentsController } from './api/me-consents.controller';
import { MeMfaController } from './api/me-mfa.controller';
import { MeSessionsController } from './api/me-sessions.controller';
import { MeController } from './api/me.controller';
import { AccountDirectory } from './application/account/account-directory';
import { AccountStatusHooks } from './application/administration/account-status-hooks';
import { ACCOUNT_PROVIDERS } from './application/account/account.providers';
import { AccountClosureBlockerRegistry } from './application/closure/closure-blockers';
import { ADMINISTRATION_PROVIDERS } from './application/administration/administration.providers';
import { PeopleDirectory } from './application/administration/people-directory';
import { CLOSURE_PROVIDERS } from './application/closure/closure.providers';
import { CONSENT_PROVIDERS } from './application/consent/consent.providers';
import { CREDENTIAL_PROVIDERS } from './application/credentials/credentials.providers';
import { MFA_PROVIDERS } from './application/mfa/mfa.providers';
import { NOTIFICATION_PROVIDERS } from './application/notifications/notifications.providers';
import { REGISTRATION_PROVIDERS } from './application/registration/registration.providers';
import { LiveSessions } from './application/sessions/live-sessions';
import { SESSION_PROVIDERS } from './application/sessions/sessions.providers';
import { SHARED_PROVIDERS } from './application/shared/shared.providers';
import { IDENTITY_ENTITIES } from './infrastructure/entities/identity-entities';
import { INFRASTRUCTURE_PROVIDERS } from './infrastructure/infrastructure.providers';

/**
 * Who someone is: accounts, credentials, second factors, sessions, consent,
 * closure, and staff acting on accounts. Each
 * capability under `application/` declares its own providers, so adding one
 * is a folder and a line here, not an edit to a long list.
 */
import { ProfilePhotoController } from './api/profile-photo.controller';
import {
  GetMyProfilePhotoUseCase,
  PutProfilePhotoUseCase,
  RemoveProfilePhotoUseCase,
  ServeUserPhotoUseCase,
} from './application/account/profile-photo.use-cases';
import { ProfileImageFiles } from './infrastructure/profile-image-files';

@Module({
  imports: [
    TypeOrmModule.forFeature([...IDENTITY_ENTITIES]),
    JwtModule.register({}),
    AuditModule,
    AuthorizationModule,
    OutboxModule,
  ],
  controllers: [
    ProfilePhotoController,
    AuthController,
    LegalNoticesController,
    MeController,
    MeSessionsController,
    MeMfaController,
    MeConsentsController,
    AdminUsersController,
    AdminMfaResetsController,
    AdminWarningsController,
    MeWarningsController,
  ],
  providers: [
    ProfileImageFiles,
    PutProfilePhotoUseCase,
    GetMyProfilePhotoUseCase,
    RemoveProfilePhotoUseCase,
    ServeUserPhotoUseCase,
    ...INFRASTRUCTURE_PROVIDERS,
    ...SHARED_PROVIDERS,
    ...CREDENTIAL_PROVIDERS,
    ...MFA_PROVIDERS,
    ...NOTIFICATION_PROVIDERS,
    ...CONSENT_PROVIDERS,
    ...REGISTRATION_PROVIDERS,
    ...SESSION_PROVIDERS,
    ...ACCOUNT_PROVIDERS,
    ...ADMINISTRATION_PROVIDERS,
    ...CLOSURE_PROVIDERS,
    AccessTokenGuard,
  ],
  exports: [
    AccessTokenGuard,
    AccountClosureBlockerRegistry,
    AccountDirectory,
    AccountStatusHooks,
    AccountWarnings,
    ImpersonationGrounds,
    ImpersonationTokens,
    LiveSessions,
    PeopleDirectory,
    ProfileImageFiles,
    StaffActions,
    StaffRoster,
  ],
})
export class IdentityModule {}
