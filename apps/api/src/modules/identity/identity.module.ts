import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { OutboxModule } from '@/modules/outbox/public';
import { AccessTokenGuard } from './api/access-token.guard';
import { AuthController } from './api/auth.controller';
import { LegalNoticesController } from './api/legal-notices.controller';
import { MeSessionsController } from './api/me-sessions.controller';
import { MeController } from './api/me.controller';
import { ACCOUNT_PROVIDERS } from './application/account/account.providers';
import { CONSENT_PROVIDERS } from './application/consent/consent.providers';
import { CREDENTIAL_PROVIDERS } from './application/credentials/credentials.providers';
import { NOTIFICATION_PROVIDERS } from './application/notifications/notifications.providers';
import { REGISTRATION_PROVIDERS } from './application/registration/registration.providers';
import { SESSION_PROVIDERS } from './application/sessions/sessions.providers';
import { SHARED_PROVIDERS } from './application/shared/shared.providers';
import { IDENTITY_ENTITIES } from './infrastructure/entities/identity-entities';
import { INFRASTRUCTURE_PROVIDERS } from './infrastructure/infrastructure.providers';

/**
 * Who someone is: accounts, credentials, sessions and consent. Each
 * capability under `application/` declares its own providers, so adding one
 * is a folder and a line here, not an edit to a long list.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([...IDENTITY_ENTITIES]),
    JwtModule.register({}),
    AuditModule,
    AuthorizationModule,
    OutboxModule,
  ],
  controllers: [AuthController, LegalNoticesController, MeController, MeSessionsController],
  providers: [
    ...INFRASTRUCTURE_PROVIDERS,
    ...SHARED_PROVIDERS,
    ...CREDENTIAL_PROVIDERS,
    ...NOTIFICATION_PROVIDERS,
    ...CONSENT_PROVIDERS,
    ...REGISTRATION_PROVIDERS,
    ...SESSION_PROVIDERS,
    ...ACCOUNT_PROVIDERS,
    AccessTokenGuard,
  ],
  exports: [AccessTokenGuard],
})
export class IdentityModule {}
