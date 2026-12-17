import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { BookingsModule } from '@/modules/bookings/public';
import { IdentityModule } from '@/modules/identity/public';
import { ListingsModule } from '@/modules/listings/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { BackOfficeController } from './api/backoffice.controller';
import { ListAuditEventsUseCase } from './application/list-audit-events.use-case';
import { PlatformOverviewUseCase } from './application/platform-overview.use-case';

/**
 * Staff looking across the whole platform at once: the overview and the
 * audit trail (ADM-004, ADM-008, ADM-033). It owns no table and changes
 * nothing. Each module counts its own rows; the directories of people,
 * organizations, listings and reservations belong to the modules they list.
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    BookingsModule,
    IdentityModule,
    ListingsModule,
    OrganizationsModule,
  ],
  controllers: [BackOfficeController],
  providers: [PlatformOverviewUseCase, ListAuditEventsUseCase],
})
export class BackOfficeModule {}
