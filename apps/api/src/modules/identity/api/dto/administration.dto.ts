import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  PlatformRole,
  UserStatus,
  type AccountStatusChangeRequest,
  type AccountStatusChangeResponse,
  type CursorPage,
  type IsoDateTime,
  type PeopleQuery,
  type PersonDetailView,
  type PersonView,
  type PlatformRoleAssignmentView,
  type PlatformRoleGrantRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { IsIn, IsOptional } from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { IsSearchText } from '@/common/validation/search-text';
import { IsStaffReason } from './validators';

export class AccountStatusChangeRequestDto implements AccountStatusChangeRequest {
  @ApiProperty({
    example: 'Repeated fraudulent listings, report 2041.',
    minLength: 3,
    maxLength: 500,
    description: 'Recorded in the audit trail. Never shown to the person.',
  })
  @IsStaffReason()
  reason!: string;
}

export class AccountStatusChangeResponseDto implements AccountStatusChangeResponse {
  @ApiProperty({ format: 'uuid' })
  userId!: Uuid;

  @ApiProperty({ enum: Object.values(UserStatus) })
  status!: UserStatus;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  changedAt!: IsoDateTime;
}

export class PlatformRoleGrantRequestDto implements PlatformRoleGrantRequest {
  @ApiProperty({ enum: Object.values(PlatformRole) })
  @IsIn(Object.values(PlatformRole))
  role!: PlatformRole;
}

export class PlatformRoleAssignmentViewDto implements PlatformRoleAssignmentView {
  @ApiProperty({ format: 'uuid' })
  userId!: Uuid;

  @ApiProperty({ enum: Object.values(PlatformRole) })
  role!: PlatformRole;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  grantedAt!: IsoDateTime;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  grantedBy!: Uuid | null;
}

export class PeopleQueryDto extends CursorPageQueryDto implements PeopleQuery {
  @ApiPropertyOptional({
    example: 'mensah',
    minLength: 2,
    maxLength: 100,
    description: 'Part of a name or an address, or a whole account id.',
  })
  @IsOptional()
  @IsSearchText()
  query?: string;

  @ApiPropertyOptional({ enum: Object.values(UserStatus) })
  @IsOptional()
  @IsIn(Object.values(UserStatus))
  status?: UserStatus;

  @ApiPropertyOptional({
    enum: Object.values(PlatformRole),
    description: 'People holding this staff role.',
  })
  @IsOptional()
  @IsIn(Object.values(PlatformRole))
  role?: PlatformRole;
}

export class PersonViewDto implements PersonView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Ama Mensah',
    description: 'Null until the address is verified, and once the account is closed.',
  })
  displayName!: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'Null once the account is closed.' })
  email!: string | null;

  @ApiProperty({ enum: Object.values(UserStatus) })
  status!: UserStatus;

  @ApiProperty({ nullable: true, type: String, example: '2026-12-02T09:41:00.000Z' })
  emailVerifiedAt!: IsoDateTime | null;

  @ApiProperty({ enum: Object.values(PlatformRole), isArray: true })
  platformRoles!: readonly PlatformRole[];

  @ApiProperty()
  hasTwoStepVerification!: boolean;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String, example: null })
  suspendedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String, example: null })
  closedAt!: IsoDateTime | null;
}

export class PersonDetailViewDto extends PersonViewDto implements PersonDetailView {
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-17T08:12:00.000Z',
    description: 'The last time the account signed in. Null if it never has.',
  })
  lastSignedInAt!: IsoDateTime | null;

  @ApiProperty({ example: 2, description: 'Sessions open now: active and unexpired.' })
  openSessions!: number;
}

export class PersonPageDto implements CursorPage<PersonView> {
  @ApiProperty({ type: [PersonViewDto] })
  items!: PersonViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}
