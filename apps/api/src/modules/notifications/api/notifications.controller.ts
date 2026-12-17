import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  NotificationKind,
  NotificationSubjectType,
  asIsoDateTime,
  asUuid,
  type CursorPage,
  type IsoDateTime,
  type NotificationReadMarkerRequest,
  type NotificationView,
  type NotificationsQuery,
  type UnreadNotificationsView,
  type UpdateNotificationRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsUUID } from 'class-validator';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import { MyNotifications } from '../application/my-notifications';
import type { UserNotificationEntity } from '../infrastructure/user-notification.entity';

export class NotificationsQueryDto extends CursorPageQueryDto implements NotificationsQuery {
  @ApiPropertyOptional({ type: Boolean, description: '`true`: only those not read yet.' })
  @IsOptional()
  // A query string says `true`, never true.
  @Transform(({ obj }: { obj: Record<string, unknown> }) =>
    obj.unread === 'true' ? true : obj.unread === 'false' ? false : obj.unread,
  )
  @IsBoolean()
  unread?: boolean;
}

export class UpdateNotificationRequestDto implements UpdateNotificationRequest {
  @ApiProperty({ example: true })
  @IsBoolean()
  isRead!: boolean;
}

export class NotificationReadMarkerRequestDto implements NotificationReadMarkerRequest {
  @ApiProperty({ format: 'uuid', description: 'The newest notification the person was shown.' })
  @IsUUID()
  lastReadNotificationId!: string;
}

class NotificationSubjectDto {
  @ApiProperty({ enum: Object.values(NotificationSubjectType) })
  type!: NotificationSubjectType;

  @ApiProperty({ format: 'uuid' })
  id!: Uuid;
}

export class NotificationViewDto implements NotificationView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ enum: Object.values(NotificationKind) })
  kind!: NotificationKind;

  @ApiProperty({ type: NotificationSubjectDto, description: 'What it is about: where it leads.' })
  subject!: NotificationSubjectDto;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  organizationId!: Uuid | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    example: { reference: 'VP2Z-QZD1', respondBy: '2027-01-03T09:00:00.000Z' },
    description: 'Which keys depends on the kind. Never a message’s words, a name or an address.',
  })
  details!: Readonly<Record<string, string>>;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String, description: 'Null while unread.' })
  readAt!: IsoDateTime | null;
}

export class NotificationPageDto implements CursorPage<NotificationView> {
  @ApiProperty({ type: [NotificationViewDto] })
  items!: NotificationViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class UnreadNotificationsViewDto implements UnreadNotificationsView {
  @ApiProperty({ example: 3 })
  unread!: number;
}

function present(notification: UserNotificationEntity): NotificationView {
  return {
    id: asUuid(notification.id),
    kind: notification.kind,
    subject: { type: notification.subjectType, id: asUuid(notification.subjectId) },
    organizationId:
      notification.aboutOrganizationId === null ? null : asUuid(notification.aboutOrganizationId),
    details: { ...notification.details },
    createdAt: asIsoDateTime(notification.createdAt),
    readAt: notification.readAt === null ? null : asIsoDateTime(notification.readAt),
  };
}

@ApiTags('Notifications')
@ApiSession()
@Controller('me/notifications')
export class NotificationsController {
  constructor(private readonly notifications: MyNotifications) {}

  @Get()
  @ApiOperation({
    summary: 'Your notifications',
    description: 'Newest first, or only the unread ones. Cursor paginated.',
  })
  @ApiOkResponse({ type: NotificationPageDto })
  @ApiErrors([422, 'Invalid cursor, limit or filter'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: NotificationsQueryDto,
  ): Promise<CursorPage<NotificationView>> {
    const page = await this.notifications.list(subject, query);
    return { items: page.items.map(present), pageInfo: { ...page.pageInfo } };
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'How many notifications you have not read' })
  @ApiOkResponse({ type: UnreadNotificationsViewDto })
  @ApiErrors()
  async unreadCount(@CurrentUser() subject: UserSubject): Promise<UnreadNotificationsView> {
    return { unread: await this.notifications.unread(subject) };
  }

  @Post('read-markers')
  @ApiOperation({
    summary: 'Mark everything up to one notification as read',
    description:
      'Reads that notification and every older one. Send the newest one shown for “mark all as read”: one that ' +
      'arrived since stays unread.',
  })
  @ApiCreatedResponse({ type: UnreadNotificationsViewDto })
  @ApiErrors([404, 'You have no such notification'], [422, 'VALIDATION_FAILED'])
  async markThrough(
    @CurrentUser() subject: UserSubject,
    @Body() body: NotificationReadMarkerRequestDto,
  ): Promise<UnreadNotificationsView> {
    return {
      unread: await this.notifications.markThrough(subject, body.lastReadNotificationId),
    };
  }

  @Patch(':notificationId')
  @ApiOperation({ summary: 'Mark one notification as read or unread' })
  @ApiOkResponse({ type: NotificationViewDto })
  @ApiErrors([404, 'You have no such notification'], [422, 'VALIDATION_FAILED'])
  async update(
    @CurrentUser() subject: UserSubject,
    @Param('notificationId', uuidParam('notificationId')) notificationId: string,
    @Body() body: UpdateNotificationRequestDto,
  ): Promise<NotificationView> {
    return present(await this.notifications.mark(subject, notificationId, body.isRead));
  }
}
