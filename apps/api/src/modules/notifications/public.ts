/**
 * The notifications module's public surface: telling one person something in
 * the app. It imports no domain module. Each module tells people of its own
 * events, from its own outbox handlers, through `notify`.
 */
export { NotificationsModule } from './notifications.module';
// A person's unread count, for a dashboard's badge.
export { MyNotifications } from './application/my-notifications';
export {
  forgetNotifications,
  notify,
  readNotificationsAbout,
  type NotificationInput,
} from './application/notification-writer';
// Exported as values: the data source registry needs the constructors.
export { NOTIFICATION_ENTITIES } from './infrastructure/user-notification.entity';
