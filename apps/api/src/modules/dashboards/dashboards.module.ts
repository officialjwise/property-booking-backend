import { Module } from '@nestjs/common';
import { AuthorizationModule } from '@/modules/authorization/public';
import { BookingsModule } from '@/modules/bookings/public';
import { LeadsModule } from '@/modules/leads/public';
import { ListingsModule } from '@/modules/listings/public';
import { NotificationsModule } from '@/modules/notifications/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { ViewingsModule } from '@/modules/viewings/public';
import { WorkCountsController } from './api/work-counts.controller';
import {
  MyWorkCountsUseCase,
  OrganizationWorkCountsUseCase,
} from './application/work-counts.use-cases';

/**
 * What a dashboard shows before anyone opens a list: the counts on its tabs
 * and badges. It owns no table and changes nothing. Each module counts its
 * own rows, under the permission its own list checks.
 */
@Module({
  imports: [
    AuthorizationModule,
    BookingsModule,
    LeadsModule,
    ListingsModule,
    NotificationsModule,
    OrganizationsModule,
    ViewingsModule,
  ],
  controllers: [WorkCountsController],
  providers: [OrganizationWorkCountsUseCase, MyWorkCountsUseCase],
})
export class DashboardsModule {}
