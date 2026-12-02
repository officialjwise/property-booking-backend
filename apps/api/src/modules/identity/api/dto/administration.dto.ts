import { ApiProperty } from '@nestjs/swagger';
import {
  PlatformRole,
  UserStatus,
  type AccountStatusChangeRequest,
  type AccountStatusChangeResponse,
  type IsoDateTime,
  type PlatformRoleAssignmentView,
  type PlatformRoleGrantRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { IsIn } from 'class-validator';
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
