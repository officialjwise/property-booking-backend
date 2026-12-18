import { Module } from '@nestjs/common';
import { AuthorizationModule } from '@/modules/authorization/public';
import { NotificationsController } from './api/notifications.controller';
import { MyNotifications } from './application/my-notifications';

/** A person's in-app notifications (MSG-013, MSG-015, MSG-029). */
@Module({
  imports: [AuthorizationModule],
  controllers: [NotificationsController],
  providers: [MyNotifications],
  exports: [MyNotifications],
})
export class NotificationsModule {}
